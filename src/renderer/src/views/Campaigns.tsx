import { useEffect, useState } from 'react'
import type { Project } from '@shared/domain'
import { effectiveHost, selectedPathway } from '@shared/engineering'
import type { ProjectFolderSummary } from '@shared/ipc'
import { studiesOfProject } from '@shared/studyTree'
import { projectInputSchema } from '@shared/validation'
import { useI18n } from '../i18n'
import { hostLabel } from '../i18n/display'
import { useAiContext } from '../hooks/useAiContext'
import { useStore } from '../store/useStore'
import { Drawer } from '../components/Drawer'
import { IconCampaigns, IconFolder, IconFolderOpen, IconLayers, IconPlus, IconTrash } from '../components/Icons'
import { ProjectStudyList } from '../components/ProjectStudyList'
import { ProjectShareForm } from '../components/ProjectShareForm'
import { TeamWorkspace } from '../components/TeamWorkspace'
import { StudyConfigurationComparison } from '../components/StudyConfigurationComparison'
import { Empty } from '../components/ui'

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function Campaigns(): JSX.Element {
  const { t, number } = useI18n()
  const {
    projects,
    selectedProjectId,
    campaigns,
    selectProject,
    selectCampaign,
    refreshProjects,
    setView,
    pendingEditor,
    closeEditor,
    requestCreateStudy,
    openAssets,
    reportError
  } = useStore()

  const [creatingProject, setCreatingProject] = useState(false)
  const [editingProject, setEditingProject] = useState<Project | null>(null)
  const [sharingProject, setSharingProject] = useState<Project | null>(null)
  const [teamWorkspaceOpen, setTeamWorkspaceOpen] = useState(false)
  const [folderSummary, setFolderSummary] = useState<ProjectFolderSummary | null>(null)
  const [defaultWorkspaceRoot, setDefaultWorkspaceRoot] = useState<string>('')

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? projects[0] ?? null
  const activeStudies = activeProject ? studiesOfProject(campaigns, activeProject.id) : []
  useAiContext({
    subView: creatingProject ? 'new-project' : 'list',
    summary: activeProject ? `Active project "${activeProject.title}": ${activeStudies.length} studies` : '0 projects'
  })

  useEffect(() => {
    if (pendingEditor?.kind !== 'project') return
    setCreatingProject(true)
    closeEditor()
  }, [pendingEditor, closeEditor])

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

  const [backupBusy, setBackupBusy] = useState(false)
  const onBackup = async (projectId: string) => {
    setBackupBusy(true)
    try {
      const res = await window.api.exportProjectBackup(projectId)
      if (!res.ok && !res.cancelled) reportError(res.message ?? t('projects.backupFailed'))
    } catch (error) { reportError(error) }
    finally { setBackupBusy(false) }
  }
  const onRestoreBackup = async () => {
    setBackupBusy(true)
    try {
      const res = await window.api.restoreProjectBackup()
      if (res.ok && res.project) {
        await refreshProjects()
        await selectProject(res.project.id)
      } else if (!res.cancelled) reportError(res.message ?? t('projects.backupFailed'))
    } catch (error) { reportError(error) }
    finally { setBackupBusy(false) }
  }

  const onImportShare = async () => {
    setBackupBusy(true)
    try {
      const res = await window.api.importProjectShare()
      if (res.ok && res.project) {
        await refreshProjects()
        await selectProject(res.project.id)
      } else if (!res.cancelled) {
        // If an interrupted import left an isolated, marked-incomplete copy,
        // show the latest project list with that status rather than hiding it.
        await refreshProjects()
        reportError(res.message ?? t('projects.shareFailed'))
      }
    } catch (err) { reportError(err) }
    finally { setBackupBusy(false) }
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
        <button type="button" className="btn" disabled={backupBusy} onClick={() => void onRestoreBackup()}>
          {t('projects.restoreBackup')}
        </button>
        <button type="button" className="btn" disabled={backupBusy} onClick={() => void onImportShare()}>
          {t('projects.importShare')}
        </button>
        <button className="btn" type="button" onClick={() => setTeamWorkspaceOpen(true)}>
          {t('projects.teamWorkspace')}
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
              {activeProject.shareImportIncomplete && (
                <div className="form-error" role="alert">{t('projects.shareIncomplete')}</div>
              )}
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
                    onClick={() => requestCreateStudy(activeProject.id)}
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
                  <button type="button" className="btn btn-sm" disabled={backupBusy} title={t('projects.backupHint')} onClick={() => void onBackup(activeProject.id)}>
                    {t('projects.exportBackup')}
                  </button>
                  <button type="button" className="btn btn-sm" disabled={backupBusy || !!activeProject.shareImportIncomplete}
                    onClick={() => setSharingProject(activeProject)}>
                    {t('projects.shareProject')}
                  </button>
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

          {activeProject && (
            <section className="col gap-sm">
              <div className="row gap-sm wrap">
                <IconLayers size={15} className="muted" />
                <h2 style={{ fontSize: 'var(--fs-md)' }}>
                  {t('projects.studiesInProject', { count: activeStudies.length })}
                </h2>
                <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
                  {t('projects.sharedAssetsHint')}
                </span>
                <span className="spacer" />
                <button type="button" className="btn btn-sm" onClick={() => setView('studies')}>
                  {t('studies.allStudies')}
                </button>
              </div>
              <ProjectStudyList key={activeProject.id} project={activeProject} studies={activeStudies} />
            </section>
          )}
        </>
      )}

      {teamWorkspaceOpen && (
        <TeamWorkspace localProjects={projects} onClose={() => setTeamWorkspaceOpen(false)} onRefreshLocal={refreshProjects} onImported={async (project) => {
          await refreshProjects()
          await selectProject(project.id)
        }} />
      )}

      {sharingProject && (
        <ProjectShareForm key={sharingProject.id} project={sharingProject} onClose={() => setSharingProject(null)} />
      )}

      {creatingProject && (
        <ProjectForm
          defaultWorkspaceRoot={defaultWorkspaceRoot}
          onClose={() => setCreatingProject(false)}
          onCreated={async (project, openNewStudy) => {
            await refreshProjects()
            await selectProject(project.id)
            setCreatingProject(false)
            if (openNewStudy) requestCreateStudy(project.id)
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

    </div>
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
