import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Engine } from '../src/main/engine/Engine'
import type { ProjectShareOptions } from '../src/shared/projectShare'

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
import { listShareableProjectFiles, serializeProjectShare } from '../src/main/memory/ProjectShare'
import { importProjectShare, previewProjectShareImport } from '../src/main/memory/ProjectShareImport'
import { campaign } from './fixtures'

const roots: string[] = []
const stores: Store[] = []
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  vi.resetAllMocks()
})
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'share-roundtrip-ui-'))
  roots.push(root)
  const store = new Store(root)
  stores.push(store)
  return { root, store }
}
function register(store: Store) {
  const engine = {
    getSettings: () => ({ ui: { locale: 'en' } }),
    listShareableProjectFiles: (id: string) => listShareableProjectFiles(store, id),
    exportProjectShare: (id: string, opts: ProjectShareOptions) => serializeProjectShare(store, id, opts),
    previewProjectShareImport: (raw: string) => previewProjectShareImport(store, raw),
    restoreProjectShare: (raw: string, parent: string, opts: { allowDuplicate?: boolean }) => importProjectShare(store, raw, parent, opts)
  }
  registerIpc(engine as unknown as Engine, () => true)
}
function invoke(name: string, ...args: unknown[]) { return state.handlers.get(name)!({}, ...args) }

describe('offline share UI entry point across independent Stores', () => {
  it('exports only chosen file bytes and imports an independent copy after native preview, with source unchanged', async () => {
    const a = await workspace()
    const b = await workspace()
    const source = await a.store.createProject({ title: 'Synthetic document shelf', productTarget: 'Reference' })
    a.store.upsertCampaign({ ...campaign('document-study'), projectId: source.id })
    await a.store.flush([source.id, 'document-study'])
    const included = 'Synthetic consented document'
    const omitted = 'Unselected private note'
    await writeFile(join(source.folderPath, 'data', 'include.txt'), included)
    await writeFile(join(source.folderPath, 'data', 'omit.txt'), omitted)
    register(a.store)
    const inventory = await invoke('listShareableProjectFiles', source.id)
    expect(inventory.map((item: { path: string }) => item.path)).toEqual(expect.arrayContaining(['data/include.txt', 'data/omit.txt']))
    const file = join(a.root, 'selected.sfproj')
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 })
    state.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file })
    await expect(invoke('exportProjectShare', source.id, {
      confirmedScope: true, includeChat: false, includeLiteratureAttachments: false,
      selectedFiles: ['data/include.txt']
    })).resolves.toEqual({ ok: true, path: file })
    const bytes = await readFile(file, 'utf8')
    expect(bytes).not.toContain('data/omit.txt')
    expect(bytes).not.toContain(Buffer.from(omitted).toString('base64'))
    register(b.store)
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] })
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(invoke('importProjectShare')).resolves.toEqual({ ok: false, cancelled: true })
    expect(b.store.listProjects()).toHaveLength(0)
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] })
      .mockResolvedValueOnce({ canceled: false, filePaths: [b.root] })
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 })
    const result = await invoke('importProjectShare')
    expect(result).toMatchObject({ ok: true, studiesLoaded: 1 })
    expect(result.project.id).not.toBe(source.id)
    expect(result.project.folderPath).not.toBe(source.folderPath)
    expect(await readFile(join(result.project.folderPath, 'data', 'include.txt'), 'utf8')).toBe(included)
    await expect(access(join(result.project.folderPath, 'data', 'omit.txt'))).rejects.toThrow()
    expect(await readFile(join(source.folderPath, 'data', 'omit.txt'), 'utf8')).toBe(omitted)
    expect(a.store.listProjects()).toHaveLength(1)
    expect(b.store.listProjects()).toHaveLength(1)

    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] })
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(invoke('importProjectShare')).resolves.toEqual({ ok: false, cancelled: true })
    expect(state.dialog.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({
      detail: expect.stringContaining('same package'),
      buttons: ['Cancel', 'Confirm duplicate copy and choose location']
    }))
    expect(b.store.listProjects()).toHaveLength(1)
  })
})
