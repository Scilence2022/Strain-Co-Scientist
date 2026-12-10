import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExperimentalResult } from '@shared/domain'
import { knowledgeCoverage, knowledgeEntryInputSchema, type KnowledgeEntry } from '@shared/knowledge'
import { Store } from '@main/memory/Store'
import { KnowledgeEntries } from '@main/knowledge/KnowledgeEntries'
import { KnowledgeProposals } from '@main/knowledge/KnowledgeProposals'
import { campaign } from './fixtures'

vi.mock('electron', () => ({ app: {} }))

const input = {
  statement: 'Promoter X does not express in chassis Y',
  kind: 'negative-result' as const,
  status: 'active' as const,
  scope: 'E. coli BL21',
  sources: [{ kind: 'result' as const, id: 'result1', note: ' No fluorescence ' }],
  notes: 'Tested twice'
}

describe('knowledge entries', () => {
  let root: string
  let store: Store
  let entries: KnowledgeEntries

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'strain-knowledge-'))
    store = new Store(root)
    for (const project of ['one', 'two']) store.upsertCampaign(campaign(project))
    await store.flush()
    entries = new KnowledgeEntries(store)
  })

  afterEach(async () => {
    await store.flush()
    await rm(root, { recursive: true, force: true })
  })

  it('stores entries per project beside the campaign and keeps creation time on edit', async () => {
    const list = await entries.save('one', input)
    const [entry] = list
    expect(list).toHaveLength(1)
    expect(entry).toMatchObject({
      statement: input.statement, kind: 'negative-result', status: 'active', scope: 'E. coli BL21', author: 'Scientist',
      sources: [{ kind: 'result', id: 'result1', note: 'No fluorescence' }], notes: 'Tested twice'
    })
    expect(entry.refutation).toBeUndefined()
    expect(await entries.list('two')).toEqual([])
    expect(JSON.parse(await readFile(join(root, 'campaigns', 'one', 'knowledge', 'entries.json'), 'utf8'))).toEqual(list)

    const updated = await entries.save('one', { ...input, status: 'refuted', refutation: 'A later batch expressed', author: 'Chen' }, entry.id)
    expect(updated[0]).toMatchObject({
      id: entry.id, createdAt: entry.createdAt, status: 'refuted', refutation: 'A later batch expressed', author: 'Chen'
    })
    expect(updated[0].updatedAt).toBeGreaterThanOrEqual(entry.updatedAt)
    expect(await new KnowledgeEntries(new Store(root)).list('one')).toEqual(updated)

    await expect(entries.save('one', input, 'missing')).rejects.toThrow('Knowledge entry not found')
    expect(await entries.remove('one', entry.id)).toEqual([])
    expect(await entries.list('one')).toEqual([])
    await expect(entries.save('two', { ...input, scope: ' ', notes: '' })).resolves.toMatchObject([
      { scope: undefined, notes: undefined }
    ])
    const [custom] = await entries.save('two', { ...input, host: 'custom', hostName: ' Lactococcus lactis ', pathwayId: 'route-a' })
    expect(custom).toMatchObject({ host: 'custom', hostName: 'Lactococcus lactis', pathwayId: 'route-a' })
    expect((await new KnowledgeEntries(new Store(root)).list('two'))[0].pathwayId).toBe('route-a')
    const edited = await entries.save('two', { ...input, host: 'scerevisiae', hostName: 'ignored' }, custom.id)
    expect(edited[0]).toMatchObject({ id: custom.id, host: 'scerevisiae' })
    expect(edited[0].hostName).toBeUndefined()
    expect(edited[0].pathwayId).toBeUndefined()
    expect(edited[1]).not.toHaveProperty('host')
    await store.deleteCampaign('one')
    await expect(entries.list('one')).rejects.toThrow('project not found')
  })

  it('requires a reason before an entry can be refuted or retired', () => {
    const base = { statement: 'Claim', kind: 'finding' as const, sources: [] }
    const valid = (value: object) => knowledgeEntryInputSchema.safeParse({ ...base, ...value }).success
    expect(valid({ status: 'active' })).toBe(true)
    expect(valid({ status: 'refuted' })).toBe(false)
    expect(valid({ status: 'retired', refutation: '  ' })).toBe(false)
    expect(valid({ status: 'refuted', refutation: 'Contradicted by batch 3' })).toBe(true)
    expect(valid({ statement: '   ' })).toBe(false)
    expect(valid({ sources: [{ kind: 'review', id: 'design1' }] })).toBe(false)
    expect(valid({ sources: [{ kind: 'design', id: '../escape' }] })).toBe(false)
    expect(valid({ status: 'active', host: 'agnostic' })).toBe(false)
    expect(valid({ status: 'active', host: 'ecoli' })).toBe(true)
    expect(valid({ status: 'active', host: 'custom' })).toBe(false)
    expect(valid({ status: 'active', host: 'custom', hostName: '  ' })).toBe(false)
    expect(valid({ status: 'active', host: 'custom', hostName: 'Mycobacterium smegmatis' })).toBe(true)
    expect(valid({ status: 'active', pathwayId: '../escape' })).toBe(false)
  })

  it('promotes using the explicit project selection and records its title', async () => {
    const project = await store.createProject({ title: 'Origin project', productTarget: 'Demo' })
    const study = store.upsertCampaign({ ...campaign('new-study'), projectId: project.id, host: { preset: 'agnostic' } })
    await store.saveProjectPlan(project.id, {
      engineering: {
        hosts: [{ id: 'host', host: { preset: 'ecoli' }, source: 'scientist', rationale: '', limitations: '' }],
        selectedHostId: 'host', pathways: []
      }
    })
    const [entry] = await entries.save(project.id, { ...input, sources: [] })
    const [chassis] = await entries.promoteToShared(project.id, entry.id, 'chassis')
    expect(chassis).toMatchObject({ tier: 'chassis', host: 'ecoli', originProjectTitle: project.title })
    const [lab] = await entries.promoteToShared(study.id, entry.id, 'lab')
    expect(lab).toMatchObject({ tier: 'lab', originProjectTitle: project.title })
  })

  it('keeps agent proposals apart from entries and skips ones the project already records', async () => {
    const proposals = new KnowledgeProposals(store, entries)
    const sources = [{ kind: 'design' as const, id: 'design1' }, { kind: 'result' as const, id: 'result1' }]
    await entries.save('one', { ...input, statement: 'ldhA is essential in M9' })

    const first = await proposals.add('one', { designId: 'design1', reviewId: 'review1', sources, host: 'custom', hostName: ' Mycobacterium ' }, [
      { statement: 'ldhA knockout lowers lactate', kind: 'negative-result', scope: 'M9', notes: 'Batch A' },
      { statement: 'ldhA is essential in M9', kind: 'constraint', scope: input.scope },
      { statement: '  ', kind: 'lesson' }
    ])
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({
      reviewId: 'review1', designId: 'design1', statement: 'ldhA knockout lowers lactate', kind: 'negative-result',
      scope: 'M9', notes: 'Batch A', sources, host: 'custom', hostName: 'Mycobacterium'
    })
    expect(await proposals.list('two')).toEqual([])
    expect(await entries.list('one')).toHaveLength(1)

    // A repeated calibration review of the same results adds only what is new.
    expect(await proposals.add('one', {
      designId: 'design1', reviewId: 'review2', sources, host: 'custom', hostName: 'Mycobacterium'
    }, [
      { statement: 'LDHA knockout lowers lactate.', kind: 'finding', scope: 'M9' },
      { statement: 'Acetate accumulates', kind: 'finding' }
    ])).toMatchObject([{ statement: 'Acetate accumulates', reviewId: 'review2', host: 'custom' }])
    expect(await proposals.list('one')).toMatchObject([{ statement: 'Acetate accumulates' }, { statement: 'ldhA knockout lowers lactate' }])
    expect(await proposals.remove('one', first[0].id)).toMatchObject([{ statement: 'Acetate accumulates' }])
    await store.deleteCampaign('one')
    await expect(proposals.list('one')).rejects.toThrow('project not found')
  })

  it('deduplicates a conclusion within its scope and lets another pathway record the same statement', async () => {
    const proposals = new KnowledgeProposals(store, entries)
    const origin = { designId: 'design1', reviewId: 'review1', sources: [], host: 'ecoli' as const }
    const draft = { statement: 'Run had no measurable change', kind: 'finding' as const }
    await entries.save('one', { ...draft, status: 'active', sources: [], host: 'ecoli', pathwayId: 'route-a' })
    await expect(proposals.add('one', { ...origin, pathwayId: 'route-a' }, [draft])).resolves.toEqual([])
    await expect(proposals.add('one', { ...origin, pathwayId: 'route-b' }, [draft]))
      .resolves.toMatchObject([{ statement: draft.statement, pathwayId: 'route-b' }])
    await expect(proposals.add('one', { ...origin, pathwayId: 'route-b' }, [draft])).resolves.toEqual([])
  })

  it('serializes promotions by host, preserves their origin, and respects local refutations', async () => {
    const [first] = await entries.save('one', { ...input, host: 'ecoli' })
    const [second] = await entries.save('two', { ...input, host: 'scerevisiae' })
    await Promise.all([
      entries.promoteToShared('one', first.id, 'chassis'),
      entries.promoteToShared('one', first.id, 'chassis'),
      entries.promoteToShared('two', second.id, 'chassis')
    ])
    const shared = await entries.listShared()
    expect(shared.map(({ host }) => host).sort()).toEqual(['ecoli', 'scerevisiae'])
    const firstCopy = shared.find(({ host }) => host === 'ecoli')!
    expect(firstCopy.origin).toEqual({ projectId: 'one', entryId: first.id })
    expect(firstCopy.sources).toEqual([])

    const widened = await entries.promoteToShared('one', first.id, 'lab')
    expect(widened).toHaveLength(2)
    expect(widened).toContainEqual(expect.objectContaining({
      id: firstCopy.id, tier: 'lab', host: undefined, origin: firstCopy.origin
    }))
    expect(widened).toContainEqual(expect.objectContaining({ tier: 'chassis', host: 'scerevisiae' }))
    await entries.save('one', { ...input, host: 'ecoli', status: 'refuted', refutation: 'Brighter control' }, first.id)
    expect(await entries.listEffective('one', { preset: 'ecoli' })).toEqual([])
    expect(await entries.listEffective('two', { preset: 'scerevisiae' })).toMatchObject([{ id: second.id }])
    expect(await entries.listEffective('one', { preset: 'agnostic' })).toMatchObject([{ id: firstCopy.id }])
  })

  it('accepts a proposal once, including retries after the entry was written and before the queue was saved', async () => {
    const proposals = new KnowledgeProposals(store, entries)
    const [proposal] = await proposals.add('one', { designId: 'design1', reviewId: 'review1', sources: [] }, [input])
    const accepted = await Promise.all([
      entries.acceptProposal('one', proposal.id, input),
      entries.acceptProposal('one', proposal.id, { ...input, statement: 'A retry must preserve the first save' })
    ])
    expect(accepted[0]).toEqual(accepted[1])
    expect(accepted[0].entries).toMatchObject([{ id: proposal.id, statement: input.statement }])
    expect(accepted[0].proposals).toEqual([])

    await writeFile(join(root, 'campaigns', 'one', 'knowledge', 'proposals.json'), JSON.stringify([proposal]))
    await expect(entries.acceptProposal('one', proposal.id, input)).resolves.toEqual(accepted[0])
    expect(await proposals.list('one')).toEqual([])
    await expect(entries.acceptProposal('one', 'missing', input)).rejects.toThrow('Knowledge proposal not found')
  })

  it('preserves conclusions under numerically distinct conditions', async () => {
    const proposals = new KnowledgeProposals(store, entries)
    const draft = { statement: 'The reading changed', kind: 'finding' as const }
    const origin = { designId: 'design1', reviewId: 'review1', sources: [] }
    await entries.save('one', { ...draft, status: 'active', sources: [], scope: '1.5 units' })
    await expect(proposals.add('one', origin, [
      { ...draft, scope: '15 units' },
      { ...draft, scope: '１．５ units' }
    ])).resolves.toMatchObject([{ scope: '15 units' }])
  })
})

