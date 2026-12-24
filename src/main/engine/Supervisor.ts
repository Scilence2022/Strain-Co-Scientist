import type {
  Campaign,
  DesignStatus,
  EvolutionStrategy,
  StrainDesign,
  SystemStatistics,
  AgentRole,
  ReviewType,
  TournamentConfig
} from '@shared/domain'
import { compareDesigns, DEFAULT_TOURNAMENT_CONFIG, budgetTokenTotal } from '@shared/domain'
import { engineeringScopeId, inEngineeringScope } from '@shared/engineering'
import type { EngineContext } from './context'
import { TaskQueue, type AgentTask } from './TaskQueue'
import { GenerationAgent } from './agents/GenerationAgent'
import { ReflectionAgent } from './agents/ReflectionAgent'
import { RankingAgent } from './agents/RankingAgent'
import { ProximityAgent } from './agents/ProximityAgent'
import { EvolutionAgent } from './agents/EvolutionAgent'
import { MetaReviewAgent, isEmptyOverview } from './agents/MetaReviewAgent'
import { parseGoalPrompt, resultsToText, SYSTEM_PREAMBLE, type GenerationStrategy } from './prompts'
import { calibrationNote, computeCalibration, resultFingerprint } from './learn/Calibration'
import { lineageSummaryForPrompts } from '@shared/strainLineage'
import { parseJsonLoose } from '../llm'
import { uniqueTargets } from './agents/util'
import { computeCoverageGrid, underexploredPromptHint } from './CoverageGrid'
import { selectInformationGainPairs } from './tournament/Rating'
import { activeResearchRound } from '@shared/researchRounds'
import { RequestBudgetExceeded } from './RequestBudget'

const GEN_STRATEGIES: GenerationStrategy[] = ['literature', 'debate', 'assumptions', 'expansion']
const DEEP_REVIEW_TYPES: ReviewType[] = ['deep-verification', 'simulation', 'observation', 'tournament']
const EVO_STRATEGIES: EvolutionStrategy[] = [
  'grounding-enhancement',
  'feasibility',
  'combination',
  'inspiration',
  'simplification',
  'out-of-box'
]

/**
 * Supervisor agent. Parses the goal into a research-plan config, then runs the
 * asynchronous orchestration loop: each cycle it weights and schedules the
 * specialized agents (generation, reflection, ranking, proximity, evolution,
 * meta-review) as worker tasks, computes statistics, and decides terminal
 * state. State is checkpointed to context memory so runs survive restarts.
 */
export class Supervisor {
  private generation: GenerationAgent
  private reflection: ReflectionAgent
  private ranking: RankingAgent
  private proximity: ProximityAgent
  private evolution: EvolutionAgent
  private metaReview: MetaReviewAgent
  private queue: TaskQueue
  private scopeEloHistory: number[] = []
  private scopeCycleOffset = 0
  private abortController = new AbortController()
  private finalMetaReviewRetryDelayMs: number

  constructor(
    private ctx: EngineContext,
    private campaignId: string,
    opts?: { finalMetaReviewRetryDelayMs?: number }
  ) {
    this.finalMetaReviewRetryDelayMs = opts?.finalMetaReviewRetryDelayMs ?? 1_500
    ctx = this.ctx = ctx.forRun(this.abortController.signal, campaignId)
    this.generation = new GenerationAgent(ctx)
    this.reflection = new ReflectionAgent(ctx)
    this.ranking = new RankingAgent(ctx)
    this.proximity = new ProximityAgent(ctx)
    this.evolution = new EvolutionAgent(ctx)
    this.metaReview = new MetaReviewAgent(ctx)
    this.queue = new TaskQueue(ctx, campaignId)
  }

  private get campaign(): Campaign | undefined {
    return this.ctx.store.getCampaign(this.campaignId)
  }

  cancel(): void {
    this.queue.cancel()
    this.abortController.abort()
  }

  // -- Goal parsing ---------------------------------------------------------

