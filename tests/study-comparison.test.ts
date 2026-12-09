import { describe, expect, it } from 'vitest'
import type { Campaign } from '../src/shared/domain'
import { hostKey } from '../src/shared/engineering'
import { createI18n } from '../src/renderer/src/i18n/locale'
import { labelsDiffer, savedStudyLabels } from '../src/renderer/src/studyComparison'
import { campaign } from './fixtures'

const { t } = createI18n('en')

function record(id: string, projectId: string, parentStudyId?: string): Campaign {
  const host = { preset: 'custom', customName: 'Example label', strainBackground: 'Not part of the comparison' } as const
  return {
    ...campaign(id),
    title: id,
    projectId,
    parentStudyId,
    host,
    engineering: {
      hosts: [],
      pathways: [
        { id: 'saved', hostKey: hostKey(host), title: ' Saved label ', summary: 'Not displayed', limitations: '', evidence: 'unknown', source: 'scientist' },
        { id: 'unselected', hostKey: hostKey(host), title: 'Not selected', summary: '', limitations: '', evidence: 'unknown', source: 'scientist' }
      ],
      selectedPathwayId: 'saved'
    }
  }
}

describe('read-only comparison of saved study labels', () => {
  it('includes only the active project, keeps sub-studies together, and emits labels without changing records', () => {
    const studies = [record('Child', 'A', 'Parent'), record('Separate', 'B'), record('Parent', 'A')]
    const initial = structuredClone(studies)

    const rows = savedStudyLabels(studies, 'A', t)
    expect(rows).toEqual([
      { id: 'Parent', title: 'Parent', depth: 0, host: 'Example label', pathway: 'Saved label' },
      { id: 'Child', title: 'Child', depth: 1, host: 'Example label', pathway: 'Saved label' }
    ])
    expect(studies).toEqual(initial)
    expect(savedStudyLabels(studies, 'missing', t)).toEqual([])
  })

  it('shows unknown choices as unspecified and never reads unselected options into the comparison', () => {
    const empty = { ...campaign('Blank'), projectId: 'A' }
    const stale = record('Removed', 'A')
    stale.engineering!.selectedPathwayId = 'not-present'
    const [blank, removed] = savedStudyLabels([empty, stale], 'A', t)
    expect(blank).toMatchObject({ host: null, pathway: null })
    expect(removed).toMatchObject({ host: 'Example label', pathway: null })
  })

  it('flags only unequal labels that are known on both records', () => {
    expect(labelsDiffer('A', 'B')).toBe(true)
    expect(labelsDiffer('A', 'A')).toBe(false)
    expect(labelsDiffer('A', null)).toBe(false)
    expect(labelsDiffer(null, 'B')).toBe(false)
    expect(labelsDiffer(null, null)).toBe(false)
  })
})
