import { engineeringScopeId, inEngineeringScope } from '@shared/engineering'
import type {
  AgentRole,
  Campaign,
  MetaReview,
  ResearchOverviewArea,
  Review,
  StrainDesign,
  UiLocale
} from '@shared/domain'
import { compareDesigns } from '@shared/domain'
import { normalizeStageKind } from '@shared/roadmap'
import { lineageSummaryForPrompts } from '@shared/strainLineage'
import type { EngineContext } from '../context'
import { parseJsonLoose } from '../../llm'
import { knowledgeQueries, metaReviewPrompt, resultsToText, SYSTEM_PREAMBLE } from '../prompts'
import { calibrationNote, computeCalibration } from '../learn/Calibration'
import { groundingMeta, type Grounding } from './util'

/** True when a meta-review carries no usable research overview (parse/content failure). */
export function isEmptyOverview(meta: MetaReview): boolean {
  return !meta.overview.summary.trim() && meta.overview.areas.length === 0
}

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Tolerant title match: exact, containment, or ≥2 shared significant words. */
function titleMatches(designTitle: string, candidate: string): boolean {
  const a = normalizeTitle(designTitle)
  const b = normalizeTitle(candidate)
  if (!a || !b) return false
  if (a === b || a.includes(b) || b.includes(a)) return true
  const wa = new Set(a.split(' ').filter((w) => w.length >= 4))
  const shared = b.split(' ').filter((w) => w.length >= 4 && wa.has(w))
  return shared.length >= 2
}

function stringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item) => String(item ?? '').trim()).filter(Boolean)
}

function buildRejectedSummary(designs: StrainDesign[], reviews: Review[]): string | undefined {
  const rejected = designs.filter((d) => d.status === 'rejected').slice(-5)
  if (!rejected.length) return undefined
  const rejectReasonByDesign = new Map<string, string>()
  for (const r of reviews) {
    if (r.verdict === 'reject' && r.narrative.trim()) {
      rejectReasonByDesign.set(r.designId, r.narrative.trim())
    }
  }
  return rejected
    .map((d) => {
      const reason = rejectReasonByDesign.get(d.id)
      const snippet = reason ? reason.slice(0, 180) + (reason.length > 180 ? '…' : '') : d.summary.slice(0, 140)
      return `- ${d.title}: ${snippet}`
    })
    .join('\n')
}

/**
 * Meta-review agent. Synthesises recurring critique patterns into feedback
 * appended to other agents' prompts (improvement without backprop), and at the
 * end produces a research-overview DBTL roadmap for the scientist.
 */
export class MetaReviewAgent {
  constructor(private ctx: EngineContext) {}

  private async generateInternal(
    campaign: Campaign,
    cycle: number
  ): Promise<{ meta: MetaReview; knowledge?: Grounding }> {
    const snapshot = this.ctx.store.getSnapshot(campaign.id)
    const designs = (snapshot?.designs ?? []).filter((d) => inEngineeringScope(campaign, d))
    const ids = new Set(designs.map((d) => d.id))
    const top = designs.filter((d) => d.status !== 'rejected').sort(compareDesigns).slice(0, 8)
    const scopedReviews = (snapshot?.reviews ?? []).filter((r) => ids.has(r.designId))
    const reviewExcerpts = scopedReviews
      .slice(-25)
      .map((r) => `[${r.type}/${r.verdict}] ${r.narrative}`)
    const matchPatterns = (snapshot?.matches ?? [])
      .filter((m) => ids.has(m.designAId) && ids.has(m.designBId))
      .slice(-25)
      .map((m) => m.rationale)
    const results = (snapshot?.results ?? []).filter((r) => r.status === 'recorded' && ids.has(r.designId))
    const resultsSummary = resultsToText(results.slice(-20), designs)
    const calNote = calibrationNote(computeCalibration(campaign.id, cycle, Date.now(), designs, results) ?? undefined)

    const targetNames = [...new Set(
      top.flatMap((d) => d.interventions.flatMap((iv) => iv.targets.map((t) => t.trim()))).filter(Boolean)
    )].slice(0, 8)
    const knowledge = await this.ctx.knowledgeContext(
      campaign.id,
      knowledgeQueries(campaign, targetNames, top.map((d) => d.title))
    )
    const lineageSummary = lineageSummaryForPrompts(snapshot?.strains ?? [], results)
    const rejectedSummary = buildRejectedSummary(designs, scopedReviews)

    const meta = await this.llm(campaign, cycle, top, reviewExcerpts, matchPatterns, calNote, resultsSummary, {
      knowledge: knowledge?.text,
      lineageSummary: lineageSummary || undefined,
      rejectedSummary,
      locale: this.ctx.settings?.ui?.locale
    })
    return { meta, knowledge }
  }

  /** Build a meta-review from the campaign state without persisting it. */
  async generate(campaign: Campaign, cycle: number): Promise<MetaReview> {
    const { meta } = await this.generateInternal(campaign, cycle)
    return meta
  }

