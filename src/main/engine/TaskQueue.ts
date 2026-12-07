import { MAX_WORKER_CONCURRENCY, type AgentRole, type ResearchStep, type TaskRecord } from '@shared/domain'
import type { EngineContext } from './context'

function clampConcurrency(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(1, Math.min(MAX_WORKER_CONCURRENCY, Math.floor(value)))
    : fallback
}

export interface AgentTask {
  agent: AgentRole
  label: string
  cycle: number
  run: () => Promise<string[] | void>
}

/**
 * The asynchronous task-execution framework. Runs queued agent tasks with
 * bounded concurrency, recording each as a TaskRecord in context memory and
 * streaming state transitions to the UI. Mirrors the paper's worker pool.
 */
export class TaskQueue {
  private cancelled = false

  constructor(
    private ctx: EngineContext,
    private campaignId: string
  ) {}

  cancel(): void {
    this.cancelled = true
  }

  reset(): void {
    this.cancelled = false
  }

  get queueDepth(): number {
    return this.ctx.store
      .getSnapshot(this.campaignId)
      ?.tasks.filter((t) => t.state === 'queued' || t.state === 'running').length ?? 0
  }

  /** Run a batch of tasks with the configured global and per-step concurrency limits. */
  async runBatch(tasks: AgentTask[]): Promise<void> {
    if (tasks.length === 0) return
    const globalLimit = clampConcurrency(this.ctx.settings.run.concurrency, 1)
    const stepConcurrency = this.ctx.settings.run.stepConcurrency
    const limitFor = (agent: AgentRole): number => {
      const configured = stepConcurrency?.[agent as ResearchStep]
      return configured === undefined ? globalLimit : Math.min(globalLimit, clampConcurrency(configured, globalLimit))
    }

    const records = tasks.map((t) => this.createRecord(t))
    const pending = tasks.map((task, index) => ({ task, record: records[index] }))
    const inFlightByAgent = new Map<AgentRole, number>()
    let inFlightTotal = 0

    await new Promise<void>((resolve) => {
      let settled = false
      const maybeResolve = (): void => {
        if (!settled && inFlightTotal === 0 && (pending.length === 0 || this.cancelled)) {
          settled = true
          resolve()
        }
      }

      const launchNext = (): void => {
        while (!this.cancelled && inFlightTotal < globalLimit) {
          const nextIdx = pending.findIndex(({ task }) => (inFlightByAgent.get(task.agent) ?? 0) < limitFor(task.agent))
          if (nextIdx === -1) break
          const [{ task, record }] = pending.splice(nextIdx, 1)
          inFlightTotal += 1
          inFlightByAgent.set(task.agent, (inFlightByAgent.get(task.agent) ?? 0) + 1)
          void this.execute(task, record).finally(() => {
            inFlightTotal -= 1
            const remaining = (inFlightByAgent.get(task.agent) ?? 1) - 1
            if (remaining > 0) inFlightByAgent.set(task.agent, remaining)
            else inFlightByAgent.delete(task.agent)
            launchNext()
            maybeResolve()
          })
        }
        maybeResolve()
      }

      launchNext()
    })

    // Any not-yet-run records when cancelled are marked cancelled.
    if (this.cancelled) {
      for (const r of records) {
        if (r.state === 'queued') {
          r.state = 'cancelled'
          r.finishedAt = Date.now()
          this.ctx.upsertTask(r)
        }
      }
    }
  }

  private createRecord(task: AgentTask): TaskRecord {
    const record: TaskRecord = {
      id: this.ctx.newId(),
      campaignId: this.campaignId,
      agent: task.agent,
      label: task.label,
      state: 'queued',
      cycle: task.cycle,
      createdAt: Date.now()
    }
    this.ctx.upsertTask(record)
    return record
  }

  private async execute(task: AgentTask, record: TaskRecord): Promise<void> {
    if (this.cancelled) {
      record.state = 'cancelled'
      record.finishedAt = Date.now()
      this.ctx.upsertTask(record)
      return
    }
    record.state = 'running'
    record.startedAt = Date.now()
    this.ctx.upsertTask(record)
    try {
      const result = await task.run()
      record.state = this.cancelled ? 'cancelled' : 'done'
      record.finishedAt = Date.now()
      if (Array.isArray(result)) record.resultDesignIds = result
      this.ctx.upsertTask(record)
    } catch (err) {
      record.state = this.cancelled ? 'cancelled' : 'failed'
      record.finishedAt = Date.now()
      record.error = err instanceof Error ? err.message : String(err)
      this.ctx.upsertTask(record)
      if (!this.cancelled) this.ctx.log(this.campaignId, task.agent, 'error', `${task.label} failed: ${record.error}`)
    }
  }
}
