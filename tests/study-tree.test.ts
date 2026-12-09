import { describe, expect, it } from 'vitest'
import {
  buildStudyTree,
  flattenStudyTree,
  indentedStudyLabel,
  projectIdOf,
  studiesOfProject,
  studyAncestorIds,
  visibleStudyTreeRows,
  wouldLoopStudyTree
} from '../src/shared/studyTree'
import { campaign } from './fixtures'

type Study = ReturnType<typeof campaign>

/**
 * Studies as a store lists them: [id, parentStudyId?, projectId?], most
 * recently updated first. They share a project unless one is given, as the
 * studies of one tree always do.
 */
function studies(...specs: [string, string?, string?][]): Study[] {
  return specs.map(([id, parent, project = 'p1'], index) => ({
    ...campaign(id),
    projectId: project,
    updatedAt: (specs.length - index) * 10,
    ...(parent ? { parentStudyId: parent } : {})
  }))
}

const shape = (list: Study[]) => flattenStudyTree(buildStudyTree(list)).map(({ study, depth }) => `${study.id}:${depth}`)

describe('study tree', () => {
  it('lists parents before their sub-studies, the most recently updated sibling first', () => {
    // C, A, B with both C and B built on A; C is the most recently updated.
    const rows = flattenStudyTree(buildStudyTree(studies(['c', 'a'], ['a'], ['b', 'a'])))
    expect(rows.map(({ study }) => study.id)).toEqual(['a', 'c', 'b'])
    expect(rows.map(({ depth }) => depth)).toEqual([0, 1, 1])
    expect(rows.map(({ parentId }) => parentId)).toEqual([undefined, 'a', 'a'])
    expect(rows.map(({ hasChildren }) => hasChildren)).toEqual([true, false, false])
  })

  it('nests deeper chains and marks only branching nodes as parents', () => {
    const rows = flattenStudyTree(buildStudyTree(studies(['root'], ['mid', 'root'], ['leaf', 'mid'], ['side', 'root'])))
    expect(rows.map(({ study, depth }) => `${study.id}:${depth}`)).toEqual(['root:0', 'mid:1', 'leaf:2', 'side:1'])
    expect(rows.map(({ hasChildren }) => hasChildren)).toEqual([true, true, false, false])
  })

  it('orders siblings by recency whatever order the studies arrive in', () => {
    const [a, b, c] = studies(['a'], ['b'], ['c'])
    a.updatedAt = 1
    expect(shape([a, b, c])).toEqual(['b:0', 'c:0', 'a:0'])
    const [parent, x, y] = studies(['parent'], ['x', 'parent'], ['y', 'parent'])
    x.updatedAt = 1
    expect(shape([parent, x, y])).toEqual(['parent:0', 'y:1', 'x:1'])
    // Identical timestamps fall back to creation time, then id, so the order is stable.
    const tied = studies(['a'], ['b'], ['c']).map((study) => ({ ...study, updatedAt: 5, createdAt: 5 }))
    expect(shape(tied)).toEqual(['a:0', 'b:0', 'c:0'])
  })

  it('shows a study whose parent is missing or in another project as a top-level study', () => {
    // `a` belongs to p2, so p1's `b` cannot hang under it: nothing branches.
    const mixed = [...studies(['orphan', 'gone'], ['b', 'a', 'p1']), { ...campaign('a'), projectId: 'p2' }]
    expect(shape(mixed)).toEqual(['orphan:0', 'b:0', 'a:0'])
    // The same link inside one project does branch.
    expect(shape(studies(['b', 'a', 'p1'], ['a', undefined, 'p1']))).toEqual(['a:0', 'b:1'])
  })

  it('cuts a cycle in parent links without dropping or repeating a study', () => {
    const loop = studies(['a', 'b'], ['b', 'a'])
    const rows = flattenStudyTree(buildStudyTree([...studies(['r']), ...loop]))
    expect(rows.map(({ study }) => study.id)).toEqual(['r', 'a', 'b'])
    expect(rows.map(({ depth }) => depth)).toEqual([0, 0, 1])
  })

  it('folds away the sub-studies of a collapsed study, however deep they sit', () => {
    const list = studies(['root'], ['mid', 'root'], ['leaf', 'mid'], ['side', 'root'])
    const ids = (collapsed: string[]) => visibleStudyTreeRows(list, new Set(collapsed)).map(({ study }) => study.id)
    expect(ids([])).toEqual(['root', 'mid', 'leaf', 'side'])
    // The folded study itself stays visible as the point to unfold it from.
    expect(ids(['mid'])).toEqual(['root', 'mid', 'side'])
    expect(ids(['root'])).toEqual(['root'])
    expect(ids(['leaf'])).toEqual(['root', 'mid', 'leaf', 'side'])
  })

  it('indents a study title with non-breaking spaces for native select options', () => {
    expect(indentedStudyLabel('Round 2', 0)).toBe('Round 2')
    expect(indentedStudyLabel('Round 2', 2)).toBe('\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0Round 2')
  })

  it('lists the studies of one project', () => {
    const list = studies(['a'], ['b', undefined, 'p2'])
    expect(studiesOfProject(list, 'p1').map(({ id }) => id)).toEqual(['a'])
    expect(studiesOfProject(list, 'p2').map(({ id }) => id)).toEqual(['b'])
    // Legacy single-study campaigns are their own project.
    expect(studiesOfProject([campaign('legacy')], 'legacy').map(({ id }) => id)).toEqual(['legacy'])
  })

  it('resolves the owning project of legacy single-study campaigns', () => {
    expect(projectIdOf(campaign('legacy'))).toBe('legacy')
    expect(projectIdOf({ ...campaign('s1'), projectId: 'p1' })).toBe('p1')
  })

  it('walks ancestors nearest first and stops on broken links', () => {
    const list = studies(['a'], ['b', 'a'], ['c', 'b'])
    expect(studyAncestorIds(list[2], list)).toEqual(['b', 'a'])
    expect(studyAncestorIds(list[0], list)).toEqual([])
    // b -> a -> b would loop; the walk stops at the repeat.
    const loop = studies(['a', 'b'], ['b', 'a'])
    expect(studyAncestorIds(loop[1], loop)).toEqual(['a'])
    expect(studyAncestorIds({ ...list[1], parentStudyId: 'missing' }, list)).toEqual([])
  })

  it('rejects moving a study under itself or one of its own sub-studies', () => {
    const list = studies(['a'], ['b', 'a'], ['c', 'b'], ['d'])
    expect(wouldLoopStudyTree(list, 'a', 'a')).toBe(true)
    expect(wouldLoopStudyTree(list, 'a', 'b')).toBe(true)
    expect(wouldLoopStudyTree(list, 'a', 'c')).toBe(true)
    expect(wouldLoopStudyTree(list, 'c', 'a')).toBe(false)
    expect(wouldLoopStudyTree(list, 'd', 'a')).toBe(false)
    expect(wouldLoopStudyTree(list, 'd', 'unknown')).toBe(false)
  })
})
