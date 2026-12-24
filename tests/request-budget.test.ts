import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { campaign, deferred } from './fixtures'
import { DEFAULT_SETTINGS, budgetTokenTotal } from '../src/shared/domain'
import type { LLMRequest, LLMResponse } from '../src/main/llm/types'
import { estimateInputTokens, RequestBudgetExceeded, reportedBudgetTokens } from '../src/main/engine/RequestBudget'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { Store } from '../src/main/memory/Store'
import { EngineContext } from '../src/main/engine/context'

const req: LLMRequest = { agent: 'supervisor', system: 'test', prompt: '测试', maxTokens: 100 }
const reserved = estimateInputTokens(req) + req.maxTokens!
const result: LLMResponse = { model: 'mock', text: 'test', usage: { inputTokens: 10, outputTokens: 20 } }
const roots: { root: string; store: Store }[] = []
async function create(complete: (req: LLMRequest) => Promise<LLMResponse>, cap = reserved) {
  const root = await mkdtemp(join(tmpdir(), 'request-budget-'))
  const store = new Store(root)
  roots.push({ root, store })
  const c = campaign()
  c.computeBudget.maxTotalTokens = cap
  store.upsertCampaign(c)
  const ctx = new EngineContext(store, { complete, ping: async () => '' }, {} as never, {} as never, structuredClone(DEFAULT_SETTINGS), vi.fn())
  return { root, store, ctx, id: c.id }
}
afterEach(async () => {
  for (const { root, store } of roots.splice(0)) {
    await store.flush()
    await rm(root, { recursive: true, force: true })
  }
})

describe('campaign request budget', () => {
  it('reserves across independent run scopes before dispatch, settles and disables hidden retries', async () => {
    const pending = deferred<LLMResponse>()
    const complete = vi.fn((_req: LLMRequest) => pending.promise)
    const { store, ctx, id } = await create(complete)
    const first = ctx.forRun(undefined, id).llm.complete(req)
    await expect(ctx.forRun(undefined, id).llm.complete(req)).rejects.toBeInstanceOf(RequestBudgetExceeded)
    expect(budgetTokenTotal(store.getUsage(id))).toBe(reserved)
    pending.resolve(result)
    await first
    expect(complete).toHaveBeenCalledOnce()
    expect(complete.mock.calls[0]).toEqual([expect.objectContaining({ maxTokens: 100, maxRetries: 0 })])
    expect(budgetTokenTotal(store.getUsage(id))).toBe(30)
    expect(store.getUsage(id)).toMatchObject({ inputTokens: 10, outputTokens: 20, calls: 1 })
    const receipts = store.getSnapshot(id)!.events
    expect(receipts.at(-1)?.meta).toMatchObject({ status: 'completed', reportedTokens: 30, budgetDebitTokens: 30 })
    expect(JSON.stringify(receipts)).not.toContain(req.prompt)
  })
  it('retains conservative debit on unknown failure and missing usage, including after reload', async () => {
    const complete = vi.fn(async (): Promise<LLMResponse> => { throw new Error('not persisted in receipt') })
    const { store, ctx, id, root } = await create(complete)
    await expect(ctx.forRun(undefined, id).llm.complete(req)).rejects.toThrow()
    expect(budgetTokenTotal(store.getUsage(id))).toBe(reserved)
    expect(store.getUsage(id).calls).toBe(0)
    await store.flush()
    const reopened = new Store(root)
    expect(budgetTokenTotal(reopened.getUsage(id))).toBe(reserved)
    expect(JSON.stringify(store.getSnapshot(id)!.events)).not.toContain('not persisted in receipt')

    const missing = await create(async () => ({ ...result, usageReported: false, usage: { inputTokens: 0, outputTokens: 0 } }))
    await missing.ctx.forRun(undefined, missing.id).llm.complete(req)
    expect(budgetTokenTotal(missing.store.getUsage(missing.id))).toBe(reserved)
  })
  it('records usage returned after cancellation and releases a request cancelled before dispatch', async () => {
    const pending = deferred<LLMResponse>()
    const entered = deferred<void>()
    const complete = vi.fn(() => { entered.resolve(); return pending.promise })
    const { store, ctx, id } = await create(complete)
    const controller = new AbortController()
    const call = ctx.forRun(controller.signal, id).llm.complete(req)
    await entered.promise
    controller.abort()
    pending.resolve(result)
    await expect(call).rejects.toThrow()
    expect(budgetTokenTotal(store.getUsage(id))).toBe(30)
    expect(store.getSnapshot(id)!.events.at(-1)?.meta).toMatchObject({ status: 'cancelled', reportedTokens: 30 })
    const never = await create(complete)
    await expect(never.ctx.forRun(controller.signal, never.id).llm.complete(req)).rejects.toThrow()
    expect(budgetTokenTotal(never.store.getUsage(never.id))).toBe(0)
  })
  it('counts Anthropic cache inputs separately and does not double-count compatible cache inputs', () => {
    const cached = { ...result, usage: { ...result.usage, cacheReadTokens: 6, cacheCreationTokens: 2 } }
    expect(reportedBudgetTokens(cached, 'anthropic')).toBe(38)
    expect(reportedBudgetTokens(cached, 'openai')).toBe(30)
    expect(reportedBudgetTokens({ ...result, usageReported: false }, 'openai')).toBeUndefined()
  })
})
