import { describe, expect, it } from 'vitest'
import type { ExperimentalResult, MetaReview, Review } from '../src/shared/domain'
import type { KnowledgeEntry } from '../src/shared/knowledge'
import type { LiteratureFullTextResult, LiteraturePassageMatch, LiteratureRecord } from '../src/shared/literature'
import { createI18n } from '../src/renderer/src/i18n/locale'
import { assetRecords, createKnowledgeSearch, knowledgeRecords, withFullText } from '../src/renderer/src/knowledgeSearch'
import { design, snapshot } from './fixtures'

function review(id: string, designId: string, campaignId: string, narrative: string): Review {
  return {
    id, designId, campaignId, type: 'deep-verification', createdAt: 5,
    scores: {}, verdict: 'pass', narrative, evidence: [], author: 'Reflection'
  }
}

function roadmap(id: string, campaignId: string, fields: Partial<MetaReview> = {}): MetaReview {
  return {
    id, campaignId, engineeringScopeId: 'previous', cycle: 1, createdAt: 4,
    critiquePatterns: [], agentFeedback: {}, suggestedExperts: [],
    overview: { summary: 'Review complete', areas: [] }, ...fields
  }
}

const flat = ({ parts }: { parts: { text: string; match: boolean }[] }) => parts.map(({ text }) => text).join('')
const marks = ({ parts }: { parts: { text: string; match: boolean }[] }) =>
  parts.filter(({ match }) => match).map(({ text }) => text)

