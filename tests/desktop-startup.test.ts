import { expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  app: {
    requestSingleInstanceLock: vi.fn(() => false),
    whenReady: vi.fn(),
    on: vi.fn(),
    quit: vi.fn()
  }
}))
const engine = vi.hoisted(() => vi.fn())

vi.mock('electron', () => electron)
vi.mock('../src/main/engine/Engine', () => ({ Engine: engine }))
vi.mock('../src/main/ipc', () => ({ registerIpc: vi.fn() }))

it('exits before registering IPC or opening the store in a secondary desktop process', async () => {
  await import('../src/main/index')
  expect(electron.app.requestSingleInstanceLock).toHaveBeenCalledOnce()
  expect(electron.app.quit).toHaveBeenCalledOnce()
  expect(electron.app.whenReady).not.toHaveBeenCalled()
  expect(electron.app.on).not.toHaveBeenCalled()
  expect(engine).not.toHaveBeenCalled()
})
