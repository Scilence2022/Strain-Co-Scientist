import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  app: {
    requestSingleInstanceLock: vi.fn(() => false),
    whenReady: vi.fn(),
    on: vi.fn(),
    quit: vi.fn(),
    getPath: vi.fn(),
    setPath: vi.fn()
  },
  dialog: { showErrorBox: vi.fn() }
}))
const engine = vi.hoisted(() => vi.fn())

vi.mock('electron', () => electron)
vi.mock('../src/main/engine/Engine', () => ({ Engine: engine }))
vi.mock('../src/main/ipc', () => ({ registerIpc: vi.fn() }))

let root: string
beforeEach(() => {
  vi.resetModules()
  root = mkdtempSync(join(tmpdir(), 'strainforge-startup-test-'))
  electron.app.getPath.mockImplementation((kind) => kind === 'appData' ? root : join(root, 'strainforge-ai'))
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

it('exits before registering IPC or opening the store in a secondary desktop process', async () => {
  await import('../src/main/index')
  expect(electron.app.requestSingleInstanceLock).toHaveBeenCalledOnce()
  expect(electron.app.quit).toHaveBeenCalledOnce()
  expect(electron.app.whenReady).not.toHaveBeenCalled()
  expect(electron.app.on).not.toHaveBeenCalled()
  expect(engine).not.toHaveBeenCalled()
})

it('selects the original profile before acquiring the single instance lock', async () => {
  const old = join(root, 'Strain Co-Scientist')
  mkdirSync(join(old, 'data'), { recursive: true })
  await import('../src/main/index')
  expect(electron.app.setPath).toHaveBeenNthCalledWith(1, 'userData', old)
  expect(electron.app.setPath).toHaveBeenNthCalledWith(2, 'sessionData', old)
  expect(electron.app.setPath.mock.invocationCallOrder[1]).toBeLessThan(electron.app.requestSingleInstanceLock.mock.invocationCallOrder[0])
  expect(engine).not.toHaveBeenCalled()
})

it('displays a blocking error before opening either conflicting profile', async () => {
  mkdirSync(join(root, 'Strain Co-Scientist', 'data'), { recursive: true })
  mkdirSync(join(root, 'strainforge-ai', 'data'), { recursive: true })
  await import('../src/main/index')
  expect(electron.dialog.showErrorBox).toHaveBeenCalledWith('Cannot open application data', expect.stringContaining('More than one application data profile exists'))
  expect(electron.app.setPath).not.toHaveBeenCalled()
  expect(electron.app.requestSingleInstanceLock).not.toHaveBeenCalled()
  expect(electron.app.whenReady).not.toHaveBeenCalled()
  expect(electron.app.quit).toHaveBeenCalledOnce()
  expect(engine).not.toHaveBeenCalled()
})

it('does not start if Electron cannot select the profile', async () => {
  mkdirSync(join(root, 'Strain Co-Scientist', 'data'), { recursive: true })
  electron.app.setPath.mockImplementationOnce(() => { throw new Error('cannot select profile') })
  await import('../src/main/index')
  expect(electron.dialog.showErrorBox).toHaveBeenCalledWith('Cannot open application data', expect.stringContaining('cannot select profile'))
  expect(electron.app.requestSingleInstanceLock).not.toHaveBeenCalled()
  expect(electron.app.quit).toHaveBeenCalledOnce()
  expect(engine).not.toHaveBeenCalled()
})
