import { describe, expect, it, vi } from 'vitest'
import { TaskQueue, type AgentTask } from '../src/main/engine/TaskQueue'
import type { EngineContext } from '../src/main/engine/context'
import type { AgentRole, ResearchStep, TaskRecord } from '../src/shared/domain'
import { deferred } from './fixtures'

function setup(concurrency = 2, stepConcurrency?: Partial<Record<ResearchStep, number>>) {
  const records = new Map<string, TaskRecord>()
  let next = 0
  const ctx = {
    settings: { run: { concurrency, ...(stepConcurrency ? { stepConcurrency } : {}) } }, newId: () => String(++next),
    upsertTask: (record: TaskRecord) => records.set(record.id, { ...record }), log: vi.fn(),
    store: { getSnapshot: () => ({ tasks: [...records.values()] }) }
  }
  return { queue: new TaskQueue(ctx as unknown as EngineContext, 'campaign1'), records, ctx }
}
function task(run: AgentTask['run'], agent: AgentRole = 'generation'): AgentTask { return { agent, label: 'Test', cycle: 1, run } }

describe('worker queue', () => {
  it('honors bounded concurrency', async () => {
    const { queue, records } = setup()
    const gate = deferred<void>()
    let running = 0
    let peak = 0
    const run = async () => { running++; peak = Math.max(peak, running); await gate.promise; running-- }
    const batch = queue.runBatch(Array.from({ length: 5 }, () => task(run)))
    expect(peak).toBe(2)
    gate.resolve()
    await batch
    expect([...records.values()].every((r) => r.state === 'done')).toBe(true)
    expect(peak).toBe(2)
  })

  it('marks interrupted and pending tasks cancelled', async () => {
    const { queue, records, ctx } = setup(1)
    const gate = deferred<void>()
    const never = vi.fn()
    const batch = queue.runBatch([task(async () => { await gate.promise; throw new Error('Aborted') }), task(never)])
    queue.cancel()
    gate.resolve()
    await batch
    expect([...records.values()].map((r) => r.state)).toEqual(['cancelled', 'cancelled'])
    expect(never).not.toHaveBeenCalled()
    expect(ctx.log).not.toHaveBeenCalled()
  })

  it.each([NaN, Infinity, 0, -1])('uses a working fallback for invalid concurrency %s', async (value) => {
    const { queue, records } = setup(value)
    await queue.runBatch([task(async () => ['design1'])])
    expect([...records.values()][0]).toMatchObject({ state: 'done', resultDesignIds: ['design1'] })
  })

  it('isolates a failed task while continuing the batch', async () => {
    const { queue, records } = setup(1)
    await queue.runBatch([task(async () => { throw new Error('Provider offline') }), task(async () => [])])
    expect([...records.values()].map((r) => r.state)).toEqual(['failed', 'done'])
  })

  it('enforces per-step concurrency capped by the global upper limit', async () => {
    const { queue, records } = setup(3, { generation: 2, reflection: 5 })
    const genGate = deferred<void>()
    const refGate = deferred<void>()
    const running = { generation: 0, reflection: 0 }
    const peak = { generation: 0, reflection: 0, total: 0 }

    const makeTask = (agent: 'generation' | 'reflection', gate: Promise<void>) =>
      task(async () => {
        running[agent]++
        peak[agent] = Math.max(peak[agent], running[agent])
        peak.total = Math.max(peak.total, running.generation + running.reflection)
        await gate
        running[agent]--
      }, agent)

    const batch = queue.runBatch([
      makeTask('generation', genGate.promise),
      makeTask('generation', genGate.promise),
      makeTask('generation', genGate.promise),
      makeTask('reflection', refGate.promise),
      makeTask('reflection', refGate.promise),
      makeTask('reflection', refGate.promise),
      makeTask('reflection', refGate.promise)
    ])

    // 2 generation tasks + 1 reflection task start immediately (total capped at global limit 3).
    expect(peak.generation).toBe(2)
    expect(peak.reflection).toBe(1)
    expect(peak.total).toBe(3)

    genGate.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Once generation frees slots, reflection (step limit 5) is still capped by global limit 3.
    expect(peak.total).toBe(3)
    expect(peak.reflection).toBeLessThanOrEqual(3)

    refGate.resolve()
    await batch
    expect([...records.values()].every((r) => r.state === 'done')).toBe(true)
    expect(peak.generation).toBe(2)
    expect(peak.total).toBe(3)
  })
})