  async parseGoal(campaign: Campaign): Promise<void> {
    const goalAtStart = campaign.goal
    this.ctx.log(campaign.id, 'supervisor', 'info', 'Parsing research goal into a plan configuration')
    try {
      const res = await this.ctx.llm.complete({
        agent: 'supervisor',
        system: SYSTEM_PREAMBLE,
        prompt: parseGoalPrompt(campaign),
        effort: 'medium',
        maxTokens: 2000
      })
      const parsed = parseJsonLoose<any>(res.text) ?? {}
      if (campaign.goal !== goalAtStart) return
      campaign.researchPlan = {
        restatedGoal: String(parsed.restatedGoal ?? campaign.goal),
        focusAreas: Array.isArray(parsed.focusAreas) ? parsed.focusAreas.map(String) : [],
        derivedConstraints: Array.isArray(parsed.derivedConstraints)
          ? parsed.derivedConstraints.map(String)
          : [],
        evaluationRubric: String(parsed.evaluationRubric ?? ''),
        recommendedChassis: String(parsed.recommendedChassis ?? ''),
        parsedAt: Date.now()
      }
    } catch (err) {
      this.ctx.signal?.throwIfAborted()
      if (campaign.goal !== goalAtStart) return
      this.ctx.log(
        campaign.id,
        'supervisor',
        'warning',
        `Goal parsing failed, using defaults: ${err instanceof Error ? err.message : String(err)}`
      )
      campaign.researchPlan = {
        restatedGoal: campaign.goal,
        focusAreas: [],
        derivedConstraints: [],
        evaluationRubric: '',
        parsedAt: Date.now()
      }
    }
    campaign.updatedAt = Date.now()
    this.ctx.store.upsertCampaign(campaign)
    this.ctx.emit({ kind: 'campaign-upsert', campaignId: campaign.id, campaign })
  }

  // -- Main loop ------------------------------------------------------------

  async run(): Promise<'completed' | 'paused' | 'stopped'> {
    const campaign = this.campaign
    if (!campaign) return 'stopped'

    const history = this.ctx.store.getSnapshot(campaign.id)?.statistics ?? []
    const scopeHistory = history.filter((stats) => stats.engineeringScopeId === engineeringScopeId(campaign))
    const lastCycle = history.at(-1)?.cycle ?? 0
    this.scopeCycleOffset = scopeHistory.length - lastCycle
    this.scopeEloHistory = scopeHistory.map((stats) => stats.bestElo)

    if (!campaign.researchPlan) await this.parseGoal(campaign)

    let cycle = lastCycle
    while (true) {
      const current = this.campaign
      if (!current || current.status === 'stopped') return 'stopped'
      if (current.status === 'paused') return 'paused'
      this.ctx.signal?.throwIfAborted()

      if (this.tokenBudgetReached(current)) {
        this.ctx.log(current.id, 'supervisor', 'info', 'Token budget reached; finalising campaign')
        await this.finalize(current, cycle)
        return 'completed'
      }

      if (!current.researchPlan) await this.parseGoal(current)

      cycle += 1
      const tasks = await this.planCycle(current, cycle)
      if (tasks.length === 0) {
        // Nothing left to do → finalize.
        await this.finalize(current, cycle)
        return 'completed'
      }

      await this.queue.runBatch(tasks)

      // Re-check control after the batch (pause/stop may have arrived).
      const after = this.campaign
      if (!after || after.status === 'stopped') return 'stopped'
      if (after.status === 'paused') {
        this.recordStatistics(after, cycle)
        return 'paused'
      }

      const cycleTasks = this.ctx.store.getSnapshot(after.id)?.tasks.filter((t) => t.cycle === cycle) ?? []
      if (!this.ctx.budgetBlocked && cycleTasks.length && cycleTasks.every((t) => t.state === 'failed')) {
        throw new Error('All tasks in the cycle failed. Check provider settings and the Activity log before resuming.')
      }

      this.recordStatistics(after, cycle)

      if (this.isTerminal(after, cycle)) {
        await this.finalize(after, cycle)
        return 'completed'
      }
    }
  }

