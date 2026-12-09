import type { Campaign } from './domain'

/**
 * Study tree helpers (pure — shared by the engine and the renderer).
 *
 * Studies hang off a project in a forest: a follow-up study points at the
 * study it builds on through `parentStudyId`. Everything that lists a
 * project's studies (sidebar, Project info table, pickers, assistant context)
 * goes through `buildStudyTree` so they all agree on the shape.
 */

/** The project a study belongs to (legacy single-study campaigns are their own project). */
export function projectIdOf(campaign: Campaign): string {
  return campaign.projectId ?? campaign.id
}

/** The studies of one project, in the order they are given. */
export function studiesOfProject(campaigns: readonly Campaign[], projectId: string): Campaign[] {
  return campaigns.filter((campaign) => projectIdOf(campaign) === projectId)
}

export interface StudyTreeNode {
  study: Campaign
  /** 0 for a top-level study. */
  depth: number
  parentId?: string
  children: StudyTreeNode[]
}

/** One pre-order row of a study tree, for rendering a flat table with indentation. */
export interface StudyTreeRow {
  study: Campaign
  depth: number
  parentId?: string
  hasChildren: boolean
}

/**
 * Arrange a project's studies as a forest by `parentStudyId`, parents before
 * their children. Siblings are listed most recently updated first, like the
 * project's study list, whatever order the studies arrive in.
 *
 * A study whose parent is absent from `studies`, or belongs to another
 * project — deleted, or hand-edited data — is shown as a root rather than
 * disappearing, and a cycle in the parent links is cut at its first member so
 * the walk always terminates and nothing is silently dropped.
 */
export function buildStudyTree(studies: readonly Campaign[]): StudyTreeNode[] {
  const byId = new Map(studies.map((study) => [study.id, study]))
  const childrenOf = new Map<string, Campaign[]>()
  const roots: Campaign[] = []
  for (const study of studies) {
    const parentId = study.parentStudyId
    const parent = parentId && parentId !== study.id ? byId.get(parentId) : undefined
    if (parent && projectIdOf(parent) === projectIdOf(study)) {
      const siblings = childrenOf.get(parentId!) ?? []
      siblings.push(study)
      childrenOf.set(parentId!, siblings)
    } else {
      roots.push(study)
    }
  }
  // Creation time and id break ties so the order cannot flicker between renders.
  const byRecency = (a: Campaign, b: Campaign): number =>
    b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1)
  roots.sort(byRecency)
  for (const siblings of childrenOf.values()) siblings.sort(byRecency)

  const visited = new Set<string>()
  const build = (study: Campaign, depth: number, parentId?: string): StudyTreeNode => {
    visited.add(study.id)
    return {
      study,
      depth,
      ...(parentId ? { parentId } : {}),
      children: (childrenOf.get(study.id) ?? [])
        .filter((child) => !visited.has(child.id))
        .map((child) => build(child, depth + 1, study.id))
    }
  }
  const forest = roots.map((root) => build(root, 0))
  // Rescue members of a cycle so nothing disappears silently.
  for (const study of studies) {
    if (!visited.has(study.id)) forest.push(build(study, 0))
  }
  return forest
}

/** Pre-order (parent first, then each child's subtree) rows of a study forest. */
export function flattenStudyTree(forest: readonly StudyTreeNode[]): StudyTreeRow[] {
  const rows: StudyTreeRow[] = []
  const walk = (node: StudyTreeNode): void => {
    rows.push({ study: node.study, depth: node.depth, ...(node.parentId ? { parentId: node.parentId } : {}), hasChildren: node.children.length > 0 })
    node.children.forEach(walk)
  }
  forest.forEach(walk)
  return rows
}

/** The tree's rows with every subtree whose root is in `collapsed` folded away. */
export function visibleStudyTreeRows(studies: readonly Campaign[], collapsed: ReadonlySet<string>): StudyTreeRow[] {
  const rows = flattenStudyTree(buildStudyTree(studies))
  const parentOf = new Map(rows.map(({ study, parentId }) => [study.id, parentId]))
  return rows.filter(({ study }) => {
    for (let parentId = parentOf.get(study.id); parentId !== undefined; parentId = parentOf.get(parentId)) {
      if (collapsed.has(parentId)) return false
    }
    return true
  })
}

/**
 * A study title indented by its depth, for native `<select>` options where
 * leading text is collapsed: non-breaking spaces survive where plain ones don't.
 */
export function indentedStudyLabel(title: string, depth: number): string {
  return `${'\u00a0\u00a0\u00a0'.repeat(depth)}${title}`
}

/**
 * Ancestor ids of a study, nearest parent first. The walk stops at a missing
 * parent or at the first repeated id, so broken data cannot loop it.
 */
export function studyAncestorIds(study: Campaign, studies: readonly Campaign[]): string[] {
  const byId = new Map(studies.map((item) => [item.id, item]))
  const chain: string[] = []
  const seen = new Set([study.id])
  let current = study
  while (current.parentStudyId && !seen.has(current.parentStudyId) && byId.has(current.parentStudyId)) {
    chain.push(current.parentStudyId)
    seen.add(current.parentStudyId)
    current = byId.get(current.parentStudyId)!
  }
  return chain
}

/**
 * Whether making `studyId` a child of `parentId` closes a loop, i.e. `parentId`
 * is the study itself or one of its descendants.
 */
export function wouldLoopStudyTree(studies: readonly Campaign[], studyId: string, parentId: string): boolean {
  if (studyId === parentId) return true
  const parent = studies.find((item) => item.id === parentId)
  return parent ? studyAncestorIds(parent, studies).includes(studyId) : false
}
