import { useState } from 'react'
import type { Campaign } from '@shared/domain'
import { literatureResearch, type LiteratureResearchScope, type LiteratureResearchStatus } from '@shared/literature'
import { Empty, References } from '../components/ui'
import { useI18n } from '../i18n'
import { hostLabel } from '../i18n/display'
import { useStore } from '../store/useStore'
import { ProjectLiterature } from './LiteratureWorkspace'
import { useAiContext } from '../hooks/useAiContext'

export function LiteratureResearch(): JSX.Element {
  const { t } = useI18n()
  const project = useStore((state) => state.snapshot?.campaign)
  const setView = useStore((state) => state.setView)
  const research = project && literatureResearch(project)
  useAiContext(
    research && 'pathway' in research
      ? {
          selectedPathwayId: research.pathway.id,
          subView: research.status,
          summary: `Literature research for ${research.pathway.title} (${research.status})`
        }
      : { subView: research?.status ?? 'none', summary: 'Literature research' }
  )

  return (
    <div className="page col gap-lg literature-page">
      <header className="page-heading">
        <div>
          <h1>{t('literature.step')}</h1>
          {project && <p className="muted">{project.title}</p>}
        </div>
        <button className="btn" onClick={() => setView('literature')}>{t('literature.title')}</button>
      </header>

      {!project || !research ? (
        <Empty title={t('planning.chooseAResearchProject')}
          action={<button className="btn btn-primary" onClick={() => setView('campaigns')}>{t('common.researchProjects')}</button>} />
      ) : 'pathway' in research ? (
        <ScopedLiteratureResearch key={research.pathway.id} project={project} research={research} />
      ) : (
        <Empty title={t(`literature.progress.${research.status}`)} hint={t('literature.prerequisiteHelp')}
          action={<button className="btn btn-primary" onClick={() => setView(research.status === 'needs-host' ? 'hosts' : 'pathways')}>
            {t(research.status === 'needs-host' ? 'common.hostSelection' : 'common.synthesisPathways')}
          </button>} />
      )}
    </div>
  )
}

function ScopedLiteratureResearch({ project, research }: {
  project: Campaign
  research: LiteratureResearchScope
}): JSX.Element {
  const { t } = useI18n()
  const setView = useStore((state) => state.setView)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const updateStatus = async (status: LiteratureResearchStatus) => {
    setSaving(true)
    setError('')
    try {
      await window.api.setLiteratureResearchStatus(project.id, research.pathway.id, status)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <section className="card pad-lg col gap-md">
        <div className="card-head row wrap gap-sm">
          <div className="col gap-sm">
            <h2 className="card-title">{research.pathway.title}</h2>
            <p className="muted">{hostLabel(t, research.host)}</p>
          </div>
          <strong role="status">{t(`literature.progress.${research.status}`)}</strong>
        </div>
        <p className="hint">{t('literature.researchHelp')}</p>
        <References citations={research.pathway.citations} />
        <div className="row wrap gap-sm">
          {research.status !== 'completed' && <button className="btn btn-primary" disabled={saving}
            onClick={() => void updateStatus('completed')}>{t('literature.completeResearch')}</button>}
          {research.status === 'pending' && <button className="btn" disabled={saving}
            onClick={() => void updateStatus('deferred')}>{t('literature.deferResearch')}</button>}
          {research.status !== 'pending' && <button className="btn" disabled={saving}
            onClick={() => setView('designs')}>{t('planning.openCandidateDesigns')} →</button>}
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
      </section>
      <ProjectLiterature projectId={project.id} view="literature-research" initialQuery={research.query} />
    </>
  )
}