  private scopedDesigns(campaign: Campaign): StrainDesign[] {
    return this.ctx.store.getDesigns(campaign.id).filter((d) => inEngineeringScope(campaign, d))
  }

  // -- Per-cycle planning ---------------------------------------------------

  private async planCycle(campaign: Campaign, cycle: number): Promise<AgentTask[]> {
    const tasks: AgentTask[] = []
    const designs = this.scopedDesigns(campaign)
    const feedback = this.metaFeedback(campaign)
    const scopeCycle = cycle + this.scopeCycleOffset
    const priors = this.empiricalPriors(campaign)

    const drafts = designs.filter((d) => d.status === 'draft')
    const active = designs.filter((d) => d.status === 'active' || d.status === 'flagged')
    const nonRejected = designs.filter((d) => d.status !== 'rejected')

    // 0) First cycle (or empty): seed the initial generation.
    if (designs.length === 0) {
      const n = campaign.computeBudget.initialGeneration
      const seedHint = underexploredPromptHint(computeCoverageGrid(campaign, designs))
      tasks.push({
        agent: 'generation',
        label: `Seed generation (${n} designs)`,
        cycle,
        run: async () => {
          const created = await this.generation.generate(campaign, 'literature', n, cycle, feedback?.generation, priors, seedHint)
          return created.map((d) => d.id)
        }
      })
      return tasks
    }

    // 1) Initial reviews for all drafts → promote or reject.
    for (const d of drafts) {
      tasks.push(this.reviewTask(campaign, d, 'initial', cycle, feedback?.reflection))
    }

    // 2) Prioritize evidence review when observations have changed.
    const needCalibration = this.designsNeedingCalibration(campaign).sort(compareDesigns).slice(0, 3)
    const calibrationIds = new Set(needCalibration.map((d) => d.id))
    const standardReview = active.filter((d) => !calibrationIds.has(d.id))
    const needsFull = standardReview.filter((d) => d.reviewCount < 2).slice(0, 3)
    for (const d of needsFull) {
      tasks.push(this.reviewTask(campaign, d, 'full', cycle, feedback?.reflection))
    }
    if (scopeCycle % 3 === 0) {
      const top = [...standardReview].sort(compareDesigns).slice(0, 2)
      const base = Math.max(0, Math.floor(scopeCycle / 3) - 1)
      top.forEach((d, idx) => {
        const type = DEEP_REVIEW_TYPES[(base * 2 + idx) % DEEP_REVIEW_TYPES.length]
        tasks.push(this.reviewTask(campaign, d, type, cycle, feedback?.reflection))
      })
    }

    // 2b) Calibration reviews + empirical refinement for designs with new wet-lab
    // data — this is the "Learn" step that closes the DBTL loop.
    for (const d of needCalibration) {
      tasks.push(this.reviewTask(campaign, d, 'calibration', cycle, feedback?.reflection))
      if (!this.ctx.store.getResultsForDesign(campaign.id, d.id).some((r) => r.status === 'recorded')) continue
      tasks.push({
        agent: 'evolution',
        label: `Empirical refinement of ${truncate(d.title)}`,
        cycle,
        run: async () => {
          const child = await this.evolution.evolve(
            campaign, [d], 'empirical-refinement', cycle, feedback?.evolution, priors
          )
          return child ? [child.id] : []
        }
      })
    }

    // 3) Tournament matches among active designs.
    const tournamentCfg = campaign.tournamentConfig ?? DEFAULT_TOURNAMENT_CONFIG
    for (const [a, b, mode] of this.selectMatchPairs(campaign, active, tournamentCfg)) {
      tasks.push({
        agent: 'ranking',
        label: `${mode} match: ${truncate(a.title)} vs ${truncate(b.title)}`,
        cycle,
        run: async () => {
          await this.ranking.match(campaign, a, b, mode, cycle, feedback?.ranking)
        }
      })
    }

    // 4) Proximity recluster every 2 cycles.
    if (active.length >= 2 && scopeCycle % 2 === 0) {
      tasks.push({
        agent: 'proximity',
        label: 'Recompute proximity graph',
        cycle,
        run: async () => {
          this.proximity.recluster(campaign)
        }
      })
    }

    // 5) Evolution of top designs (adaptive: bias toward evolution if it wins).
    if (active.length >= 2 && scopeCycle % 2 === 0) {
      const evoCount = this.evolutionWinRate(active) >= this.generationWinRate(active) ? 2 : 1
      const top = [...active].sort(compareDesigns)
      for (let i = 0; i < evoCount; i++) {
        const strat = EVO_STRATEGIES[(scopeCycle + i) % EVO_STRATEGIES.length]
        const parents =
          strat === 'combination' && top.length >= 2 ? [top[0], top[1]] : [top[i % top.length]]
        tasks.push({
          agent: 'evolution',
          label: `Evolve top design (${strat})`,
          cycle,
          run: async () => {
            const child = await this.evolution.evolve(
              campaign,
              parents,
              strat,
              cycle,
              feedback?.evolution,
              priors
            )
            return child ? [child.id] : []
          }
        })
      }
    }

    // 6) Coverage-guided generation expansion if under the design budget or coverage gaps remain (from cycle 3+).
    const coverage = computeCoverageGrid(campaign, nonRejected)
    const underexploredHint = underexploredPromptHint(coverage)
    if (nonRejected.length < campaign.computeBudget.targetDesigns && (scopeCycle % 3 === 0 || (scopeCycle >= 3 && coverage.emptyCategories.length > 0 && scopeCycle % 2 === 1))) {
      const strat = GEN_STRATEGIES[scopeCycle % GEN_STRATEGIES.length]
      tasks.push({
        agent: 'generation',
        label: `Expand design space (${strat})`,
        cycle,
        run: async () => {
          const created = await this.generation.generate(
            campaign,
            strat,
            3,
            cycle,
            feedback?.generation,
            priors,
            underexploredHint
          )
          return created.map((d) => d.id)
        }
      })
    }

    // 6b) Continuation round: the scientist explicitly asked to push the study
    //     further, so new designs must be explored even when the design budget
    //     is already met, and the top designs keep evolving every cycle.
    const round = activeResearchRound(campaign)
    const roundCycle = round ? scopeCycle - round.fromScopeCycle : 0
    if (round && roundCycle >= 1 && roundCycle <= round.requestedCycles) {
      const hasGeneration = tasks.some((t) => t.agent === 'generation')
      if (!hasGeneration && roundCycle % 2 === 1) {
        const strat = GEN_STRATEGIES[(scopeCycle + 1) % GEN_STRATEGIES.length]
        tasks.push({
          agent: 'generation',
          label: `Round-directed generation (${strat})`,
          cycle,
          run: async () => {
            const created = await this.generation.generate(
              campaign,
              strat,
              3,
              cycle,
              feedback?.generation,
              priors,
              underexploredHint
            )
            return created.map((d) => d.id)
          }
        })
      }
      const hasEvolution = tasks.some((t) => t.agent === 'evolution')
      if (!hasEvolution && active.length >= 1) {
        const top = [...active].sort(compareDesigns)
        const strat = EVO_STRATEGIES[(scopeCycle + 3) % EVO_STRATEGIES.length]
        const parents = strat === 'combination' && top.length >= 2 ? [top[0], top[1]] : [top[0]]
        tasks.push({
          agent: 'evolution',
          label: `Round-directed evolution (${strat})`,
          cycle,
          run: async () => {
            const child = await this.evolution.evolve(campaign, parents, strat, cycle, feedback?.evolution, priors)
            return child ? [child.id] : []
          }
        })
      }
    }

    // 7) Construct augmentation for top designs lacking suggestions (only when CodeXomics is connected).
    if (this.ctx.codexomics.available) {
      const needConstructs = active
        .filter((d) => d.constructSuggestions.length === 0)
        .sort((a, b) => b.elo - a.elo)
        .slice(0, 1)
      for (const d of needConstructs) {
        tasks.push({
          agent: 'reflection',
          label: `Construct suggestions for ${truncate(d.title)}`,
          cycle,
          run: async () => {
            await this.augmentConstructs(campaign, d)
          }
        })
      }
    }

    // 8) Meta-review every 4 cycles (skip on the terminal max-cycle boundary
    //    because finalize() synthesises the authoritative end-of-run overview
    //    after the final cycle's tasks complete).
    if (scopeCycle % 4 === 0 && scopeCycle < campaign.computeBudget.maxCycles && active.length >= 2) {
      tasks.push({
        agent: 'meta-review',
        label: 'Synthesise meta-review feedback',
        cycle,
        run: async () => {
          await this.metaReview.synthesize(campaign, cycle)
        }
      })
    }

    return tasks
  }

