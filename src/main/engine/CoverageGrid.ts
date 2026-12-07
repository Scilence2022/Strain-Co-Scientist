import type { Campaign, StrainDesign } from '@shared/domain'
import { compareDesigns } from '@shared/domain'
import { METABOLIC_TARGET_CATEGORIES, METABOLIC_TARGET_LABELS } from '@shared/engineering'

export type MetabolicTargetCategory = (typeof METABOLIC_TARGET_CATEGORIES)[number]

export type ComplexityBucket = 'single' | 'moderate' | 'combinatorial'

export interface CoverageCell {
  category: MetabolicTargetCategory
  complexity: ComplexityBucket
  count: number
  bestDesignId?: string
  bestElo?: number
}

export interface CoverageReport {
  cells: CoverageCell[]
  emptyCategories: MetabolicTargetCategory[]
  underexploredCells: CoverageCell[]
  uncoveredFocusAreas: string[]
  totalActive: number
}

export function complexityOf(design: StrainDesign): ComplexityBucket {
  const n = design.interventions.length
  if (n <= 1) return 'single'
  if (n <= 3) return 'moderate'
  return 'combinatorial'
}

const COMPLEXITY_BUCKETS: ComplexityBucket[] = ['single', 'moderate', 'combinatorial']

function inferCategory(design: StrainDesign): MetabolicTargetCategory {
  const explicit = design.metabolicTargets?.[0]?.category
  if (explicit) return explicit
  const types = new Set(design.interventions.map((iv) => iv.type))
  if (types.has('cofactor-balancing')) return 'cofactor-regeneration'
  if (types.has('transporter-engineering')) return 'compartment-engineering'
  if (types.has('knockout') || types.has('knockdown')) return 'competing-flux'
  if (types.has('enzyme-engineering') || types.has('overexpression')) return 'rate-limiting-step'
  return 'precursor-supply'
}

function focusAreaCovered(area: string, designs: readonly StrainDesign[]): boolean {
  const terms = area
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4)
  if (!terms.length) return true
  return designs.some((d) => {
    const corpus = `${d.title} ${d.summary} ${d.mechanism} ${d.interventions.flatMap((i) => i.targets).join(' ')}`.toLowerCase()
    const hits = terms.filter((t) => corpus.includes(t)).length
    return hits >= Math.min(2, terms.length)
  })
}

/**
 * MAP-Elites style quality-diversity grid over (metabolic mechanism category x
 * intervention complexity) plus `researchPlan.focusAreas` coverage tracking.
 */
export function computeCoverageGrid(campaign: Campaign, designs: readonly StrainDesign[]): CoverageReport {
  const eligible = designs.filter((d) => d.status !== 'rejected')
  const map = new Map<string, StrainDesign[]>()

  for (const d of eligible) {
    const cats = d.metabolicTargets?.length
      ? [...new Set(d.metabolicTargets.map((t) => t.category))]
      : [inferCategory(d)]
    const complexity = complexityOf(d)
    for (const cat of cats) {
      const key = `${cat}:${complexity}`
      const arr = map.get(key) ?? []
      arr.push(d)
      map.set(key, arr)
    }
  }

  const cells: CoverageCell[] = []
  for (const category of METABOLIC_TARGET_CATEGORIES) {
    for (const complexity of COMPLEXITY_BUCKETS) {
      const group = (map.get(`${category}:${complexity}`) ?? []).sort(compareDesigns)
      const best = group[0]
      cells.push({
        category,
        complexity,
        count: group.length,
        bestDesignId: best?.id,
        bestElo: best?.elo
      })
    }
  }

  const emptyCategories = METABOLIC_TARGET_CATEGORIES.filter((cat) =>
    cells.filter((c) => c.category === cat).every((c) => c.count === 0)
  )
  const underexploredCells = cells.filter((c) => c.count === 0)
  const uncoveredFocusAreas = (campaign.researchPlan?.focusAreas ?? []).filter(
    (area) => !focusAreaCovered(area, eligible)
  )

  return {
    cells,
    emptyCategories,
    underexploredCells,
    uncoveredFocusAreas,
    totalActive: eligible.length
  }
}

/**
 * Concise exploration guidance injected into GenerationAgent when gaps exist
 * in the quality-diversity archive or parsed research plan focus areas.
 */
export function underexploredPromptHint(report: CoverageReport): string | undefined {
  const lines: string[] = []
  if (report.uncoveredFocusAreas.length) {
    lines.push(`Uncovered research-plan focus areas to target: ${report.uncoveredFocusAreas.slice(0, 4).join('; ')}.`)
  }
  if (report.emptyCategories.length) {
    lines.push(
      `Under-explored metabolic categories (0 designs so far): ${report.emptyCategories.map((c) => METABOLIC_TARGET_LABELS[c]).join(', ')}.`
    )
  } else {
    const singleGaps = report.underexploredCells
      .filter((c) => c.complexity === 'single' || c.complexity === 'moderate')
      .slice(0, 4)
    if (singleGaps.length) {
      lines.push(
        `Empty mechanism × complexity cells to populate: ${singleGaps
          .map((c) => `${METABOLIC_TARGET_LABELS[c.category]} (${c.complexity})`)
          .join(', ')}.`
      )
    }
  }
  return lines.length ? lines.join('\n') : undefined
}
