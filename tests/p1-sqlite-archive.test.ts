import { mkdtemp, rm, stat } from 'node:fs/promises'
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
    expect(hits.some((h) => h.kind === 'design' && h.campaignId === 'proj1')).toBe(true)
    expect(hits.some((h) => h.kind === 'knowledge' && h.campaignId === '__shared__')).toBe(true)

    // Verify storage stats, FTS5 rebuild, and SQLite VACUUM compaction.
    const stats = await store.getStorageStats()
    expect(stats.campaignCount).toBe(2)
    expect(stats.ftsIndexedRows).toBeGreaterThanOrEqual(3)
    expect(stats.diskUsage.sqliteBytes).toBeGreaterThan(0)
    expect(stats.diskUsage.totalBytes).toBeGreaterThanOrEqual(stats.diskUsage.sqliteBytes)

    const rebuilt = await store.rebuildSearchIndex(
      (cid) => entries.list(cid),
      () => entries.listShared()
    )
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
    expect((await knowledge.list(imported.campaign.id))[0].statement).toContain('Excess dxs')
    expect((await literature.list(imported.campaign.id))[0].doi).toBe('10.1000/lycopene')

    await expect(importProjectArchive(store, knowledge, literature, '{"bad":true}'))
      .rejects.toThrow('Strain Co-Scientist archive format')
  })
})
