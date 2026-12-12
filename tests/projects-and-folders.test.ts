import { existsSync, promises as fs } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../src/main/memory/Store'
import { SqliteStorage } from '../src/main/memory/SqliteStorage'
import { KnowledgeEntries } from '../src/main/knowledge/KnowledgeEntries'
import { LiteratureLibrary } from '../src/main/reference/LiteratureLibrary'
import { createAppStore } from '../src/renderer/src/store/useStore'
import type { EngineEvent, PreloadBridge } from '../src/shared/ipc'
import { DEFAULT_SETTINGS, type Project } from '../src/shared/domain'
import { campaign, snapshot } from './fixtures'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const cleanup: { dirs: string[]; stores: Store[] } = { dirs: [], stores: [] }

afterEach(async () => {
  vi.restoreAllMocks()
  for (const store of cleanup.stores.splice(0)) {
    await store.close()
  }
  for (const dir of cleanup.dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function makeTempDir(prefix = 'scs-projects-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  cleanup.dirs.push(dir)
  return dir
}

describe('independent project folders and multi-study architecture', () => {
  it('recovers the newer portable snapshot when its SQLite update failed', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Project', productTarget: 'Demo' })
    const study = store.upsertCampaign({ ...campaign('study'), projectId: project.id })
    await store.flush()
    const before = store.getSnapshot(study.id)!

    const index = vi.spyOn(SqliteStorage.prototype, 'upsertCampaignSnapshot')
      .mockImplementationOnce(() => { throw new Error('Index unavailable') })
    store.recordUsage(study.id, 'generation', { inputTokens: 8, outputTokens: 2 })
    await expect(store.flush()).rejects.toThrow('Index unavailable')
    index.mockRestore()

    const recovered = new Store(root)
    cleanup.stores.push(recovered)
    expect(recovered.getCampaign(study.id)?.updatedAt).toBe(before.campaign.updatedAt)
    expect(recovered.getSnapshot(study.id)?.revision).toBeGreaterThan(before.revision!)
    expect(recovered.getUsage(study.id)).toMatchObject({ inputTokens: 8, outputTokens: 2, calls: 1 })
  })

  it('saves other studies when a project moves, then saves pending changes after relinking', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const moved = await store.createProject({ title: 'Moving project', productTarget: 'Demo' })
    const healthy = await store.createProject({ title: 'Other project', productTarget: 'Demo' })
    const first = store.upsertCampaign({ ...campaign('first'), projectId: moved.id })
    const second = store.upsertCampaign({ ...campaign('second'), projectId: healthy.id })
    await store.flush()
    const newPath = join(root, 'relocated')
    await rename(moved.folderPath, newPath)
    const usage = { inputTokens: 1, outputTokens: 2 }
    store.recordUsage(first.id, 'generation', usage)
    store.recordUsage(second.id, 'generation', usage)
    try {
      await expect(store.flush()).rejects.toThrow('Could not save study first')
      const otherStudy = JSON.parse(await readFile(join(healthy.folderPath, 'studies', second.studyFolderName!, 'study.json'), 'utf8'))
      expect(otherStudy.usage.calls).toBe(1)
      const knowledge = new KnowledgeEntries(store)
      await expect(knowledge.save(moved.id, { statement: 'Note', kind: 'finding', status: 'active', sources: [] }))
        .rejects.toThrow('folder is unavailable')
      expect(existsSync(moved.folderPath)).toBe(false)
      await store.attachProjectFolder(newPath)
      await store.flush()
      const firstStudy = JSON.parse(await readFile(join(newPath, 'studies', first.studyFolderName!, 'study.json'), 'utf8'))
      expect(firstStudy.usage.calls).toBe(1)
    } finally {
      if (store.getProject(moved.id)?.folderPath === moved.folderPath) await rename(newPath, moved.folderPath)
    }
  })

  it('writes separate portable snapshots for same-title studies created before a flush', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Project', productTarget: 'Demo' })
    const first = store.upsertCampaign({ ...campaign('first'), projectId: project.id })
    const second = store.upsertCampaign({ ...campaign('second'), projectId: project.id })
    await store.flush()

    expect(first.studyFolderName).not.toBe(second.studyFolderName)
    await store.deleteCampaign(first.id)
    const portable = new Store(await makeTempDir())
    cleanup.stores.push(portable)
    await portable.attachProjectFolder(project.folderPath)
    expect(portable.listCampaigns().map(({ id }) => id)).toEqual([second.id])
  })

  it('preserves a sibling manifest when an old snapshot points at the same study folder', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Project', productTarget: 'Demo' })
    const first = store.upsertCampaign({ ...campaign('first'), projectId: project.id })
    const second = store.upsertCampaign({ ...campaign('second'), projectId: project.id })
    await store.close()
    const sharedFolderName = second.studyFolderName!
    const firstPath = join(project.folderPath, 'studies', first.studyFolderName!)
    await rm(firstPath, { recursive: true })
    const sqlite = SqliteStorage.open(root)!
    const existing = sqlite.listCampaignSnapshots().find((snap) => snap.campaign.id === first.id)!
    existing.campaign.studyFolderName = sharedFolderName
    sqlite.upsertCampaignSnapshot(existing)
    sqlite.close()
    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    await reopened.deleteCampaign(first.id)
    await reopened.flush()

    const portable = new Store(await makeTempDir())
    cleanup.stores.push(portable)
    await portable.attachProjectFolder(project.folderPath)
    expect(portable.listCampaigns().map(({ id }) => id)).toEqual([second.id])
  })

  it.each(['SQLite', 'JSON'])('keeps legacy files during unlink and reopens them on request with %s storage', async (backend) => {
    if (backend === 'JSON') vi.spyOn(SqliteStorage, 'open').mockReturnValue(null)
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const first = store.upsertCampaign(campaign('legacy'))
    const second = store.upsertCampaign({ ...campaign('legacy-child'), projectId: first.id })
    const directory = store.projectDirectory(first.id)
    const knowledge = new KnowledgeEntries(store)
    await knowledge.save(first.id, { statement: 'Local example', kind: 'finding', status: 'active', sources: [] })

    await store.deleteProject(first.id, false)
    expect(await readdir(directory)).toEqual(expect.arrayContaining(['snapshot.json', 'knowledge', 'studies']))
    expect(store.listProjects()).toEqual([])
    await store.close()

    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.listProjects()).toEqual([])
    expect(reopened.listCampaigns()).toEqual([])
    expect((await reopened.attachProjectFolder(directory)).studiesLoaded).toBe(2)
    expect(reopened.listCampaigns().map(({ id }) => id).sort()).toEqual([first.id, second.id])
    expect((await new KnowledgeEntries(reopened).list(first.id))[0]?.statement).toBe('Local example')
    await reopened.close()

    const reattached = new Store(root)
    cleanup.stores.push(reattached)
    expect(reattached.listCampaigns().map(({ id }) => id).sort()).toEqual([first.id, second.id])
    await reattached.deleteProject(first.id, true)
    expect(existsSync(directory)).toBe(false)
  })

  it('scaffolds an independent human-readable project folder and stores multiple studies under studies/', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)

    const project = await store.createProject({
      title: 'L-Lysine Production',
      productTarget: 'L-lysine',
      description: 'Multi-chassis industrial strain program'
    })

    expect(existsSync(join(project.folderPath, 'project.json'))).toBe(true)
    const entries = (await readdir(project.folderPath)).sort()
    expect(entries).toEqual(['data', 'exports', 'knowledge', 'literature', 'models', 'project.json', 'studies'])

    const study1 = { ...campaign('study-cg'), projectId: project.id, title: 'C. glutamicum Precursor' }
    const study2 = { ...campaign('study-ec'), projectId: project.id, title: 'E. coli Comparison' }
    store.upsertCampaign(study1)
    store.upsertCampaign(study2)
    await store.flush()

    const studyDirs = (await readdir(join(project.folderPath, 'studies'))).sort()
    expect(studyDirs).toHaveLength(2)
    expect(studyDirs.every((d) => existsSync(join(project.folderPath, 'studies', d, 'study.json')))).toBe(true)

    // Reopen store from disk and verify project + both studies persist cleanly.
    await store.close()
    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.listProjects().map((p) => p.id)).toContain(project.id)
    expect(reopened.listCampaigns().filter((c) => c.projectId === project.id).map((c) => c.id).sort()).toEqual([
      'study-cg',
      'study-ec'
    ])
  })

  it('shares literature and knowledge across multiple studies in the same project and preserves them when one study is deleted', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const knowledge = new KnowledgeEntries(store)
    const literature = new LiteratureLibrary(store)

    const project = await store.createProject({
      title: 'Astaxanthin Biosynthesis',
      productTarget: 'astaxanthin'
    })

    const study1 = { ...campaign('study-1'), projectId: project.id, title: 'Phase 1: MVA flux' }
    const study2 = { ...campaign('study-2'), projectId: project.id, title: 'Phase 2: Tolerance' }
    store.upsertCampaign(study1)
    store.upsertCampaign(study2)
    await store.flush()

    // Add literature via Project ID (works even before or across studies) and verify Study 1 & Study 2 both see it.
    await literature.save(project.id, {
      title: 'High-titer astaxanthin synthesis in engineered yeast',
      firstAuthor: 'Zhang L',
      year: 2025,
      doi: '10.1016/j.ymben.2025.01.001'
    })
    const fromStudy1 = await literature.list(study1.id)
    const fromStudy2 = await literature.list(study2.id)
    expect(fromStudy1).toHaveLength(1)
    expect(fromStudy2).toHaveLength(1)
    expect(fromStudy2[0].title).toBe('High-titer astaxanthin synthesis in engineered yeast')
    expect(existsSync(join(project.folderPath, 'literature', 'index.json'))).toBe(true)

    // Add knowledge entry from Study 1 and verify Study 2 sees the exact same entry.
    await knowledge.save(study1.id, {
      statement: 'High beta-carotene intermediate triggers membrane stress above 15 g/L',
      kind: 'constraint',
      status: 'active',
      sources: []
    })
    const sharedKnowledge = await knowledge.list(study2.id)
    expect(sharedKnowledge).toHaveLength(1)
    expect(sharedKnowledge[0].statement).toContain('membrane stress')
    expect(existsSync(join(project.folderPath, 'knowledge', 'entries.json'))).toBe(true)

    // Delete Study 1: Project, Study 2, literature, and knowledge must all survive!
    await store.deleteCampaign(study1.id)
    expect(store.getProject(project.id)).toBeDefined()
    expect(store.listCampaigns().map((c) => c.id)).toEqual([study2.id])
    expect(await literature.list(study2.id)).toHaveLength(1)
    expect(await knowledge.list(study2.id)).toHaveLength(1)
    expect(existsSync(join(project.folderPath, 'studies', study1.studyFolderName!))).toBe(false)
    expect(existsSync(join(project.folderPath, 'studies', study2.studyFolderName!, 'study.json'))).toBe(true)
  })

  it('supports attaching an existing project folder on a fresh instance, summarizing folder contents, and safe unlink vs delete', async () => {
    const rootA = await makeTempDir('scs-a-')
    const customParent = await makeTempDir('scs-custom-')
    const storeA = new Store(rootA)
    cleanup.stores.push(storeA)
    const knowledgeA = new KnowledgeEntries(storeA)

    const project = await storeA.createProject({
      title: 'Butanol Fermentation',
      productTarget: 'n-butanol',
      folderPath: customParent
    })
    await writeFile(join(project.folderPath, 'data', 'batch01.csv'), 'time,titer\n0,0\n24,12.4\n', 'utf8')
    const study = { ...campaign('but-1'), projectId: project.id, title: 'Solvent tolerance round 1' }
    storeA.upsertCampaign(study)
    await storeA.flush()
    await knowledgeA.save(project.id, {
      statement: 'Butanol above 12 g/L inhibits growth without efflux pump upregulation',
      kind: 'finding',
      status: 'active',
      sources: []
    })

    // Check folder summary counts files accurately.
    const summary = await storeA.getProjectFolderSummary(project.id)
    expect(summary.exists).toBe(true)
    expect(summary.subfolders.find((s) => s.name === 'data')?.fileCount).toBe(1)
    expect(summary.subfolders.find((s) => s.name === 'studies')?.fileCount).toBe(1)

    // Unlink project from storeA WITHOUT deleting disk files.
    await storeA.deleteProject(project.id, false)
    expect(storeA.listProjects()).toHaveLength(0)
    expect(existsSync(join(project.folderPath, 'project.json'))).toBe(true)

    // Attach the same folder on a brand-new Store instance (simulating another workspace/machine).
    const rootB = await makeTempDir('scs-b-')
    const storeB = new Store(rootB)
    cleanup.stores.push(storeB)
    const attached = await storeB.attachProjectFolder(project.folderPath)
    expect(attached.project.id).toBe(project.id)
    expect(attached.studiesLoaded).toBe(1)
    expect(storeB.listCampaigns().map((c) => c.id)).toEqual(['but-1'])
    expect(JSON.parse(await readFile(join(project.folderPath, 'project.json'), 'utf8')).title).toBe('Butanol Fermentation')

    // Now permanently delete with deleteFiles = true.
    await storeB.deleteProject(project.id, true)
    expect(existsSync(project.folderPath)).toBe(false)
  })

  it('rejects plain folders and duplicate project or study IDs before changing files or in-memory ownership', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const plain = join(root, 'plain')
    await mkdir(plain)
    await writeFile(join(plain, 'keep.txt'), 'original')
    await expect(store.attachProjectFolder(plain)).rejects.toThrow('does not contain')
    expect(await readdir(plain)).toEqual(['keep.txt'])

    const original = await store.createProject({ title: 'Original', productTarget: 'Demo' })
    store.upsertCampaign({ ...campaign('existing-study'), projectId: original.id, title: 'Original study' })
    await store.flush()
    const copy = join(root, 'duplicate')
    await cp(original.folderPath, copy, { recursive: true })
    const metaPath = join(copy, 'project.json')
    const before = await readFile(metaPath, 'utf8')
    await expect(store.attachProjectFolder(copy)).rejects.toThrow('already open from a different folder')
    expect(await readFile(metaPath, 'utf8')).toBe(before)

    const differentId = JSON.stringify({ ...JSON.parse(before), id: 'new-project' })
    await writeFile(metaPath, differentId)
    await expect(store.attachProjectFolder(copy)).rejects.toThrow('Study ID is already registered')
    expect(await readFile(metaPath, 'utf8')).toBe(differentId)
    expect(store.getCampaign('existing-study')?.projectId).toBe(original.id)
    expect(store.listProjects().map((p) => p.folderPath)).toEqual([original.folderPath])
  })

  it('refuses to recursively delete a folder whose project marker changed', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Project', productTarget: 'Demo' })
    await writeFile(join(project.folderPath, 'data', 'keep.txt'), 'keep')
    await writeFile(join(project.folderPath, 'project.json'), JSON.stringify({ id: 'different-project' }))
    await expect(store.deleteProject(project.id, true)).rejects.toThrow('Cannot safely delete')
    expect(await readFile(join(project.folderPath, 'data', 'keep.txt'), 'utf8')).toBe('keep')
    expect(store.getProject(project.id)?.folderPath).toBe(project.folderPath)
  })

  it('leaves the visible project unchanged when its metadata edit cannot be written', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Original', productTarget: 'Demo' })
    const marker = join(project.folderPath, 'project.json')
    const original = await readFile(marker, 'utf8')
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('Disk is full'))

    await expect(store.updateProject(project.id, { title: 'Unsaved' })).rejects.toThrow('Disk is full')
    expect(store.getProject(project.id)).toEqual(project)
    expect(await readFile(marker, 'utf8')).toBe(original)

    await rename(project.folderPath, join(root, 'moved-project'))
    await expect(store.updateProject(project.id, { title: 'Still unsaved' })).rejects.toThrow('folder is unavailable')
    expect(existsSync(project.folderPath)).toBe(false)
    expect(store.getProject(project.id)).toEqual(project)
  })

  it('recovers a committed title and a cleared description when secondary caches cannot be updated', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Original', productTarget: 'Demo', description: 'Old description' })
    const registry = join(root, 'projects.json')
    const originalRegistry = await readFile(registry, 'utf8')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(SqliteStorage.prototype, 'upsertProject').mockImplementationOnce(() => { throw new Error('Index unavailable') })
    const originalRename = fs.rename.bind(fs)
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === registry) throw new Error('Registry unavailable')
      await originalRename(from, to)
    })

    const edited = await store.updateProject(project.id, { title: 'Saved on disk', description: '' })
    expect(edited.title).toBe('Saved on disk')
    expect(edited.description).toBeUndefined()
    expect(await readFile(registry, 'utf8')).toBe(originalRegistry)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('local registry'), expect.any(Error))

    await store.close()
    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.getProject(project.id)?.title).toBe('Saved on disk')
    expect(reopened.getProject(project.id)?.description).toBeUndefined()
  })

  it('loads other projects when one registered studies folder is damaged', async () => {
    const root = await makeTempDir()
    const store = new Store(root)
    cleanup.stores.push(store)
    const damaged = await store.createProject({ title: 'Damaged folder', productTarget: 'Demo' })
    const healthy = await store.createProject({ title: 'Healthy folder', productTarget: 'Demo' })
    store.upsertCampaign({ ...campaign('healthy-note'), projectId: healthy.id })
    await store.close()
    const studies = join(damaged.folderPath, 'studies')
    await rm(studies, { recursive: true })
    await writeFile(studies, 'Unexpected file')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.getProject(healthy.id)?.title).toBe('Healthy folder')
    expect(reopened.getCampaign('healthy-note')?.projectId).toBe(healthy.id)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(damaged.id), expect.any(Error))
  })

  it('keeps renderer store selectedProjectId and selectedId synchronized across multi-study projects', async () => {
    const p1: Project = {
      id: 'proj-1',
      createdAt: 100,
      updatedAt: 200,
      title: 'Lysine Program',
      productTarget: 'L-lysine',
      folderPath: '/tmp/Lysine'
    }
    const p2: Project = {
      id: 'proj-2',
      createdAt: 100,
      updatedAt: 150,
      title: 'Astaxanthin Program',
      productTarget: 'astaxanthin',
      folderPath: '/tmp/Astaxanthin'
    }
    const s1 = { ...campaign('s1'), projectId: p1.id, title: 'Study 1' }
    const s2 = { ...campaign('s2'), projectId: p1.id, title: 'Study 2' }
    const s3 = { ...campaign('s3'), projectId: p2.id, title: 'Study 3' }
    const snaps = new Map([
      ['s1', { ...snapshot('s1'), campaign: s1 }],
      ['s2', { ...snapshot('s2'), campaign: s2 }],
      ['s3', { ...snapshot('s3'), campaign: s3 }]
    ])

    const listeners: ((e: EngineEvent) => void)[] = []
    const bridge = {
      getSettings: async () => structuredClone(DEFAULT_SETTINGS),
      listProjects: async () => [p1, p2],
      listCampaigns: async () => [s1, s2, s3],
      getSnapshot: async (id: string) => snaps.get(id) ?? null,
      onEngineEvent: (handler: (e: EngineEvent) => void) => {
        listeners.push(handler)
        return () => {
          const i = listeners.indexOf(handler)
          if (i >= 0) listeners.splice(i, 1)
        }
      }
    } as unknown as PreloadBridge

    const useApp = createAppStore(() => bridge)
    await useApp.getState().init()

    expect(useApp.getState().selectedProjectId).toBe('proj-1')
    expect(useApp.getState().selectedId).toBe('s1')

    // Switching to another study in the same project keeps selectedProjectId.
    await useApp.getState().selectCampaign('s2')
    expect(useApp.getState().selectedProjectId).toBe('proj-1')
    expect(useApp.getState().selectedId).toBe('s2')

    // Switching project automatically selects that project's study.
    await useApp.getState().selectProject('proj-2')
    expect(useApp.getState().selectedProjectId).toBe('proj-2')
    expect(useApp.getState().selectedId).toBe('s3')

    // Project deleted event clears active selection cleanly.
    for (const fn of listeners) fn({ kind: 'project-deleted', projectId: 'proj-2' })
    expect(useApp.getState().projects.map((p) => p.id)).toEqual(['proj-1'])
    expect(useApp.getState().selectedProjectId).toBe('proj-1')
    expect(useApp.getState().selectedId).toBeNull()
  })
})

