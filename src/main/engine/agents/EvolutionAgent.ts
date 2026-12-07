import type { Campaign, EvolutionStrategy, StrainDesign } from '@shared/domain'
import { evidenceSummaryForDesign } from '@shared/evidenceGraph'
import type { EngineContext } from '../context'
import { parseJsonLoose } from '../../llm'
import { evolutionPrompt, knowledgeQueries, SYSTEM_PREAMBLE } from '../prompts'
import { gatherToolEvidence } from '../ToolLoop'
import { coerceDesign, groundingMeta } from './util'

/**
 * Evolution agent. Refines top designs by producing NEW designs (it never
 * mutates an existing one — each new design must re-earn its rank in the
 * tournament). Implements the paper's six refinement strategies.
 */
export class EvolutionAgent {
  constructor(private ctx: EngineContext) {}

  async evolve(
    campaign: Campaign,
    parents: StrainDesign[],
    strategy: EvolutionStrategy,
    cycle: number,
    metaFeedback?: string,
    empiricalPriors?: string
  ): Promise<StrainDesign | null> {
    if (!parents.length) return null

    let child: StrainDesign | null
    let failureMeta: Record<string, unknown> = { strategy }
    let literature: string | undefined
    if (strategy === 'grounding-enhancement' && this.ctx.deepResearch.available) {
      const finding = await this.ctx.deepResearch.search([
        { query: `improve ${parents[0].title} ${campaign.productTarget}`, researchGoal: campaign.goal }
      ])
      if (finding) literature = finding.summary
    }
    // Surface any wet-lab results on the parents so refinement is grounded in
    // what was actually observed (essential for the empirical-refinement strategy).
    const parentResults = parents.flatMap((p) =>
      this.ctx.store.getResultsForDesign(campaign.id, p.id)
    )
    // What the project has recorded about the parents' targets.
    const parentTargets = parents.flatMap((parent) => parent.interventions.flatMap(({ targets }) => targets))
    const knowledge = await this.ctx.knowledgeContext(campaign.id, knowledgeQueries(campaign,
      parentTargets, parents.map((parent) => parent.title)))
    const relatedEvidence = typeof this.ctx.store?.getDesigns === 'function' && typeof this.ctx.store?.getResults === 'function'
      ? parents
          .map((parent) => evidenceSummaryForDesign(campaign.id, parent.id, this.ctx.store.getDesigns(campaign.id), this.ctx.store.getResults(campaign.id), 3))
          .filter((text): text is string => !!text)
          .join('\n') || undefined
      : undefined
    const toolEvidence = await gatherToolEvidence(
      this.ctx,
      campaign.id,
      'evolution',
      `Evolve parent design(s) [${parents.map((p) => p.title).join(', ')}] via ${strategy} targeting [${parentTargets.join(', ')}] for ${campaign.productTarget}.`
    )
    const res = await this.ctx.llm.complete({
      agent: 'evolution',
      system: SYSTEM_PREAMBLE,
      prompt: evolutionPrompt(campaign, parents, strategy, {
        literature,
        metaFeedback,
        empiricalPriors,
        parentResults,
        knowledge: knowledge?.text,
        relatedEvidence,
        toolEvidence
      }),
      effort: 'medium',
      think: true,
      maxTokens: 4000
    })
    child = coerceDesign(parseJsonLoose<any>(res.text), campaign, 'evolved', () => this.ctx.newId())
    if (child) {
      child.lineage = { parentIds: parents.map((p) => p.id), strategy }
    } else {
      failureMeta = {
        strategy,
        ...groundingMeta(knowledge),
        stopReason: res.stopReason,
        outputTokens: res.usage.outputTokens,
        rawSnippet: res.text.slice(0, 400)
      }
    }

    if (!child) {
      const stop = (failureMeta.stopReason as string) ?? 'unknown'
      const truncated = stop === 'max_tokens' || stop === 'length'
      this.ctx.log(
        campaign.id,
        'evolution',
        'warning',
        `Evolution (${strategy}) produced no parseable design (stop: ${stop})${
          truncated ? ' — output truncated, raise the model max output tokens' : ''
        }`,
        failureMeta
      )
      return null
    }
    this.ctx.upsertDesign(child)
    this.ctx.log(
      campaign.id,
      'evolution',
      'success',
      `Evolved "${child.title}" from ${parents.length} parent(s) via ${strategy}`,
      { designId: child.id, strategy, ...groundingMeta(knowledge) }
    )
    return child
  }
}
