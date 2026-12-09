import { describe, expect, it, vi } from 'vitest'
import { createBeforeQuitHandler } from '../src/main/util/quit'
import { deferred } from './fixtures'

describe('application shutdown', () => {
  it('blocks repeated quit requests until the pending save completes', async () => {
    const save = deferred<void>()
    const close = vi.fn(() => save.promise)
    const quit = vi.fn()
    const reportError = vi.fn()
    const beforeQuit = createBeforeQuitHandler(close, quit, reportError)
    const first = { preventDefault: vi.fn() }
    const repeated = { preventDefault: vi.fn() }
    beforeQuit(first)
    beforeQuit(repeated)
    expect(first.preventDefault).toHaveBeenCalledOnce()
    expect(repeated.preventDefault).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(quit).not.toHaveBeenCalled()
    save.resolve()
    await save.promise
    expect(quit).toHaveBeenCalledOnce()
    expect(reportError).not.toHaveBeenCalled()
  })

  it('reports a failed save without quitting and lets the user retry', async () => {
    const error = new Error('Disk is full')
    const close = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(undefined)
    const quit = vi.fn()
    const reportError = vi.fn()
    const beforeQuit = createBeforeQuitHandler(close, quit, reportError)
    const event = { preventDefault: vi.fn() }
    beforeQuit(event)
    await Promise.resolve()
    expect(reportError).toHaveBeenCalledWith(error)
    expect(quit).not.toHaveBeenCalled()
    beforeQuit(event)
    await Promise.resolve()
    expect(close).toHaveBeenCalledTimes(2)
    expect(quit).toHaveBeenCalledOnce()
  })
})
