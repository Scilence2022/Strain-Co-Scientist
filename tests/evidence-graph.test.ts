import { describe, expect, it } from 'vitest'
import { buildEvidenceGraph } from '../src/shared/evidenceGraph'
import type { ExperimentalResult } from '../src/shared/domain'
import { hasConflictingResults } from '../src/shared/workbench'
import { design } from './fixtures'

describe('campaign evidence graph', () => {
  it('links direct lineage and shared DOI sources once, including designs from earlier plans', () => {
    const focus = design('focus')
    const ancestor = design('ancestor')
    const child = design('child')
    const unrelated = design('unrelated')
    focus.lineage.parentIds = [ancestor.id, 'missing', focus.id]
    child.lineage.parentIds = [focus.id]
    const citation = { title: 'Source', url: 'https://doi.org/10.1234/Example' }
    focus.citations = [citation, citation]
    ancestor.citations = [{ title: 'Different title', url: 'http://dx.doi.org/10.1234/example' }]
    ancestor.engineeringScope = { id: 'earlier', host: { preset: 'agnostic' } }
    unrelated.citations = [{ title: 'Source' }]
    const graph = buildEvidenceGraph(focus.campaignId, [focus, ancestor, child, unrelated], [])
    const matches = graph.relatedTo(focus.id)
    expect(matches.map(m => m.design.id)).toEqual(['ancestor', 'child'])
    expect(matches[0]).toMatchObject({ lineage: ['Parent design'], sharedSources: [citation] })
    expect(matches[1].lineage).toEqual(['Derived design'])
    expect(graph.relatedTo('missing')).toEqual([])
  })

  it('keeps name matches provisional and records scoped to their owner even with reused target IDs', () => {
    const focus = design('focus')
    const other = design('other')
    const foreign = design('foreign', 'elsewhere')
    const target = { id: 't', name: 'Target A', category: 'redox-balance' as const, hypothesis: '', readout: '', limitation: '' }
    for (const d of [focus, other, foreign]) d.metabolicTargets = [target]
    const record: ExperimentalResult = { id: 'whole', campaignId: focus.campaignId, designId: other.id,
      status: 'recorded', outcome: 'confirmed', observations: '', createdAt: 1, author: 'test' }
    const results: ExperimentalResult[] = [record,
      { ...record, id: 'target', targetId: 't', outcome: 'refuted' },
      { ...record, id: 'old', status: 'disputed', outcome: 'refuted' },
      { ...record, id: 'focus-result', designId: focus.id, targetId: 't' },
      { ...record, id: 'outside', campaignId: foreign.campaignId }]
    const matches = buildEvidenceGraph(focus.campaignId, [focus, other, foreign], results).relatedTo(focus.id)
    expect(matches).toHaveLength(1)
    expect(matches[0].matchingNames).toEqual(['Target A'])
    expect(matches[0].results.map(r => r.id).sort()).toEqual(['old', 'target', 'whole'])
    expect(hasConflictingResults(matches[0].results)).toBe(false)
    const revised = [...results, { ...record, id: 'repeat', targetId: 't' }]
    const [updated] = buildEvidenceGraph(focus.campaignId, [focus, other], revised).relatedTo(focus.id)
    expect(hasConflictingResults(updated.results)).toBe(true)
  })

  it('ignores invalid URLs and distinguishes records with different fragment identifiers', () => {
    const a = design('a'), b = design('b')
    const bad = [{ title: 'Document' }, { title: 'Local', url: 'file:///tmp/ref' }]
    a.citations = [...bad, { title: 'Record', url: 'https://example.org/#a' }]
    b.citations = [...bad, { title: 'Record', url: 'https://example.org/#b' }]
    expect(buildEvidenceGraph(a.campaignId, [a, b], []).relatedTo(a.id)).toEqual([])
  })
})
