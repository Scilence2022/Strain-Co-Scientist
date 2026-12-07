import type { Campaign, StrainDesign } from '@shared/domain'
import { effectiveHost, formatHost, inEngineeringScope } from '@shared/engineering'
import type { EngineContext } from '../context'
import { parseJsonLoose } from '../../llm'
import { generationPrompt, knowledgeQueries, SYSTEM_PREAMBLE, type GenerationStrategy } from '../prompts'
import { gatherToolEvidence } from '../ToolLoop'
import { coerceDesign, groundingMeta, toDesignObjects } from './util'

/**
 * Cap designs generated per LLM call so slow reasoning models do not exceed
 * request timeouts trying to emit 6+ complete designs (~15K+ tokens) in one shot.
 */
const MAX_DESIGNS_PER_CALL = 2

function isTimeoutError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return /timed out|timeout|ETIMEDOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT/i.test(message)
}

export function splitGenerationBatches(total: number, maxPerBatch = MAX_DESIGNS_PER_CALL): number[] {
  const count = Math.max(1, Math.floor(total))
  const size = Math.max(1, Math.floor(maxPerBatch))
  const batches: number[] = []
  let remaining = count
  while (remaining > 0) {
    const chunk = Math.min(size, remaining)
    batches.push(chunk)
    remaining -= chunk
  }
  return batches
}

/**
 * Generation agent. Produces an initial set of designs (and later expansions)
 * using a rotating library of strategies, grounding in literature via the
 * deep-research MCP when available.
 */
export class GenerationAgent {
  constructor(private ctx: EngineContext) {}

  async generate(
    campaign: Campaign,
    strategy: GenerationStrategy,
    count: number,
    cycle: number,
    metaFeedback?: string,
    empiricalPriors?: string,
    underexploredHint?: string
  ): Promise<StrainDesign[]> {
    const seenTitles = this.ctx.store
      .getDesigns(campaign.id)
      .filter((d) => inEngineeringScope(campaign, d))
      .map((d) => d.title)

    // Literature grounding (best-effort, gathered once and shared across sub-batches).
    let literature: string | undefined
    if (strategy === 'literature' && this.ctx.deepResearch.available) {
      const finding = await this.ctx.deepResearch.search([
        {
          query: `metabolic engineering strategies to ${campaign.objective} ${campaign.productTarget} in ${formatHost(effectiveHost(campaign))}`,
          researchGoal: campaign.goal
        }
      ])
      if (finding) literature = finding.summary
    }
    // What the project has already recorded about this goal.
    const knowledge = await this.ctx.knowledgeContext(campaign.id, knowledgeQueries(campaign))
    // Optional ReAct grounding via user-registered MCP servers.
    const toolEvidence = await gatherToolEvidence(
      this.ctx,
      campaign.id,
      'generation',
      `Generate ${count} strain designs (${strategy}) to ${campaign.objective} ${campaign.productTarget} in ${formatHost(effectiveHost(campaign))}. Goal: ${campaign.goal.slice(0, 600)}`
    )

    const grounded = literature ? ' (literature-grounded)' : ''
    const grounding = groundingMeta(knowledge)
    const batchSizes = splitGenerationBatches(count)
    const allDesigns: StrainDesign[] = []

    const requestBatch = async (batchCount: number, effort: 'high' | 'medium') => {
      const prompt = generationPrompt(campaign, strategy, {
        count: batchCount,
        literature,
        knowledge: knowledge?.text,
        toolEvidence,
        underexploredHint,
        metaFeedback,
        empiricalPriors,
        existingTitles: seenTitles.slice(-20)
      })
      const res = await this.ctx.llm.complete({
        agent: 'generation',
        system: SYSTEM_PREAMBLE,
        prompt,
        effort,
        think: true,
        maxTokens: Math.max(8000, batchCount * 3500 + 2500)
      })
      const list = toDesignObjects(parseJsonLoose<any>(res.text))
      const designs = list
        .map((o) => coerceDesign(o, campaign, 'generated', () => this.ctx.newId()))
        .filter((d): d is StrainDesign => !!d)
      return { res, designs }
    }

    for (let batchIndex = 0; batchIndex < batchSizes.length; batchIndex++) {
      this.ctx.signal?.throwIfAborted()
      const batchCount = batchSizes[batchIndex]
      let outcome: Awaited<ReturnType<typeof requestBatch>>

      try {
        outcome = await requestBatch(batchCount, 'high')
      } catch (err) {
        this.ctx.signal?.throwIfAborted()
        // If a multi-design batch times out on a slow reasoning model, retry once with 1 design at medium effort.
        if (isTimeoutError(err) && batchCount > 1) {
          this.ctx.log(
            campaign.id,
            'generation',
            'warning',
            `Generation batch ${batchIndex + 1}/${batchSizes.length} (${batchCount} designs) timed out; retrying with 1 design.`,
            { strategy, cycle, batchIndex }
          )
          try {
            outcome = await requestBatch(1, 'medium')
          } catch (retryErr) {
            this.ctx.signal?.throwIfAborted()
            if (allDesigns.length > 0) {
              this.ctx.log(
                campaign.id,
                'generation',
                'warning',
                `Retry batch ${batchIndex + 1}/${batchSizes.length} failed (${retryErr instanceof Error ? retryErr.message : String(retryErr)}); keeping ${allDesigns.length} already-generated designs.`,
                { strategy, cycle, batchIndex }
              )
              break
            }
            throw retryErr
          }
        } else if (allDesigns.length > 0) {
          this.ctx.log(
            campaign.id,
            'generation',
            'warning',
            `Generation batch ${batchIndex + 1}/${batchSizes.length} failed (${err instanceof Error ? err.message : String(err)}); keeping ${allDesigns.length} already-generated designs.`,
            { strategy, cycle, batchIndex }
          )
          break
        } else {
          throw err
        }
      }

      const { res, designs } = outcome
      if (designs.length === 0) {
        const truncated = res.stopReason === 'max_tokens' || res.stopReason === 'length'
        this.ctx.log(
          campaign.id,
          'generation',
          'warning',
          `Generated 0 designs via ${strategy} strategy${grounded} — ` +
            `no parseable design in model output (stop: ${res.stopReason ?? 'unknown'}, ` +
            `${res.usage.outputTokens} output tokens)${truncated ? '; output was truncated — raise the model max output tokens' : ''}.`,
          { strategy, ...grounding, stopReason: res.stopReason, outputTokens: res.usage.outputTokens, rawSnippet: res.text.slice(0, 400) }
        )
        if (allDesigns.length === 0) {
          throw new Error(`Generation returned no usable designs (stop reason: ${res.stopReason ?? 'unknown'})`)
        }
        continue
      }

      designs.forEach((d) => {
        this.ctx.upsertDesign(d)
        allDesigns.push(d)
        seenTitles.push(d.title)
      })

      if (batchSizes.length > 1 && batchIndex < batchSizes.length - 1) {
        this.ctx.log(
          campaign.id,
          'generation',
          'info',
          `Generated ${allDesigns.length}/${count} designs via ${strategy} strategy (batch ${batchIndex + 1}/${batchSizes.length})`,
          { strategy, ...grounding }
        )
      }
    }

    this.ctx.log(
      campaign.id,
      'generation',
      'success',
      `Generated ${allDesigns.length} designs via ${strategy} strategy${grounded}`,
      { strategy, ...grounding }
    )
    return allDesigns
  }
}
