import { canonicalBioTerm } from './bioSynonyms'
import { compareDesigns, type Match, type Review, type StrainDesign } from './domain'

export interface ObjectiveScores {
  effectiveness: number
  plausibility: number
  hostCompatibility: number
  testability: number
}

export interface ParetoDesign {
  designId: string
  scores: ObjectiveScores
  isParetoOptimal: boolean
  dominatedBy: string[]
}

export interface LabBatchRecommendation {
  designIds: string[]
  rationaleById: Record<string, string>
  coverageSummary: string
}

const AXES = ['effectiveness', 'plausibility', 'hostCompatibility', 'testability'] as const

function clampAxis(v: number): number {
  return Math.max(0, Math.min(10, Math.round(v * 10) / 10))
}

function simulationPlausibilityBonus(design: StrainDesign): number {
  const verdict = design.simulation?.verdict
  if (verdict === 'feasible') return 0.5
  if (verdict === 'caution') return -1.0
  if (verdict === 'infeasible') return -3.0
  return 0
}

/**
 * Derive normalized multi-objective scores for a design from its Reviews and
 * Match sub-scores, anchored by deterministic metabolic simulation when present.
 */
export function objectiveScoresForDesign(
  design: StrainDesign,
  reviews: readonly Review[],
  matches: readonly Match[]
): ObjectiveScores {
  const sums: Record<(typeof AXES)[number], number> = {
    effectiveness: 0,
    plausibility: 0,
    hostCompatibility: 0,
    testability: 0
  }
  const counts: Record<(typeof AXES)[number], number> = {
    effectiveness: 0,
    plausibility: 0,
    hostCompatibility: 0,
    testability: 0
  }

  for (const r of reviews) {
    if (r.designId !== design.id) continue
    for (const axis of AXES) {
      const val = r.scores?.[axis]
      if (typeof val === 'number' && Number.isFinite(val)) {
        sums[axis] += val
        counts[axis] += 1
      }
    }
  }
  for (const m of matches) {
    const s = m.designAId === design.id ? m.scoresA : m.designBId === design.id ? m.scoresB : undefined
    if (!s) continue
    for (const axis of AXES) {
      const val = s[axis]
      if (typeof val === 'number' && Number.isFinite(val)) {
        sums[axis] += val
        counts[axis] += 1
      }
    }
  }

  const avg = (axis: (typeof AXES)[number]) => (counts[axis] > 0 ? sums[axis] / counts[axis] : 5)
  return {
    effectiveness: clampAxis(avg('effectiveness')),
    plausibility: clampAxis(avg('plausibility') + simulationPlausibilityBonus(design)),
    hostCompatibility: clampAxis(avg('hostCompatibility')),
    testability: clampAxis(avg('testability'))
  }
}

function dominates(a: ObjectiveScores, b: ObjectiveScores): boolean {
  let strictlyBetter = false
  for (const axis of AXES) {
    if (a[axis] < b[axis]) return false
    if (a[axis] > b[axis]) strictlyBetter = true
  }
  return strictlyBetter
}

/**
 * Compute the non-dominated Pareto frontier across active/flagged designs on
 * (effectiveness, plausibility, hostCompatibility, testability).
 */
export function computeParetoFrontier(
  designs: readonly StrainDesign[],
  reviews: readonly Review[],
  matches: readonly Match[]
): ParetoDesign[] {
  const eligible = designs.filter((d) => d.status === 'active' || d.status === 'flagged')
  const scored = eligible.map((d) => ({
    design: d,
    scores: objectiveScoresForDesign(d, reviews, matches)
  }))

  return scored.map(({ design, scores }) => {
    const dominatedBy = scored
      .filter((other) => other.design.id !== design.id && dominates(other.scores, scores))
      .map((other) => other.design.id)
    return {
      designId: design.id,
      scores,
      isParetoOptimal: dominatedBy.length === 0,
      dominatedBy
    }
  })
}

function targetSet(design: StrainDesign): Set<string> {
  const set = new Set<string>()
  for (const iv of design.interventions) {
    for (const raw of iv.targets) {
      const canon = canonicalBioTerm(raw)
      if (canon) set.add(canon)
    }
  }
  return set
}