describe('project data protection', () => {
  it('blocks nested creation, attachment, and deletion even for unlinked folders', async () => {
    const store = new Store(await makeTempDir())
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Outer', productTarget: 'Demo' })
    const study = store.upsertCampaign({ ...campaign('parent'), projectId: project.id })
    store.upsertCampaign({ ...campaign('child'), projectId: project.id, parentStudyId: study.id })
    await store.flush()
    const folderPath = join(project.folderPath, 'studies', study.studyFolderName!, 'nested')
    await expect(store.createProject({ title: 'Nested', productTarget: 'Demo', folderPath })).rejects.toThrow('overlap')
    expect(existsSync(folderPath)).toBe(false)
    await mkdir(folderPath)
    const manifest = join(folderPath, 'project.json')
    await writeFile(manifest, JSON.stringify({ id: 'nested' }))
    await expect(store.attachProjectFolder(folderPath)).rejects.toThrow('overlap')
    await expect(store.deleteCampaign(study.id)).rejects.toThrow('another project')
    expect(store.getCampaign('child')?.parentStudyId).toBe(study.id)
    await expect(store.deleteProject(project.id, true)).rejects.toThrow('another project')
    expect(existsSync(manifest)).toBe(true)
  })

  it.each(['SQLite', 'JSON'])('retains unsaved changes on failed unlink and saves before retry with %s', async (backend) => {
    if (backend === 'JSON') vi.spyOn(SqliteStorage, 'open').mockReturnValue(null)
    const store = new Store(await makeTempDir())
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Example', productTarget: 'Demo' })
    const study = store.upsertCampaign({ ...campaign('pending'), projectId: project.id })
    await store.flush()
    store.recordUsage(study.id, 'generation', { inputTokens: 8, outputTokens: 2 })
    vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(new Error('Disk full'))
    await expect(store.deleteProject(project.id, false)).rejects.toThrow('Disk full')
    expect(store.getCampaign(study.id)).toBeDefined()
    await store.deleteProject(project.id, false)
    await store.attachProjectFolder(project.folderPath)
    expect(store.getUsage(study.id)).toMatchObject({ inputTokens: 8, outputTokens: 2 })
  })
})