  private reviewTask(
    campaign: Campaign,
    design: StrainDesign,
    type: ReviewType,
    cycle: number,
    feedback?: string
  ): AgentTask {
    return {
      agent: 'reflection',
      label: `${type} review: ${truncate(design.title)}`,
      cycle,
      run: async () => {
        const review = await this.reflection.review(campaign, design, type, feedback)
        if (type === 'initial' && design.status === 'draft') {
          const next: DesignStatus = review.verdict === 'reject' ? 'rejected' : 'active'
          design.status = next
          if (next === 'active' && design.eloHistory.length === 0) {
            design.eloHistory.push({ cycle, at: Date.now(), elo: design.elo })
          }
          this.ctx.upsertDesign(design)
        }
      }
    }
  }

  /**
   * Pick disjoint tournament pairs for a cycle via uncertainty-aware OpenSkill
   * + proximity information-gain matching. Every design participates in at most
   * one match per batch so concurrent workers never race on Elo updates.
   */
  private selectMatchPairs(
    campaign: Campaign,
    active: StrainDesign[],
    cfg: TournamentConfig
  ): [StrainDesign, StrainDesign, 'debate' | 'single-turn'][] {
    return selectInformationGainPairs(
      campaign,
      active,
      this.ctx.store.getMatches(campaign.id),
      cfg,
      this.proximity
    )
  }

