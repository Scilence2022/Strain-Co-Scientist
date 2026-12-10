import { CULTURE_MODE_KEYS, cultureModeLabel, hostLabel } from '../i18n/display'
import { useI18n, type MessageKey } from '../i18n'
import { effectiveHost, selectedPathway } from '@shared/engineering'
import { useEffect, useState } from 'react'
import {
  buildStudyTree,
  flattenStudyTree,
  indentedStudyLabel,
  studiesOfProject,
  visibleStudyTreeRows,
  wouldLoopStudyTree
} from '@shared/studyTree'
import { useStore } from '../store/useStore'
import { CampaignStatusPill, Empty } from '../components/ui'
import {
  IconBranch,
  IconCampaigns,
  IconChevron,
  IconFolder,
  IconFolderOpen,
  IconLayers,
  IconPlay,
  IconPlus,
  IconTrash
} from '../components/Icons'
import {
  DEFAULT_TOURNAMENT_CONFIG,
  type Campaign,
  type ComputeBudget,
  type EngineeringObjective,
  type LabContext,
  type Project,
  type TournamentConfig
} from '@shared/domain'
import type { CreateCampaignInput, ProjectFolderSummary } from '@shared/ipc'
import { TournamentConfigEditor } from '../components/TournamentConfigEditor'
import { Drawer } from '../components/Drawer'
import { StudyConfigurationComparison } from '../components/StudyConfigurationComparison'
import { METRIC_LABELS, METRIC_UNITS } from '@shared/workbench'
import { campaignInputSchema, projectInputSchema } from '@shared/validation'
import { useAiContext } from '../hooks/useAiContext'