function categorySet(design: StrainDesign): Set<string> {
  return new Set((design.metabolicTargets ?? []).map((t) => t.category))
}

/**
 * Recommend an orthogonal wet-lab batch of up to `batchSize` designs from the
 * Pareto frontier: prioritizes Pareto-optimal & simulation-feasible designs,
 * rewards distinct metabolic mechanism categories & orthogonal gene targets,
 * and gives mild build synergy when sharing at most one modular target.
 */
export function recommendLabBatch(
  designs: readonly StrainDesign[],
  reviews: readonly Review[],
  matches: readonly Match[],
  batchSize = 4
): LabBatchRecommendation {
  const eligible = designs.filter((d) => d.status === 'active' || d.status === 'flagged')
  if (!eligible.length || batchSize <= 0) {
    return { designIds: [], rationaleById: {}, coverageSummary: 'No active designs available' }
  }
  const pareto = computeParetoFrontier(eligible, reviews, matches)
  const paretoById = new Map(pareto.map((p) => [p.designId, p]))
  const sorted = [...eligible].sort(compareDesigns)
  const maxElo = Math.max(1200, ...sorted.map((d) => d.elo))
  const minElo = Math.min(1200, ...sorted.map((d) => d.elo))
  const eloSpan = Math.max(100, maxElo - minElo)

  const selected: StrainDesign[] = []
  const coveredCategories = new Set<string>()
  const coveredTargets = new Set<string>()
  const rationaleById: Record<string, string> = {}

  const pool = [...sorted]
  while (selected.length < batchSize && pool.length > 0) {
    let bestIdx = 0
    let bestScore = -Infinity
    let bestReason = ''

    for (let i = 0; i < pool.length; i++) {
      const cand = pool[i]
      const pInfo = paretoById.get(cand.id)!
      const cats = categorySet(cand)
      const tgts = targetSet(cand)

      let base = (cand.elo - minElo) / eloSpan
      if (pInfo.isParetoOptimal) base += 1.2
      if (cand.evidence === 'measured-confirmed' || cand.evidence === 'measured-partial') base += 0.8
      if (cand.simulation?.verdict === 'feasible') base += 0.6
      if (cand.simulation?.verdict === 'infeasible') base -= 2.5

      const newCats = [...cats].filter((c) => !coveredCategories.has(c)).length
      const newTgts = [...tgts].filter((t) => !coveredTargets.has(t)).length
      const overlapTgts = [...tgts].filter((t) => coveredTargets.has(t)).length
      // Reward novel mechanism categories and orthogonal targets; allow 1 shared
      // anchor edit for modular cloning synergy, penalize near-duplicate target sets.
      const synergy = overlapTgts === 1 && newTgts >= 1 ? 0.2 : overlapTgts >= 2 ? -0.4 * overlapTgts : 0
      const total = base + newCats * 0.75 + newTgts * 0.25 + synergy

      if (total > bestScore) {
        bestScore = total
        bestIdx = i
        const reasons: string[] = []
        if (pInfo.isParetoOptimal) reasons.push('Pareto frontier')
        if (cand.simulation?.verdict === 'feasible') reasons.push('FBA/thermodynamics feasible')
        if (newCats > 0) reasons.push(`adds ${newCats} mechanism category`)
        if (newTgts > 0) reasons.push(`${newTgts} orthogonal target(s)`)
        if (overlapTgts === 1 && newTgts >= 1) reasons.push('shares 1 anchor target')
        bestReason = reasons.join(' · ') || 'Top-ranked candidate'
      }
    }

    const chosen = pool.splice(bestIdx, 1)[0]
    selected.push(chosen)
    rationaleById[chosen.id] = bestReason
    for (const c of categorySet(chosen)) coveredCategories.add(c)
    for (const t of targetSet(chosen)) coveredTargets.add(t)
  }

  return {
    designIds: selected.map((d) => d.id),
    rationaleById,
    coverageSummary: `${selected.length} designs covering ${coveredCategories.size} mechanism category(ies) and ${coveredTargets.size} target(s)`
  }
}
