import type { Campaign } from '@shared/domain'
import { effectiveHost, selectedPathway } from '@shared/engineering'
import { buildStudyTree, flattenStudyTree, studiesOfProject } from '@shared/studyTree'
import { hostName } from './i18n/display'
import type { Translate } from './i18n/locale'

export interface SavedStudyLabels {
  id: string
  title: string
  depth: number
  host: string | null
  pathway: string | null
}

/** Project only the display labels already present in the current study records. */
export function savedStudyLabels(
  campaigns: readonly Campaign[],
  projectId: string,
  t: Translate
): SavedStudyLabels[] {
  const studies = studiesOfProject(campaigns, projectId)
  return flattenStudyTree(buildStudyTree(studies)).map(({ study, depth }) => {
    const host = effectiveHost(study)
    return {
      id: study.id,
      title: study.title,
      depth,
      host: host.preset === 'agnostic' || (host.preset === 'custom' && !host.customName?.trim())
        ? null
        : hostName(t, host),
      pathway: selectedPathway(study)?.title.trim() || null
    }
  })
}

/** Missing labels are shown, not silently equated with or ranked against known labels. */
export function labelsDiffer(label: string | null, reference: string | null): boolean {
  return label !== null && reference !== null && label !== reference
}