describe('project knowledge search', () => {
  it('filters local and inherited conclusions by status and tier for browsing and search', () => {
    const project: KnowledgeEntry = {
      id: 'same', kind: 'lesson', status: 'active', statement: 'Archive review', sources: [],
      author: 'Team', createdAt: 1, updatedAt: 3
    }
    const search = createKnowledgeSearch(assetRecords(snapshot().campaign, [], [project], [
      { ...project, tier: 'lab', status: 'retired', refutation: 'Archived' },
      { ...project, id: 'second', tier: 'chassis', status: 'active' }
    ], createI18n('en').t))
    for (const query of ['', 'archive']) {
      expect(search(query, 'entry', { knowledgeStatus: 'active' })).toHaveLength(2)
      expect(search(query, 'entry', { knowledgeTier: 'project' })).toMatchObject([{ sourceId: 'same', status: 'active' }])
      expect(search(query, 'entry', { knowledgeTier: 'lab' })).toMatchObject([{ sourceId: 'same', status: 'retired' }])
      expect(search(query, 'entry', { knowledgeTier: 'chassis', knowledgeStatus: 'retired' })).toEqual([])
    }
  })

  it('verifies contiguous Chinese phrases and highlights only the field that matched', () => {
    const snap = snapshot()
    snap.designs = [
      { ...design('scattered'), title: '质量校准', summary: '准验记录' },
      { ...design('together'), title: 'Check', summary: '校准验收记录，校准中。' },
      { ...design('title'), title: 'Archive', summary: 'Unarchived files' }
    ]
    const search = createKnowledgeSearch(knowledgeRecords(snap, [], [], createI18n('zh-CN').t))
    expect(search('校准验', '')).toMatchObject([{ sourceId: 'together' }])
    expect(marks(search('校准验', '')[0].excerpt!)).toEqual(['校准验'])
    expect(search('archive', '')[0].excerpt).toBeUndefined()
  })

  it('indexes each kind independently and preserves the evidence status of the source', () => {
    const snap = snapshot()
    const paper: LiteratureRecord = {
      id: 'shared', title: '数据校验 Review', doi: '10.1234/example.42', firstAuthor: 'Chen', addedAt: 1, attachments: []
    }
    const result: ExperimentalResult = {
      id: 'shared', campaignId: snap.campaign.id, designId: 'shared', createdAt: 3,
      outcome: 'partial', observations: 'Private record contents', author: 'Team', runLabel: 'Batch A', status: 'disputed'
    }
    snap.designs = [
      { ...design('shared'), title: '检验方案', evidence: 'measured-partial', createdAt: 2 },
      design('foreign', 'another-project')
    ]
    snap.results = [result, { ...result, id: 'foreign', campaignId: 'another-project' }]
    snap.metaReviews = [roadmap('shared', snap.campaign.id, {
      overview: { summary: 'Review complete', areas: [{
        title: '质量审查', justification: '', exampleExperiments: [], relatedDesignIds: []
      }] }
    }), roadmap('empty', snap.campaign.id, { overview: { summary: ' ', areas: [] } })]
    const search = createKnowledgeSearch(knowledgeRecords(snap, [paper], [], createI18n('zh-CN').t))

    expect(search('', '').map(({ kind }) => kind)).toEqual(['roadmap', 'result', 'design', 'literature'])
    expect(search('shared', '')).toHaveLength(4)
    expect(search('数据校验 Rev', 'literature')).toMatchObject([{ sourceId: 'shared' }])
    expect(search('校验', '')).toMatchObject([{ kind: 'literature' }])
    expect(search('１０．１２３４/EXAMPLE.42', '')).toMatchObject([{ kind: 'literature' }])
    expect(search('检验方案', 'design')).toMatchObject([{ evidence: 'measured-partial' }])
    expect(search('Batch A', 'result')).toMatchObject([{ status: 'disputed', outcome: 'partial' }])
    expect(search('质量审查', 'roadmap')).toMatchObject([{ sourceId: 'shared' }])
    expect(search('Private record contents', '')).toMatchObject([{ kind: 'result', sourceId: 'shared' }])
    expect(search('foreign', '')).toEqual([])
  })

  it('searches record content and marks the passage that matched', () => {
    const snap = snapshot()
    snap.designs = [{
      ...design('focused'), title: 'Cofactor recycling',
      mechanism: 'Overexpress pntAB to regenerate NADPH.',
      risks: ['Membrane burden slows growth', '膜负担拖慢生长'],
      citations: [{ title: 'Transhydrogenase survey', note: 'Shuttle route verified in E. coli' }]
    }]
    snap.reviews = [
      review('focused-review', 'focused', snap.campaign.id, 'Deep verification confirms the genomic context'),
      review('long-review', 'focused', snap.campaign.id,
        `${'Intro sentence fills the narrative. '.repeat(6)}Anchor marker appears here. ${'Tail sentence fills the narrative. '.repeat(6)}`),
      review('foreign', 'focused', 'another-project', 'Foreign verification narrative')
    ]
    snap.results = [{
      id: 'measured', campaignId: snap.campaign.id, designId: 'focused', createdAt: 3, outcome: 'confirmed',
      observations: 'Growth-coupled screen reached 2.1-fold', conditions: 'M9 minimal medium',
      author: 'Team', status: 'recorded'
    }]
    snap.metaReviews = [roadmap('cycle', snap.campaign.id, {
      critiquePatterns: ['Side products accumulate'],
      overview: {
        summary: 'Flux control was overlooked',
        openGaps: ['Missing glucose uptake rate baseline'],
        areas: [{
          phaseLabel: 'Phase 1',
          title: 'Derepress trp operon',
          justification: 'Remove transcriptional repression',
          decisionRule: 'Proceed if anthranilate accumulation < 10%',
          readouts: ['anthranilate'],
          exampleExperiments: [],
          relatedDesignIds: []
        }]
      }
    })]
    const search = createKnowledgeSearch(knowledgeRecords(snap, [], [], createI18n('en').t))

    expect(search('pntAB', 'design')).toMatchObject([{
      sourceId: 'focused', excerpt: { parts: [
        { text: 'Overexpress ', match: false }, { text: 'pntAB', match: true }, { text: ' to regenerate NADPH.', match: false }
      ] }
    }])
    expect(search('Shuttle route', 'design')[0].excerpt?.parts).toEqual([
      { text: 'Shuttle', match: true }, { text: ' ', match: false }, { text: 'route', match: true },
      { text: ' verified in E. coli', match: false }
    ])
    expect(search('拖慢', 'design')[0].excerpt?.parts).toEqual([
      { text: '膜负担', match: false }, { text: '拖慢', match: true }, { text: '生长', match: false }
    ])
    expect(search('Foreign verification', '')).toEqual([])

    const verified = search('genomic context', 'design')[0].excerpt!
    expect(verified.parts[0]).toEqual({ text: 'Deep verification confirms the ', match: false })
    expect(marks(verified)).toEqual(['genomic', 'context'])
    expect(flat(verified)).toBe('Deep verification confirms the genomic context')

    const long = search('Anchor', 'design')[0].excerpt!
    expect(marks(long)).toEqual(['Anchor'])
    expect(long.parts[0]).toEqual({ text: '…', match: false })
    expect(long.parts[1].text).toMatch(/^fills the narrative\. Intro sentence fills the narrative\. $/)
    expect(long.parts.at(-2)?.text).toMatch(/^ marker appears here\. (Tail sentence fills the narrative\. ){2}Tail sentence fills the$/)
    expect(long.parts.at(-1)).toEqual({ text: '…', match: false })

    expect(search('minimal', 'result')[0].excerpt?.parts).toEqual([
      { text: 'M9 ', match: false }, { text: 'minimal', match: true }, { text: ' medium', match: false }
    ])
    expect(flat(search('accumulate', 'roadmap')[0].excerpt!)).toBe('Side products accumulate')
    expect(search('glucose uptake rate', 'roadmap')[0].sourceId).toBe('cycle')
    expect(search('anthranilate accumulation', 'roadmap')[0].sourceId).toBe('cycle')
    expect(search('Cofactor recycling', 'design')[0].excerpt).toBeUndefined()
  })

  it('indexes knowledge entries by statement, scope, notes and source notes, keeping their status', () => {
    const entries: KnowledgeEntry[] = [{
      id: 'entry1', createdAt: 1, updatedAt: 2, author: 'Scientist', kind: 'negative-result', status: 'refuted',
      statement: 'Promoter X does not express in chassis Y', scope: 'E. coli BL21, M9',
      sources: [{ kind: 'result', id: 'r1', note: 'No fluorescence detected' }],
      notes: 'Tested twice', refutation: 'A later batch expressed'
    }]
    const search = createKnowledgeSearch(knowledgeRecords(snapshot(), [], entries, createI18n('en').t))
    expect(search('promoter', 'entry')).toMatchObject([{
      kind: 'entry', sourceId: 'entry1', title: 'Promoter X does not express in chassis Y',
      entryKind: 'negative-result', status: 'refuted', details: 'Negative result · E. coli BL21, M9 · Scientist'
    }])
    expect(search('fluorescence', 'entry')[0].excerpt?.parts).toEqual([
      { text: 'No ', match: false }, { text: 'fluorescence', match: true }, { text: ' detected', match: false }
    ])
    expect(search('promoter', 'design')).toEqual([])
  })
})

