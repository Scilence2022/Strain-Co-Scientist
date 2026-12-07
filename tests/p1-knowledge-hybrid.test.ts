import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KnowledgeEntries } from '../src/main/knowledge/KnowledgeEntries'
import { KnowledgeRetrieval } from '../src/main/knowledge/KnowledgeRetrieval'
import { Store } from '../src/main/memory/Store'
import { LiteratureFullText } from '../src/main/reference/LiteratureFullText'
import { LiteratureLibrary } from '../src/main/reference/LiteratureLibrary'
import { buildEvidenceGraph, evidenceSummaryForDesign } from '../src/shared/evidenceGraph'
import { canonicalBioTerm, expandBioQueryTerms } from '../src/shared/bioSynonyms'
import { campaign, design } from './fixtures'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

describe('three-tier knowledge, hybrid retrieval, and normalized evidence graph (P1.2)', () => {
  let root: string
  let store: Store
  let entries: KnowledgeEntries
  let retrieval: KnowledgeRetrieval

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'strain-p1-knowledge-'))
    store = new Store(root)
    const ecoliA = campaign('ecoli-a')
    ecoliA.title = 'Mevalonate E. coli'
    ecoliA.productTarget = 'Mevalonate'
    ecoliA.host = { preset: 'ecoli' }
    const ecoliB = campaign('ecoli-b')
    ecoliB.title = 'Butanol E. coli'
    ecoliB.productTarget = 'Butanol'
    ecoliB.host = { preset: 'ecoli' }
    const yeast = campaign('yeast-c')
    yeast.title = 'Squalene Yeast'
    yeast.productTarget = 'Squalene'
    yeast.host = { preset: 'scerevisiae' }
    store.upsertCampaign(ecoliA)
    store.upsertCampaign(ecoliB)
    store.upsertCampaign(yeast)
    await store.flush()

    entries = new KnowledgeEntries(store)
    const library = new LiteratureLibrary(store)
    const fullText = new LiteratureFullText(store)
    retrieval = new KnowledgeRetrieval(store, entries, fullText, library)
  })

  afterEach(async () => {
    await store.close()
    await rm(root, { recursive: true, force: true })
  })

  it('promotes validated project entries into cross-project chassis and lab tiers', async () => {
    const [chassisSource] = await entries.save('ecoli-a', {
      statement: 'High-copy ColE1 plasmids destabilise fed-batch fermentation after 24 h',
      kind: 'constraint',
      status: 'active',
      scope: 'M9 fed-batch',
      sources: []
    })
    const [labSource] = await entries.save('ecoli-a', {
      statement: 'Always include matched empty-vector control in shake-flask HPLC assays',
      kind: 'lesson',
      status: 'active',
      sources: []
    })

    await entries.promoteToShared('ecoli-a', chassisSource.id, 'chassis')
    await entries.promoteToShared('ecoli-a', labSource.id, 'lab')

    // Another E. coli campaign sees BOTH the chassis prior and the lab prior.
    const ecoliCtx = await retrieval.context('ecoli-b', ['ColE1 plasmid', 'HPLC control'])
    expect(ecoliCtx?.text).toContain('[chassis · constraint] High-copy ColE1 plasmids')
    expect(ecoliCtx?.text).toContain('[lab · lesson] Always include matched empty-vector control')
    expect(ecoliCtx?.text).toContain('[from "Mevalonate E. coli"]')

    // A yeast campaign sees the lab prior but NOT the E. coli chassis prior.
    const yeastCtx = await retrieval.context('yeast-c', ['ColE1 plasmid', 'HPLC control'])
    expect(yeastCtx?.text).toContain('[lab · lesson] Always include matched empty-vector control')
    expect(yeastCtx?.text).not.toContain('ColE1')
  })

  it('retrieves biological synonyms (pfkA <-> phosphofructokinase, MVA <-> mevalonate) without noise', async () => {
    expect(canonicalBioTerm('LDHA')).toBe(canonicalBioTerm('lactate dehydrogenase'))
    expect(expandBioQueryTerms('pfkA')).toContain('phosphofructokinase')

    await entries.save('ecoli-a', {
      statement: 'Attenuating phosphofructokinase redirects glucose-6-phosphate into pentose phosphate NADPH',
      kind: 'finding',
      status: 'active',
      sources: []
    })
    await entries.save('ecoli-a', {
      statement: 'Unrelated autoclave sterilization timing note',
      kind: 'lesson',
      status: 'active',
      sources: []
    })

    const hit = await retrieval.context('ecoli-a', ['pfkA'])
    expect(hit?.entries).toBe(1)
    expect(hit?.text).toContain('Attenuating phosphofructokinase')
    expect(hit?.text).not.toContain('autoclave')
  })

  it('links synonym targets in the RDF evidence graph and summarizes measured neighbor evidence', () => {
    const d1 = {
      ...design('d1', 'ecoli-a'),
      title: 'Delete ldhA',
      interventions: [{ type: 'knockout' as const, targets: ['ldhA'], details: 'Remove lactate branch' }]
    }
    const d2 = {
      ...design('d2', 'ecoli-a'),
      title: 'Downregulate lactate dehydrogenase',
      interventions: [{ type: 'knockdown' as const, targets: ['lactate dehydrogenase'], details: 'CRISPRi repression' }]
    }
    const results = [{
      id: 'res1',
      campaignId: 'ecoli-a',
      designId: 'd1',
      createdAt: 5,
      outcome: 'confirmed' as const,
      status: 'recorded' as const,
      author: 'Scientist',
      observations: 'Lactate dropped 85% and titer rose 22%'
    }]

    const graph = buildEvidenceGraph('ecoli-a', [d1, d2], results)
    const related = graph.relatedTo('d2')
    expect(related).toHaveLength(1)
    expect(related[0].design.id).toBe('d1')
    expect(related[0].results).toHaveLength(1)

    const summary = evidenceSummaryForDesign('ecoli-a', 'd2', [d1, d2], results)
    expect(summary).toContain('Delete ldhA')
    expect(summary).toContain('Lactate dropped 85%')
  })
})
