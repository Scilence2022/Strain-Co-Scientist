import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Engine } from '../src/main/engine/Engine'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showMessageBox: vi.fn() }
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  ipcMain: { handle: (name: string, handler: (...args: any[]) => Promise<any>) => state.handlers.set(name, handler) },
  BrowserWindow: { getFocusedWindow: () => undefined, getAllWindows: () => [] },
  dialog: state.dialog
}))
import { registerIpc } from '../src/main/ipc'
import { Store } from '../src/main/memory/Store'
import { restoreProjectBackup, serializeProjectBackup } from '../src/main/memory/ProjectBackup'
import { campaign } from './fixtures'

const roots: string[] = []
const stores: Store[] = []
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  vi.resetAllMocks()
})

describe('project backup native IPC entry points', () => {
  it('requires trusted IPC, writes a new verified backup, previews before restore, and never replaces an existing backup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backup-ipc-'))
    roots.push(root)
    const store = new Store(root)
    stores.push(store)
    const project = await store.createProject({ title: 'Demo', productTarget: 'Reference' })
    store.upsertCampaign({ ...campaign('demo-study'), projectId: project.id })
    const engine = {
      exportProjectBackup: (id: string) => serializeProjectBackup(store, id),
      restoreProjectBackup: vi.fn((contents: string, parent: string) => restoreProjectBackup(store, contents, parent)),
      getSettings: () => ({ ui: { locale: 'en' } })
    }
    registerIpc(engine as unknown as Engine, () => false)
    await expect(state.handlers.get('exportProjectBackup')!({}, project.id)).rejects.toThrow('Untrusted IPC sender')
    registerIpc(engine as unknown as Engine, () => true)
    const file = join(root, 'backup.scsb')
    state.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: file })
    await expect(state.handlers.get('exportProjectBackup')!({}, project.id)).resolves.toMatchObject({ ok: true, path: file })
    const original = await readFile(file)
    await expect(state.handlers.get('exportProjectBackup')!({}, project.id)).resolves.toMatchObject({ ok: false })
    expect(await readFile(file)).toEqual(original)
    expect((await readdir(root)).some((name) => name.endsWith('.tmp'))).toBe(false)
    const restore = state.handlers.get('restoreProjectBackup')!
    await expect(restore({}, file)).rejects.toThrow('Invalid restoreProjectBackup request')
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] })
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(restore({})).resolves.toEqual({ ok: false, cancelled: true })
    expect(engine.restoreProjectBackup).not.toHaveBeenCalled()
    expect(state.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ title: 'Verified project backup', detail: expect.stringContaining('1 studies') }))
    const invalid = join(root, 'invalid.scsb')
    await writeFile(invalid, '{')
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [invalid] })
    await expect(restore({})).resolves.toMatchObject({ ok: false })
    expect(state.dialog.showMessageBox).toHaveBeenCalledTimes(1)
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] }).mockResolvedValueOnce({ canceled: false, filePaths: [join(root, 'projects')] })
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 })
    const result = await restore({})
    expect(result).toMatchObject({ ok: true, studiesLoaded: 1 })
    expect(result.project.id).not.toBe(project.id)
    expect(store.listProjects()).toHaveLength(2)
  })
})
