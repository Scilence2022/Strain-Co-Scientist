import { describe, expect, it } from 'vitest'
import type { ExperimentalResult, MetaReview, Review } from '../src/shared/domain'
import type { LiteratureRecord } from '../src/shared/literature'
import { createI18n } from '../src/renderer/src/i18n/locale'
import { createKnowledgeSearch, knowledgeEntries } from '../src/renderer/src/knowledgeSearch'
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
    const search = createKnowledgeSearch(knowledgeEntries(snap, [paper], createI18n('zh-CN').t))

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
      critiquePatterns: ['Side products accumulate'], overview: { summary: 'Flux control was overlooked', areas: [] }
    })]
    const search = createKnowledgeSearch(knowledgeEntries(snap, [], createI18n('en').t))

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
    expect(search('Cofactor recycling', 'design')[0].excerpt).toBeUndefined()
  })
})