describe('knowledge coverage', () => {
  const result = (id: string, designId: string, status: ExperimentalResult['status'] = 'recorded'): ExperimentalResult => ({
    id, designId, status, campaignId: 'one', createdAt: 1, outcome: 'inconclusive', observations: '', author: 'Scientist'
  })
  const entry = (id: string, sources: KnowledgeEntry['sources'], status: KnowledgeEntry['status'] = 'active'): KnowledgeEntry => ({
    ...input, id, sources, status, createdAt: 1, updatedAt: 1, author: 'Scientist'
  })

  it('counts a result citation once and a design citation without covering all its results', () => {
    const first = result('result-1', 'design-1')
    const sibling = result('result-2', 'design-1')
    const directlyLinked = result('result-3', 'design-2')
    const uncited = result('result-4', 'design-3')
    const disputed = result('result-5', 'design-3', 'disputed')
    const superseded = result('result-6', 'design-4', 'superseded')
    const entries = [
      entry('entry-1', [{ kind: 'result', id: first.id }, { kind: 'result', id: disputed.id }]),
      entry('entry-2', [{ kind: 'result', id: first.id }, { kind: 'result', id: 'removed' }]),
      entry('entry-3', [{ kind: 'design', id: directlyLinked.designId }], 'retired'),
      entry('entry-4', [{ kind: 'literature', id: uncited.id }, { kind: 'design', id: 'untested' }])
    ]

    expect(knowledgeCoverage([first, sibling, directlyLinked, uncited, disputed, superseded], entries)).toEqual({
      designs: { covered: 2, total: 3 },
      results: { covered: 1, total: 4 },
      uncitedResults: [sibling, directlyLinked, uncited]
    })
  })

  it('reports an empty denominator when all results are excluded', () => {
    const disputed = result('disputed', 'design-1', 'disputed')
    expect(knowledgeCoverage([disputed], [entry('historical', [{ kind: 'result', id: disputed.id }], 'refuted')])).toEqual({
      designs: { covered: 0, total: 0 },
      results: { covered: 0, total: 0 },
      uncitedResults: []
    })
  })
})
