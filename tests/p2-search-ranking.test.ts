import { describe, expect, it, vi } from 'vitest'
import { computeCoverageGrid, underexploredPromptHint } from '../src/main/engine/CoverageGrid'
import { computeSkillRatings, selectInformationGainPairs } from '../src/main/engine/tournament/Rating'
import { ProximityAgent } from '../src/main/engine/agents/ProximityAgent'
import { RankingAgent } from '../src/main/engine/agents/RankingAgent'
import type { EngineContext } from '../src/main/engine/context'
import { computeParetoFrontier, recommendLabBatch } from '../src/shared/pareto'
import { DEFAULT_TOURNAMENT_CONFIG, type Match, type Review } from '../src/shared/domain'
import { campaign, design } from './fixtures'

describe('P2.2 coverage-guided search, OpenSkill rating, Pareto batch, and multi-agent debate', () => {
  it('identifies empty mechanism cells and uncovered researchPlan focusAreas via MAP-Elites CoverageGrid', () => {
    const c = campaign()
    c.researchPlan = {
      restatedGoal: 'Increase mevalonate',
      focusAreas: ['acetyl-CoA precursor supply', 'NADPH cofactor regeneration'],
      derivedConstraints: [],
      evaluationRubric: '',
      parsedAt: 1
    }
    const d1 = {
      ...design('d1'),
      title: 'Increase acetyl-CoA precursor supply',
      interventions: [{ type: 'overexpression' as const, targets: ['aceE'], details: 'Boost PDH' }],
      metabolicTargets: [{
        id: 't1',
        name: 'PDH acetyl-CoA',
        category: 'precursor-supply' as const,
        hypothesis: 'More acetyl-CoA',
        readout: 'LC-MS',
        limitation: 'Pyruvate drain'
      }]
    }
    const report = computeCoverageGrid(c, [d1])
    expect(report.uncoveredFocusAreas).toEqual(['NADPH cofactor regeneration'])
    expect(report.emptyCategories).toContain('cofactor-regeneration')

    const hint = underexploredPromptHint(report)
    expect(hint).toContain('NADPH cofactor regeneration')
    expect(hint).toContain('Cofactor regeneration')
  })

  it('computes OpenSkill ratings deterministically and selects uncertainty-prioritized disjoint pairs', () => {
    const c = campaign()
    const a = { ...design('a'), elo: 1320, createdAt: 10 }
    const b = { ...design('b'), elo: 1280, createdAt: 20 }
    const dNew = { ...design('new'), elo: 1200, createdAt: 500 }
    const d4 = { ...design('d4'), elo: 1180, createdAt: 30 }

    const matches: Match[] = [{
      id: 'm1',
      campaignId: c.id,
      cycle: 1,
      createdAt: 100,
      designAId: 'a',
      designBId: 'b',
      winnerId: 'a',
      mode: 'debate',
      transcript: '',
      rationale: '',
      eloDelta: 16,
      scoresA: { effectiveness: 9, plausibility: 8 },
      scoresB: { effectiveness: 6, plausibility: 7 }
    }]

    const ratings = computeSkillRatings([a, b, dNew, d4], matches, DEFAULT_TOURNAMENT_CONFIG)
    expect(ratings.get('a')!.mu).toBeGreaterThan(ratings.get('b')!.mu)
    expect(ratings.get('d4')!.sigma).toBeGreaterThan(ratings.get('a')!.sigma)
    expect(ratings.get('new')!.matchesPlayed).toBe(0)

    const prox = {
      closest: (_camp: typeof c, target: typeof a, exclude: Set<string>) =>
        [a, b, dNew, d4].find((cand) => cand.id !== target.id && !exclude.has(cand.id)) ?? null
    }
    const cfg = { ...DEFAULT_TOURNAMENT_CONFIG, topDebates: 1, singleTurnMatches: 2 }
    const pairs = selectInformationGainPairs(c, [a, b, dNew, d4], matches, cfg, prox)
    expect(pairs).toHaveLength(2)
    const seen = new Set<string>()
    for (const [p1, p2] of pairs) {
      expect(seen.has(p1.id)).toBe(false)
      expect(seen.has(p2.id)).toBe(false)
      seen.add(p1.id)
      seen.add(p2.id)
    }
    // High-uncertainty unplayed dNew must be scheduled in single-turn.
    expect(seen.has('new')).toBe(true)
  })

  it('computes Pareto frontier and recommends an orthogonal feasible wet-lab batch', () => {
    const d1 = {
      ...design('d1'),
      elo: 1320,
      interventions: [{ type: 'overexpression' as const, targets: ['mvaE'], details: '' }],
      metabolicTargets: [{ id: 't1', name: 'MVA', category: 'rate-limiting-step' as const, hypothesis: '', readout: '', limitation: '' }],
      simulation: { backend: 'core-ts' as const, modelId: 'ecoli', computedAt: 1, verdict: 'feasible' as const, essentialityAlerts: [], notes: [] }
    }
    const d2 = {
      ...design('d2'),
      elo: 1290,
      interventions: [{ type: 'cofactor-balancing' as const, targets: ['pntAB'], details: '' }],
      metabolicTargets: [{ id: 't2', name: 'NADPH', category: 'cofactor-regeneration' as const, hypothesis: '', readout: '', limitation: '' }],
      simulation: { backend: 'core-ts' as const, modelId: 'ecoli', computedAt: 1, verdict: 'feasible' as const, essentialityAlerts: [], notes: [] }
    }
    const dDominated = {
      ...design('dDom'),
      elo: 1150,
      interventions: [{ type: 'knockout' as const, targets: ['pgk'], details: '' }],
      simulation: { backend: 'core-ts' as const, modelId: 'ecoli', computedAt: 1, verdict: 'infeasible' as const, essentialityAlerts: ['Essential'], notes: [] }
    }

    const reviews: Review[] = [
      { id: 'r1', campaignId: 'c1', designId: 'd1', type: 'full', createdAt: 1, scores: { effectiveness: 9, plausibility: 8, hostCompatibility: 8, testability: 9 }, verdict: 'pass', narrative: '', evidence: [], author: 'Reflection' },
      { id: 'r2', campaignId: 'c1', designId: 'd2', type: 'full', createdAt: 1, scores: { effectiveness: 8, plausibility: 9, hostCompatibility: 9, testability: 8 }, verdict: 'pass', narrative: '', evidence: [], author: 'Reflection' },
      { id: 'r3', campaignId: 'c1', designId: 'dDom', type: 'full', createdAt: 1, scores: { effectiveness: 5, plausibility: 5, hostCompatibility: 4, testability: 5 }, verdict: 'revise', narrative: '', evidence: [], author: 'Reflection' }
    ]

    const frontier = computeParetoFrontier([d1, d2, dDominated], reviews, [])
    expect(frontier.find((f) => f.designId === 'd1')?.isParetoOptimal).toBe(true)
    expect(frontier.find((f) => f.designId === 'd2')?.isParetoOptimal).toBe(true)
    expect(frontier.find((f) => f.designId === 'dDom')?.isParetoOptimal).toBe(false)

    const batch = recommendLabBatch([d1, d2, dDominated], reviews, [], 2)
    expect(batch.designIds).toEqual(['d1', 'd2'])
    expect(batch.coverageSummary).toContain('2 mechanism category(ies)')
  })

  it('matches biological synonyms in ProximityAgent similarity', () => {
    const c = campaign()
    const d1 = {
      ...design('d1'),
      title: 'Delete ldhA',
      summary: 'Eliminate lactate branch',
      interventions: [{ type: 'knockout' as const, targets: ['ldhA'], details: '' }]
    }
    const d2 = {
      ...design('d2'),
      title: 'Repress lactate dehydrogenase',
      summary: 'Block lactate formation',
      interventions: [{ type: 'knockout' as const, targets: ['lactate dehydrogenase'], details: '' }]
    }
    const d3 = {
      ...design('d3'),
      title: 'Overexpress efflux transporter',
      summary: 'Export terpenoid product',
      interventions: [{ type: 'transporter-engineering' as const, targets: ['acrB'], details: '' }]
    }
    const prox = new ProximityAgent({ store: { getDesigns: () => [d1, d2, d3] } } as unknown as EngineContext)
    expect(prox.similarity(d1, d2)).toBeGreaterThan(prox.similarity(d1, d3))
  })

  it('runs a separated 3-stage multi-agent debate when debateStyle is multi-agent', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({ text: 'Advocate A brief: stronger acetyl-CoA flux.', model: 'm', usage: { inputTokens: 10, outputTokens: 10 } })
      .mockResolvedValueOnce({ text: 'Advocate B rebuttal: lower metabolic burden and balanced NADPH.', model: 'm', usage: { inputTokens: 10, outputTokens: 10 } })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          scoresA: { effectiveness: 7, plausibility: 8 },
          scoresB: { effectiveness: 9, plausibility: 9 },
          rationale: 'Design B resolves the NADPH deficit raised in rebuttal.'
        }),
        model: 'm',
        usage: { inputTokens: 10, outputTokens: 10 }
      })

    const ctx = {
      llm: { complete },
      store: { getResultsForDesign: () => [] },
      upsertDesign: vi.fn(),
      addMatch: vi.fn(),
      log: vi.fn(),
      newId: () => 'm-multi'
    } as unknown as EngineContext

    const c = campaign()
    c.tournamentConfig.randomizeOrder = false
    c.tournamentConfig.debateStyle = 'multi-agent'
    const a = design('a')
    const b = design('b')

    const match = await new RankingAgent(ctx).match(c, a, b, 'debate', 1)
    expect(complete).toHaveBeenCalledTimes(3)
    expect(match.winnerId).toBe('b')
    expect(match.transcript).toContain('[Advocate for a]')
    expect(match.transcript).toContain('[Advocate for b — Rebuttal]')
  })
})
