import { describe, expect, it, vi } from 'vitest'
import type { Engine } from '../src/main/engine/Engine'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<unknown>>(),
  nativeTheme: { themeSource: 'dark' },
  dialog: { showOpenDialog: vi.fn() }
}))
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: (...args: any[]) => Promise<unknown>) => state.handlers.set(name, handler) },
  BrowserWindow: { getFocusedWindow: () => undefined, getAllWindows: () => [] },
  dialog: state.dialog,
  nativeTheme: state.nativeTheme
}))
import { registerIpc } from '../src/main/ipc'

describe('privileged IPC boundary', () => {
  it('rejects an untrusted sender before accessing the engine', async () => {
    const getSettings = vi.fn()
    registerIpc({ getSettings } as unknown as Engine, () => false)
    await expect(state.handlers.get('getSettings')!({})).rejects.toThrow('Untrusted IPC sender')
    expect(getSettings).not.toHaveBeenCalled()
  })

  it('updates the native theme only for a trusted request with a supported theme', async () => {
    state.nativeTheme.themeSource = 'dark'
    registerIpc({} as Engine, () => false)
    await expect(state.handlers.get('setNativeTheme')!({}, 'light')).rejects.toThrow('Untrusted IPC sender')
    expect(state.nativeTheme.themeSource).toBe('dark')

    registerIpc({} as Engine, () => true)
    const setNativeTheme = state.handlers.get('setNativeTheme')!
    await expect(setNativeTheme({}, 'system')).rejects.toThrow('Invalid setNativeTheme request')
    expect(state.nativeTheme.themeSource).toBe('dark')
    await setNativeTheme({}, 'light')
    expect(state.nativeTheme.themeSource).toBe('light')
    await setNativeTheme({}, 'dark')
    expect(state.nativeTheme.themeSource).toBe('dark')
  })

  it('accepts the default or a bounded integer limit for automatic literature collection', async () => {
    const collect = vi.fn()
    registerIpc({ literature: { collect } } as unknown as Engine, () => true)
    const handler = state.handlers.get('collectLiterature')!
    for (const limit of [0, 30.5, 101, '30']) {
      await expect(handler({}, 'campaign1', ' graph reading ', limit)).rejects.toThrow('Invalid collectLiterature request')
    }
    expect(collect).not.toHaveBeenCalled()
    await handler({}, 'campaign1', ' graph reading ')
    expect(collect).toHaveBeenLastCalledWith('campaign1', 'graph reading', undefined)
    await handler({}, 'campaign1', ' graph reading ', 100)
    expect(collect).toHaveBeenLastCalledWith('campaign1', 'graph reading', 100)
  })

  it('imports selected documents and waits for their knowledge index before returning', async () => {
    state.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/tmp/notes.md'] })
    const imported = { records: [], added: 1, updated: 0, duplicates: 0, unrecognized: 0, failed: 0 }
    const importFiles = vi.fn(async () => imported)
    const index = vi.fn(async () => {})
    const status = { total: 1, indexed: 1, unreadable: 0 }
    const search = vi.fn(async () => ({ matches: [], status }))
    registerIpc({ literature: { import: importFiles }, fullText: { index, search } } as unknown as Engine, () => true)

    await expect(state.handlers.get('importLiterature')!({}, 'project1', null)).resolves.toEqual({
      ...imported, fullText: status
    })
    expect(importFiles).toHaveBeenCalledWith('project1', ['/tmp/notes.md'], undefined)
    expect(index).toHaveBeenCalledWith('project1')
    expect(search).toHaveBeenCalledWith('project1', '')
    expect(index.mock.invocationCallOrder[0]).toBeGreaterThan(importFiles.mock.invocationCallOrder[0])
    expect(state.dialog.showOpenDialog).toHaveBeenCalledWith(expect.objectContaining({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF / TXT / Markdown / XML', extensions: ['pdf', 'txt', 'md', 'markdown', 'xml'] }]
    }))
  })

  it('rejects invalid inputs before mutating campaign data', async () => {
    const deleteCampaign = vi.fn()
    const searchLiteratureFullText = vi.fn()
    registerIpc({ deleteCampaign, fullText: { search: searchLiteratureFullText } } as unknown as Engine, () => true)
    await expect(state.handlers.get('deleteCampaign')!({}, '../escape')).rejects.toThrow('Invalid deleteCampaign request')
    expect(deleteCampaign).not.toHaveBeenCalled()
    await state.handlers.get('deleteCampaign')!({}, 'campaign1')
    expect(deleteCampaign).toHaveBeenCalledWith('campaign1')
    await expect(state.handlers.get('searchLiteratureFullText')!({}, 'campaign1', ` ${'x'.repeat(301)} `))
      .rejects.toThrow('Invalid searchLiteratureFullText request')
    expect(searchLiteratureFullText).not.toHaveBeenCalled()
    await state.handlers.get('searchLiteratureFullText')!({}, 'campaign1', ' ldhA ')
    expect(searchLiteratureFullText).toHaveBeenCalledWith('campaign1', 'ldhA')

    const save = vi.fn()
    registerIpc({ knowledge: { save } } as unknown as Engine, () => true)
    const entry = { statement: 'Promoter X is silent in chassis Y', kind: 'negative-result', status: 'active', sources: [] }
    await expect(state.handlers.get('saveKnowledgeEntry')!({}, 'campaign1', { ...entry, status: 'refuted' }, null))
      .rejects.toThrow('Invalid saveKnowledgeEntry request')
    await expect(state.handlers.get('saveKnowledgeEntry')!({}, '../escape', entry, null)).rejects.toThrow('Invalid saveKnowledgeEntry request')
    expect(save).not.toHaveBeenCalled()
    await state.handlers.get('saveKnowledgeEntry')!({}, 'campaign1', entry, null)
    expect(save).toHaveBeenCalledWith('campaign1', entry, undefined)
    await state.handlers.get('saveKnowledgeEntry')!({}, 'campaign1', entry, 'entry1')
    expect(save).toHaveBeenLastCalledWith('campaign1', entry, 'entry1')

    const listProposals = vi.fn()
    const removeProposal = vi.fn()
    registerIpc({ knowledgeProposals: { list: listProposals, remove: removeProposal } } as unknown as Engine, () => true)
    await expect(state.handlers.get('listKnowledgeProposals')!({}, '../escape')).rejects.toThrow('Invalid listKnowledgeProposals request')
    await expect(state.handlers.get('removeKnowledgeProposal')!({}, 'campaign1', '../escape')).rejects.toThrow('Invalid removeKnowledgeProposal request')
    expect(listProposals).not.toHaveBeenCalled()
    expect(removeProposal).not.toHaveBeenCalled()
    await state.handlers.get('removeKnowledgeProposal')!({}, 'campaign1', 'proposal1')
    expect(removeProposal).toHaveBeenCalledWith('campaign1', 'proposal1')
  })

  it('passes the study ID through the flag design IPC handler', async () => {
    const flagDesign = vi.fn()
    registerIpc({ flagDesign } as unknown as Engine, () => true)
    const handler = state.handlers.get('flagDesign')!
    await expect(handler({}, 'design1', true)).rejects.toThrow('Invalid flagDesign request')
    expect(flagDesign).not.toHaveBeenCalled()
    await handler({}, 'study1', 'design1', true)
    expect(flagDesign).toHaveBeenCalledWith('study1', 'design1', true)
  })

  it('exposes system storage status, maintenance channels, and validates simulation sidecar test payloads', async () => {
    const getSystemStatus = vi.fn(async () => ({
      storageBackend: 'sqlite',
      sqliteEnabled: true,
      nodeVersion: '22.16.0',
      credentialEncryptionAvailable: true,
      dataDirectory: '/tmp/scs-data',
      campaignCount: 2,
      ftsIndexedRows: 12,
      diskUsage: { sqliteBytes: 4096, campaignsBytes: 2048, totalBytes: 8192 }
    }))
    const getMcpServerStatus = vi.fn(() => ({
      enabled: true, running: true, allowWrite: false, url: 'http://127.0.0.1:3927/mcp', toolCount: 4
    }))
    const rebuildSearchIndex = vi.fn(async () => ({
      ok: true, campaignsIndexed: 2, knowledgeEntriesIndexed: 1, totalIndexedRows: 12, message: 'Rebuilt'
    }))
    const compactStorage = vi.fn(async () => ({
      ok: true, beforeBytes: 4096, afterBytes: 4096, message: 'Compacted'
    }))
    const testSimulationSidecar = vi.fn(async () => ({ ok: true, pythonCommand: 'python3', message: 'COBRApy ready' }))
    const installSimulationSidecar = vi.fn(async () => ({
      ok: true,
      pythonCommand: '/tmp/scs-data/sidecar-venv/bin/python',
      cobraVersion: '0.29.1',
      message: 'COBRApy 0.29.1 ready.'
    }))
    registerIpc(
      { getSystemStatus, getMcpServerStatus, rebuildSearchIndex, compactStorage, testSimulationSidecar, installSimulationSidecar } as unknown as Engine,
      () => true
    )

    await expect(state.handlers.get('getSystemStatus')!({})).resolves.toMatchObject({
      storageBackend: 'sqlite',
      sqliteEnabled: true,
      nodeVersion: '22.16.0',
      ftsIndexedRows: 12
    })
    await expect(state.handlers.get('getMcpServerStatus')!({})).resolves.toMatchObject({ running: true, toolCount: 4 })
    await expect(state.handlers.get('rebuildSearchIndex')!({})).resolves.toMatchObject({ ok: true, campaignsIndexed: 2 })
    await expect(state.handlers.get('compactStorage')!({})).resolves.toMatchObject({ ok: true })
    await expect(state.handlers.get('testSimulationSidecar')!({}, { enabled: 'yes' }))
      .rejects.toThrow('Invalid testSimulationSidecar request')
    expect(testSimulationSidecar).not.toHaveBeenCalled()

    await state.handlers.get('testSimulationSidecar')!({}, { enabled: true, pythonCommand: 'python3' })
    expect(testSimulationSidecar).toHaveBeenCalledWith({ enabled: true, pythonCommand: 'python3' })

    await expect(state.handlers.get('installSimulationSidecar')!({}, { enabled: 'yes' }))
      .rejects.toThrow('Invalid installSimulationSidecar request')
    expect(installSimulationSidecar).not.toHaveBeenCalled()

    await expect(state.handlers.get('installSimulationSidecar')!({}, { enabled: true })).resolves.toMatchObject({
      ok: true,
      cobraVersion: '0.29.1'
    })
    expect(installSimulationSidecar).toHaveBeenCalledWith({ enabled: true })
    expect(state.handlers.has('pickSimulationPythonFile')).toBe(true)
  })

  it('validates study-tree moves and project strain/plasmid records before they reach the engine', async () => {
    const updateStudyParent = vi.fn(async (studyId: string, parentId: string | null) => ({ id: studyId, parentStudyId: parentId }))
    const saveStrain = vi.fn(async () => [])
    const savePlasmid = vi.fn(async () => [])
    const removePlasmid = vi.fn(async () => [])
    registerIpc({ updateStudyParent, assets: { saveStrain, savePlasmid, removePlasmid } } as unknown as Engine, () => true)

    // A study moves under a parent or to the top level (null); nothing else is accepted.
    for (const args of [['../escape', 'campaign1'], ['campaign1', undefined], ['campaign1', ''], ['campaign1', 7]]) {
      await expect(state.handlers.get('updateStudyParent')!({}, ...args)).rejects.toThrow('Invalid updateStudyParent request')
    }
    expect(updateStudyParent).not.toHaveBeenCalled()
    await state.handlers.get('updateStudyParent')!({}, 'campaign1', null)
    expect(updateStudyParent).toHaveBeenLastCalledWith('campaign1', null)
    await state.handlers.get('updateStudyParent')!({}, 'campaign1', 'study-2')
    expect(updateStudyParent).toHaveBeenLastCalledWith('campaign1', 'study-2')

    const strain = { name: 'SCU-01', plasmidIds: [], source: { kind: 'custom', origin: 'Lab stock' } }
    for (const bad of [
      { ...strain, name: '   ' },
      { ...strain, source: { kind: 'study' } },
      { ...strain, source: { kind: 'custom', origin: '' } },
      { ...strain, source: { kind: 'vendor', origin: 'X' } },
      { ...strain, plasmidIds: 'p1' }
    ]) {
      await expect(state.handlers.get('saveProjectStrain')!({}, 'project1', bad, null)).rejects.toThrow('Invalid saveProjectStrain request')
    }
    await expect(state.handlers.get('saveProjectStrain')!({}, '../escape', strain, null)).rejects.toThrow('Invalid saveProjectStrain request')
    expect(saveStrain).not.toHaveBeenCalled()
    await state.handlers.get('saveProjectStrain')!({}, 'project1', { ...strain, name: ' SCU-01 ' }, 'strain1')
    expect(saveStrain).toHaveBeenLastCalledWith('project1', strain, 'strain1')
    const cited = { ...strain, source: { kind: 'study', studyId: 'study-1', designId: 'design-1' } }
    await state.handlers.get('saveProjectStrain')!({}, 'project1', cited, null)
    expect(saveStrain).toHaveBeenLastCalledWith('project1', cited, undefined)

    await expect(state.handlers.get('savePlasmid')!({}, 'project1', { name: 'p1', source: { kind: 'study', studyId: '../x' } }, null))
      .rejects.toThrow('Invalid savePlasmid request')
    expect(savePlasmid).not.toHaveBeenCalled()
    const plasmid = { name: 'pET-28a', selectionMarker: 'kanR', source: { kind: 'custom', origin: 'Addgene' } }
    await state.handlers.get('savePlasmid')!({}, 'project1', plasmid, null)
    expect(savePlasmid).toHaveBeenCalledWith('project1', plasmid, undefined)
    await state.handlers.get('removePlasmid')!({}, 'project1', 'p1')
    expect(removePlasmid).toHaveBeenCalledWith('project1', 'p1')
    await expect(state.handlers.get('removeProjectStrain')!({}, 'project1', '../escape')).rejects.toThrow('Invalid removeProjectStrain request')
  })
})
