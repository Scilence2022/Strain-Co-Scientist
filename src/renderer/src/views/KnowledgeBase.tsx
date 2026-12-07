import { useEffect, useMemo, useState } from 'react'
import type { CampaignSnapshot } from '@shared/domain'
import type { KnowledgeEntry, KnowledgeProposal } from '@shared/knowledge'
import type { LiteratureFullTextResult, LiteratureRecord } from '@shared/literature'
import { DesignStatusBadge, Empty, EvidenceBadge, OutcomeBadge } from '../components/ui'
import { useI18n } from '../i18n'
import {
  createKnowledgeSearch, knowledgeRecords, knowledgeKinds, withFullText, type KnowledgeKind, type KnowledgeMatch
} from '../knowledgeSearch'
import { useStore } from '../store/useStore'
import { EntryStatusBadge, KnowledgeEntriesView } from './KnowledgeEntries'
import { useAiContext } from '../hooks/useAiContext'

const PAGE_SIZE = 25

export function KnowledgeBase(): JSX.Element {
  const { t } = useI18n()
  const { snapshot, setView } = useStore()
  const tab = useStore((state) => state.knowledgeTab)
  const selectTab = useStore((state) => state.selectKnowledgeTab)
  const sourceRecordId = useStore((state) => state.sourceRecordId)
  const [proposals, setProposals] = useState<KnowledgeProposal[]>([])
  useAiContext({
    subView: tab,
    ...(tab === 'entries' && sourceRecordId ? { selectedKnowledgeEntryId: sourceRecordId } : {}),
    summary: `Knowledge base (${tab}, ${proposals.length} pending proposals)`
  })

  useEffect(() => {
    if (!snapshot) return
    let cancelled = false
    void window.api.listKnowledgeProposals(snapshot.campaign.id).then(
      (list) => { if (!cancelled) setProposals(list) },
      () => { if (!cancelled) setProposals([]) }
    )
    return () => { cancelled = true }
  }, [snapshot?.campaign.id])

  return (
    <div className="page col gap-lg">
      <header className="page-heading">
        <div>
          {snapshot && <div className="eyebrow">{snapshot.campaign.title}</div>}
          <h1>{t('knowledge.title')}</h1>
        </div>
      </header>
      {snapshot ? (
        <>
          <div className="page literature-nav row gap-sm wrap" role="group" aria-label={t('knowledge.title')}>
            <button className={tab === 'search' ? 'btn btn-primary' : 'btn'} aria-pressed={tab === 'search'}
              onClick={() => selectTab('search')}>{t('knowledge.tabs.search')}</button>
            <button className={tab === 'entries' ? 'btn btn-primary' : 'btn'} aria-pressed={tab === 'entries'}
              onClick={() => selectTab('entries')}>
              {t('knowledge.tabs.entries')}{proposals.length > 0 ? ` (${proposals.length})` : ''}
            </button>
          </div>
          {tab === 'search' ? <ProjectKnowledge snapshot={snapshot} /> : (
            <KnowledgeEntriesView snapshot={snapshot} proposals={proposals} onProposalsChange={setProposals} />
          )}
        </>
      ) : (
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
  const [entries, setEntries] = useState<KnowledgeEntry[]>([])
  const [literatureFailed, setLiteratureFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<KnowledgeKind | ''>('')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [fullText, setFullText] = useState<{ query: string; result: LiteratureFullTextResult } | null>(null)
  const [fullTextFailed, setFullTextFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void Promise.all([window.api.listLiterature(campaign.id), window.api.listKnowledgeEntries(campaign.id)]).then(
      ([records, list]) => { if (!cancelled) { setLiterature(records); setEntries(list) } },
      () => { if (!cancelled) setLiteratureFailed(true) }
    )
    return () => { cancelled = true }
  }, [campaign.id, retry])

  // The main process indexes attachments on first use, so an empty query still
  // warms the full-text index when the page opens.
  useEffect(() => {
    let cancelled = false
    setFullTextFailed(false)
    void window.api.searchLiteratureFullText(campaign.id, query).then(
      (result) => { if (!cancelled) setFullText({ query, result }) },
      () => { if (!cancelled) setFullTextFailed(true) }
    )
    return () => { cancelled = true }
  }, [campaign.id, query, retry])

  const search = useMemo(() => createKnowledgeSearch(knowledgeRecords(
    { campaign, designs, results, reviews, metaReviews }, literature ?? [], entries, t
  )), [campaign, designs, results, reviews, metaReviews, literature, entries, t])
  const fullTextResult = fullText?.query === query ? fullText.result : null
  const searchingFullText = !!query.trim() && !fullTextResult && !fullTextFailed
  const matches = useMemo(() => withFullText(search(query, kind), literature ?? [], fullTextResult, query, kind),
    [search, query, kind, literature, fullTextResult])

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
      {fullTextFailed && <div className="card row gap-sm wrap" role="alert">
        <span>{t('knowledge.fullTextError')}</span>
        <button className="btn btn-sm" onClick={() => {
          setFullTextFailed(false)
          setRetry((count) => count + 1)
        }}>{t('common.retry')}</button>
      </div>}
      {!literature && !literatureFailed && <p role="status" className="hint">{t('literature.loading')}</p>}
      {searchingFullText && <p role="status" className="hint">{t('knowledge.fullTextSearching')}</p>}
      {fullTextResult && fullTextResult.status.unreadable > 0 && <p className="hint">
        {t('knowledge.fullTextUnreadable', { count: fullTextResult.status.unreadable })}
      </p>}
      {matches.length > 0 ? (
        <section className="col gap-sm" aria-label={t('knowledge.results')}>
          <div className="hint" role="status">{t('knowledge.matchCount', { count: matches.length })}</div>
          <ul className="knowledge-list col gap-sm">
            {matches.slice(0, limit).map((entry) => (
              <KnowledgeItem key={`${entry.kind}:${entry.sourceId}`} entry={entry} date={date}
                onOpen={() => openSource(entry.kind, entry.sourceId)} />
            ))}
          </ul>
          {matches.length > limit && <div>
            <button className="btn" onClick={() => setLimit((value) => value + PAGE_SIZE)}>{t('knowledge.showMore')}</button>
          </div>}
        </section>
      ) : (literature || literatureFailed) && !searchingFullText && (
        <Empty title={t(query.trim() || kind || literatureFailed ? 'knowledge.noMatches' : 'knowledge.empty')} />
      )}
    </>
  )
}

function Excerpt({ parts }: { parts: { text: string; match: boolean }[] }): JSX.Element {
  return <p className="knowledge-excerpt">
    {parts.map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : part.text)}
  </p>
}

function KnowledgeItem({ entry, date, onOpen }: { entry: KnowledgeMatch; date: (value: number) => string; onOpen: () => void }): JSX.Element {
  const { t } = useI18n()
  return (
    <li className="card knowledge-item">
      <div className="col gap-sm">
        <div className="row gap-sm wrap">
          <span className="badge accent">{t(`knowledge.${entry.kind}`)}</span>
          {entry.passages && <span className="badge">{t('knowledge.fullText')}</span>}
          <span className="hint">{date(entry.date)}</span>
        </div>
        <button className="text-button knowledge-source" onClick={onOpen}>{entry.title}</button>
        {entry.details && <div className="muted">{entry.details}</div>}
        {entry.excerpt && <Excerpt parts={entry.excerpt.parts} />}
        {entry.passages?.map((passage) => (
          <div className="knowledge-passage" key={passage.fileId}>
            <span className="hint">{passage.fileName}</span>
            <Excerpt parts={passage.excerpt.parts} />
          </div>
        ))}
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
        {entry.kind === 'entry' && <>
          <span className="badge">{t(`knowledge.entryKind.${entry.entryKind}`)}</span>
          <EntryStatusBadge status={entry.status} />
        </>}
      </div>
    </li>
  )
}
