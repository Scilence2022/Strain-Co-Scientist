import { genId } from '../util/id'
import type {
  ActivityEvent,
  ActivitySeverity,
  AgentRole,
  AppSettings,
  CalibrationProfile,
  Campaign,
  Citation,
  ExperimentalResult,
  Match,
  MetaReview,
  Review,
  SimulationEvidence,
  StrainDesign,
  StrainInstance,
  SystemStatistics,
  TaskRecord
} from '@shared/domain'
import type { EngineEvent } from '@shared/ipc'
import type { Store } from '../memory/Store'
import type { LLMClient } from '../llm'
import { resolveModelRef } from '../llm/ModelRouter'
import { resolveMaxOutputTokens } from '@shared/models'
import { estimateInputTokens, reportedBudgetTokens, RequestBudgetExceeded } from './RequestBudget'
import type { DeepResearchClient } from '../mcp/DeepResearchClient'
import type { CodexomicsClient } from '../mcp/CodexomicsClient'
import type { McpManager } from '../mcp/McpManager'
import type { KnowledgeContext, KnowledgeRetrieval } from '../knowledge/KnowledgeRetrieval'
import type { KnowledgeProposals } from '../knowledge/KnowledgeProposals'

export type CitationVerifierFn = (
  campaignId: string,
  design: StrainDesign,
  signal?: AbortSignal
) => Promise<{ citations: Citation[]; updated: boolean; summary?: string }>

export type DesignSimulatorFn = (
  campaign: Campaign,
  design: StrainDesign,
  signal?: AbortSignal
) => Promise<SimulationEvidence>

/**
 * Shared services and persistence/emit helpers handed to every agent. Centralises
 * id assignment, writing to context memory, and pushing live events to the UI.
 */
export class EngineContext {
  budgetBlocked = false
  constructor(
    public store: Store,
    public llm: LLMClient,
    public deepResearch: DeepResearchClient,
    public codexomics: CodexomicsClient,
    public settings: AppSettings,
    private emitter: (event: EngineEvent) => void,
    public readonly signal?: AbortSignal,
    /** Project knowledge retrieval; absent in tests that do not exercise it. */
    public readonly knowledge?: KnowledgeRetrieval,
    /** Proposals for knowledge entries, recorded by calibration reviews. */
    public readonly proposals?: KnowledgeProposals,
    /** Extensible MCP manager (generic registry tools); optional in isolated unit tests. */
    public readonly mcp?: McpManager,
    /** Automated citation verifier for Reflection reviews; optional in offline tests. */
    public readonly verifyCitations?: CitationVerifierFn,
    /** Deterministic metabolic & thermodynamic simulator (P2.1). */
    public readonly simulateDesign?: DesignSimulatorFn
  ) {}

  /** Give each campaign its own cancellation and token-usage accounting scope while sharing services. */
  forRun(signal?: AbortSignal, campaignId?: string): EngineContext {
    const llm: LLMClient = {
      complete: async (req) => {
        const cancellation = signal && req.signal ? AbortSignal.any([signal, req.signal]) : signal ?? req.signal
        cancellation?.throwIfAborted()
        if (!campaignId || typeof this.store.adjustBudget !== 'function') {
          const result = await this.llm.complete({ ...req, signal: cancellation })
          cancellation?.throwIfAborted()
          if (campaignId && result?.usage) this.recordUsage(campaignId, req.agent, result.usage)
          return result
        }
        const cap = this.store.getCampaign(campaignId)?.computeBudget.maxTotalTokens
        const model = resolveModelRef(req.agent, this.settings)
        const maxTokens = resolveMaxOutputTokens(model.model, req.maxTokens ?? this.settings.llm.maxTokens)
        const estimate = estimateInputTokens(req) + maxTokens
        const capped = Boolean(cap && cap > 0)
        const maxRetries = capped ? 0 : req.maxRetries ?? 2
        const reserved = estimate * (1 + maxRetries)
        const id = this.newId()
        const startedAt = Date.now()
        const metadata = {
          requestId: id, provider: model.provider, model: model.model, maxTokens, maxRetries,
          // Only request settings, never prompt text, endpoint, credentials or response.
          requestedEffort: req.effort, requestedThinking: req.think, configuredTemperature: this.settings.llm.temperature,
          reservedTokens: reserved, estimatedInputTokens: estimate - maxTokens, startedAt
        }
        const receipt = (status: string, actual?: number, debitTokens = reserved) => this.log(campaignId, req.agent,
          status === 'completed' ? 'info' : 'warning', `Model request ${status}`, {
            ...metadata, status, elapsedMs: Date.now() - startedAt,
            accounting: actual === undefined ? 'estimate' : 'provider-reported', reportedTokens: actual,
            budgetDebitTokens: debitTokens
          })
        const debit = this.store.adjustBudget(campaignId, reserved, cap)
        if (!debit) {
          scoped.budgetBlocked = true
          receipt('budget-blocked', undefined, 0)
          throw new RequestBudgetExceeded()
        }
        this.emit({ kind: 'usage-updated', campaignId, usage: debit })
        // Checkpoint a capped reservation before dispatch; interruption cannot silently
        // make already-reserved tokens available again.
        let dispatched = false
        let actual: number | undefined
        try {
          if (capped) {
            receipt('reserved')
            await this.store.flush([campaignId])
          }
          cancellation?.throwIfAborted()
          dispatched = true
          const result = await this.llm.complete({ ...req, maxTokens, maxRetries, signal: cancellation })
          actual = reportedBudgetTokens(result, model.provider)
          // Record returned usage even when cancellation arrives after provider completion.
          if (actual !== undefined) this.recordUsage(campaignId, req.agent, result.usage)
          // Capped requests have retries disabled; uncapped totals use reported
          // usage, not unknown charges from earlier attempts.
          if (actual !== undefined) this.store.adjustBudget(campaignId, actual - reserved)
          cancellation?.throwIfAborted()
          receipt('completed', actual, actual ?? reserved)
          return result
        } catch (error) {
          if (!dispatched) this.store.adjustBudget(campaignId, -reserved)
          receipt(cancellation?.aborted ? 'cancelled' : 'failed', actual, dispatched ? actual ?? reserved : 0)
          throw error
        } finally {
          this.emit({ kind: 'usage-updated', campaignId, usage: this.store.getUsage(campaignId) })
        }
      },
      ping: (model) => this.llm.ping(model)
    }
    const scoped = new EngineContext(
      this.store, llm, this.deepResearch, this.codexomics, this.settings,
      this.emitter, signal, this.knowledge, this.proposals, this.mcp,
      this.verifyCitations, this.simulateDesign
    )
    return scoped
  }