  async synthesize(campaign: Campaign, cycle: number): Promise<MetaReview> {
    const { meta, knowledge } = await this.generateInternal(campaign, cycle)
    if (isEmptyOverview(meta)) throw new Error('Meta-review returned no usable research overview')
    this.ctx.addMetaReview(meta)
    this.ctx.log(
      campaign.id,
      'meta-review',
      'success',
      `Synthesised meta-review: ${meta.critiquePatterns.length} patterns, ${meta.overview.areas.length} roadmap areas`,
      groundingMeta(knowledge)
    )
    return meta
  }

  private resolveAreaIds(area: any, designs: StrainDesign[]): ResearchOverviewArea {
    // Map the area back to concrete designs. Preferred signal is an explicit
    // 1-based reference into the numbered TOP-RANKED DESIGNS list (deterministic);
    // we also accept titles (in either field) and match them fuzzily, so the
    // "related designs" highlights resolve reliably across regenerations rather
    // than depending on the model echoing a title verbatim.
    const ids = new Set<string>()
    const titleCandidates: string[] = Array.isArray(area.relatedDesignTitles)
      ? area.relatedDesignTitles.map(String)
      : []
    const refs = Array.isArray(area.relatedDesigns) ? area.relatedDesigns : []
    for (const r of refs) {
      const n = Number(r)
      if (Number.isFinite(n) && n >= 1 && n <= designs.length) {
        ids.add(designs[Math.trunc(n) - 1].id)
      } else if (typeof r === 'string') {
        titleCandidates.push(r)
      }
    }
    if (titleCandidates.length) {
      for (const d of designs) {
        if (titleCandidates.some((t) => titleMatches(d.title, t))) ids.add(d.id)
      }
    }

    const phaseLabel = typeof area.phaseLabel === 'string' && area.phaseLabel.trim() ? area.phaseLabel.trim() : undefined
    const stageKind = normalizeStageKind(area.stageKind)
    const dependsOn = stringList(area.dependsOn)
    const decisionRule = typeof area.decisionRule === 'string' && area.decisionRule.trim() ? area.decisionRule.trim() : undefined
    const readouts = stringList(area.readouts)

    const resolved: ResearchOverviewArea = {
      title: String(area.title ?? 'Engineering area'),
      justification: String(area.justification ?? ''),
      exampleExperiments: stringList(area.exampleExperiments),
      relatedDesignIds: [...ids]
    }
    if (phaseLabel) resolved.phaseLabel = phaseLabel
    if (stageKind) resolved.stageKind = stageKind
    if (dependsOn.length) resolved.dependsOn = dependsOn
    if (decisionRule) resolved.decisionRule = decisionRule
    if (readouts.length) resolved.readouts = readouts
    return resolved
  }

  private async llm(
    campaign: Campaign,
    cycle: number,
    top: StrainDesign[],
    reviewExcerpts: string[],
    matchPatterns: string[],
    calNote: string,
    resultsSummary: string,
    extra: {
      knowledge?: string
      lineageSummary?: string
      rejectedSummary?: string
      locale?: UiLocale
    }
  ): Promise<MetaReview> {
    const res = await this.ctx.llm.complete({
      agent: 'meta-review',
      system: SYSTEM_PREAMBLE,
      prompt: metaReviewPrompt(campaign, top, reviewExcerpts, matchPatterns, calNote, resultsSummary, extra),
      effort: 'high',
      think: true,
      // The overview is a large structured object; with adaptive thinking the
      // old 5K ceiling was routinely exhausted before the JSON closed, leaving
      // an unparseable (truncated) response. Give it ample room — the client
      // clamps this to the model's real max-output anyway.
      maxTokens: 16000
    })
    const parsed = parseJsonLoose<any>(res.text)
    if (!parsed) {
      // Surface *why* synthesis produced nothing, so a blank overview is
      // diagnosable from the Activity log instead of looking like a no-op.
      this.ctx.log(
        campaign.id,
        'meta-review',
        'warning',
        `Meta-review response did not parse (stop: ${res.stopReason ?? 'n/a'}, ${res.usage?.outputTokens ?? '?'} output tokens)`
      )
    }
    const data = parsed ?? {}
    const agentFeedback: Partial<Record<AgentRole, string>> = {}
    for (const k of ['generation', 'reflection', 'evolution', 'ranking'] as AgentRole[]) {
      if (data.agentFeedback?.[k]) agentFeedback[k] = String(data.agentFeedback[k])
    }
    const openGaps = stringList(data.overview?.openGaps)
    return {
      id: this.ctx.newId(),
      campaignId: campaign.id,
      engineeringScopeId: engineeringScopeId(campaign),
      cycle,
      createdAt: Date.now(),
      critiquePatterns: stringList(data.critiquePatterns),
      agentFeedback,
      overview: {
        summary: String(data.overview?.summary ?? ''),
        areas: Array.isArray(data.overview?.areas)
          ? data.overview.areas.map((a: any) => this.resolveAreaIds(a, top))
          : [],
        ...(openGaps.length ? { openGaps } : {})
      },
      suggestedExperts: Array.isArray(data.suggestedExperts)
        ? data.suggestedExperts.map((e: any) => ({
            name: String(e.name ?? ''),
            expertise: String(e.expertise ?? ''),
            rationale: String(e.rationale ?? '')
          }))
        : []
    }
  }
}
