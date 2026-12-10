import { useState } from 'react'
import { studiesOfProject } from '@shared/studyTree'
import { IconBranch, IconCampaigns, IconLayers, IconPlus } from '../components/Icons'
import { ProjectStudyList } from '../components/ProjectStudyList'
import { Empty } from '../components/ui'
import { useAiContext } from '../hooks/useAiContext'
import { useI18n } from '../i18n'
import { useStore } from '../store/useStore'

export function ProjectStudies(): JSX.Element {
  const { t } = useI18n()
  const { projects, selectedProjectId, campaigns, requestCreateProject, requestCreateStudy } = useStore()
  const project = projects.find((entry) => entry.id === selectedProjectId)
  const studies = project ? studiesOfProject(campaigns, project.id) : []
  const [topology, setTopology] = useState(false)
  useAiContext({
    subView: topology ? 'topology' : 'list',
    summary: project ? `Project "${project.title}" with ${studies.length} studies` : 'No active project'
  })

  return (
    <div className="page col gap-lg">
      <div className="page-heading">
        <div>
          <h1>{t('sidebar.studies')}</h1>
          {project && <p className="muted">{project.title} · {t('projects.studiesInProject', { count: studies.length })}</p>}
        </div>
        {project && studies.length > 0 && (
          <button type="button" className="btn btn-primary" onClick={() => requestCreateStudy(project.id)}>
            <IconPlus size={15} />{' '}{t('projects.newStudy')}
          </button>
        )}
      </div>
      {project ? (
        <>
          {studies.length > 0 && (
            <div className="row gap-xs wrap" role="group" aria-label={t('studies.displayMode')}>
              <button type="button" className={`btn${topology ? '' : ' btn-primary'}`} aria-pressed={!topology} onClick={() => setTopology(false)}>
                <IconLayers size={15} />{' '}{t('studies.list')}
              </button>
              <button type="button" className={`btn${topology ? ' btn-primary' : ''}`} aria-pressed={topology} onClick={() => setTopology(true)}>
                <IconBranch size={15} />{' '}{t('studies.topology')}
              </button>
            </div>
          )}
          <ProjectStudyList key={project.id} project={project} studies={studies} topology={topology} />
        </>
      ) : (
        <Empty
          icon={<IconCampaigns size={36} />}
          title={t('projects.startWithAProductionProblem')}
          hint={t('projects.emptyProjectsHint')}
          action={<button type="button" className="btn btn-primary" onClick={requestCreateProject}>{t('projects.newProject')}</button>}
        />
      )}
    </div>
  )
}
