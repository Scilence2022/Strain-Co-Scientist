import { useEffect, useMemo, useState } from 'react'
import type { CampaignSnapshot } from '@shared/domain'
import type { LiteratureRecord } from '@shared/literature'
import { DesignStatusBadge, Empty, EvidenceBadge, OutcomeBadge } from '../components/ui'
import { useI18n } from '../i18n'
import { createKnowledgeSearch, knowledgeEntries, knowledgeKinds, type KnowledgeKind } from '../knowledgeSearch'
import { useStore } from '../store/useStore'

const PAGE_SIZE = 25

export function KnowledgeBase(): JSX.Element {
  const { t } = useI18n()
  const { snapshot, setView } = useStore()

  return (
    <div className="page col gap-lg">
      <header className="page-heading">
        <div>
          {snapshot && <div className="eyebrow">{snapshot.campaign.title}</div>}
          <h1>{t('knowledge.title')}</h1>
        </div>
      </header>
      {snapshot ? <ProjectKnowledge snapshot={snapshot} /> : (
        <Empty title={t('knowledge.selectProject')} action={
          <button className="btn" onClick={() => setView('campaigns')}>{t('common.researchProjects')}</button>
        } />
      )}
    </div>
  )
}

function ProjectKnowledge({ snapshot }: { snapshot: CampaignSnapshot }): JSX.Element {
  const { t, date } = useI18n()
  const openSource = useStore((state) => state.openKnowledgeSource)
  const { campaign, designs, results, reviews, metaReviews } = snapshot
  const [literature, setLiterature] = useState<LiteratureRecord[] | null>(null)
  const [literatureFailed, setLiteratureFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<KnowledgeKind | ''>('')
  const [limit, setLimit] = useState(PAGE_SIZE)

  useEffect(() => {
    let cancelled = false
    void window.api.listLiterature(campaign.id).then(
      (records) => { if (!cancelled) setLiterature(records) },
      () => { if (!cancelled) setLiteratureFailed(true) }
    )
    return () => { cancelled = true }
  }, [campaign.id, retry])

  const search = useMemo(() => createKnowledgeSearch(knowledgeEntries(
    { campaign, designs, results, reviews, metaReviews }, literature ?? [], t
  )), [campaign, designs, results, reviews, metaReviews, literature, t])
  const matches = useMemo(() => search(query, kind), [search, query, kind])

  return (
    <>
      <div className="card pad-lg knowledge-filters">
        <label className="field">
          <span>{t('knowledge.search')}</span>
          <input type="search" value={query} maxLength={300} placeholder={t('knowledge.searchPlaceholder')}
            onChange={(event) => { setQuery(event.target.value); setLimit(PAGE_SIZE) }} />
        </label>
        <label className="field">
          <span>{t('knowledge.recordType')}</span>
          <select value={kind} onChange={(event) => {
            const value = event.target.value
            setKind(knowledgeKinds.find((entry) => entry === value) ?? '')
            setLimit(PAGE_SIZE)
          }}>
            <option value="">{t('knowledge.allTypes')}</option>
            {knowledgeKinds.map((value) => <option key={value} value={value}>{t(`knowledge.${value}`)}</option>)}
          </select>
        </label>
      </div>
      {literatureFailed && <div className="card row gap-sm wrap" role="alert">
        <span>{t('knowledge.literatureError')}</span>
        <button className="btn btn-sm" onClick={() => {
          setLiteratureFailed(false)
          setRetry((count) => count + 1)
        }}>{t('common.retry')}</button>
      </div>}
      {!literature && !literatureFailed && <p role="status" className="hint">{t('literature.loading')}</p>}
      {matches.length > 0 ? (
        <section className="col gap-sm" aria-label={t('knowledge.results')}>
          <div className="hint" role="status">{t('knowledge.matchCount', { count: matches.length })}</div>
          <ul className="knowledge-list col gap-sm">
            {matches.slice(0, limit).map((entry) => (
              <li key={`${entry.kind}:${entry.sourceId}`} className="card knowledge-item">
                <div className="col gap-sm">
                  <div className="row gap-sm wrap">
                    <span className="badge accent">{t(`knowledge.${entry.kind}`)}</span>
                    <span className="hint">{date(entry.date)}</span>
                  </div>
                  <button className="text-button knowledge-source" onClick={() => openSource(entry.kind, entry.sourceId)}>
                    {entry.title}
                  </button>
                  {entry.details && <div className="muted">{entry.details}</div>}
                  {entry.excerpt && <p className="knowledge-excerpt">
                    {entry.excerpt.parts.map((part, index) => part.match
                      ? <mark key={index}>{part.text}</mark>
                      : part.text)}
                  </p>}
                </div>
                <div className="row gap-sm wrap">
                  {entry.kind === 'design' && <>
                    <DesignStatusBadge status={entry.status} />
                    <EvidenceBadge grade={entry.evidence} showPredicted />
                  </>}
                  {entry.kind === 'result' && <>
                    <OutcomeBadge outcome={entry.outcome} />
                    {entry.status !== 'recorded' && <span className="badge warn">{t(`results.${entry.status}`)}</span>}
                  </>}
                  {entry.kind === 'roadmap' && <span className="badge">{t('knowledge.synthesis')}</span>}
                </div>
              </li>
            ))}
          </ul>
          {matches.length > limit && <div>
            <button className="btn" onClick={() => setLimit((value) => value + PAGE_SIZE)}>{t('knowledge.showMore')}</button>
          </div>}
        </section>
      ) : (literature || literatureFailed) && (
        <Empty title={t(query.trim() || kind || literatureFailed ? 'knowledge.noMatches' : 'knowledge.empty')} />
      )}
    </>
  )
}
