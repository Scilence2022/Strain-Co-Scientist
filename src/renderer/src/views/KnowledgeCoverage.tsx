import { useEffect, useMemo, useState } from 'react'
import type { CampaignSnapshot } from '@shared/domain'
import { knowledgeCoverage, type KnowledgeEntry } from '@shared/knowledge'
import { projectIdOf } from '@shared/studyTree'
import { useI18n } from '../i18n'
import { useStore } from '../store/useStore'

export function KnowledgeCoverage({ snapshot }: { snapshot: CampaignSnapshot }): JSX.Element {
  const { t } = useI18n()
  const { campaign, designs, events, results } = snapshot
  const selectKnowledgeTab = useStore((state) => state.selectKnowledgeTab)
  const openSource = useStore((state) => state.openKnowledgeSource)
  const [entries, setEntries] = useState<KnowledgeEntry[] | null>(null)
  const [entriesFailed, setEntriesFailed] = useState(false)
  const [pending, setPending] = useState<number | null>(null)
  const [retry, setRetry] = useState(0)
  const latestProposalEvent = events.findLast((event) => Array.isArray(event.meta?.proposals))?.id
  const projectId = projectIdOf(campaign)
  const entriesRevision = useStore((state) => state.projectKnowledgeRevisions[projectId])

  useEffect(() => {
    let cancelled = false
    void window.api.listKnowledgeEntries(projectId).then(
      (list) => {
        if (cancelled) return
        setEntries(list)
        setEntriesFailed(false)
      },
      () => { if (!cancelled) setEntriesFailed(true) }
    )
    return () => { cancelled = true }
  }, [projectId, retry, entriesRevision])

  useEffect(() => {
    let cancelled = false
    void window.api.listKnowledgeProposals(projectId).then(
      (list) => { if (!cancelled) setPending(list.length) },
      () => { if (!cancelled) setPending(null) }
    )
    return () => { cancelled = true }
  }, [projectId, latestProposalEvent, retry, entriesRevision])

  const coverage = useMemo(() => entries && knowledgeCoverage(results, entries), [results, entries])
  const designTitles = useMemo(() => new Map(designs.map(({ id, title }) => [id, title])), [designs])

  return (
    <section className="card pad-lg col gap-sm">
      <div className="card-head row wrap">
        <h2 className="card-title">{t('knowledge.coverage.title')}</h2>
        <button className="btn btn-sm" onClick={() => selectKnowledgeTab('entries')}>{t('knowledge.tabs.entries')}</button>
      </div>
      {coverage?.results.total === 0 && <p className="hint">{t('knowledge.coverage.empty')}</p>}
      {coverage && coverage.results.total > 0 && (
        <>
          <p className="hint">{t('knowledge.coverage.help')}</p>
          <CoverageRow label={t('knowledge.coverage.results')} {...coverage.results} />
          <CoverageRow label={t('knowledge.coverage.designs')} {...coverage.designs} />
          {coverage.uncitedResults.length > 0 && (
            <details className="advanced">
              <summary>{t('knowledge.coverage.uncited', { count: coverage.uncitedResults.length })}</summary>
              <ul className="knowledge-list col gap-sm scroll-y" style={{ maxHeight: 220 }}>
                {coverage.uncitedResults.map((result) => (
                  <li key={result.id}>
                    <button className="text-button knowledge-source" onClick={() => openSource('result', result.id)}>
                      {[designTitles.get(result.designId), result.runLabel || t('notebook.record', { id: result.id })]
                        .filter(Boolean).join(' · ')}
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {entriesFailed && (
        <div className="row gap-sm wrap" role="alert">
          <span className="hint">{t('knowledge.entriesError')}</span>
          <button className="btn btn-sm" onClick={() => {
            setEntriesFailed(false)
            setRetry((count) => count + 1)
          }}>{t('common.retry')}</button>
        </div>
      )}
      {!entries && !entriesFailed && <p className="hint" role="status">{t('knowledge.entriesLoading')}</p>}
      {!!pending && <p className="hint">{t('knowledge.coverage.pending', { count: pending })}</p>}
    </section>
  )
}

function CoverageRow({ label, covered, total }: { label: string; covered: number; total: number }): JSX.Element {
  const { t } = useI18n()
  const ratio = covered / total
  return (
    <div>
      <div className="row gap-sm wrap">
        <span className="muted">{label}</span>
        <span className="spacer" />
        <span className="mono">{t('knowledge.coverage.ratio', { covered, total, percent: Math.round(ratio * 100) })}</span>
      </div>
      <div className="bar-mini" aria-hidden="true"><span style={{ width: `${ratio * 100}%` }} /></div>
    </div>
  )
}
