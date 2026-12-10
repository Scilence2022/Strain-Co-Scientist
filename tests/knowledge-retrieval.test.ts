import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KnowledgeEntries } from '@main/knowledge/KnowledgeEntries'
import { KnowledgeRetrieval } from '@main/knowledge/KnowledgeRetrieval'
import { Store } from '@main/memory/Store'
import { LiteratureFullText } from '@main/reference/LiteratureFullText'
import { LiteratureLibrary } from '@main/reference/LiteratureLibrary'
import { knowledgeQueries } from '@main/engine/prompts'
import { knowledgeAppliesTo, knowledgeScope } from '@shared/knowledge'
import { hostKey, type PathwayOption } from '@shared/engineering'
import { campaign, design } from './fixtures'

vi.mock('electron', () => ({ app: {} }))

describe('knowledge retrieval for agent prompts', () => {
  let root: string
  let store: Store
  let entries: KnowledgeEntries
  let retrieval: KnowledgeRetrieval

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'strain-retrieval-'))
    store = new Store(root)
    const c = campaign('one')
    c.productTarget = 'Lactate'
    c.host = { preset: 'ecoli' }
    store.upsertCampaign(c)
    store.upsertDesign({ ...design('ldhA knockout', 'one'), interventions: [{ type: 'knockout', targets: ['ldhA'], details: '' }] })
    store.addResult({
      id: 'result1', campaignId: 'one', designId: 'ldhA knockout', createdAt: 2, outcome: 'refuted', status: 'recorded',
      author: 'Scientist', runLabel: 'Batch A', observations: 'No fluorescence detected'
    })
    await store.flush()
    entries = new KnowledgeEntries(store)
    const library = new LiteratureLibrary(store)
    const fullText = new LiteratureFullText(store)
    retrieval = new KnowledgeRetrieval(store, entries, fullText, library)
    await library.save('one', { title: 'Lactate regulation review', fullText: 'ldhA is repressed by glucose.\n\nAcetate overflow follows.' })
    await fullText.index('one')
  })

  afterEach(async () => {
    await store.flush()
    await rm(root, { recursive: true, force: true })
  })

  it('renders the active entries and literature passages relevant to the queries, most specific first', async () => {
    await entries.save('one', {
      statement: 'ldhA knockout abolishes lactate formation', kind: 'negative-result', status: 'active', scope: 'E. coli BL21',
      sources: [{ kind: 'design', id: 'ldhA knockout', note: 'No fluorescence detected' }, { kind: 'result', id: 'result1' }, { kind: 'result', id: 'gone' }],
      notes: 'Tested twice'
    })
    await entries.save('one', { statement: 'ldhA is essential in minimal medium', kind: 'constraint', status: 'refuted', refutation: 'Grew fine', sources: [] })
    await entries.save('one', { statement: 'Plasmid copy number is unstable', kind: 'constraint', status: 'active', sources: [] })

    const found = await retrieval.context('one', ['ldhA Lactate', 'ldhA', 'Lactate E. coli', '  '])
    expect(found).toMatchObject({ entries: 1, passages: 1 })
    expect(found!.text).toBe([
      "Recorded conclusions (priors with a stated scope, not measurements of the design at hand; rely on them within scope and cite the sources). Host-scoped entries are limited to this project’s host.",
      '- [negative result] ldhA knockout abolishes lactate formation (scope: E. coli BL21) Notes: Tested twice ' +
        'Sources: design "ldhA knockout" (No fluorescence detected); result "Batch A: No fluorescence detected"',
      "Passages from the project's attached literature (check the paper and its conditions before relying on them):",
      '- Lactate regulation review [full-text.txt]: ldhA is repressed by glucose.'
    ].join('\n'))
    expect(found!.text).not.toContain('essential')
    expect(found!.text).not.toContain('Plasmid copy number')
  })

  it('returns nothing without a match and follows edits to the entries', async () => {
    expect(await retrieval.context('one', ['nothing matches'])).toBeUndefined()
    expect(await retrieval.context('one', [])).toBeUndefined()
    expect(await retrieval.context('missing', ['ldhA'])).toBeUndefined()

    const [entry] = await entries.save('one', { statement: 'Promoter P is silent in E. coli', kind: 'negative-result', status: 'active', sources: [] })
    expect((await retrieval.context('one', ['promoter']))?.text).toContain('[negative result] Promoter P is silent in E. coli')
    await entries.save('one', { statement: 'Promoter P is silent in C. glutamicum', kind: 'negative-result', status: 'active', sources: [] }, entry.id)
    expect((await retrieval.context('one', ['promoter']))?.text).toContain('silent in C. glutamicum')
    await entries.remove('one', entry.id)
    expect(await retrieval.context('one', ['promoter'])).toBeUndefined()
  })

  it('queries the product with each target first, then titles, bare targets, and the project scope', () => {
    const c = campaign('one')
    c.productTarget = 'Lactate'
    c.host = { preset: 'ecoli', strainBackground: 'BL21' }
    expect(knowledgeQueries(c, ['ldhA', 'pfl', 'pta', 'ackA', 'adhE'], ['ldhA knockout'])).toEqual([
      'ldhA Lactate', 'pfl Lactate', 'pta Lactate', 'ackA Lactate', 'ldhA knockout', 'ldhA', 'pfl', 'pta', 'ackA', 'Lactate E. coli'
    ])
    expect(knowledgeQueries(campaign('two'))).toEqual(['Test product'])
  })

  it('keeps entries scoped to another host out of the prompt and names the host in the scope', async () => {
    const scoped = (host: string, hostName?: string) => entries.save('one', {
      statement: 'ldhA control differs between hosts', kind: 'constraint', status: 'active', host: host as never, hostName, scope: 'M9', sources: []
    })
    await scoped('scerevisiae')
    await scoped('custom', 'Corynebacterium glutamicum')
    await scoped('ecoli')
    const block = (await retrieval.context('one', ['ldhA']))!
    expect(block.entries).toBe(1)
    expect(block.text).toContain('[constraint] ldhA control differs between hosts (scope: E. coli · M9)')

    // A custom host only matches entries naming the same custom host.
    const c = store.getCampaign('one')!
    c.host = { preset: 'custom', customName: 'Corynebacterium glutamicum ATCC 13032' }
    expect((await retrieval.context('one', ['ldhA']))!.text).toContain('Corynebacterium glutamicum · M9')
    c.host = { preset: 'custom', customName: 'Pseudomonas putida' }
    expect((await retrieval.context('one', ['ldhA']))!.entries).toBe(0)

    // Without a chosen host, every host-scoped entry is still informative.
    c.host = { preset: 'agnostic' }
    expect((await retrieval.context('one', ['ldhA']))!.entries).toBe(3)
  })

  it('follows pathway selection and keeps pathway-free entries available', async () => {
    const c = store.getCampaign('one')!
    const pathway = (id: string): PathwayOption => ({
      id, title: 'Route with a shared title', summary: '', limitations: '', evidence: 'unknown',
      source: 'scientist', hostKey: hostKey(c.host)
    })
    c.engineering = { hosts: [], pathways: [pathway('route-a'), pathway('route-b')], selectedPathwayId: 'route-a' }
    const base = { kind: 'finding' as const, status: 'active' as const, sources: [] }
    await entries.save('one', { ...base, statement: 'Control observation A', pathwayId: 'route-a' })
    await entries.save('one', { ...base, statement: 'Control observation B', pathwayId: 'route-b' })
    await entries.save('one', { ...base, statement: 'General control observation' })

    const first = (await retrieval.context('one', ['control']))!
    expect(first.entries).toBe(2)
    expect(first.text).toContain('Control observation A (scope: Route with a shared title)')
    expect(first.text).toContain('General control observation')
    expect(first.text).not.toContain('Control observation B')

    c.engineering.selectedPathwayId = 'route-b'
    const second = (await retrieval.context('one', ['control']))!
    expect(second.entries).toBe(2)
    expect(second.text).toContain('Control observation B')
    expect(second.text).not.toContain('Control observation A')

    c.engineering.selectedPathwayId = undefined
    expect(await retrieval.context('one', ['control'])).toMatchObject({ entries: 1, text: expect.stringContaining('General control observation') })
  })
})