  private async augmentConstructs(_campaign: Campaign, design: StrainDesign): Promise<void> {
    if (!this.ctx.codexomics.available) return
    const targets = uniqueTargets(design, 6)
    const queries = targets.length ? targets : [design.title]
    const results = await Promise.all(queries.map((target) => this.ctx.codexomics.designPrimers(target)))
    this.ctx.signal?.throwIfAborted()
    const suggestions = results.flatMap((primers) =>
      (primers ?? []).map((p) => ({
        label: p.label,
        detail: p.detail,
        sequence: p.sequence,
        source: 'codexomics' as const
      }))
    )
    if (suggestions.length) {
      design.constructSuggestions = suggestions
      this.ctx.upsertDesign(design)
    }
  }

  // -- Statistics & termination --------------------------------------------

  private metaFeedback(campaign: Campaign): Partial<Record<AgentRole, string>> | undefined {
    const history = this.ctx.store.getSnapshot(campaign.id)?.metaReviews ?? []
    return history.filter((meta) => meta.engineeringScopeId === engineeringScopeId(campaign)).at(-1)?.agentFeedback
  }

  private designsNeedingCalibration(campaign: Campaign): StrainDesign[] {
    const snapshot = this.ctx.store.getSnapshot(campaign.id)
    const reviews = new Map(
      (snapshot?.reviews ?? []).filter((review) => review.type === 'calibration').map((review) => [review.designId, review])
    )
    return this.scopedDesigns(campaign).filter((design) => {
      if (design.status === 'rejected') return false
      const results = this.ctx.store.getResultsForDesign(campaign.id, design.id)
      const review = reviews.get(design.id)
      if (review?.resultFingerprint !== undefined) return review.resultFingerprint !== resultFingerprint(results)
      return results.some((r) => r.status === 'recorded' && (r.updatedAt ?? r.createdAt) > (review?.createdAt ?? 0))
    })
  }

