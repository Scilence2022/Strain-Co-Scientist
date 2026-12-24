import { buildStudyTree, flattenStudyTree, indentedStudyLabel, studiesOfProject } from '@shared/studyTree'
import { useI18n } from '../i18n'
import { useStore } from '../store/useStore'
import { IconFolderOpen, IconPlus } from './Icons'

function folderBasename(path?: string): string {
  if (!path) return ''
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

export function ProjectPicker({ compact = false }: { compact?: boolean }): JSX.Element {
  const { t } = useI18n()
  const {
    projects,
    campaigns,
    selectedProjectId,
    selectedId,
    selectProject,
    selectCampaign,
    requestCreateProject,
    reportError
  } = useStore()

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? null
  const projectLabel = (project: typeof projects[number]) => project.shareImportIncomplete
    ? `${project.title} (${t('projects.shareIncompleteShort')})`
    : project.title
  // Sub-studies sit indented under the study they build on.
  const activeStudies = activeProject
    ? flattenStudyTree(buildStudyTree(studiesOfProject(campaigns, activeProject.id)))
    : []

  const openFolder = async () => {
    if (!activeProject) return
    try {
      await window.api.openProjectFolder(activeProject.id)
    } catch (err) {
      reportError(err)
    }
  }

  if (compact) {
    return (
      <div className="topbar-context row gap-xs">
        <label className="project-picker topbar-picker">
          <span className="visually-hidden">{t('topBar.currentResearchProject')}</span>
          <select
            value={selectedProjectId ?? ''}
            disabled={!projects.length}
            title={activeProject ? projectLabel(activeProject) : undefined}
            onChange={(event) => void selectProject(event.target.value || null)}
          >
            {!projects.length && <option value="">{t('topBar.noResearchProjectsYet')}</option>}
            {projects.map((project) => (
              <option key={project.id} value={project.id}>{projectLabel(project)}</option>
            ))}
          </select>
        </label>
        {activeStudies.length > 0 && (
          <>
            <span className="topbar-sep" aria-hidden="true">/</span>
            <label className="project-picker topbar-picker">
              <span className="visually-hidden">{t('sidebar.studies')}</span>
              <select
                value={selectedId ?? ''}
                title={activeStudies.find(({ study }) => study.id === selectedId)?.study.title}
                onChange={(event) => void selectCampaign(event.target.value || null)}
              >
                {activeStudies.map(({ study, depth }) => (
                  <option key={study.id} value={study.id}>{indentedStudyLabel(study.title, depth)}</option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="project-switcher">
      <div className="project-switcher-header">
        <span className="project-switcher-label">{t('navigation.projectSection')}</span>
        <div className="project-switcher-actions">
          {activeProject && (
            <button
              type="button"
              className="sidebar-mini-btn"
              onClick={() => void openFolder()}
              title={t('projects.openProjectFolder')}
              aria-label={t('projects.openProjectFolder')}
            >
              <IconFolderOpen size={14} />
            </button>
          )}
          <button
            type="button"
            className="sidebar-mini-btn"
            onClick={requestCreateProject}
            title={t('projects.newProject')}
            aria-label={t('projects.newProject')}
          >
            <IconPlus size={14} />
          </button>
        </div>
      </div>

      <label className="project-picker-select-wrap">
        <span className="visually-hidden">{t('topBar.currentResearchProject')}</span>
        <select
          className="project-picker-select"
          value={selectedProjectId ?? ''}
          disabled={!projects.length}
          title={activeProject ? projectLabel(activeProject) : undefined}
          onChange={(event) => void selectProject(event.target.value || null)}
        >
          {!projects.length && <option value="">{t('topBar.noResearchProjectsYet')}</option>}
          {projects.map((project) => {
            const count = campaigns.filter((c) => (c.projectId ?? c.id) === project.id).length
            return (
              <option key={project.id} value={project.id}>
                {projectLabel(project)}{count > 0 ? ` (${count})` : ''}
              </option>
            )
          })}
        </select>
      </label>

      {activeProject?.folderPath && (
        <button
          type="button"
          className="project-folder-chip"
          onClick={() => void openFolder()}
          title={activeProject.folderPath}
        >
          <IconFolderOpen size={12} />
          <span>{folderBasename(activeProject.folderPath)}</span>
        </button>
      )}
    </div>
  )
}
