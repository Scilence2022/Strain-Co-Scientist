import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KnowledgeEntries } from '../src/main/knowledge/KnowledgeEntries'
import { LiteratureLibrary } from '../src/main/reference/LiteratureLibrary'
import { importProjectArchive, serializeProjectArchive } from '../src/main/memory/ProjectArchive'
import { Store } from '../src/main/memory/Store'
import { campaign, design } from './fixtures'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

const cleanup: { stores: Store[]; roots: string[] } = { stores: [], roots: [] }

async function makeRoot() {
  const root = await mkdtemp(join(tmpdir(), 'strain-p1-sqlite-'))
  cleanup.roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(cleanup.stores.splice(0).map((s) => s.close()))
  await Promise.all(cleanup.roots.splice(0).map((r) => rm(r, { recursive: true, force: true })))
})

describe('SQLite WAL+FTS5 storage and portable .scs project archives (P1.4)', () => {
  it('migrates an older search index and reconciles knowledge files on reopen', async () => {
    const root = await makeRoot()
    const initial = new Store(root)
    cleanup.stores.push(initial)
    initial.upsertCampaign(campaign('study'))
    initial.upsertDesign({ ...design('record-01', 'study'), title: '质量校验记录', summary: '这是秋季样本。' })
    initial.upsertDesign({ ...design('record-02', 'study'), title: '质量校准与准验记录' })
    await initial.flush()
    const knowledge = new KnowledgeEntries(initial)
    const [saved] = await knowledge.save('study', {
      statement: 'Calibration record', kind: 'finding', status: 'refuted', refutation: 'Superseded', sources: []
    })
    await knowledge.saveShared({ statement: 'Legacy copy', kind: 'lesson', status: 'active', tier: 'lab', sources: [] })
    await initial.close()

    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
    const db = new DatabaseSync(join(root, 'strain-co-scientist.db'))
    try {
      db.exec(`
        DROP TABLE search_fts;
        CREATE VIRTUAL TABLE search_fts USING fts5(record_id UNINDEXED, kind UNINDEXED, campaign_id UNINDEXED,
          campaign_title UNINDEXED, title, body, tokenize='unicode61');
        PRAGMA user_version = 0;
      `)
    } finally {
      db.close()
    }
    await writeFile(join(root, 'campaigns', 'study', 'knowledge', 'entries.json'),
      JSON.stringify([{ ...saved, statement: 'Calibration 质量校验' }]))
    await rm(join(root, 'shared-knowledge', 'entries.json'))

    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.searchGlobal('质量校验')).toHaveLength(2)
    expect(reopened.searchGlobal('校准验')).toEqual([])
    expect(reopened.searchGlobal('record-01')).toMatchObject([{ recordId: 'record-01' }])
    expect(reopened.searchGlobal('秋季样本')).toMatchObject([{ snippet: '这是[秋季样本]。' }])
    expect(reopened.searchGlobal('质量校验', { kind: 'knowledge', limit: 1 })).toMatchObject([
      { recordId: saved.id, knowledgeStatus: 'refuted', knowledgeTier: 'project' }
    ])
    expect(reopened.searchGlobal('Legacy copy')).toEqual([])
    await writeFile(join(root, 'campaigns', 'study', 'knowledge', 'entries.json'), '{')
    await expect(reopened.rebuildSearchIndex()).rejects.toThrow('Could not read knowledge entries')
    expect(reopened.searchGlobal('质量校验')).toHaveLength(2)
  })

  it('persists campaigns in SQLite, survives snapshot.json removal, and supports cross-project FTS5 search', async () => {
    const root = await makeRoot()
    const store = new Store(root)
    cleanup.stores.push(store)
    expect(store.sqliteEnabled).toBe(true)

    const c1 = campaign('proj1')
    c1.title = 'Mevalonate production'
    const c2 = campaign('proj2')
    c2.title = 'Shikimate optimization'
    store.upsertCampaign(c1)
    store.upsertCampaign(c2)
    store.upsertDesign({
      ...design('d1', 'proj1'),
      title: 'Overexpress mvaE and mvaS',
      mechanism: 'Increases HMG-CoA flux toward mevalonate'
    })
    store.upsertDesign({
      ...design('d2', 'proj2'),
      title: 'Feedback-resistant aroG variant',
      mechanism: 'Relieves aromatic amino acid repression in shikimate pathway'
    })
    await store.flush()

    const entries = new KnowledgeEntries(store)
    await entries.saveShared({
      statement: 'High HMG-CoA accumulation is cytotoxic in E. coli',
      kind: 'constraint',
      status: 'active',
      tier: 'chassis',
      host: 'ecoli',
      sources: []
    })

    // Confirm SQLite database file exists and cross-project FTS5 finds both design and shared knowledge.
    expect((await stat(join(root, 'strain-co-scientist.db'))).isFile()).toBe(true)
    const hits = store.searchGlobal('HMG-CoA')
    expect(hits).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'design', campaignId: 'proj1', owner: { kind: 'study', id: 'proj1' } }),
      expect.objectContaining({ kind: 'knowledge', campaignId: '__shared__', owner: { kind: 'shared' } })
    ]))

    // Verify storage stats, FTS5 rebuild, and SQLite VACUUM compaction.
    const stats = await store.getStorageStats()
    expect(stats.campaignCount).toBe(2)
    expect(stats.ftsIndexedRows).toBeGreaterThanOrEqual(3)
    expect(stats.diskUsage.sqliteBytes).toBeGreaterThan(0)
    expect(stats.diskUsage.totalBytes).toBeGreaterThanOrEqual(stats.diskUsage.sqliteBytes)

    const rebuilt = await store.rebuildSearchIndex()
    expect(rebuilt.ok).toBe(true)
    expect(rebuilt.campaignsIndexed).toBe(2)
    expect(rebuilt.knowledgeEntriesIndexed).toBe(1)
    expect(rebuilt.totalIndexedRows).toBeGreaterThanOrEqual(3)
    expect(store.searchGlobal('HMG-CoA').length).toBeGreaterThanOrEqual(2)

    const compacted = await store.compactDatabase()
    expect(compacted.ok).toBe(true)
    expect(compacted.afterBytes).toBeGreaterThan(0)

    // Remove snapshot.json on disk and confirm SQLite reloads the full campaign seamlessly.
    await rm(join(root, 'campaigns', 'proj1', 'snapshot.json'))
    await store.close()

    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.getCampaign('proj1')?.title).toBe('Mevalonate production')
    expect(reopened.getDesign('proj1', 'd1')?.title).toBe('Overexpress mvaE and mvaS')
  })

  it('exports and imports a portable .scs archive with rebased IDs, knowledge, and bibliography', async () => {
    const root = await makeRoot()
    const store = new Store(root)
    cleanup.stores.push(store)
    const knowledge = new KnowledgeEntries(store)
    const literature = new LiteratureLibrary(store)

    const c = campaign('orig1')
    c.title = 'Lycopene Chassis Study'
    store.upsertCampaign(c)
    store.recordUsage(c.id, 'generation', { inputTokens: 11, outputTokens: 2, cacheReadTokens: 4 })
    store.recordUsage(c.id, 'generation', { inputTokens: 13, outputTokens: 4, cacheCreationTokens: 3 })
    store.recordUsage(c.id, 'reflection', { inputTokens: 7, outputTokens: 1 })
    store.upsertDesign({ ...design('d1', 'orig1'), title: 'Balance idi and dxs' })
    store.addResult({
      id: 'r1',
      campaignId: 'orig1',
      designId: 'd1',
      createdAt: 10,
      outcome: 'confirmed',
      status: 'recorded',
      author: 'Scientist',
      observations: 'Lycopene titer doubled'
    })
    await store.flush()
    await knowledge.save('orig1', {
      statement: 'Excess dxs overexpression causes growth lag',
      kind: 'finding',
      status: 'active',
      sources: [{ kind: 'design', id: 'd1' }]
    })
    await literature.save('orig1', {
      title: 'MEP pathway balancing for lycopene',
      doi: '10.1000/lycopene',
      year: 2024
    })

    const { filename, contents } = await serializeProjectArchive(store, knowledge, literature, 'orig1')
    expect(filename).toBe('lycopene-chassis-study.scs')

    const imported = await importProjectArchive(store, knowledge, literature, contents)
    expect(imported.campaign.id).not.toBe('orig1')
    expect(imported.campaign.title).toBe('Lycopene Chassis Study')
    expect(imported.knowledgeEntries).toBe(1)
    expect(imported.literatureRecords).toBe(1)

    const snap = store.getSnapshot(imported.campaign.id)!
    expect(snap.designs).toHaveLength(1)
    expect(snap.designs[0].campaignId).toBe(imported.campaign.id)
    expect(snap.results[0].campaignId).toBe(imported.campaign.id)
    expect(snap.usage).toMatchObject({
      calls: 3, inputTokens: 31, outputTokens: 7, cacheReadTokens: 4, cacheCreationTokens: 3,
      byAgent: { generation: { calls: 2 }, reflection: { calls: 1 } }
    })
    expect((await knowledge.list(imported.campaign.id))[0].statement).toContain('Excess dxs')
    expect((await literature.list(imported.campaign.id))[0].doi).toBe('10.1000/lycopene')

    const legacy = JSON.parse(contents)
    delete legacy.snapshot.usage.inputTokens
    const { campaign: legacyCopy } = await importProjectArchive(store, knowledge, literature, JSON.stringify(legacy))
    expect(store.getUsage(legacyCopy.id)).toEqual(snap.usage)

    const directory = store.projectDirectory(imported.campaign.id)
    await store.deleteProject(imported.campaign.id, false)
    expect((await stat(join(directory, 'snapshot.json'))).isFile()).toBe(true)
    expect(store.getSnapshot(imported.campaign.id)).toBeNull()

    await expect(importProjectArchive(store, knowledge, literature, '{"bad":true}'))
      .rejects.toThrow('Strain Co-Scientist archive format')
  })

  it('returns project ownership for a knowledge hit with global and study-filtered search', async () => {
    const store = new Store(await makeRoot())
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Project fixture', productTarget: 'Demo' })
    const study = store.upsertCampaign({ ...campaign('study'), projectId: project.id })
    const knowledge = new KnowledgeEntries(store)
    const [entry] = await knowledge.save(project.id, { statement: 'Project-only fixture evidence', kind: 'finding', status: 'active', sources: [] })
    for (const campaignId of [undefined, study.id]) {
      expect(store.searchGlobal('fixture evidence', { campaignId })).toEqual([
        expect.objectContaining({ recordId: entry.id, kind: 'knowledge', owner: { kind: 'project', id: project.id } })
      ])
    }
  })

  it('imports into a separate project without rewriting the source study or its archive references', async () => {
    const root = await makeRoot()
    const store = new Store(root)
    cleanup.stores.push(store)
    const knowledge = new KnowledgeEntries(store)
    const literature = new LiteratureLibrary(store)
    const project = await store.createProject({ title: 'Source project', productTarget: 'Demo' })
    const source = store.upsertCampaign({
      ...campaign('archive-source'), title: 'Source study', projectId: project.id, parentStudyId: 'source-parent',
      researchType: 'enzyme', researchTarget: 'Aspartokinase', objective: 'increase-enzyme-activity',
      labContext: { metric: 'activity', unit: 'U/mg', referenceSample: 'Reference enzyme' }
    })
    await store.flush()
    const sourcePath = join(project.folderPath, 'studies', source.studyFolderName!, 'study.json')
    const before = await readFile(sourcePath, 'utf8')
    await literature.save(source.id, { title: 'Source reference' })

    const { contents } = await serializeProjectArchive(store, knowledge, literature, source.id)
    const { campaign: copy } = await importProjectArchive(store, knowledge, literature, contents)
    expect(copy).toMatchObject({ projectId: copy.id, title: source.title })
    expect(copy).toMatchObject({
      researchType: source.researchType, researchTarget: source.researchTarget,
      objective: source.objective, labContext: source.labContext
    })
    expect(copy.studyFolderName).toBeUndefined()
    expect(copy.parentStudyId).toBeUndefined()
    expect(store.projectDirectory(copy.id)).not.toBe(project.folderPath)
    expect(await readFile(sourcePath, 'utf8')).toBe(before)
    expect(await literature.list(copy.id)).toHaveLength(1)
    await literature.save(copy.id, { title: 'Copy-only reference' })
    expect(await literature.list(source.id)).toHaveLength(1)

    await store.close()
    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.getCampaign(copy.id)?.projectId).toBe(copy.id)
    expect(reopened.getCampaign(source.id)?.projectId).toBe(project.id)
  })

  it('rejects malformed collections without leaving a project and rolls back a failed restore', async () => {
    const root = await makeRoot()
    const store = new Store(root)
    cleanup.stores.push(store)
    const knowledge = new KnowledgeEntries(store)
    const literature = new LiteratureLibrary(store)
    store.upsertCampaign(campaign('original'))
    await store.flush()
    await literature.save('original', { title: 'Synthetic reference' })
    const { contents } = await serializeProjectArchive(store, knowledge, literature, 'original')
    const malformed = JSON.parse(contents)
    malformed.snapshot.events = {}
    await expect(importProjectArchive(store, knowledge, literature, JSON.stringify(malformed)))
      .rejects.toThrow('archive format')
    expect(store.listProjects().map((p) => p.id)).toEqual(['original'])

    const incompleteEntry = JSON.parse(contents)
    incompleteEntry.knowledgeEntries = [{ id: 'incomplete', statement: 'Incomplete record' }]
    await expect(importProjectArchive(store, knowledge, literature, JSON.stringify(incompleteEntry)))
      .rejects.toThrow('knowledgeEntries.0')
    const incompleteDesign = JSON.parse(contents)
    incompleteDesign.snapshot.designs = [{ id: 'incomplete' }]
    await expect(importProjectArchive(store, knowledge, literature, JSON.stringify(incompleteDesign)))
      .rejects.toThrow('snapshot.designs.0')
    expect(store.listProjects().map((p) => p.id)).toEqual(['original'])

    vi.spyOn(store, 'withLiteratureDirectory').mockRejectedValueOnce(new Error('Disk is full'))
    await expect(importProjectArchive(store, knowledge, literature, contents)).rejects.toThrow('Disk is full')
    expect(store.listProjects().map((p) => p.id)).toEqual(['original'])
    expect(store.listCampaigns().map((c) => c.id)).toEqual(['original'])
    expect(await readdir(join(root, 'campaigns'))).toEqual(['original'])
  })

})
