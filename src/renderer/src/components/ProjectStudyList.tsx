import { useState, type ReactNode } from 'react'
import type { Campaign, Project } from '@shared/domain'
import { buildStudyTree, visibleStudyTreeRows, type StudyTreeNode } from '@shared/studyTree'
import { useI18n } from '../i18n'
import { useStore } from '../store/useStore'
import { IconBranch, IconChevron, IconEdit, IconPlus, IconTrash } from './Icons'
import { MoveStudyForm } from './MoveStudyForm'
import { CampaignStatusPill } from './ui'

export function ProjectStudyList({ project, studies, topology = false }: {
  project: Project
  studies: Campaign[]
  topology?: boolean
}): JSX.Element {
  const { t, timeAgo } = useI18n()
  const { selectedId, setView, selectCampaign, refreshProjects, requestCreateStudy, requestEditStudy, reportError } = useStore()
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [movingStudy, setMovingStudy] = useState<Campaign | null>(null)
  const [deletingStudyId, setDeletingStudyId] = useState<string | null>(null)

  const openStudy = async (study: Campaign) => {
    await selectCampaign(study.id)
    if (useStore.getState().selectedId === study.id) setView('dashboard')
  }

  const deleteStudy = async (study: Campaign) => {
    const count = studies.filter((child) => child.parentStudyId === study.id).length
    const message = count
      ? t('projects.deleteStudyWithChildrenConfirm', { study: study.title, count })
      : t('projects.deleteStudyConfirm', { study: study.title })
    if (deletingStudyId || !window.confirm(message)) return
    setDeletingStudyId(study.id)
    try {
      await window.api.deleteCampaign(study.id)
      await refreshProjects()
      const state = useStore.getState()
      if (state.selectedProjectId === project.id && state.selectedId === study.id) {
        await state.selectProject(project.id)
      }
    } catch (err) {
      reportError(err)
    } finally {
      setDeletingStudyId(null)
    }
  }

  const exportStudy = async (study: Campaign) => {
    try {
      const res = await window.api.exportProjectArchive(study.id)
      if (!res.ok && !res.cancelled && res.message) reportError(res.message)
    } catch (err) {
      reportError(err)
    }
  }

  const toggleStudy = (id: string) => setCollapsed((previous) => {
    const next = new Set(previous)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const title = (study: Campaign) => (
    <button
      type="button"
      className="study-title-button"
      aria-label={t('studies.openNamedStudy', { study: study.title })}
      onClick={() => void openStudy(study)}
    >
      {study.title}
    </button>
  )

  const actions = (study: Campaign) => (
    <div className="row gap-xs study-actions" role="group" aria-label={t('studies.studyActions', { study: study.title })}>
      <button
        type="button"
        className="btn btn-icon btn-ghost"
        title={t(study.status === 'running' ? 'studies.pauseToEdit' : 'studies.editParameters')}
        aria-label={t('studies.editParameters')}
        disabled={study.status === 'running' || deletingStudyId === study.id}
        onClick={() => requestEditStudy(study.id)}
      >
        <IconEdit size={15} />
      </button>
      <button
        type="button"
        className="btn btn-icon btn-ghost"
        title={t('projects.newSubStudy')}
        aria-label={t('projects.newSubStudy')}
        disabled={deletingStudyId === study.id}
        onClick={() => requestCreateStudy(project.id, study.id)}
      >
        <IconBranch size={15} />
      </button>
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        title={t('projects.moveStudyHint')}
        disabled={deletingStudyId === study.id}
        onClick={() => setMovingStudy(study)}
      >
        {t('projects.moveStudy')}
      </button>
      <button type="button" className="btn btn-sm btn-ghost" title={t('projects.exportArchive')} onClick={() => void exportStudy(study)}>
        .scs
      </button>
      <button
        type="button"
        className="btn btn-icon btn-ghost"
        title={t('projects.delete')}
        aria-label={t('studies.deleteNamedStudy', { study: study.title })}
        disabled={deletingStudyId !== null}
        onClick={() => void deleteStudy(study)}
      >
        <IconTrash size={15} />
      </button>
    </div>
  )

  if (studies.length === 0) {
    return (
      <div className="study-empty-box row gap-md wrap">
        <div className="col gap-xs">
          <strong>{t('projects.noStudiesYetTitle')}</strong>
          <span className="muted">{t('projects.noStudiesYetHint')}</span>
        </div>
        <span className="spacer" />
        <button type="button" className="btn btn-primary btn-sm" onClick={() => requestCreateStudy(project.id)}>
          <IconPlus size={14} />{' '}{t('projects.createFirstStudy')}
        </button>
      </div>
    )
  }

  const studyById = new Map(studies.map((study) => [study.id, study]))
  return (
    <>
      {topology ? (
        <div className="study-topology">
          <p className="hint">{t('studies.topologyHint')}</p>
          <StudyBranches nodes={buildStudyTree(studies)} renderNode={(study, parent) => (
            <div className={`study-node${study.id === selectedId ? ' is-selected' : ''}`}>
              <div className="col gap-xs">
                {title(study)}
                <span className="hint">{t(`researchType.${study.researchType ?? 'strain'}`)} · {study.researchTarget ?? study.productTarget}</span>
                {parent && <span className="visually-hidden">{t('projects.basedOn', { study: parent.title })}</span>}
              </div>
              <CampaignStatusPill status={study.status} />
              {actions(study)}
            </div>
          )} />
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
              {visibleStudyTreeRows(studies, collapsed).map(({ study, depth, parentId, hasChildren }) => {
                const folded = collapsed.has(study.id)
                const parent = parentId ? studyById.get(parentId) : undefined
                const foldLabel = t(folded ? 'projects.expandSubStudies' : 'projects.collapseSubStudies', { study: study.title })
                return (
                  <tr
                    key={study.id}
                    className={`clickable${study.id === selectedId ? ' is-selected-row' : ''}`}
                    onClick={(event) => {
                      if (!(event.target instanceof Element) || !event.target.closest('button, .study-actions')) void openStudy(study)
                    }}
                  >
                    <td>
                      <div className="study-tree-cell" style={{ paddingInlineStart: depth * 22 }}>
                        {hasChildren ? (
                          <button type="button" className="study-toggle" aria-expanded={!folded} title={foldLabel} aria-label={foldLabel} onClick={() => toggleStudy(study.id)}>
                            <IconChevron size={12} className={`nav-chevron${folded ? '' : ' is-open'}`} />
                          </button>
                        ) : (
                          <span className="study-toggle-space" aria-hidden="true" />
                        )}
                        <div className="col">
                          {title(study)}
                          {parent && <span className="hint">{t('projects.basedOn', { study: parent.title })}</span>}
                          <span className="hint">{study.researchTarget ?? study.productTarget}</span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="col">
                        {t(`objective.${study.objective}`)}
                        <span className="hint">{t(`researchType.${study.researchType ?? 'strain'}`)}</span>
                      </div>
                    </td>
                    <td>
                      {study.labContext
                        ? <div className="col">
                            <span>{t(`metric.${study.labContext.metric}`)}</span>
                            {(study.labContext.baselineValue !== undefined || study.labContext.targetValue !== undefined) && (
                              <span className="hint">{`${study.labContext.baselineValue ?? '?'} → ${study.labContext.targetValue ?? '?'} ${study.labContext.unit ?? ''}`}</span>
                            )}
                          </div>
                        : <span className="faint">{t('common.notSpecified')}</span>}
                    </td>
                    <td><CampaignStatusPill status={study.status} /></td>
                    <td className="muted">{timeAgo(study.updatedAt)}</td>
                    <td>{actions(study)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {movingStudy && (
        <MoveStudyForm
          study={movingStudy}
          studies={studies}
          onClose={() => setMovingStudy(null)}
          onMoved={async () => {
            await refreshProjects()
            setMovingStudy(null)
          }}
        />
      )}
    </>
  )
}

function StudyBranches({ nodes, parent, renderNode }: {
  nodes: StudyTreeNode[]
  parent?: Campaign
  renderNode: (study: Campaign, parent?: Campaign) => ReactNode
}): JSX.Element {
  return (
    <ul className="study-branches" role="list">
      {nodes.map(({ study, children }) => (
        <li key={study.id}>
          {renderNode(study, parent)}
          {children.length > 0 && <StudyBranches nodes={children} parent={study} renderNode={renderNode} />}
        </li>
      ))}
    </ul>
  )
}