describe('full-text matches in the knowledge list', () => {
  const paper: LiteratureRecord = { id: 'paper', title: 'Promoter tuning', addedAt: 1, attachments: [] }
  const hit = { fileId: 'f1', name: 'pmc.xml', passage: 'ldhA expression rose.', terms: ['ldha'] }
  const fullText = (matches: LiteraturePassageMatch[]): LiteratureFullTextResult =>
    ({ matches, status: { total: matches.length, indexed: matches.length, unreadable: 0 } })
  const passage = { fileId: 'f1', fileName: 'pmc.xml', excerpt: { parts: [
    { text: 'ldhA', match: true }, { text: ' expression rose.', match: false }
  ] } }

  it('appends literature that only matches inside an attachment and skips records no longer listed', () => {
    const snap = snapshot()
    snap.designs = [{ ...design('d1'), title: 'ldhA knockout' }]
    const other: LiteratureRecord = { ...paper, id: 'other', title: 'Acetate overflow', firstAuthor: 'Chen', year: 2021 }
    const search = createKnowledgeSearch(knowledgeRecords(snap, [paper, other], [], createI18n('en').t))

    const merged = withFullText(search('ldhA', ''), [paper, other],
      fullText([{ recordId: 'other', hits: [hit] }, { recordId: 'gone', hits: [hit] }]), 'ldhA', '')
    expect(merged.map(({ kind, sourceId }) => [kind, sourceId])).toEqual([['design', 'd1'], ['literature', 'other']])
    expect(merged[0].passages).toBeUndefined()
    expect(merged[1]).toMatchObject({ title: 'Acetate overflow', details: 'Chen · 2021', date: 1, passages: [passage] })
  })

  it('adds passages to literature matched by metadata, and only for an unfiltered or literature search', () => {
    const snap = snapshot()
    const titled = { ...paper, title: 'ldhA promoter tuning' }
    const search = createKnowledgeSearch(knowledgeRecords(snap, [titled], [], createI18n('en').t))
    const result = fullText([{ recordId: 'paper', hits: [hit, { ...hit, fileId: 'f2', name: 'x.pdf', passage: 'Second ldhA passage.' }] }])

    const merged = withFullText(search('ldhA', ''), [titled], result, 'ldhA', '')
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ sourceId: 'paper', excerpt: undefined, passages: [
      passage, { fileId: 'f2', fileName: 'x.pdf', excerpt: { parts: [
        { text: 'Second ', match: false }, { text: 'ldhA', match: true }, { text: ' passage.', match: false }
      ] } }
    ] })
    expect(withFullText(search('ldhA', 'design'), [titled], result, 'ldhA', 'design')).toEqual([])
    expect(withFullText(search('', ''), [titled], result, '', '')).toEqual(search('', ''))
    expect(withFullText(search('ldhA', ''), [titled], null, 'ldhA', '')).toEqual(search('ldhA', ''))
  })
})
