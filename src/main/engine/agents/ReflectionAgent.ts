import type { Campaign, Review, ReviewType, StrainDesign, CriterionKey } from '@shared/domain'
import { CRITERIA_KEYS } from '@shared/domain'
import { effectiveHost } from '@shared/engineering'
import { evidenceSummaryForDesign } from '@shared/evidenceGraph'
import { usesPathwayWorkflow } from '@shared/studyResearch'
import { knowledgeKey, knowledgeProposalSchema, normalizeKnowledgeText, type KnowledgeProposalInput } from '@shared/knowledge'
import type { EngineContext } from '../context'
import { parseJsonLoose } from '../../llm'
import { knowledgeQueries, reviewPrompt, SYSTEM_PREAMBLE } from '../prompts'
import { gatherToolEvidence } from '../ToolLoop'
import { clampScore, groundingMeta, uniqueTargets, type Grounding } from './util'
import { resultFingerprint } from '../learn/Calibration'
import { formatSimulationEvidence } from '../../simulation/MetabolicVerifier'

const PROPOSAL_LIMIT = 3

/**
 * Reflection agent — the scientific peer reviewer. Implements the paper's
 * review modes (initial / full / deep-verification / observation / simulation /
 * tournament). Full reviews use literature + genomic grounding when available.
 * A calibration review also proposes knowledge entries from the results, which
 * the scientist confirms before they join the knowledge base.
 */
export class ReflectionAgent {
  constructor(private ctx: EngineContext) {}

  async review(
    campaign: Campaign,
    design: StrainDesign,
    type: ReviewType,
    metaFeedback?: string
  ): Promise<Review> {
    const { review, proposals, knowledge } = await this.llmReview(campaign, design, type, metaFeedback)

    // Persist review + bump the design's review count.
    this.ctx.addReview(review)
    design.reviewCount += 1
    if (review.verdict === 'reject') design.status = 'rejected'
    // Reflection can refine the design's novelty estimate.
    if (typeof review.scores.novelty === 'number') design.novelty = review.scores.novelty
    this.ctx.upsertDesign(design)

    this.ctx.log(
      campaign.id,
      'reflection',
      review.verdict === 'reject' ? 'warning' : 'info',
      `${type} review of "${design.title}" → ${review.verdict}`,
      { designId: design.id, type, ...groundingMeta(knowledge) }
    )
    if (proposals.length) {
      const host = design.engineeringScope?.host ?? effectiveHost(campaign)
      const sources = [
        { kind: 'design' as const, id: design.id },
        ...this.ctx.store.getResultsForDesign(campaign.id, design.id)
          .filter(({ status }) => status === 'recorded')
          .map(({ id }) => ({ kind: 'result' as const, id }))
      ].slice(0, 20)
      const added = await this.ctx.proposals?.add(campaign.id, {
        designId: design.id, reviewId: review.id, sources,
        host: host.preset === 'agnostic' ? undefined : host.preset, hostName: host.customName,
        pathwayId: design.engineeringScope?.pathway?.id
      }, proposals)
      if (added?.length) {
        this.ctx.emit({ kind: 'knowledge-proposals-changed', campaignId: campaign.id })
        this.ctx.log(campaign.id, 'reflection', 'info',
          `Calibration review of "${design.title}" proposed ${added.length} knowledge ${added.length === 1 ? 'entry' : 'entries'} for confirmation`,
          { designId: design.id, reviewId: review.id, proposals: added.map(({ statement }) => statement) })
      }
    }
    return review
  }