  private empiricalPriors(campaign: Campaign): string | undefined {
    const designs = this.scopedDesigns(campaign)
    const ids = new Set(designs.map((d) => d.id))
    const results = this.ctx.store.getResults(campaign.id).filter((r) => r.status === 'recorded' && ids.has(r.designId))
    const strains = typeof this.ctx.store.getStrains === 'function' ? this.ctx.store.getStrains(campaign.id) : []
    const lineage = lineageSummaryForPrompts(strains, results)
    if (!results.length && !lineage) return undefined
    const note = results.length
      ? calibrationNote(computeCalibration(campaign.id, 0, Date.now(), designs, results) ?? undefined)
      : ''
    return [
      results.length ? resultsToText(results.slice(-20), designs) : '',
      note ? `Calibration: ${note}` : '',
      lineage
    ]
      .filter(Boolean)
      .join('\n')
  }

  private winRateForOrigin(active: StrainDesign[], origin: StrainDesign['origin']): number {
    const group = active.filter((d) => d.origin === origin)
    const games = group.reduce((s, d) => s + d.wins + d.losses, 0)
    const wins = group.reduce((s, d) => s + d.wins, 0)
    return games === 0 ? 0 : wins / games
  }

  private generationWinRate(active: StrainDesign[]): number {
    return this.winRateForOrigin(active, 'generated')
  }

  private evolutionWinRate(active: StrainDesign[]): number {
    return this.winRateForOrigin(active, 'evolved')
  }

  private recordStatistics(campaign: Campaign, cycle: number): SystemStatistics {
    const designs = this.scopedDesigns(campaign)
    const snapshot = this.ctx.store.getSnapshot(campaign.id)
    const active = designs.filter((d) => d.status === 'active' || d.status === 'flagged')
    const sortedElo = [...active].sort((a, b) => b.elo - a.elo)
    const top10 = sortedElo.slice(0, 10)
    const topEloAvg10 = top10.length
      ? Math.round(top10.reduce((s, d) => s + d.elo, 0) / top10.length)
      : 1200
    const bestElo = sortedElo.length ? sortedElo[0].elo : 1200

    const byStatus = {
      draft: 0,
      reviewing: 0,
      active: 0,
      rejected: 0,
      flagged: 0
    } as Record<DesignStatus, number>
    for (const d of designs) byStatus[d.status] = (byStatus[d.status] ?? 0) + 1

    const tasks = snapshot?.tasks ?? []
    const agentWeights: Partial<Record<AgentRole, number>> = {}
    for (const t of tasks) agentWeights[t.agent] = (agentWeights[t.agent] ?? 0) + 1

    this.scopeEloHistory[cycle + this.scopeCycleOffset - 1] = bestElo

    const stats: SystemStatistics = {
      campaignId: campaign.id,
      engineeringScopeId: engineeringScopeId(campaign),
      cycle,
      at: Date.now(),
      designsTotal: designs.length,
      designsByStatus: byStatus,
      reviewsTotal: snapshot?.reviews.length ?? 0,
      matchesTotal: snapshot?.matches.length ?? 0,
      topEloAvg10,
      bestElo,
      queueDepth: this.queue.queueDepth,
      agentWeights,
      generationWinRate: round2(this.generationWinRate(active)),
      evolutionWinRate: round2(this.evolutionWinRate(active)),
      terminalProgress: this.terminalProgress(campaign, cycle)
    }
    this.ctx.addStatistics(stats)
    return stats
  }

  private terminalProgress(campaign: Campaign, cycle: number): number {
    const cycleP = (cycle + this.scopeCycleOffset) / campaign.computeBudget.maxCycles
    const designs = this.scopedDesigns(campaign).filter((d) => d.status !== 'rejected')
    const designP = designs.length / campaign.computeBudget.targetDesigns
    return Math.min(1, Math.max(cycleP, designP * 0.9))
  }

  private tokenBudgetReached(campaign: Campaign): boolean {
    const cap = campaign.computeBudget.maxTotalTokens
    if (!cap || cap <= 0) return false
    const usage = this.ctx.store.getUsage(campaign.id)
    return this.ctx.budgetBlocked || budgetTokenTotal(usage) >= cap
  }