it.each(['SQLite', 'JSON'])('upgrades an older standalone project on rename and preserves it after last-study deletion with %s', async (backend) => {
  if (backend === 'JSON') vi.spyOn(SqliteStorage, 'open').mockReturnValue(null)
  const root = await makeTempDir()
  const store = new Store(root)
  cleanup.stores.push(store)
  const { id } = store.upsertCampaign(campaign('older-copy'))
  await store.flush()
  await new LiteratureLibrary(store).save(id, { title: 'Archived paper' })
  const project = await store.updateProject(id, { title: 'Renamed' })
  await store.close()
  const reopened = new Store(root)
  cleanup.stores.push(reopened)
  expect(reopened.getProject(id)?.title).toBe('Renamed')
  expect(reopened.getCampaign(id)?.studyFolderName).toBeTruthy()
  await reopened.deleteCampaign(id, { keepProject: true })
  expect(await new LiteratureLibrary(reopened).list(id)).toHaveLength(1)
  await reopened.deleteProject(id, false)
  await reopened.close()
  const restart = new Store(root)
  cleanup.stores.push(restart)
  expect(restart.listProjects()).toEqual([])
  expect(await restart.attachProjectFolder(project.folderPath)).toMatchObject({ studiesLoaded: 0 })
  expect(await new LiteratureLibrary(restart).list(id)).toHaveLength(1)
})

it('can retry an interrupted project conversion without duplicating or losing the original study', async () => {
  const root = await makeTempDir()
  const store = new Store(root)
  cleanup.stores.push(store)
  const study = store.upsertCampaign(campaign('old'))
  await store.flush()
  const directory = store.projectDirectory(study.id)
  const write = fs.rename
  const failure = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === join(directory, 'project.json')) throw new Error('Cannot write manifest')
    return write(from, to)
  })
  await expect(store.updateProject(study.id, { title: 'New' })).rejects.toThrow('Cannot write manifest')
  failure.mockRestore()
  expect(existsSync(join(directory, 'snapshot.json'))).toBe(true)
  expect(await readdir(join(directory, 'studies'))).toEqual([])
  await store.updateProject(study.id, { title: 'New' })
  expect(await readdir(join(directory, 'studies'))).toHaveLength(1)
  const portable = new Store(await makeTempDir())
  cleanup.stores.push(portable)
  expect(await portable.attachProjectFolder(directory)).toMatchObject({ project: { title: 'New' }, studiesLoaded: 1 })
})