  private async llmReview(
    campaign: Campaign,
    design: StrainDesign,
    type: ReviewType,
    metaFeedback?: string
  ): Promise<{ review: Review; proposals: KnowledgeProposalInput[]; knowledge: Grounding | undefined }> {
    let literature: string | undefined
    let geneEvidence: string | undefined
    let citationEvidence: string | undefined
    let simulationEvidence = formatSimulationEvidence(design.simulation)

    if (usesPathwayWorkflow(campaign.researchType) &&
        (type === 'full' || type === 'deep-verification' || type === 'simulation') &&
        this.ctx.simulateDesign && !design.simulation) {
      try {
        design.simulation = await this.ctx.simulateDesign(campaign, design, this.ctx.signal)
        simulationEvidence = formatSimulationEvidence(design.simulation)
      } catch (err) {
        this.ctx.signal?.throwIfAborted()
        this.ctx.log(campaign.id, 'reflection', 'warning',
          `Metabolic simulation skipped: ${err instanceof Error ? err.message : String(err)}`,
          { designId: design.id })
      }
    }

    if (type === 'full' || type === 'deep-verification') {
      if (this.ctx.deepResearch.available) {
        const finding = await this.ctx.deepResearch.search([
          { query: `${design.title} ${campaign.productTarget} prior work`, researchGoal: campaign.goal }
        ])
        if (finding) literature = finding.summary
      }
      // Verify all distinct gene targets genomically (bounded to keep latency predictable).
      if (this.ctx.codexomics.available) {
        const geneTargets = uniqueTargets(design, 6)
        if (geneTargets.length) {
          const checks = await Promise.all(geneTargets.map((target) => this.ctx.codexomics.checkGene(target)))
          const lines = checks
            .filter((ev): ev is NonNullable<typeof ev> => ev !== null)
            .map((ev) => `- Target "${ev.query}" found=${ev.found}. ${ev.detail}`)
          if (lines.length) geneEvidence = lines.join('\n')
        }
      }
      // Automated citation verification against project library, Crossref, and Europe PMC.
      if (this.ctx.verifyCitations && design.citations.length) {
        try {
          const verified = await this.ctx.verifyCitations(campaign.id, design, this.ctx.signal)
          if (verified.updated) design.citations = verified.citations
          citationEvidence = verified.summary
        } catch (err) {
          this.ctx.signal?.throwIfAborted()
          this.ctx.log(campaign.id, 'reflection', 'warning',
            `Citation verification skipped: ${err instanceof Error ? err.message : String(err)}`,
            { designId: design.id })
        }
      }
    }

    // Ground the review on any wet-lab results for this design — decisive for a
    // calibration review, and useful context for every other mode.
    const results = this.ctx.store.getResultsForDesign(campaign.id, design.id)
    const fingerprint = type === 'calibration' ? resultFingerprint(results) : undefined
    // What the project has recorded about this design's targets.
    const targets = design.interventions.flatMap(({ targets: genes }) => genes)
    const knowledge = await this.ctx.knowledgeContext(campaign.id, knowledgeQueries(campaign, targets, [design.title]))
    // Neighbor evidence from the normalized RDF evidence graph (lineage + shared targets/sources).
    const relatedEvidence = typeof this.ctx.store?.getDesigns === 'function' && typeof this.ctx.store?.getResults === 'function'
      ? evidenceSummaryForDesign(campaign.id, design.id, this.ctx.store.getDesigns(campaign.id), this.ctx.store.getResults(campaign.id))
      : undefined
    // Optional ReAct grounding via user-registered MCP servers.
    const toolEvidence = type !== 'initial'
      ? await gatherToolEvidence(
          this.ctx,
          campaign.id,
          'reflection',
          `${type} review of design "${design.title}" targeting [${targets.join(', ')}] for ${campaign.productTarget}.`
        )
      : undefined
    const prompt = `${reviewPrompt(
      campaign,
      design,
      type,
      literature,
      geneEvidence,
      results.length ? results : undefined,
      knowledge?.text,
      { citationEvidence, relatedEvidence, toolEvidence, simulationEvidence }
    )}${metaFeedback ? `\n\nMETA-REVIEW FEEDBACK TO HONOUR:\n${metaFeedback}` : ''}`

    const res = await this.ctx.llm.complete({
      agent: 'reflection',
      system: SYSTEM_PREAMBLE,
      prompt,
      effort: type === 'initial' ? 'medium' : 'high',
      think: type !== 'initial',
      maxTokens: type === 'calibration' ? 4000 : 3000
    })

    const parsed = parseJsonLoose<any>(res.text)
    if (!parsed || !['pass', 'revise', 'reject'].includes(parsed.verdict) || !parsed.scores || typeof parsed.scores !== 'object') {
      throw new Error(`Review returned no usable verdict and scores (stop reason: ${res.stopReason ?? 'unknown'})`)
    }
    const scores: Partial<Record<CriterionKey, number>> = {}
    for (const key of CRITERIA_KEYS) {
      if (parsed.scores && parsed.scores[key] != null) scores[key] = clampScore(parsed.scores[key], 5)
    }
    const verdict: Review['verdict'] = ['pass', 'revise', 'reject'].includes(parsed.verdict)
      ? parsed.verdict
      : 'revise'
    const evidence = Array.isArray(parsed.evidence) ? parsed.evidence.map(String) : []
    const proposals = type === 'calibration' ? proposalsFrom(parsed.knowledgeProposals) : []
    const base = {
      id: this.ctx.newId(),
      createdAt: Date.now(),
      designId: design.id,
      campaignId: campaign.id,
      type,
      resultFingerprint: fingerprint,
      scores,
      evidence,
      author: 'Reflection'
    }

    // Enforce biosafety gate.
    if (this.ctx.settings.safety.enforceBiosafety && (scores.safety ?? 10) <= 3) {
      return {
        proposals,
        knowledge,
        review: { ...base, verdict: 'reject', narrative: `Rejected on safety grounds. ${String(parsed.narrative ?? '')}` }
      }
    }

    return {
      proposals,
      knowledge,
      review: {
        ...base,
        verdict: type === 'calibration' && verdict === 'reject' &&
          !results.some((r) => r.status === 'recorded' && !r.targetId) ? 'revise' : verdict,
        narrative: String(parsed.narrative ?? '')
      }
    }
  }
}

function proposalsFrom(output: unknown): KnowledgeProposalInput[] {
  if (!Array.isArray(output)) return []
  const seen = new Set<string>()
  const distinct: KnowledgeProposalInput[] = []
  for (const item of output) {
    const parsed = knowledgeProposalSchema.safeParse(item)
    if (!parsed.success) continue
    const key = knowledgeKey(parsed.data)
    if (seen.has(key)) continue
    seen.add(key)
    const statement = normalizeKnowledgeText(parsed.data.statement)
    const same = distinct.findIndex((entry) => normalizeKnowledgeText(entry.statement) === statement &&
      (!entry.scope?.trim() || !parsed.data.scope?.trim()))
    if (same === -1) distinct.push(parsed.data)
    else if (parsed.data.scope?.trim()) distinct[same] = parsed.data
  }
  return distinct.slice(0, PROPOSAL_LIMIT)
}
