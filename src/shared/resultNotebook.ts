import type { CampaignSnapshot, ExperimentalResult, ResultOutcome, StrainDesign } from './domain'
import { compareDesigns, RESULT_OUTCOME_LABELS } from './domain'
import { inEngineeringScope, resultScopeLabel } from './engineering'
import { hasConflictingResults, METRIC_LABELS } from './workbench'

/** Only active whole-design evidence takes a shortlisted design out of the pending queue. */
export function currentBatch(snapshot: CampaignSnapshot) {
  const counts = new Map<string, { whole: number; targets: number }>()
  for (const r of snapshot.results) {
    if (r.status !== 'recorded') continue
    const count = counts.get(r.designId) ?? { whole: 0, targets: 0 }
    count[r.targetId ? 'targets' : 'whole']++
    counts.set(r.designId, count)
  }
  return snapshot.designs
    .filter(
      (design) => design.status === 'flagged' && inEngineeringScope(snapshot.campaign, design)
    )
    .map((design) => ({ design, ...(counts.get(design.id) ?? { whole: 0, targets: 0 }) }))
    .sort((a, b) => Number(!!a.whole) - Number(!!b.whole) || compareDesigns(a.design, b.design))
}

export interface NotebookEntry {
  result: ExperimentalResult
  design?: StrainDesign
  currentPlan?: boolean
  missingContext: string[]
  conflicting: boolean
  searchText: string
}

export interface NotebookFilters {
  search: string
  plan: '' | 'current' | 'previous'
  scope: '' | 'design' | 'target'
  evidence: '' | 'active' | 'excluded'
  review: '' | 'missing' | 'conflict'
  outcome: '' | ResultOutcome
}

export const ALL_RECORDS: NotebookFilters = {
  search: '',
  plan: '',
  scope: '',
  evidence: '',
  outcome: '',
  review: ''
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim()
}

export function notebookEntries(snapshot: CampaignSnapshot): NotebookEntry[] {
  const designs = new Map(snapshot.designs.map((d) => [d.id, d]))
  const byScope = new Map<string, ExperimentalResult[]>()
  for (const r of snapshot.results) {
    const scope = JSON.stringify([r.designId, r.targetId])
    const group = byScope.get(scope)
    if (group) group.push(r)
    else byScope.set(scope, [r])
  }
  const conflicting = new Set(
    [...byScope.values()]
      .filter(hasConflictingResults)
      .flatMap((records) =>
        records
          .filter(
            (r) =>
              r.status === 'recorded' && ['confirmed', 'partial', 'refuted'].includes(r.outcome)
          )
          .map((r) => r.id)
      )
  )
  return snapshot.results
    .map((result) => {
      const design = designs.get(result.designId)
      const searchText = normalize(
        [
          result.id,
          result.designId,
          design?.title,
          design?.chassis,
          design?.engineeringScope?.pathway?.title,
          resultScopeLabel(result, design),
          result.runLabel,
          result.strainLabel,
          result.controlStrain,
          result.assay,
          result.samplingPoint,
          result.conditions,
          result.observations,
          result.author,
          result.metric && METRIC_LABELS[result.metric],
          result.unit,
          RESULT_OUTCOME_LABELS[result.outcome]
        ].join(' ')
      )
      const missingContext: string[] = []
      if (result.measuredValue !== undefined || result.baselineValue !== undefined) {
        const fields = [
          ['Measured value', result.measuredValue],
          ['Control value', result.baselineValue],
          ['Phenotype', result.metric],
          ['Unit', result.unit],
          ['Control strain', result.controlStrain],
          ['Assay', result.assay],
          ['Sampling point', result.samplingPoint],
          ['Conditions', result.conditions],
          ['Biological replicates', result.replicates]
        ] as const
        for (const [name, value] of fields) {
          if (value === undefined || (typeof value === 'string' && !value.trim()))
            missingContext.push(name)
        }
      }
      return {
        result,
        design,
        currentPlan: design && inEngineeringScope(snapshot.campaign, design),
        searchText,
        missingContext,
        conflicting: conflicting.has(result.id)
      }
    })
    .sort(
      (a, b) => b.result.createdAt - a.result.createdAt || a.result.id.localeCompare(b.result.id)
    )
}

export function filterNotebook(
  entries: NotebookEntry[],
  filters: NotebookFilters
): NotebookEntry[] {
  const words = normalize(filters.search).split(/\s+/).filter(Boolean)
  return entries.filter(
    ({ result, currentPlan, searchText, missingContext, conflicting }) =>
      (!filters.plan || currentPlan === (filters.plan === 'current')) &&
      (!filters.scope || !!result.targetId === (filters.scope === 'target')) &&
      (!filters.evidence || (result.status === 'recorded') === (filters.evidence === 'active')) &&
      (!filters.review ||
        (filters.review === 'missing' ? missingContext.length > 0 : conflicting)) &&
      (!filters.outcome || result.outcome === filters.outcome) &&
      words.every((word) => searchText.includes(word))
  )
}

const percentFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 2, signDisplay: 'exceptZero' })

/** Percent change from this observation's own control. Zero is a valid measured value. */
export function controlChange(measured?: number, baseline?: number): string | undefined {
  if (measured === undefined || baseline === undefined || baseline === 0) return undefined
  const percent = ((measured - baseline) / baseline) * 100
  if (!Number.isFinite(percent)) return undefined
  return `${percentFormat.format(percent)}%`
}