  recordUsage(
    campaignId: string,
    agent: AgentRole,
    usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheCreationTokens?: number }
  ): void {
    if (typeof this.store?.recordUsage !== 'function') return
    const totals = this.store.recordUsage(campaignId, agent, usage)
    if (totals) this.emit({ kind: 'usage-updated', campaignId, usage: totals })
  }

  emit(event: EngineEvent): void {
    this.emitter(event)
  }

  /**
   * Project knowledge for a prompt. A storage failure is logged rather than
   * failing the agent task, so a damaged entries file never halts the loop.
   */
  async knowledgeContext(campaignId: string, queries: string[]): Promise<KnowledgeContext | undefined> {
    if (!this.knowledge) return undefined
    try {
      const context = await this.knowledge.context(campaignId, queries)
      this.signal?.throwIfAborted()
      return context
    } catch (error) {
      this.signal?.throwIfAborted()
      this.log(campaignId, 'system', 'warning',
        `Project knowledge could not be retrieved: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  log(
    campaignId: string,
    agent: AgentRole | 'system' | 'expert',
    severity: ActivitySeverity,
    message: string,
    meta?: Record<string, unknown>
  ): ActivityEvent {
    const event: ActivityEvent = {
      id: genId(10),
      campaignId,
      at: Date.now(),
      agent,
      severity,
      message,
      meta
    }
    this.store.addEvent(event)
    this.emit({ kind: 'activity', campaignId, event })
    return event
  }

  upsertDesign(design: StrainDesign): void {
    this.signal?.throwIfAborted()
    design.updatedAt = Date.now()
    this.store.upsertDesign(design)
    this.emit({ kind: 'design-upsert', campaignId: design.campaignId, design })
  }

  addReview(review: Review): void {
    this.signal?.throwIfAborted()
    this.store.addReview(review)
    this.emit({ kind: 'review-added', campaignId: review.campaignId, review })
  }

  addMatch(match: Match): void {
    this.signal?.throwIfAborted()
    this.store.addMatch(match)
    this.emit({ kind: 'match-added', campaignId: match.campaignId, match })
  }

  addMetaReview(metaReview: MetaReview): void {
    this.signal?.throwIfAborted()
    this.store.addMetaReview(metaReview)
    this.emit({ kind: 'meta-review', campaignId: metaReview.campaignId, metaReview })
  }

  addStatistics(stats: SystemStatistics): void {
    this.store.addStatistics(stats)
    this.emit({ kind: 'statistics', campaignId: stats.campaignId, stats })
  }

  addResult(result: ExperimentalResult): void {
    this.store.addResult(result)
    this.emit({ kind: 'result-added', campaignId: result.campaignId, result })
  }

  updateResult(result: ExperimentalResult): void {
    this.store.updateResult(result)
    this.emit({ kind: 'result-added', campaignId: result.campaignId, result })
  }

  upsertStrain(strain: StrainInstance): void {
    this.store.upsertStrain(strain)
    this.emit({ kind: 'strain-upsert', campaignId: strain.campaignId, strain })
  }

  removeStrain(campaignId: string, strainId: string): void {
    if (this.store.removeStrain(campaignId, strainId)) {
      this.emit({ kind: 'strain-removed', campaignId, strainId })
    }
  }

  addCalibration(profile: CalibrationProfile): void {
    this.store.addCalibration(profile)
    this.emit({ kind: 'calibration-updated', campaignId: profile.campaignId, calibration: profile })
  }

  upsertTask(task: TaskRecord): void {
    this.store.upsertTask(task)
    this.emit({ kind: 'task-upsert', campaignId: task.campaignId, task })
  }

  newId(): string {
    return genId(12)
  }
}
