import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Engine } from '../src/main/engine/Engine'
import type { ProjectSharePreview } from '../src/shared/projectShare'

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
// Dialog contract tests use synthetic, already-verified preview responses;
// format and import integrity themselves are covered by the backend tests.
vi.mock('../src/main/memory/ProjectShare', () => ({ MAX_SHARE_JSON_BYTES: 1024 }))
import { registerIpc } from '../src/main/ipc'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  vi.resetAllMocks()
})
const preview: ProjectSharePreview = {
  title: 'Synthetic note', version: 1, exportedAt: 0, studyCount: 2,
  knowledgeCount: 1, literatureCount: 0, attachmentCount: 0,
  conversationCount: 0, messageCount: 0, totalBytes: 14, fileCount: 3,
  originProjectId: 'origin-1', revisionId: 'revision-1', packageId: 'package-1',
  includedCategories: ['project record', 'study snapshots'],
  omissions: ['conversation history', 'external data'],
  selectedFiles: ['data/note.txt'],
  omissionCounts: { conversations: 1, messages: 2, literatureAttachments: 3, managedFiles: 4 }
}
const options = {
  confirmedScope: true as const, includeChat: false, includeLiteratureAttachments: false,
  selectedFiles: ['data/note.txt']
}
const verifiedText = '{"synthetic":"verified-text"}'
function mockEngine(relation?: 'same-package' | 'same-revision' | 'same-origin') {
  return {
    getSettings: () => ({ ui: { locale: 'en' } }),
    listShareableProjectFiles: vi.fn(async () => [{ path: 'data/note.txt', bytes: 14 }]),
    exportProjectShare: vi.fn(async () => ({ filename: 'note.sfproj', contents: verifiedText, preview })),
    previewProjectShareImport: vi.fn(async (raw: string) => {
      if (raw !== verifiedText) throw new Error('Invalid share manifest')
      return { ...preview, existing: relation ? [{ projectId: 'local-id', title: 'Local note', relation }] : [], historicalProposalsDiscarded: 2, unavailableSelections: 1 }
    }),
    restoreProjectShare: vi.fn(async () => ({ id: 'new-project-id', title: 'Synthetic note', folderPath: '/synthetic/new-folder' }))
  }
}
function register(engine: ReturnType<typeof mockEngine>, trusted = true) {
  registerIpc(engine as unknown as Engine, () => trusted)
}
function invoke(name: string, ...args: unknown[]) { return state.handlers.get(name)!({}, ...args) }
async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), 'share-ipc-'))
  roots.push(root)
  return root
}

