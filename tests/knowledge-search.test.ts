import { describe, expect, it } from 'vitest'
import type { ExperimentalResult, MetaReview } from '../src/shared/domain'
import type { LiteratureRecord } from '../src/shared/literature'
import { createI18n } from '../src/renderer/src/i18n/locale'
import { createKnowledgeSearch, knowledgeEntries } from '../src/renderer/src/knowledgeSearch'
import { design, snapshot } from './fixtures'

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
    const roadmap: MetaReview = {
      id: 'shared', campaignId: snap.campaign.id, engineeringScopeId: 'previous', cycle: 1, createdAt: 4,
      critiquePatterns: [], agentFeedback: {}, suggestedExperts: [],
      overview: { summary: 'Review complete', areas: [{
        title: '质量审查', justification: '', exampleExperiments: [], relatedDesignIds: []
      }] }
    }
    snap.designs = [
      { ...design('shared'), title: '检验方案', evidence: 'measured-partial', createdAt: 2 },
      design('foreign', 'another-project')
    ]
    snap.results = [result, { ...result, id: 'foreign', campaignId: 'another-project' }]
    snap.metaReviews = [roadmap, { ...roadmap, id: 'empty', overview: { summary: ' ', areas: [] } }]
    const search = createKnowledgeSearch(knowledgeEntries(snap, [paper], createI18n('zh-CN').t))

    expect(search('', '').map(({ kind }) => kind)).toEqual(['roadmap', 'result', 'design', 'literature'])
    expect(search('shared', '')).toHaveLength(4)
    expect(search('数据校验 Rev', 'literature')).toMatchObject([{ sourceId: 'shared' }])
    expect(search('校验', '')).toMatchObject([{ kind: 'literature' }])
    expect(search('１０．１２３４/EXAMPLE.42', '')).toMatchObject([{ kind: 'literature' }])
    expect(search('检验方案', 'design')).toMatchObject([{ evidence: 'measured-partial' }])
    expect(search('Batch A', 'result')).toMatchObject([{ status: 'disputed', outcome: 'partial' }])
    expect(search('质量审查', 'roadmap')).toMatchObject([{ sourceId: 'shared' }])
    expect(search('Private record contents', '')).toEqual([])
    expect(search('foreign', '')).toEqual([])
  })
})