describe('knowledge scope', () => {
  const host = (preset: string, customName?: string) => ({ preset, customName }) as never

  it('matches host-free entries everywhere and host-scoped ones only on the same host', () => {
    expect(knowledgeAppliesTo({}, host('ecoli'))).toBe(true)
    expect(knowledgeAppliesTo({ host: 'ecoli' }, undefined)).toBe(true)
    expect(knowledgeAppliesTo({ host: 'ecoli' }, host('agnostic'))).toBe(true)
    expect(knowledgeAppliesTo({ host: 'ecoli' }, host('ecoli'))).toBe(true)
    expect(knowledgeAppliesTo({ host: 'ecoli' }, host('scerevisiae'))).toBe(false)
    expect(knowledgeAppliesTo({ host: 'custom', hostName: 'E. coli W' }, host('custom', 'e. coli w'))).toBe(true)
    expect(knowledgeAppliesTo({ host: 'custom', hostName: 'E. coli W' }, host('custom', 'E. coli W ATCC 9637'))).toBe(true)
    expect(knowledgeAppliesTo({ host: 'custom', hostName: 'E. coli W' }, host('custom', 'E. coli B'))).toBe(false)
    expect(knowledgeAppliesTo({ host: 'custom', hostName: 'E. coli W' }, host('ecoli'))).toBe(false)
  })

  it('renders the host and conditions as one scope line', () => {
    expect(knowledgeScope({})).toBeUndefined()
    expect(knowledgeScope({ scope: '  ' })).toBeUndefined()
    expect(knowledgeScope({ scope: 'M9' })).toBe('M9')
    expect(knowledgeScope({ host: 'ecoli', scope: 'M9 minimal medium' })).toBe('E. coli · M9 minimal medium')
    expect(knowledgeScope({ host: 'custom', hostName: 'Lactococcus lactis' })).toBe('Lactococcus lactis')
  })
})