const OBJECTIVES: { value: EngineeringObjective; label: MessageKey }[] = [
  { value: 'increase-titer', label: 'projects.increaseTiter' },
  { value: 'increase-rate', label: 'projects.increaseProductionRate' },
  { value: 'increase-yield', label: 'projects.increaseYield' },
  { value: 'broaden-substrate', label: 'projects.broadenSubstrateRange' },
  { value: 'improve-tolerance', label: 'projects.improveToleranceRobustness' },
  { value: 'reduce-byproduct', label: 'projects.reduceByproduct' },
  { value: 'improve-stability', label: 'projects.improveStability' },
  { value: 'other', label: 'projects.other' }
]

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function Campaigns(): JSX.Element {
  const { t, timeAgo, number } = useI18n()
  const {
    projects,
    selectedProjectId,
    campaigns,
    selectedId,
    selectProject,
    selectCampaign,
    refreshProjects,
    setView,
    pendingCreateModal,
    clearPendingCreateModal,
    requestCreateStudy,
    openAssets,
    reportError
  } = useStore()

  const [creatingProject, setCreatingProject] = useState(false)
  const [editingProject, setEditingProject] = useState<Project | null>(null)
  /** The open study form: the project it creates in and the study the new one builds on. */
  const [studyForm, setStudyForm] = useState<{ project: Project; parent: Campaign | null } | null>(null)
  const [movingStudy, setMovingStudy] = useState<Campaign | null>(null)
  const [collapsedStudies, setCollapsedStudies] = useState<Set<string>>(() => new Set())
  const [folderSummary, setFolderSummary] = useState<ProjectFolderSummary | null>(null)
  const [defaultWorkspaceRoot, setDefaultWorkspaceRoot] = useState<string>('')

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? projects[0] ?? null
  const activeStudies = activeProject ? studiesOfProject(campaigns, activeProject.id) : []
  // A study that builds on another is listed under it; folding a study hides its sub-studies.
  const studyRows = visibleStudyTreeRows(activeStudies, collapsedStudies)
  const studyById = new Map(activeStudies.map((study) => [study.id, study]))
  const toggleStudy = (studyId: string) =>
    setCollapsedStudies((prev) => {
      const next = new Set(prev)
      if (next.has(studyId)) next.delete(studyId)
      else next.add(studyId)
      return next
    })

  useAiContext({
    subView: creatingProject ? 'new-project' : studyForm ? (studyForm.parent ? 'new-sub-study' : 'new-study') : movingStudy ? 'move-study' : 'list',
    summary: activeProject
      ? `Active project "${activeProject.title}": ${activeStudies.length} study/studies; each sub-study is listed under the study it builds on`
      : '0 projects'
  })

  // Consume sidebar "+ New Project" / "+ New Study" / per-study "New sub-study" requests.
  useEffect(() => {
    if (!pendingCreateModal) return
    if (pendingCreateModal.kind === 'project') {
      setCreatingProject(true)
    } else if (pendingCreateModal.kind === 'study') {
      const target = projects.find((p) => p.id === pendingCreateModal.projectId) ?? activeProject
      if (target) {
        setStudyForm({
          project: target,
          parent: pendingCreateModal.parentStudyId
            ? campaigns.find((study) => study.id === pendingCreateModal.parentStudyId) ?? null
            : null
        })
      } else {
        setCreatingProject(true)
      }
    }
    clearPendingCreateModal()
  }, [pendingCreateModal, projects, activeProject, campaigns, clearPendingCreateModal])

  // Load folder summary for the active project.
  useEffect(() => {
    if (!activeProject) {
      setFolderSummary(null)
      return
    }
    let cancelled = false
    void window.api.getProjectFolderSummary(activeProject.id).then(
      (summary) => { if (!cancelled) setFolderSummary(summary) },
      () => { if (!cancelled) setFolderSummary(null) }
    )
    return () => { cancelled = true }
  }, [activeProject?.id, activeStudies.length])

  useEffect(() => {
    let cancelled = false
    void window.api.getSystemStatus().then(
      (status) => { if (!cancelled && status.projectsRoot) setDefaultWorkspaceRoot(status.projectsRoot) },
      () => {}
    )
    return () => { cancelled = true }
  }, [])

  const onOpenProjectFolder = async (projectId: string) => {
    try {
      await window.api.openProjectFolder(projectId)
    } catch (err) {
      reportError(err)
    }
  }

  const onAttachFolder = async () => {
    try {
      const res = await window.api.attachProjectFolder()
      if (res.ok && res.project) {
        await refreshProjects()
        await selectProject(res.project.id)
      } else if (!res.cancelled && res.message) {
        reportError(res.message)
      }
    } catch (err) {
      reportError(err)
    }
  }

  const onDeleteProject = async (project: Project) => {
    const studyCount = campaigns.filter((c) => (c.projectId ?? c.id) === project.id).length
    if (!confirm(t('projects.deleteProjectConfirm', { project: project.title, count: studyCount }))) return
    const deleteDisk = confirm(t('projects.deleteProjectFilesConfirm', { path: project.folderPath }))
    try {
      await window.api.deleteProject(project.id, deleteDisk)
      await refreshProjects()
      const next = useStore.getState().projects[0] ?? null
      await selectProject(next?.id ?? null)
    } catch (err) {
      reportError(err)
    }
  }

  const onDeleteStudy = async (study: Campaign) => {
    // Deleting a study splices it out of the tree: its sub-studies move up one level.
    const childCount = campaigns.filter((c) => c.parentStudyId === study.id).length
    const message = childCount > 0
      ? t('projects.deleteStudyWithChildrenConfirm', { study: study.title, count: childCount })
      : t('projects.deleteStudyConfirm', { study: study.title })
    if (!confirm(message)) return
    try {
      await window.api.deleteCampaign(study.id)
      await refreshProjects()
      const remaining = studiesOfProject(useStore.getState().campaigns, activeProject?.id ?? '')
      await selectCampaign(remaining.some((c) => c.id === selectedId) ? selectedId : remaining[0]?.id ?? null)
    } catch (err) {
      reportError(err)
    }
  }

  const onImportArchive = async () => {
    const res = await window.api.importProjectArchive()
    if (res.ok && res.campaign) {
      await refreshProjects()
      await selectCampaign(res.campaign.id)
      setView('dashboard')
    } else if (!res.cancelled && res.message) {
      reportError(res.message)
    }
  }

  const onExportArchive = async (id: string) => {
    const res = await window.api.exportProjectArchive(id)
    if (!res.ok && !res.cancelled && res.message) {
      reportError(res.message)
    }
  }

  return (
    <div className="page col gap-lg">
      <div className="row gap-sm wrap">
        <h1 style={{ fontSize: 'var(--fs-xl)' }}>{t('common.projectInfo')}</h1>
        <span className="spacer" />
        <button type="button" className="btn" onClick={() => void onAttachFolder()}>
          <IconFolderOpen size={15} />{' '}{t('projects.openExistingFolder')}
        </button>
        <button type="button" className="btn" onClick={() => void onImportArchive()}>
          {t('projects.importArchive')}
        </button>
        <button type="button" className="btn btn-primary" onClick={() => setCreatingProject(true)}>
          <IconPlus size={15} />{' '}{t('projects.newProject')}
        </button>
      </div>

      {projects.length === 0 ? (
        <Empty
          icon={<IconCampaigns size={36} />}
          title={t('projects.startWithAProductionProblem')}
          hint={t('projects.emptyProjectsHint')}
          action={
            <button type="button" className="btn btn-primary" onClick={() => setCreatingProject(true)}>
              <IconPlus size={15} />{' '}{t('projects.newProject')}
            </button>
          }
        />
      ) : (
        <>
          {/* Active Project Workspace Hub */}
          {activeProject && (
            <section className="card project-hub-card col gap-md">
              <div className="row gap-md wrap" style={{ alignItems: 'flex-start' }}>
                <div className="col gap-xs" style={{ flex: 1, minWidth: 240 }}>
                  <div className="eyebrow">{t('projects.activeProjectWorkspace')}</div>
                  <h2 style={{ fontSize: 'var(--fs-xl)' }}>{activeProject.title}</h2>
                  <div className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
                    {activeProject.productTarget}
                    {activeProject.description ? ` · ${activeProject.description}` : ''}
                  </div>
                </div>
                <div className="row gap-sm wrap">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setView('literature')}
                  >
                    {t('literature.title')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setView('knowledge')}
                  >
                    {t('knowledge.title')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => openAssets()}
                  >
                    {t('navigation.strainsPlasmids')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setEditingProject(activeProject)}
                  >
                    {t('projects.editProject')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    title={t('projects.deleteProject')}
                    aria-label={`${t('projects.deleteProject')} ${activeProject.title}`}
                    onClick={() => void onDeleteProject(activeProject)}
                  >
                    <IconTrash size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => setStudyForm({ project: activeProject, parent: null })}
                  >
                    <IconPlus size={14} />{' '}{t('projects.newStudy')}
                  </button>
                </div>
              </div>

              {/* The project's engineering plan: chosen once, shared by every study in the project */}
              <div className="project-folder-bar">
                <div className="row gap-sm wrap" style={{ alignItems: 'center' }}>
                  <span>{t('projects.engineeringPlan')}</span>
                  <span className="hint">{t('planning.sharedByEveryStudy')}</span>
                  <span className="spacer" />
                  <button type="button" className="btn btn-sm" onClick={() => setView('hosts')}>
                    {t('common.hostSelection')}: {effectiveHost(activeProject).preset === 'agnostic' ? t('planning.noHostSelected') : hostLabel(t, effectiveHost(activeProject))}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setView('pathways')}>
                    {t('common.synthesisPathways')}: {selectedPathway(activeProject)?.title ?? t('projects.noPathwayChosenYet')}
                  </button>
                </div>
              </div>

              {/* Independent Project Folder Bar */}
              <div className="project-folder-bar">
                <div className="row gap-sm wrap" style={{ alignItems: 'center' }}>
                  <IconFolder size={15} className="muted" />
                  <span className="project-folder-path" title={activeProject.folderPath}>
                    {activeProject.folderPath}
                  </span>
                  <span className="spacer" />
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => void onOpenProjectFolder(activeProject.id)}
                  >
                    <IconFolderOpen size={14} />{' '}{t('projects.openProjectFolder')}
                  </button>
                </div>
                {folderSummary && (
                  <div className="project-folder-grid">
                    {folderSummary.subfolders.map((sub) => (
                      <div key={sub.name} className="project-subfolder-pill">
                        <span className="project-subfolder-name">{sub.name}/</span>
                        <span className="project-subfolder-meta">
                          {number(sub.fileCount)} · {formatBytesCompact(sub.totalBytes)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          {activeProject && activeStudies.length > 0 && (
            <StudyConfigurationComparison key={activeProject.id} campaigns={campaigns} projectId={activeProject.id} />
          )}

          {/* Studies belonging to the active project */}
          {activeProject && (
            <section className="col gap-sm">
              <div className="row gap-sm" style={{ alignItems: 'center' }}>
                <IconLayers size={15} className="muted" />
                <h2 style={{ fontSize: 'var(--fs-md)' }}>
                  {t('projects.studiesInProject', { count: activeStudies.length })}
                </h2>
                <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
                  {t('projects.sharedAssetsHint')}
                </span>
              </div>

              {activeStudies.length === 0 ? (
                <div className="study-empty-box row gap-md wrap">
                  <div className="col gap-xs">
                    <strong>{t('projects.noStudiesYetTitle')}</strong>
                    <span className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
                      {t('projects.noStudiesYetHint')}
                    </span>
                  </div>
                  <span className="spacer" />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setStudyForm({ project: activeProject, parent: null })}
                  >
                    <IconPlus size={14} />{' '}{t('projects.createFirstStudy')}
                  </button>
                </div>
              ) : (
                <div className="study-table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">{t('projects.studyColumn')}</th>
                        <th scope="col">{t('projects.objective')}</th>
                        <th scope="col">{t('projects.referenceTarget')}</th>
                        <th scope="col">{t('projects.status')}</th>
                        <th scope="col">{t('projects.updated')}</th>
                        <th scope="col"><span className="visually-hidden">{t('projects.actions')}</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {studyRows.map(({ study: c, depth, parentId, hasChildren }) => {
                        const collapsed = collapsedStudies.has(c.id)
                        const parent = parentId ? studyById.get(parentId) : undefined
                        const foldLabel = t(collapsed ? 'projects.expandSubStudies' : 'projects.collapseSubStudies', { study: c.title })
                        return (
                          <tr
                            key={c.id}
                            className={`clickable${c.id === selectedId ? ' is-selected-row' : ''}`}
                            onClick={async () => {
                              await selectCampaign(c.id)
                              setView('dashboard')
                            }}
                          >
                            <td>
                              <div className="study-tree-cell" style={{ paddingLeft: depth * 22 }}>
                                {hasChildren ? (
                                  <button
                                    type="button"
                                    className="study-toggle"
                                    aria-expanded={!collapsed}
                                    aria-label={foldLabel}
                                    title={foldLabel}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      toggleStudy(c.id)
                                    }}
                                  >
                                    <IconChevron size={12} className={`nav-chevron${collapsed ? '' : ' is-open'}`} />
                                  </button>
                                ) : (
                                  <span className="study-toggle-space" aria-hidden="true" />
                                )}
                                <div>
                                  <div style={{ fontWeight: 600 }}>{c.title}</div>
                                  {parent && (
                                    <div className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
                                      {t('projects.basedOn', { study: parent.title })}
                                    </div>
                                  )}
                                  <div className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
                                    {c.productTarget}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="muted">
                              {t(OBJECTIVES.find((o) => o.value === c.objective)?.label ?? 'projects.other')}
                            </td>
                            <td>
                              {c.labContext ? (
                                `${c.labContext.baselineValue ?? '?'} → ${c.labContext.targetValue ?? '?'} ${c.labContext.unit ?? ''}`
                              ) : (
                                <span className="faint">{t('common.notSpecified')}</span>
                              )}
                            </td>
                            <td>
                              <CampaignStatusPill status={c.status} />
                            </td>
                            <td className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
                              {timeAgo(c.updatedAt)}
                            </td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <div className="row gap-sm">
                                <button
                                  type="button"
                                  className="btn btn-icon btn-ghost"
                                  title={t('projects.newSubStudy')}
                                  aria-label={`${t('projects.newSubStudy')} ${c.title}`}
                                  onClick={() => requestCreateStudy(activeProject.id, c.id)}
                                >
                                  <IconBranch size={14} />
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-ghost"
                                  title={t('projects.moveStudyHint')}
                                  onClick={() => setMovingStudy(c)}
                                >
                                  {t('projects.moveStudy')}
                                </button>
                                {c.status !== 'running' && (
                                  <button
                                    type="button"
                                    className="btn btn-icon btn-ghost"
                                    title={t('projects.openStudy')}
                                    aria-label={`${t('projects.openStudy')} ${c.title}`}
                                    onClick={async () => {
                                      await selectCampaign(c.id)
                                      setView('dashboard')
                                    }}
                                  >
                                    <IconPlay size={14} />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn btn-sm btn-ghost"
                                  title={t('projects.exportArchive')}
                                  onClick={() => void onExportArchive(c.id)}
                                >
                                  .scs
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-icon btn-ghost"
                                  title={t('projects.delete')}
                                  aria-label={`${t('projects.delete')} ${c.title}`}
                                  onClick={() => void onDeleteStudy(c)}
                                >
                                  <IconTrash size={14} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}

      {creatingProject && (
        <ProjectForm
          defaultWorkspaceRoot={defaultWorkspaceRoot}
          onClose={() => setCreatingProject(false)}
          onCreated={async (project, openNewStudy) => {
            await refreshProjects()
            await selectProject(project.id)
            setCreatingProject(false)
            if (openNewStudy) setStudyForm({ project, parent: null })
          }}
        />
      )}

      {editingProject && (
        <EditProjectForm
          project={editingProject}
          onClose={() => setEditingProject(null)}
          onSaved={async () => {
            await refreshProjects()
            setEditingProject(null)
          }}
        />
      )}

      {studyForm && (
        <StudyForm
          key={studyForm.parent?.id ?? 'top-level'}
          project={studyForm.project}
          parent={studyForm.parent}
          onClose={() => setStudyForm(null)}
        />
      )}

      {movingStudy && activeProject && (
        <MoveStudyForm
          study={movingStudy}
          studies={activeStudies}
          onClose={() => setMovingStudy(null)}
          onMoved={async () => {
            await refreshProjects()
            setMovingStudy(null)
          }}
        />
      )}
    </div>
  )
}

/**
 * Re-hang a study in the project tree. It may move under any study of its
 * project except itself and its own sub-studies, which would close a loop.
 */
function MoveStudyForm({
  study,
  studies,
  onClose,
  onMoved
}: {
  study: Campaign
  studies: Campaign[]
  onClose: () => void
  onMoved: () => Promise<void>
}): JSX.Element {
  const { t } = useI18n()
  const [parentId, setParentId] = useState(study.parentStudyId ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const candidates = flattenStudyTree(buildStudyTree(studies)).filter(
    ({ study: candidate }) => !wouldLoopStudyTree(studies, study.id, candidate.id)
  )

  const submit = async () => {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await window.api.updateStudyParent(study.id, parentId || null)
      await onMoved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Drawer
      title={t('projects.moveStudyTitle')}
      subtitle={t('projects.moveStudySubtitle')}
      onClose={() => { if (!saving) onClose() }}
    >
      <div className="drawer-body col gap-md">
        <div>
          <b>{study.title}</b>
        </div>
        <div className="field">
          <label htmlFor="move-study-parent">{t('projects.studyParent')}</label>
          <select id="move-study-parent" value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">{t('projects.topLevelStudy')}</option>
            {candidates.map(({ study: candidate, depth }) => (
              <option key={candidate.id} value={candidate.id}>{indentedStudyLabel(candidate.title, depth)}</option>
            ))}
          </select>
          <span className="hint">{t('projects.moveStudyHint')}</span>
        </div>
        {error && <div className="form-error" role="alert">{error}</div>}
      </div>
      <div className="drawer-footer">
        <span className="spacer" />
        <button type="button" className="btn" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving || parentId === (study.parentStudyId ?? '')}
          onClick={() => void submit()}
        >
          {saving ? t('common.saving') : t('common.save')}
        </button>
      </div>
    </Drawer>
  )
}

function ProjectForm({
  defaultWorkspaceRoot,
  onClose,
  onCreated
}: {
  defaultWorkspaceRoot: string
  onClose: () => void
  onCreated: (project: Project, openNewStudy: boolean) => Promise<void>
}): JSX.Element {
  const { t } = useI18n()
  const [title, setTitle] = useState('')
  const [productTarget, setProductTarget] = useState('')
  const [description, setDescription] = useState('')
  const [folderPath, setFolderPath] = useState('')
  const [createFirstStudy, setCreateFirstStudy] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const pickFolder = async () => {
    const picked = await window.api.pickProjectDirectory()
    if (picked) setFolderPath(picked)
  }

  const submit = async () => {
    if (submitting) return
    const payload = {
      title: (title.trim() || productTarget.trim()),
      productTarget: (productTarget.trim() || title.trim()),
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(folderPath.trim() ? { folderPath: folderPath.trim() } : {})
    }
    const parsed = projectInputSchema.safeParse(payload)
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => i.message).join('. '))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const project = await window.api.createProject(payload)
      await onCreated(project, createFirstStudy)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Drawer
      title={t('projects.createProjectTitle')}
      subtitle={t('projects.createProjectSubtitle')}
      onClose={() => { if (!submitting) onClose() }}
    >
      <div className="drawer-body col gap-md">
        <div className="field">
          <label htmlFor="new-project-title">{t('projects.projectNameLabel')}</label>
          <input
            id="new-project-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('projects.projectNamePlaceholder')}
          />
        </div>
        <div className="field">
          <label htmlFor="new-project-product">{t('projects.productOrPhenotype')}</label>
          <input
            id="new-project-product"
            value={productTarget}
            onChange={(e) => setProductTarget(e.target.value)}
            placeholder={t('projects.productExamples')}
          />
        </div>
        <div className="field">
          <label htmlFor="new-project-desc">{t('projects.projectDescriptionLabel')}</label>
          <textarea
            id="new-project-desc"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('projects.projectDescriptionPlaceholder')}
          />
        </div>
        <div className="field">
          <label htmlFor="new-project-folder">{t('projects.projectFolderLabel')}</label>
          <div className="row gap-sm">
            <input
              id="new-project-folder"
              style={{ flex: 1 }}
              value={folderPath}
              onChange={(e) => setFolderPath(e.target.value)}
              placeholder={defaultWorkspaceRoot || t('projects.defaultFolderPlaceholder')}
            />
            <button type="button" className="btn" onClick={() => void pickFolder()}>
              <IconFolderOpen size={14} />{' '}{t('projects.chooseFolder')}
            </button>
          </div>
          <span className="hint">{t('projects.projectFolderHint')}</span>
        </div>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={createFirstStudy}
            onChange={(e) => setCreateFirstStudy(e.target.checked)}
          />{' '}
          {t('projects.createFirstStudyAfterProject')}
        </label>
        {error && <div className="form-error" role="alert">{error}</div>}
      </div>
      <div className="drawer-footer">
        <span className="spacer" />
        <button type="button" className="btn" disabled={submitting} onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={submitting || (!title.trim() && !productTarget.trim())}
          onClick={() => void submit()}
        >
          {submitting ? t('common.saving') : t('projects.createProjectAction')}
        </button>
      </div>
    </Drawer>
  )
}

function EditProjectForm({
  project,
  onClose,
  onSaved
}: {
  project: Project
  onClose: () => void
  onSaved: () => Promise<void>
}): JSX.Element {
  const { t } = useI18n()
  const [title, setTitle] = useState(project.title)
  const [productTarget, setProductTarget] = useState(project.productTarget)
  const [description, setDescription] = useState(project.description ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    if (saving || !title.trim() || !productTarget.trim()) return
    setSaving(true)
    setError(null)
    try {
      await window.api.updateProject(project.id, {
        title: title.trim(),
        productTarget: productTarget.trim(),
        description: description.trim()
      })
      await onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Drawer
      title={t('projects.editProject')}
      subtitle={project.folderPath}
      onClose={() => { if (!saving) onClose() }}
    >
      <div className="drawer-body col gap-md">
        <div className="field">
          <label htmlFor="edit-project-title">{t('projects.projectNameLabel')}</label>
          <input id="edit-project-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="edit-project-product">{t('projects.productOrPhenotype')}</label>
          <input id="edit-project-product" value={productTarget} onChange={(e) => setProductTarget(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="edit-project-desc">{t('projects.projectDescriptionLabel')}</label>
          <textarea id="edit-project-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        {error && <div className="form-error" role="alert">{error}</div>}
      </div>
      <div className="drawer-footer">
        <span className="spacer" />
        <button type="button" className="btn" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving || !title.trim() || !productTarget.trim()}
          onClick={() => void submit()}
        >
          {saving ? t('common.saving') : t('common.save')}
        </button>
      </div>
    </Drawer>
  )
}

const DEPTHS = [
  {
    label: 'projects.focusedScreen',
    hint: 'projects.aSmallSetOfDistinctStrategies',
    budget: { initialGeneration: 3, targetDesigns: 8, maxCycles: 6 }
  },
  {
    label: 'projects.balancedExploration',
    hint: 'projects.broaderStrategyCoverageWithIterativeReview',
    budget: { initialGeneration: 6, targetDesigns: 24, maxCycles: 30 }
  },
  {
    label: 'projects.extendedExploration',
    hint: 'projects.moreAlternativesAndRefinementUsesMore',
    budget: { initialGeneration: 8, targetDesigns: 48, maxCycles: 60 }
  }
] as const

/** A parent study's reference value as a form string, blank when it has none. */
const referenceValue = (value: number | undefined): string => (value === undefined ? '' : String(value))

function StudyForm({
  project,
  parent,
  onClose
}: {
  project: Project
  /** The study a sub-study builds on; null for a top-level study. */
  parent: Campaign | null
  onClose: () => void
}): JSX.Element {
  const { t } = useI18n()
  const { refreshProjects, selectCampaign, setView } = useStore()
  const [step, setStep] = useState(0)
  // A sub-study starts from its parent's brief: target, reference conditions, constraints and budget.
  const [productTarget, setProductTarget] = useState(parent?.productTarget ?? project.productTarget)
  const [title, setTitle] = useState('')
  const [objective, setObjective] = useState<EngineeringObjective>(parent?.objective ?? 'increase-titer')
  const [goal, setGoal] = useState('')
  const [tools, setTools] = useState(parent?.constraints.availableTools.join(', ') ?? '')
  const [forbidden, setForbidden] = useState(parent?.constraints.forbiddenInterventions.join(', ') ?? '')
  const [biosafety, setBiosafety] = useState<'BSL-1' | 'BSL-2' | 'unspecified'>(parent?.constraints.biosafety ?? 'unspecified')
  const [onlyNovel, setOnlyNovel] = useState(parent?.constraints.onlyNovel ?? false)
  const [preferences, setPreferences] = useState(parent?.preferences ?? '')
  const [lab, setLab] = useState<LabContext>(
    parent?.labContext ? { ...parent.labContext } : { metric: 'titer', unit: 'g/L' }
  )
  const [baseline, setBaseline] = useState(referenceValue(parent?.labContext?.baselineValue))
  const [target, setTarget] = useState(referenceValue(parent?.labContext?.targetValue))
  const [budget, setBudget] = useState<Pick<ComputeBudget, 'initialGeneration' | 'targetDesigns' | 'maxCycles'>>(() =>
    parent
      ? {
          initialGeneration: parent.computeBudget.initialGeneration,
          targetDesigns: parent.computeBudget.targetDesigns,
          maxCycles: parent.computeBudget.maxCycles
        }
      : DEPTHS[1].budget
  )
  const [depth, setDepth] = useState(() =>
    parent
      ? DEPTHS.findIndex(
          (d) =>
            d.budget.maxCycles === parent.computeBudget.maxCycles &&
            d.budget.targetDesigns === parent.computeBudget.targetDesigns &&
            d.budget.initialGeneration === parent.computeBudget.initialGeneration
        )
      : 1
  )
  const [maxTotalTokensInput, setMaxTotalTokensInput] = useState('')
  const [tournamentConfig, setTournamentConfig] =
    useState<TournamentConfig>(parent ? parent.tournamentConfig : DEFAULT_TOURNAMENT_CONFIG)
  const [inheritParent, setInheritParent] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const setContext = (key: keyof LabContext, value: string) =>
    setLab((l) => ({ ...l, [key]: value }))
  const validGoal = !!productTarget.trim() && !!goal.trim()
  const validReference =
    (!baseline.trim() || Number.isFinite(Number(baseline))) &&
    (!target.trim() || Number.isFinite(Number(target))) &&
    (!(baseline.trim() || target.trim()) || !!lab.unit?.trim())

  const submit = async () => {
    if (!validGoal || !validReference || submitting) return
    const trimmedTokens = maxTotalTokensInput.trim()
    let parsedMaxTokens: number | undefined
    if (trimmedTokens !== '') {
      const num = Number(trimmedTokens)
      if (!Number.isInteger(num) || num < 1_000 || num > 100_000_000) {
        setError(t('projects.maxTotalTokensRangeError'))
        return
      }
      parsedMaxTokens = num
    }
    const input: CreateCampaignInput = {
      projectId: project.id,
      ...(parent ? { parentStudyId: parent.id, inheritParentContext: inheritParent } : {}),
      title: title.trim() || productTarget.trim(),
      productTarget: productTarget.trim(),
      objective,
      goal: goal.trim(),
      labContext: {
        ...lab,
        baselineValue: baseline.trim() ? Number(baseline) : undefined,
        targetValue: target.trim() ? Number(target) : undefined
      },
      constraints: {
        availableTools: splitList(tools),
        forbiddenInterventions: splitList(forbidden),
        biosafety,
        onlyNovel
      },
      preferences: preferences.trim(),
      tournamentConfig,
      computeBudget: {
        ...budget,
        ...(parsedMaxTokens !== undefined ? { maxTotalTokens: parsedMaxTokens } : {})
      }
    }
    const validation = campaignInputSchema.safeParse(input)
    if (!validation.success) {
      setError(validation.error.issues.map((i) => i.message).join('. '))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const campaign = await window.api.createCampaign(input)
      await refreshProjects()
      await selectCampaign(campaign.id)
      // The study already shares the project's host and pathway; there is nothing left to choose here.
      setView('dashboard')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <Drawer
      title={t(parent ? 'projects.newSubStudyTitle' : 'projects.newStudyTitle')}
      subtitle={
        parent
          ? t('projects.newSubStudySubtitle', { project: project.title, study: parent.title })
          : t('projects.newStudySubtitle', { project: project.title })
      }
      onClose={() => {
        if (!submitting) onClose()
      }}
    >
      <div className="wizard-steps">
        {[t('projects.researchGoal'), t('projects.experimentalReference'), t('projects.labConstraints')].map((label, i) => (
          <button
            type="button"
            key={label}
            aria-current={step === i ? 'step' : undefined}
            disabled={submitting || (i > 0 && !validGoal) || (i > 1 && !validReference)}
            onClick={() => setStep(i)}
            className={step === i ? 'current' : ''}
          >
            <span>{i + 1}</span>
            {label}
          </button>
        ))}
      </div>
      <div className="drawer-body">
        {step === 0 && (
          <div className="col gap-md">
            <div className="section-intro">
              <h3>{t('projects.whatDoYouWantToImprove')}</h3>
              <p>{t('projects.describeTheProductionProblemInYour')}</p>
            </div>
            <div className="field">
              <label htmlFor="project-title">{t('projects.studyNameOptional')}</label>
              <input
                id="project-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('projects.studyNamePlaceholder')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-product">{t('projects.productOrPhenotype')}</label>
              <input
                id="project-product"
                value={productTarget}
                onChange={(e) => setProductTarget(e.target.value)}
                placeholder={t('projects.productExamples')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-objective">{t('projects.mainImprovement')}</label>
              <select
                id="project-objective"
                value={objective}
                onChange={(e) => {
                  const value = e.target.value as EngineeringObjective
                  const metric: LabContext['metric'] =
                    value === 'increase-yield'
                      ? 'yield'
                      : value === 'increase-rate'
                        ? 'rate'
                        : value === 'improve-tolerance'
                          ? 'tolerance'
                          : value === 'increase-titer' || value === 'reduce-byproduct'
                            ? 'titer'
                            : 'other'
                  setObjective(value)
                  setLab((l) => ({ ...l, metric, unit: METRIC_UNITS[metric] }))
                  setBaseline('')
                  setTarget('')
                }}
              >
                {OBJECTIVES.map((o) => (
                  <option key={o.value} value={o.value}>
                    {t(o.label)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="project-goal">{t('projects.requiredResearchGoal')}</label>
              <textarea
                id="project-goal"
                rows={4}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder={t('projects.whatLimitsProductionTodayWhatImprovement')}
              />
            </div>
            {parent && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={inheritParent}
                  onChange={(e) => setInheritParent(e.target.checked)}
                />{' '}
                {t('projects.inheritParentContext')}
              </label>
            )}
          </div>
        )}
        {step === 1 && (
          <div className="col gap-md">
            <div className="section-intro">
              <h3>{t('projects.whatIsTheComparisonBasedOn')}</h3>
              <p>{t('projects.keepBaselineAndTargetInThe')}</p>
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="project-metric">{t('projects.primaryMeasurement')}</label>
                <select
                  id="project-metric"
                  value={lab.metric}
                  onChange={(e) => {
                    const metric = e.target.value as LabContext['metric']
                    setLab((l) => ({ ...l, metric, unit: METRIC_UNITS[metric] }))
                    setBaseline('')
                    setTarget('')
                  }}
                >
                  {(Object.keys(METRIC_LABELS) as LabContext['metric'][]).map((v) => (
                    <option value={v} key={v}>
                      {t(`metric.${v}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="project-unit">{t('projects.measurementUnit', { required: baseline || target ? ' *' : '' })}</label>
                <input
                  id="project-unit"
                  value={lab.unit ?? ''}
                  onChange={(e) => setContext('unit', e.target.value)}
                  placeholder={t('projects.unitExamples')}
                />
              </div>
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="project-baseline">{t('projects.currentBaseline')}</label>
                <input
                  id="project-baseline"
                  type="number"
                  step="any"
                  value={baseline}
                  onChange={(e) => setBaseline(e.target.value)}
                  placeholder={t('projects.unknownIsOk')}
                />
              </div>
              <div className="field">
                <label htmlFor="project-target">{t('projects.successTarget')}</label>
                <input
                  id="project-target"
                  type="number"
                  step="any"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  placeholder={t('projects.yourExperimentalDecisionThreshold')}
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="project-reference">{t('projects.referenceParentalStrain')}</label>
              <input
                id="project-reference"
                value={lab.baselineStrain ?? ''}
                onChange={(e) => setContext('baselineStrain', e.target.value)}
                placeholder={t('projects.whichStrainProducedTheBaseline')}
              />
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="project-carbon">{t('projects.carbonSource')}</label>
                <input
                  id="project-carbon"
                  value={lab.carbonSource ?? ''}
                  onChange={(e) => setContext('carbonSource', e.target.value)}
                  placeholder={t('projects.substrateAndConcentrationIfKnown')}
                />
              </div>
              <div className="field">
                <label htmlFor="project-culture">{t('projects.cultureFormat')}</label>
                <select
                  id="project-culture"
                  value={lab.cultureMode ?? ''}
                  onChange={(e) => setContext('cultureMode', e.target.value)}
                >
                  <option value="">{t('common.notSpecified')}</option>
                  {Object.entries(CULTURE_MODE_KEYS).map(([value, key]) => (
                    <option key={value} value={value}>{t(key)}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="project-medium">{t('projects.medium')}</label>
              <input
                id="project-medium"
                value={lab.medium ?? ''}
                onChange={(e) => setContext('medium', e.target.value)}
                placeholder={t('projects.definedComplexMediumKeySupplements')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-conditions">{t('projects.cultureConditions')}</label>
              <input
                id="project-conditions"
                value={lab.conditions ?? ''}
                onChange={(e) => setContext('conditions', e.target.value)}
                placeholder={t('projects.temperaturePhAerationInductionSamplingTime')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-assay">{t('projects.availableMeasurements')}</label>
              <input
                id="project-assay"
                value={lab.assay ?? ''}
                onChange={(e) => setContext('assay', e.target.value)}
                placeholder={t('projects.productAssaySubstrateConsumptionGrowthByproducts')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-bottlenecks">{t('projects.knownBottlenecksPreviousAttempts')}</label>
              <textarea
                id="project-bottlenecks"
                rows={3}
                value={lab.bottlenecks ?? ''}
                onChange={(e) => setContext('bottlenecks', e.target.value)}
                placeholder={t('projects.whatHasAlreadyWorkedOrFailed')}
              />
            </div>
          </div>
        )}
        {step === 2 && (
          <div className="col gap-md">
            <div className="section-intro">
              <h3>{t('projects.fitTheProposalsToYourLab')}</h3>
              <p>{t('projects.theseConstraintsSteerTheResearchSaving')}</p>
            </div>
            <div className="field">
              <label htmlFor="project-tools">{t('projects.availableEngineeringMethods')}</label>
              <input
                id="project-tools"
                value={tools}
                onChange={(e) => setTools(e.target.value)}
                placeholder={t('projects.methodExamples')}
              />
              <span className="hint">{t('projects.separateMethodsWithCommasLeaveBlank')}</span>
            </div>
            <div className="field">
              <label htmlFor="project-forbidden">{t('projects.excludeFromProposals')}</label>
              <input
                id="project-forbidden"
                value={forbidden}
                onChange={(e) => setForbidden(e.target.value)}
                placeholder={t('projects.exclusionExamples')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-preferences">{t('projects.practicalRequirements')}</label>
              <textarea
                id="project-preferences"
                rows={2}
                value={preferences}
                onChange={(e) => setPreferences(e.target.value)}
                placeholder={t('projects.maxEditsPerStrainAvailableScreening')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-biosafety">{t('projects.labBiosafetyContext')}</label>
              <select
                id="project-biosafety"
                value={biosafety}
                onChange={(e) => setBiosafety(e.target.value as typeof biosafety)}
              >
                <option value="unspecified">{t('common.notSpecified')}</option>
                <option value="BSL-1">BSL-1</option>
                <option value="BSL-2">BSL-2</option>
              </select>
            </div>
            <div className="section-title">{t('projects.howBroadlyShouldResearchExplore')}</div>
            <div className="col gap-sm">
              {DEPTHS.map((d, i) => (
                <button
                  type="button"
                  key={d.label}
                  aria-pressed={depth === i}
                  className={`depth-option ${depth === i ? 'selected' : ''}`}
                  onClick={() => {
                    setDepth(i)
                    setBudget(d.budget)
                  }}
                >
                  <b>{t(d.label)}</b>
                  <span>{t(d.hint)}</span>
                  <small>{t('projects.upToDesignsResearchRounds', { designs: d.budget.targetDesigns, rounds: d.budget.maxCycles })}</small>
                </button>
              ))}
            </div>
            <details className="advanced">
              <summary>{t('projects.advancedResearchComparisonSettings')}</summary>
              <div className="grid grid-3">
                {(['initialGeneration', 'targetDesigns', 'maxCycles'] as const).map((key, i) => (
                  <div className="field" key={key}>
                    <label htmlFor={`budget-${key}`}>
                      {[t('projects.initialProposals'), t('projects.targetDesigns'), t('projects.maxRounds')][i]}
                    </label>
                    <input
                      id={`budget-${key}`}
                      type="number"
                      min={1}
                      max={key === 'initialGeneration' ? 20 : 120}
                      value={budget[key]}
                      onChange={(e) => {
                        setDepth(-1)
                        setBudget((b) => ({ ...b, [key]: Number(e.target.value) }))
                      }}
                    />
                  </div>
                ))}
              </div>
              <div className="field" style={{ marginTop: 10 }}>
                <label htmlFor="budget-maxTotalTokens">{t('projects.maxTotalTokens')}</label>
                <input
                  id="budget-maxTotalTokens"
                  type="number"
                  inputMode="numeric"
                  min={1000}
                  max={100000000}
                  step={1000}
                  value={maxTotalTokensInput}
                  placeholder={t('projects.maxTotalTokensPlaceholder')}
                  onChange={(e) => {
                    setMaxTotalTokensInput(e.target.value)
                    if (error) setError(null)
                  }}
                />
                <span className="hint">{t('projects.maxTotalTokensHint')}</span>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={onlyNovel}
                  onChange={(e) => setOnlyNovel(e.target.checked)}
                />{' '}{t('projects.restrictProposalsToNovelStrategies')}</label>
              <TournamentConfigEditor value={tournamentConfig} onChange={setTournamentConfig} />
            </details>
            <div className="brief-summary">
              <b>{title.trim() || productTarget.trim()}</b>
              <p>{goal}</p>
              <span className="muted">{t('projects.referenceTargetSummary', { baseline: baseline || t('common.unspecified'), target: target || t('common.unspecified'), culture: lab.unit })}{' '}
                · {lab.cultureMode ? cultureModeLabel(t, lab.cultureMode) : t('projects.cultureFormatUnspecified')}
              </span>
            </div>
          </div>
        )}
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className="drawer-footer">
        <span className="hint">{t('projects.stepOf3', { step: step + 1 })}</span>
        <span className="spacer" />
        {step > 0 && (
          <button type="button" className="btn" disabled={submitting} onClick={() => setStep(step - 1)}>{t('projects.back')}</button>
        )}
        {step < 2 ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={step === 0 ? !validGoal : !validReference}
            onClick={() => setStep(step + 1)}
          >{t('projects.continue')}</button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!validGoal || !validReference || submitting}
            onClick={() => void submit()}
          >
            {submitting ? t('common.saving') : t('projects.saveStudy')}
          </button>
        )}
      </div>
    </Drawer>
  )
}

function splitList(s: string): string[] {
  return s
    .split(/[,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
}
