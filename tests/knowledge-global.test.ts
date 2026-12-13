import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KnowledgeEntries } from '@main/knowledge/KnowledgeEntries'
import { SqliteStorage } from '@main/memory/SqliteStorage'
import { Store } from '@main/memory/Store'
import { LiteratureLibrary } from '@main/reference/LiteratureLibrary'
import { ipcArguments } from '@shared/validation'
import { campaign, design } from './fixtures'

vi.mock('electron', () => ({ app: {} }))

describe.each(['SQLite', 'JSON'])('global knowledge search with %s', (backend) => {
  let root: string
  let store: Store
  beforeEach(async () => {
    if (backend === 'JSON') vi.spyOn(SqliteStorage, 'open').mockReturnValue(null)
    root = await mkdtemp(join(tmpdir(), 'global-knowledge-'))
    store = new Store(root)
    expect(store.sqliteEnabled).toBe(backend === 'SQLite')
    store.upsertCampaign(campaign('primary'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await store.close()
    await rm(root, { recursive: true, force: true })
  })

  it('pages past 100 tied matches without gaps, including browsing and filtered searches', async () => {
    const ids = Array.from({ length: 126 }, (_, index) => 'doc' + String(index).padStart(3, '0'))
    for (const id of [...ids].reverse()) {
      store.upsertDesign({ ...design(id, 'primary'), title: 'Archive marker' })
    }
    await store.flush()
    for (const query of ['', 'archive mark']) {
      const pages = [0, 25, 50, 75, 100, 125, 150].map((offset) =>
        store.searchGlobal(query, { kind: 'design', offset, limit: 26 }))
      expect(pages.map((page) => page.length)).toEqual([26, 26, 26, 26, 26, 1, 0])
      expect(pages.flatMap((page) => page.slice(0, 25).map(({ recordId }) => recordId))).toEqual(ids)
    }
  })

  it('applies tier and status filters before the page boundary, preserving source brackets', async () => {
    const entries = new KnowledgeEntries(store)
    const [saved] = await entries.save('primary', {
      statement: 'Archive marker', kind: 'lesson', status: 'refuted', refutation: 'See [12] for sample [B].', sources: []
    })
    await entries.saveShared({ statement: 'Archive marker', kind: 'lesson', status: 'active', tier: 'lab', sources: [] })
    await entries.saveShared({
      statement: 'Archive marker', kind: 'lesson', status: 'retired', refutation: 'Old version',
      tier: 'chassis', host: 'custom', hostName: 'Fixture', sources: []
    })
    expect(store.searchGlobal('', { knowledgeStatus: 'refuted', limit: 1 })).toMatchObject([{ recordId: saved.id }])
    expect(store.searchGlobal('archive', { knowledgeTier: 'lab' })).toMatchObject([
      { owner: { kind: 'shared' }, knowledgeStatus: 'active' }
    ])
    expect(store.searchGlobal('archive', { knowledgeStatus: 'active', knowledgeTier: 'chassis' })).toEqual([])
    expect(store.searchGlobal('sample', { knowledgeTier: 'project' })[0].snippetParts).toEqual([
      { text: 'See [12] for ', match: false }, { text: 'sample', match: true }, { text: ' [B].', match: false }
    ])
    await entries.remove('primary', saved.id)
    expect(store.searchGlobal('sample')).toEqual([])
  })

  it('keeps all six record kinds after restart, isolates sibling studies and removes unlinked assets', async () => {
    store.upsertCampaign({ ...campaign('sibling'), projectId: 'primary' })
    store.upsertDesign({ ...design('older', 'primary'), title: 'Archive private' })
    store.upsertDesign({ ...design('other', 'sibling'), title: 'Archive 质量校验' })
    store.addReview({
      id: 'review', designId: 'other', campaignId: 'sibling', type: 'full', createdAt: 2, scores: {},
      verdict: 'pass', narrative: 'Archive review', evidence: [], author: 'Reviewer'
    })
    store.addResult({
      id: 'result', campaignId: 'sibling', designId: 'other', createdAt: 3, status: 'recorded',
      outcome: 'partial', observations: 'Archive 质量校准与准验记录', author: 'Team'
    })
    store.addMetaReview({
      id: 'roadmap', campaignId: 'sibling', engineeringScopeId: 'previous', cycle: 1, createdAt: 4,
      critiquePatterns: [], agentFeedback: {}, suggestedExperts: [], overview: { summary: 'Archive roadmap', areas: [] }
    })
    await store.flush()
    await new KnowledgeEntries(store).save('primary', {
      statement: 'Archive statement', kind: 'lesson', status: 'active', sources: []
    })
    const changed = vi.fn()
    const library = new LiteratureLibrary(store, undefined, changed)
    const [paper] = await library.save('sibling', { title: 'Archive publication' })
    await library.save('sibling', { title: 'Archive publication', firstAuthor: 'Chen' }, paper.id)
    expect(changed.mock.calls).toEqual([['primary'], ['primary']])
    await store.close()
    store = new Store(root)
    const hits = store.searchGlobal('archive', { campaignId: 'sibling' })
    expect(hits.map(({ kind }) => kind).sort()).toEqual(['design', 'knowledge', 'literature', 'result', 'review', 'roadmap'])
    expect(hits.find(({ kind }) => kind === 'literature')?.owner).toEqual({ kind: 'project', id: 'primary' })
    expect(store.searchGlobal('质量校验 ＡＲＣＨ')).toMatchObject([{ recordId: 'other' }])
    expect(store.searchGlobal('校准验')).toEqual([])
    expect(store.searchGlobal('!!!')).toEqual([])
    expect(store.searchGlobal('', { kind: 'review' })).toHaveLength(1)
    expect(store.searchGlobal('').some(({ kind }) => kind === 'review')).toBe(false)
    await store.deleteProject('primary')
    expect(store.searchGlobal('archive')).toEqual([])
  })
})

it('validates paging and entry filters at the IPC boundary', () => {
  const options = { offset: 125, limit: 26, kind: 'knowledge', knowledgeStatus: 'active', knowledgeTier: 'project' }
  expect(ipcArguments.searchGlobalKnowledge.parse(['', options])).toEqual(['', options])
  for (const invalid of [{ offset: -1 }, { offset: 0.5 }, { limit: 101 }, { knowledgeStatus: 'unknown' }, { knowledgeTier: 'unknown' }]) {
    expect(ipcArguments.searchGlobalKnowledge.safeParse(['', invalid]).success).toBe(false)
  }
})