describe('project share trusted native dialogs', () => {
  it('rejects untrusted and malformed inputs before export/import or listing', async () => {
    const engine = mockEngine()
    register(engine, false)
    await expect(invoke('exportProjectShare', 'project-1', options)).rejects.toThrow('Untrusted IPC sender')
    await expect(invoke('importProjectShare')).rejects.toThrow('Untrusted IPC sender')
    await expect(invoke('listShareableProjectFiles', 'project-1')).rejects.toThrow('Untrusted IPC sender')
    register(engine)
    await expect(invoke('importProjectShare', '/tmp/unknown.sfproj')).rejects.toThrow('Invalid importProjectShare request')
    await expect(invoke('exportProjectShare', '../project-1', options)).rejects.toThrow('Invalid exportProjectShare request')
    await expect(invoke('exportProjectShare', 'project-1', { ...options, confirmedScope: false })).rejects.toThrow('Invalid exportProjectShare request')
    await expect(invoke('exportProjectShare', 'project-1', { ...options, selectedFiles: ['../external.txt'] })).rejects.toThrow('Invalid exportProjectShare request')
    await expect(invoke('exportProjectShare', 'project-1', { ...options, selectedFiles: ['/absolute.txt'] })).rejects.toThrow('Invalid exportProjectShare request')
    await expect(invoke('exportProjectShare', 'project-1', { ...options, selectedFiles: ['data/note.txt', 'data/note.txt'] })).rejects.toThrow('Invalid exportProjectShare request')
    await expect(invoke('exportProjectShare', 'project-1', { ...options, filePath: '/tmp/arbitrary.sfproj' })).rejects.toThrow('Invalid exportProjectShare request')
    expect(engine.exportProjectShare).not.toHaveBeenCalled()
    expect(engine.restoreProjectShare).not.toHaveBeenCalled()
    expect(engine.listShareableProjectFiles).not.toHaveBeenCalled()
    expect(state.dialog.showOpenDialog).not.toHaveBeenCalled()
    await expect(invoke('listShareableProjectFiles', 'project-1')).resolves.toEqual([{ path: 'data/note.txt', bytes: 14 }])
  })

  it('requires actual package scope confirmation before native save and never replaces a prior package', async () => {
    const engine = mockEngine()
    register(engine)
    const root = await temporaryRoot()
    const path = join(root, 'note.sfproj')
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(invoke('exportProjectShare', 'project-1', options)).resolves.toEqual({ ok: false, cancelled: true })
    expect(state.dialog.showSaveDialog).not.toHaveBeenCalled()
    expect(state.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Review project share scope',
      detail: expect.stringContaining('external data'), defaultId: 0
    }))
    expect(state.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining('4 eligible unselected managed files') }))
    state.dialog.showMessageBox.mockResolvedValue({ response: 1 })
    state.dialog.showSaveDialog.mockResolvedValue({ canceled: true })
    await expect(invoke('exportProjectShare', 'project-1', options)).resolves.toEqual({ ok: false, cancelled: true })
    expect(await readdir(root)).toEqual([])
    state.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: path })
    await expect(invoke('exportProjectShare', 'project-1', options)).resolves.toEqual({ ok: true, path })
    expect(await readFile(path, 'utf8')).toBe(verifiedText)
    await expect(invoke('exportProjectShare', 'project-1', options)).resolves.toMatchObject({ ok: false })
    expect(await readFile(path, 'utf8')).toBe(verifiedText)
    expect(await readdir(root)).toEqual(['note.sfproj'])
  })

  it('fails verification or size checks before any confirmation or destination selection', async () => {
    const engine = mockEngine()
    register(engine)
    const root = await temporaryRoot()
    const invalid = join(root, 'invalid.sfproj')
    await writeFile(invalid, 'bad manifest')
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [invalid] })
    await expect(invoke('importProjectShare')).resolves.toMatchObject({ ok: false, message: 'Invalid share manifest' })
    expect(state.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(engine.restoreProjectShare).not.toHaveBeenCalled()
    await writeFile(invalid, 'x'.repeat(1025))
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [invalid] })
    await expect(invoke('importProjectShare')).resolves.toMatchObject({ ok: false, message: expect.stringContaining('oversized') })
    expect(engine.previewProjectShareImport).toHaveBeenCalledTimes(1)
  })

  it('imports the exact verified bytes after explicit duplicate confirmation and native destination selection', async () => {
    const engine = mockEngine('same-package')
    register(engine)
    const root = await temporaryRoot()
    const path = join(root, 'note.sfproj')
    await writeFile(path, verifiedText)
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] })
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(invoke('importProjectShare')).resolves.toEqual({ ok: false, cancelled: true })
    expect(engine.restoreProjectShare).not.toHaveBeenCalled()
    expect(state.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Verified project share · read-only preview',
      detail: expect.stringContaining('same package'),
      buttons: ['Cancel', 'Confirm duplicate copy and choose location']
    }))
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] }).mockResolvedValueOnce({ canceled: true })
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(invoke('importProjectShare')).resolves.toEqual({ ok: false, cancelled: true })
    expect(engine.restoreProjectShare).not.toHaveBeenCalled()
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] }).mockResolvedValueOnce({ canceled: false, filePaths: [root] })
    state.dialog.showMessageBox.mockImplementationOnce(async () => {
      await writeFile(path, 'changed after preview')
      return { response: 1 }
    })
    await expect(invoke('importProjectShare')).resolves.toMatchObject({ ok: true, studiesLoaded: 2, project: { id: 'new-project-id' } })
    expect(engine.restoreProjectShare).toHaveBeenCalledWith(verifiedText, root, { allowDuplicate: true })
    expect(state.dialog.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'Independent project copy imported', detail: expect.stringContaining('Local project: new-project-id')
    }))
  })

  it('does not pass duplicate authorization for an ordinary same-origin revision', async () => {
    const engine = mockEngine('same-origin')
    register(engine)
    const root = await temporaryRoot()
    const path = join(root, 'note.sfproj')
    await writeFile(path, verifiedText)
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] }).mockResolvedValueOnce({ canceled: false, filePaths: [root] })
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(invoke('importProjectShare')).resolves.toMatchObject({ ok: true })
    expect(engine.restoreProjectShare).toHaveBeenCalledWith(verifiedText, root, { allowDuplicate: false })
  })
})
