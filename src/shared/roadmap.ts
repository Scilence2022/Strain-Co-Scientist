import type {
  ExperimentalResult,
  MetaReview,
  ResearchOverviewArea,
  RoadmapStageKind,
  StrainDesign
} from './domain'

export const ROADMAP_STAGE_KINDS: readonly RoadmapStageKind[] = [
  'baseline',
  'sequential',
  'parallel',
  'contingency'
] as const

const STAGE_KIND_ALIASES: Record<string, RoadmapStageKind> = {
  baseline: 'baseline',
  reference: 'baseline',
  control: 'baseline',
  sequential: 'sequential',
  gate: 'sequential',
  primary: 'sequential',
  parallel: 'parallel',
  contingency: 'contingency',
  backup: 'contingency',
  fallback: 'contingency'
}

/** Normalize an LLM-produced stage kind to the canonical union, or undefined if unknown. */
export function normalizeStageKind(value: unknown): RoadmapStageKind | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim().toLowerCase()
  return STAGE_KIND_ALIASES[key]
}

export type RoadmapStageStatus = 'validated' | 'partial' | 'refuted' | 'shortlisted' | 'planned'

/** Derive the empirical standing of a roadmap stage from its linked candidate designs. */
export function deriveStageStatus(
  area: Pick<ResearchOverviewArea, 'relatedDesignIds'>,
  designs: readonly StrainDesign[]
): RoadmapStageStatus {
  if (!area.relatedDesignIds.length) return 'planned'
  const byId = new Map(designs.map((d) => [d.id, d]))
  const linked = area.relatedDesignIds
    .map((id) => byId.get(id))
    .filter((d): d is StrainDesign => !!d)
  if (!linked.length) return 'planned'
  if (linked.some((d) => d.evidence === 'measured-confirmed')) return 'validated'
  if (linked.some((d) => d.evidence === 'measured-partial')) return 'partial'
  if (linked.some((d) => d.evidence === 'measured-refuted')) return 'refuted'
  if (linked.some((d) => d.status === 'flagged')) return 'shortlisted'
  return 'planned'
}

export interface EvidenceStandingSummary {
  recordedResults: number
  confirmedDesigns: number
  partialDesigns: number
  refutedDesigns: number
  shortlistedDesigns: number
  activeDesigns: number
  isModelOnly: boolean
}

/** Summarise wet-lab evidence standing across designs and recorded results in scope. */
export function summarizeEvidenceStanding(
  designs: readonly StrainDesign[],
  results: readonly ExperimentalResult[]
): EvidenceStandingSummary {
  const designIds = new Set(designs.map((d) => d.id))
  const recordedResults = results.filter((r) => r.status === 'recorded' && designIds.has(r.designId)).length
  const nonRejected = designs.filter((d) => d.status !== 'rejected')
  return {
    recordedResults,
    confirmedDesigns: nonRejected.filter((d) => d.evidence === 'measured-confirmed').length,
    partialDesigns: nonRejected.filter((d) => d.evidence === 'measured-partial').length,
    refutedDesigns: nonRejected.filter((d) => d.evidence === 'measured-refuted').length,
    shortlistedDesigns: nonRejected.filter((d) => d.status === 'flagged').length,
    activeDesigns: nonRejected.length,
    isModelOnly: recordedResults === 0
  }
}

export interface RoadmapDiff {
  previousCycle: number
  addedStages: string[]
  removedStages: string[]
  newCritiques: string[]
  resolvedCritiques: string[]
}

function normText(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Compare two meta-review snapshots to highlight added/removed stages and critique evolution. */
export function compareRoadmaps(current: MetaReview, previous: MetaReview): RoadmapDiff {
  const curStages = current.overview.areas.map((a) => ({ raw: a.title.trim(), norm: normText(a.title) })).filter((x) => x.norm)
  const prevStages = previous.overview.areas.map((a) => ({ raw: a.title.trim(), norm: normText(a.title) })).filter((x) => x.norm)
  const curStageSet = new Set(curStages.map((s) => s.norm))
  const prevStageSet = new Set(prevStages.map((s) => s.norm))

  const curCritiques = current.critiquePatterns.map((c) => ({ raw: c.trim(), norm: normText(c) })).filter((x) => x.norm)
  const prevCritiques = previous.critiquePatterns.map((c) => ({ raw: c.trim(), norm: normText(c) })).filter((x) => x.norm)
  const curCritiqueSet = new Set(curCritiques.map((c) => c.norm))
  const prevCritiqueSet = new Set(prevCritiques.map((c) => c.norm))

  return {
    previousCycle: previous.cycle,
    addedStages: curStages.filter((s) => !prevStageSet.has(s.norm)).map((s) => s.raw),
    removedStages: prevStages.filter((s) => !curStageSet.has(s.norm)).map((s) => s.raw),
    newCritiques: curCritiques.filter((c) => !prevCritiqueSet.has(c.norm)).map((c) => c.raw),
    resolvedCritiques: prevCritiques.filter((c) => !curCritiqueSet.has(c.norm)).map((c) => c.raw)
  }
}