  private isTerminal(campaign: Campaign, cycle: number): boolean {
    if (this.tokenBudgetReached(campaign)) {
      this.ctx.log(campaign.id, 'supervisor', 'info', 'Token budget reached; finalising campaign')
      return true
    }
    const scopeCycle = cycle + this.scopeCycleOffset
    if (scopeCycle >= campaign.computeBudget.maxCycles) return true
    // An explicitly requested continuation round runs all of its cycles; the
    // scientist asked for them, so Elo plateau must not end it early.
    const round = activeResearchRound(campaign)
    if (round) return scopeCycle >= round.fromScopeCycle + round.requestedCycles
    // Never terminate while there is wet-lab data the agents haven't learned from
    // yet — a result that just arrived must drive at least one calibration cycle.
    if (this.designsNeedingCalibration(campaign).length > 0) return false
    const designs = this.scopedDesigns(campaign)
    const nonRejected = designs.filter((d) => d.status !== 'rejected')
    const active = designs.filter((d) => d.status === 'active' || d.status === 'flagged')
    const drafts = designs.filter((d) => d.status === 'draft')

    // Reached the design budget and Elo has plateaued, with no pending drafts.
    if (nonRejected.length >= campaign.computeBudget.targetDesigns && drafts.length === 0 && active.length >= 2) {
      const recent = this.scopeEloHistory.slice(-4)
      if (recent.length >= 3) {
        const spread = Math.max(...recent) - Math.min(...recent)
        if (spread < 12) return true
      }
    }
    return false
  }

  private async finalize(campaign: Campaign, cycle: number): Promise<void> {
    const stats = this.ctx.store.getSnapshot(campaign.id)?.statistics ?? []
    if (stats[stats.length - 1]?.cycle !== cycle) this.recordStatistics(campaign, cycle)

    // Always produce a final meta-review / research overview unless this cycle
    // already persisted a usable one in the current engineering scope.
    const scopeId = engineeringScopeId(campaign)
    const active = this.scopedDesigns(campaign).filter((d) => d.status !== 'rejected')
    const existingForCycle = (this.ctx.store.getSnapshot(campaign.id)?.metaReviews ?? []).some(
      (m) => m.engineeringScopeId === scopeId && m.cycle === cycle && !isEmptyOverview(m)
    )
    if (active.length >= 1 && !existingForCycle && !this.tokenBudgetReached(campaign)) {
      const maxAttempts = 3
      let lastErr: unknown
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          await this.metaReview.synthesize(campaign, cycle)
          lastErr = undefined
          break
        } catch (err) {
          this.ctx.signal?.throwIfAborted()
          lastErr = err
          if (err instanceof RequestBudgetExceeded) break
          if (attempt < maxAttempts) {
            this.ctx.log(
              campaign.id,
              'meta-review',
              'warning',
              `Final meta-review attempt ${attempt}/${maxAttempts} failed (${String(err)}); retrying…`
            )
            await sleepAbortable(this.finalMetaReviewRetryDelayMs * attempt, this.ctx.signal)
          }
        }
      }
      if (lastErr !== undefined) {
        this.ctx.log(campaign.id, 'meta-review', 'warning', `Final meta-review failed: ${String(lastErr)}`)
      }
    }
    const round = activeResearchRound(campaign)
    if (round) {
      round.completedAt = Date.now()
      campaign.updatedAt = Date.now()
      this.ctx.store.upsertCampaign(campaign)
      this.ctx.emit({ kind: 'campaign-upsert', campaignId: campaign.id, campaign })
      const done = Math.max(0, cycle + this.scopeCycleOffset - round.fromScopeCycle)
      this.ctx.log(
        campaign.id,
        'supervisor',
        'success',
        `Continuation round finished: ${done}/${round.requestedCycles} cycle(s)${round.focus ? ` — focus: ${truncate(round.focus, 120)}` : ''}`
      )
    }
    this.ctx.log(campaign.id, 'supervisor', 'success', `Campaign reached terminal state after ${cycle} cycles`)
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    signal?.throwIfAborted()
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function truncate(s: string, n = 40): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}
