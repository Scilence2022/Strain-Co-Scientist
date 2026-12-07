import type { Campaign, Match, StrainDesign, TournamentConfig } from '@shared/domain'
import { decideMatch, weightedTotal } from './Elo'
import type { ProximityAgent } from '../agents/ProximityAgent'

export interface SkillRating {
  designId: string
  mu: number
  sigma: number
  /** Conservative rank estimate (`mu - 2 * sigma`). */
  conservative: number
  /** Upper confidence bound (`mu + 2 * sigma`) for exploration pairing. */
  ucb: number
  matchesPlayed: number
}

const INITIAL_MU = 25
const INITIAL_SIGMA = 25 / 3
const MIN_SIGMA = 1.2
const BETA = 25 / 6
const TAU = 0.25

/**
 * Pure OpenSkill / Weng-Lin Plackett-Luce rating replay over stored `Match[]`.
 * Uses the exact same `weightedTotal` + `decideMatch` tie policy as `Elo.ts`,
 * so re-weighting criteria replays uncertainty-aware skill ratings cleanly
 * without re-running any LLM matches.
 */
export function computeSkillRatings(
  designs: readonly StrainDesign[],
  matches: readonly Match[],
  config: TournamentConfig
): Map<string, SkillRating> {
  const state = new Map<string, { mu: number; sigma: number; matchesPlayed: number }>()
  for (const d of designs) {
    state.set(d.id, { mu: INITIAL_MU, sigma: INITIAL_SIGMA, matchesPlayed: 0 })
  }

  const ordered = [...matches].sort((a, b) => a.createdAt - b.createdAt)
  for (const m of ordered) {
    const a = state.get(m.designAId)
    const b = state.get(m.designBId)
    if (!a || !b) continue

    let scoreA: number
    if (m.scoresA && m.scoresB) {
      const tA = weightedTotal(m.scoresA, config.weights)
      const tB = weightedTotal(m.scoresB, config.weights)
      scoreA = decideMatch(tA, tB, a.mu, b.mu, config.tieHandling)
    } else {
      scoreA = m.winnerId === null ? 0.5 : m.winnerId === m.designAId ? 1 : 0
    }

    const sA = Math.sqrt(a.sigma ** 2 + TAU ** 2)
    const sB = Math.sqrt(b.sigma ** 2 + TAU ** 2)
    const c = Math.sqrt(sA ** 2 + sB ** 2 + 2 * BETA ** 2)
    const pA = 1 / (1 + Math.exp((b.mu - a.mu) / c))
    const pB = 1 - pA

    const gammaA = sA / c
    const gammaB = sB / c
    const deltaMuA = (sA ** 2 / c) * (scoreA - pA)
    const deltaMuB = (sB ** 2 / c) * ((1 - scoreA) - pB)

    const varShrinkA = Math.max(0.05, 1 - gammaA * (sA ** 2 / c ** 2) * pA * pB)
    const varShrinkB = Math.max(0.05, 1 - gammaB * (sB ** 2 / c ** 2) * pA * pB)

    a.mu += deltaMuA
    b.mu += deltaMuB
    a.sigma = Math.max(MIN_SIGMA, sA * Math.sqrt(varShrinkA))
    b.sigma = Math.max(MIN_SIGMA, sB * Math.sqrt(varShrinkB))
    a.matchesPlayed += 1
    b.matchesPlayed += 1
  }

  const out = new Map<string, SkillRating>()
  for (const [id, r] of state) {
    out.set(id, {
      designId: id,
      mu: Math.round(r.mu * 100) / 100,
      sigma: Math.round(r.sigma * 100) / 100,
      conservative: Math.round((r.mu - 2 * r.sigma) * 100) / 100,
      ucb: Math.round((r.mu + 2 * r.sigma) * 100) / 100,
      matchesPlayed: r.matchesPlayed
    })
  }
  return out
}

/**
 * Select strictly disjoint tournament pairs for one cycle:
 * 1) Top `topDebates` pairs ordered by conservative skill (`mu - 2*sigma`) + Elo;
 * 2) `singleTurnMatches` pairs prioritizing high-uncertainty (`sigma` / UCB)
 *    unpaired designs matched to their closest unplayed neighbor.
 */
export function selectInformationGainPairs(
  campaign: Campaign,
  active: StrainDesign[],
  matches: readonly Match[],
  cfg: TournamentConfig,
  proximity: Pick<ProximityAgent, 'closest'>
): [StrainDesign, StrainDesign, 'debate' | 'single-turn'][] {
  if (active.length < 2) return []
  const ratings = computeSkillRatings(active, matches, cfg)
  const pairs: [StrainDesign, StrainDesign, 'debate' | 'single-turn'][] = []
  const used = new Set<string>()
  const paired = new Set<string>()
  const priorPairs = new Set(matches.map((m) => [m.designAId, m.designBId].sort().join(':')))

  const byConservative = [...active].sort((a, b) => {
    const rDiff = (ratings.get(b.id)?.conservative ?? 0) - (ratings.get(a.id)?.conservative ?? 0)
    return Math.abs(rDiff) > 0.05 ? rDiff : b.elo - a.elo
  })

  // Prioritize high-uncertainty / recent designs for information-gain matches.
  const byInfoGain = [...active].sort((a, b) => {
    const ra = ratings.get(a.id)!
    const rb = ratings.get(b.id)!
    const infoA = ra.sigma * 2 + (ra.matchesPlayed === 0 ? 5 : 0) + ra.ucb * 0.1
    const infoB = rb.sigma * 2 + (rb.matchesPlayed === 0 ? 5 : 0) + rb.ucb * 0.1
    return Math.abs(infoB - infoA) > 0.05 ? infoB - infoA : b.createdAt - a.createdAt
  })

  let debates = 0
  for (let i = 0; i + 1 < byConservative.length && debates < cfg.topDebates; i += 2) {
    if (pairs.length >= Math.max(1, cfg.maxPairsPerCycle)) break
    const a = byConservative[i]
    const b = byConservative[i + 1]
    pairs.push([a, b, 'debate'])
    used.add(a.id)
    used.add(b.id)
    paired.add([a.id, b.id].sort().join(':'))
    debates++
  }

  for (const d of byInfoGain) {
    if (pairs.length >= Math.max(1, cfg.maxPairsPerCycle)) break
    if (pairs.length - debates >= Math.max(0, cfg.singleTurnMatches)) break
    if (used.has(d.id)) continue
    const alreadyFaced = new Set<string>([d.id, ...used])
    for (const other of active) {
      if (other.id !== d.id && priorPairs.has([d.id, other.id].sort().join(':'))) {
        alreadyFaced.add(other.id)
      }
    }
    const partner =
      proximity.closest(campaign, d, alreadyFaced) ??
      proximity.closest(campaign, d, new Set([d.id, ...used]))
    const pairKey = partner ? [d.id, partner.id].sort().join(':') : ''
    if (partner && !paired.has(pairKey)) {
      pairs.push([d, partner, 'single-turn'])
      paired.add(pairKey)
      used.add(d.id)
      used.add(partner.id)
    }
  }

  return pairs.slice(0, Math.max(1, cfg.maxPairsPerCycle))
}
