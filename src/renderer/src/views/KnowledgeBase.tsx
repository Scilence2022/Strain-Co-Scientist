import { useEffect, useMemo, useState } from 'react'
import type { Project } from '@shared/domain'
import { effectiveHost } from '@shared/engineering'
import type { GlobalSearchHit, GlobalSearchOptions, StudyRecords } from '@shared/ipc'
import {
  inheritedKnowledge, knowledgeEntryStatuses, knowledgeEntryTiers, type KnowledgeEntry,
  type KnowledgeEntryStatus, type KnowledgeEntryTier, type KnowledgeProposal
} from '@shared/knowledge'
import { projectIdOf } from '@shared/studyTree'
import type { LiteratureFullTextResult, LiteratureRecord } from '@shared/literature'
import { DesignStatusBadge, Empty, EvidenceBadge, OutcomeBadge } from '../components/ui'
import { IconPlus } from '../components/Icons'
import { useI18n } from '../i18n'
import {
  assetRecords, createKnowledgeSearch, knowledgeKinds, studyRecords, withFullText,
  type KnowledgeKind, type KnowledgeMatch, type StudySource
} from '../knowledgeSearch'
import { useStore } from '../store/useStore'
import { EntryStatusBadge, KnowledgeEntriesView } from './KnowledgeEntries'
import { KnowledgeSharedView } from './KnowledgeShared'
import { useAiContext } from '../hooks/useAiContext'

const PAGE_SIZE = 25
const GLOBAL_KINDS = [...knowledgeKinds, 'review'] as const
/** Records are read after a pause in typing, so a query sends one request instead of one per keystroke. */
const SEARCH_DELAY_MS = 180
const EMPTY_RECORDS: StudySource[] = []
const EMPTY_ENTRIES: KnowledgeEntry[] = []

type SearchScope = 'project' | 'global'

/** The project's entries and literature, and the shared knowledge every project reads. */
export type KnowledgeLibrary = {
  entries: KnowledgeEntry[]
  shared: KnowledgeEntry[]
  literature: LiteratureRecord[]
}

export function KnowledgeBase(): JSX.Element {
  const { t } = useI18n()
  const snapshot = useStore((state) => state.snapshot)
  const projects = useStore((state) => state.projects)
  const selectedProjectId = useStore((state) => state.selectedProjectId)
  const setView = useStore((state) => state.setView)
  const activeProject = projects.find((p) => p.id === selectedProjectId) ??
    (snapshot && (!selectedProjectId || projectIdOf(snapshot.campaign) === selectedProjectId) ? snapshot.campaign : undefined)
  const projectId = activeProject?.id
  const tab = useStore((state) => state.knowledgeTab)
  const selectTab = useStore((state) => state.selectKnowledgeTab)
  const sourceRecordId = useStore((state) => state.sourceRecordId)
  const [state, setState] = useState<{
    projectId: string
    library: Omit<KnowledgeLibrary, 'shared'>
    entriesFailed: boolean
    literatureFailed: boolean
  } | null>(null)
  const [retry, setRetry] = useState(0)
  const [proposalState, setProposalState] = useState<{ projectId: string; proposals: KnowledgeProposal[]; failed?: boolean }>()
  const [sharedState, setSharedState] = useState<{ entries: KnowledgeEntry[]; failed?: boolean }>()
  const revision = useStore((state) => state.knowledgeRevision)
  const entriesRevision = useStore((state) => projectId ? state.projectKnowledgeRevisions[projectId] : undefined)
  const sharedRevision = useStore((state) => state.sharedKnowledgeRevision)
  const runWorkspaceTask = useStore((state) => state.runWorkspaceTask)
  const importTask = useStore((state) => projectId ? state.workspaceTasks.get(`knowledge-import:${projectId}`) : undefined)
  const [importNotice, setImportNotice] = useState<{ projectId: string; message: string }>()
  const currentImportNotice = importNotice?.projectId === projectId ? importNotice : undefined
  const current = state && state.projectId === projectId ? state : null
  const proposals = proposalState && proposalState.projectId === projectId ? proposalState.proposals : []
  useAiContext({
    subView: tab,
    ...(tab !== 'search' && sourceRecordId ? { selectedKnowledgeEntryId: sourceRecordId } : {}),
    summary: `Knowledge base (${tab}, ${proposals.length} pending proposals)`
  })

  useEffect(() => {
    if (!projectId) return
    let cancelled = false
    void window.api.listKnowledgeProposals(projectId).then(
      (list) => { if (!cancelled) setProposalState({ projectId, proposals: list }) },
      () => { if (!cancelled) setProposalState({ projectId, proposals: [], failed: true }) }
    )
    return () => { cancelled = true }
  }, [projectId, retry, revision, entriesRevision])

  useEffect(() => {
    if (!projectId) return
    let cancelled = false
    void Promise.allSettled([
      window.api.listKnowledgeEntries(projectId),
      window.api.listLiterature(projectId)
    ]).then(([entries, literature]) => {
      if (!cancelled) setState({
        projectId,
        library: {
          entries: entries.status === 'fulfilled' ? entries.value : [],
          literature: literature.status === 'fulfilled' ? literature.value : []
        },
        entriesFailed: entries.status === 'rejected',
        literatureFailed: literature.status === 'rejected'
      })
    })
    return () => { cancelled = true }
  }, [projectId, retry, entriesRevision])

  useEffect(() => {
    let cancelled = false
    void window.api.listSharedKnowledgeEntries().then(
      (entries) => { if (!cancelled) setSharedState({ entries }) },
      () => { if (!cancelled) setSharedState({ entries: [], failed: true }) }
    )
    return () => { cancelled = true }
  }, [retry, sharedRevision])

  const library = useMemo(() => current ? { ...current.library, shared: sharedState?.entries ?? [] } : null,
    [current, sharedState])
  const recordsRevision = useStore((state) => state.studyRecordsRevision)
  const [recordState, setRecordState] = useState<{ projectId: string; studies: StudyRecords[] } | null>(null)
  const [recordsFailed, setRecordsFailed] = useState(false)

  // The knowledge base belongs to the project, so it reads the records of every
  // study in it, not only of the study selected in the workspace.
  useEffect(() => {
    if (!projectId) return
    let cancelled = false
    setRecordsFailed(false)
    void window.api.listStudyRecords(projectId).then(
      (list) => { if (!cancelled) setRecordState({ projectId, studies: list }) },
      () => { if (!cancelled) setRecordsFailed(true) }
    )
    return () => { cancelled = true }
  }, [projectId, recordsRevision, retry])

  const fetched = recordState && recordState.projectId === projectId ? recordState.studies : null
  // Telemetry events replace the snapshot several times a second during a run;
  // the records it holds change far less often, and only those are read here.
  const currentSnapshot = snapshot && projectIdOf(snapshot.campaign) === projectId ? snapshot : null
  const campaign = currentSnapshot?.campaign
  const designs = currentSnapshot?.designs
  const reviews = currentSnapshot?.reviews
  const results = currentSnapshot?.results
  const metaReviews = currentSnapshot?.metaReviews
  const live = useMemo(() => campaign && designs && reviews && results && metaReviews
    ? { campaign, designs, reviews, results, metaReviews } : null,
  [campaign, designs, reviews, results, metaReviews])
  const records = useMemo(() => {
    if (!fetched) return live ? [live] : EMPTY_RECORDS
    // The selected study is read live, so its records are never behind its events.
    const merged = fetched.map((study) => study.campaign.id === live?.campaign.id ? live : study)
    if (live && !merged.some((study) => study.campaign.id === live.campaign.id)) merged.push(live)
    return merged
  }, [fetched, live])

  const host = activeProject ? effectiveHost(activeProject) : undefined
  const inherited = useMemo(() => inheritedKnowledge(library?.shared ?? [], host), [library, host])
  const counts = useMemo(() => ({
    active: library?.entries.filter((entry) => entry.status === 'active').length ?? 0,
    closed: library?.entries.filter((entry) => entry.status !== 'active').length ?? 0,
    inherited: inherited.filter((entry) => entry.status === 'active').length,
    chassis: inherited.filter((entry) => entry.tier !== 'lab' && entry.status === 'active').length,
    lab: inherited.filter((entry) => entry.tier === 'lab' && entry.status === 'active').length,
    attachments: library?.literature.reduce((total, record) => total + record.attachments.length, 0) ?? 0
  }), [library, inherited])
  const updateEntries = (entries: KnowledgeEntry[]) => setState((previous) =>
    previous && previous.projectId === projectId ? { ...previous, library: { ...previous.library, entries } } : previous)
  const updateShared = (entries: KnowledgeEntry[]) => setSharedState({ entries })
  const reload = () => {
    setRecordsFailed(false)
    setRetry((count) => count + 1)
  }
  const importFiles = () => {
    if (!projectId) return
    setImportNotice({ projectId, message: '' })
    void runWorkspaceTask(`knowledge-import:${projectId}`, {
      view: 'knowledge', projectId, labelKey: 'workspace.importKnowledge'
    }, async () => {
      const result = await window.api.importLiterature(projectId, null)
      if (!result) return
      setState((previous) => previous && previous.projectId === projectId
        ? { ...previous, library: { ...previous.library, literature: result.records }, literatureFailed: false }
        : previous)
      setImportNotice({
        projectId,
        message: [
          t('knowledge.imported', { saved: result.added + result.updated, duplicates: result.duplicates }),
          result.unrecognized ? t('literature.unrecognized', { count: result.unrecognized }) : '',
          result.failed ? t('literature.importFailed', { count: result.failed }) : '',
          t('knowledge.importIndexed', { indexed: result.fullText.indexed, total: result.fullText.total }),
          result.fullText.unreadable ? t('literature.unreadable', { count: result.fullText.unreadable }) : ''
        ].filter(Boolean).join(' ')
      })
    })
  }

  return (
    <div className="page col gap-lg">
      <header className="page-heading">
        <div>
          {activeProject && <div className="eyebrow">{activeProject.title}</div>}
          <h1>{t('knowledge.title')}</h1>
          <p className="muted">{t('knowledge.intro')}</p>
        </div>
        {activeProject && tab !== 'shared' && <button className="btn btn-primary" disabled={importTask?.status === 'running'}
          title={t('knowledge.importHelp')} onClick={importFiles}>
          <IconPlus size={14} /> {t('knowledge.importFiles')}
        </button>}
      </header>
      <div className="literature-nav row gap-sm wrap" role="group" aria-label={t('knowledge.title')}>
        <button className={tab === 'search' ? 'btn btn-primary' : 'btn'} aria-pressed={tab === 'search'}
          onClick={() => selectTab('search')}>{t('knowledge.tabs.search')}</button>
        {activeProject && <button className={tab === 'entries' ? 'btn btn-primary' : 'btn'} aria-pressed={tab === 'entries'}
          onClick={() => selectTab('entries')}>{t('knowledge.tabs.entries')}
          {proposals.length > 0 && <span className="badge" aria-label={t('knowledge.pendingBadge', { count: proposals.length })}>
            {proposals.length}
          </span>}
        </button>}
        <button className={tab === 'shared' ? 'btn btn-primary' : 'btn'} aria-pressed={tab === 'shared'}
          onClick={() => selectTab('shared')}>{t('knowledge.tabs.shared')}</button>
      </div>
      {activeProject && tab !== 'shared' && (importTask || currentImportNotice) &&
        <div className="knowledge-feedback col gap-sm" aria-live="polite">
          {importTask?.status === 'running' && <p role="status">{t('knowledge.importing')}</p>}
          {importTask?.status === 'failed' && <p role="alert" className="form-error">{importTask.message}</p>}
          {currentImportNotice?.message && <p role="status">{currentImportNotice.message}</p>}
        </div>}
      {activeProject && projectId ? (
        <>
          <div className="grid grid-4" role="group" aria-label={t('knowledge.stats.heading')}>
            <Stat label={t('knowledge.stats.active')} value={counts.active} sub={t('knowledge.stats.activeSub', { count: counts.closed })} />
            <Stat label={t('knowledge.stats.inherited')} value={counts.inherited}
              sub={sharedState?.failed ? t('knowledge.sharedUnreadable') : t('knowledge.stats.inheritedSub', { chassis: counts.chassis, lab: counts.lab })} />
            <Stat label={t('knowledge.stats.proposals')} value={proposals.length} />
            <Stat label={t('knowledge.stats.literature')} value={library?.literature.length ?? 0}
              sub={t('knowledge.stats.literatureSub', { count: counts.attachments })} />
          </div>
          {tab !== 'shared' && current?.entriesFailed && <div className="card row gap-sm wrap" role="alert">
            <span>{t('knowledge.loadError')}</span>
            <button className="btn btn-sm" onClick={reload}>{t('common.retry')}</button>
          </div>}
          {tab !== 'shared' && current?.literatureFailed && <div className="card row gap-sm wrap" role="alert">
            <span>{t('knowledge.literatureError')}</span>
            <button className="btn btn-sm" onClick={reload}>{t('common.retry')}</button>
          </div>}
          {tab !== 'shared' && !library && <p role="status" className="hint">{t('knowledge.loading')}</p>}
          {tab !== 'shared' && recordsFailed && <div className="card row gap-sm wrap" role="alert">
            <span>{t('knowledge.recordsError')}</span>
            <button className="btn btn-sm" onClick={reload}>{t('common.retry')}</button>
          </div>}
          {tab === 'entries' && proposalState?.projectId === projectId && proposalState.failed &&
            <div className="card row gap-sm wrap" role="alert">
              <span>{t('knowledge.proposalsError')}</span>
              <button className="btn btn-sm" onClick={reload}>{t('common.retry')}</button>
            </div>}
          {library && (
            <>
              <div hidden={tab !== 'search'}>
                <ProjectKnowledge key={activeProject.id} project={activeProject} library={library} records={records}
                  inherited={inherited} recordsLoading={!fetched && !recordsFailed} recordsRevision={recordsRevision} />
              </div>
              {tab === 'entries' && !current?.entriesFailed && (
                <KnowledgeEntriesView key={activeProject.id} project={activeProject} records={records}
                  entries={library.entries} shared={library.shared} literature={library.literature} proposals={proposals}
                  onEntriesChange={updateEntries}
                  onSharedChange={updateShared}
                  onProposalsChange={(next) => setProposalState({ projectId, proposals: next })} />
              )}
            </>
          )}
        </>
      ) : tab === 'entries' ? (
        <Empty title={t('knowledge.selectProject')} action={
          <button className="btn" onClick={() => setView('campaigns')}>{t('common.researchProjects')}</button>
        } />
      ) : tab === 'search' && <ProjectKnowledge key="global" records={EMPTY_RECORDS} inherited={EMPTY_ENTRIES}
        recordsLoading={false} recordsRevision={recordsRevision} />}
      {tab === 'shared' && (sharedState
        ? <KnowledgeSharedView shared={sharedState.entries} host={host} unreadable={!!sharedState.failed}
          onSharedChange={updateShared} onRetry={reload} />
        : <p role="status" className="hint">{t('knowledge.loading')}</p>)}
    </div>
  )
}

function Stat({ label, value, sub }: { label: string; value: number | string; sub?: string }): JSX.Element {
  return (
    <div className="card stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  )
}

function ProjectKnowledge({ project, library, records, inherited, recordsLoading, recordsRevision }: {
  project?: Pick<Project, 'id' | 'title' | 'engineering'>
  library?: KnowledgeLibrary
  records: StudySource[]
  recordsLoading: boolean
  recordsRevision: number
  /** Shared chassis and lab entries this project's host inherits. */
  inherited: KnowledgeEntry[]
}): JSX.Element {
  const { t, date } = useI18n()
  const openSource = useStore((state) => state.openKnowledgeSource)
  const openSharedEntry = useStore((state) => state.openSharedKnowledgeEntry)
  const [scope, setScope] = useState<SearchScope>(project ? 'project' : 'global')
  const [query, setQuery] = useState('')
  const [searched, setSearched] = useState('')
  const [recordKind, setRecordKind] = useState<KnowledgeKind | 'review' | ''>('')
  const [status, setStatus] = useState<KnowledgeEntryStatus | ''>('')
  const [tier, setTier] = useState<KnowledgeEntryTier | ''>('')
  const kind = recordKind === 'review' ? '' : recordKind
  const knowledgeStatus = kind === 'entry' && status ? status : undefined
  const knowledgeTier = kind === 'entry' && tier ? tier : undefined
  const projectRevisions = useStore((state) => state.projectKnowledgeRevisions)
  const sharedRevision = useStore((state) => state.sharedKnowledgeRevision)
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [fullText, setFullText] = useState<{ query: string; result: LiteratureFullTextResult } | null>(null)
  const [fullTextFailed, setFullTextFailed] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const timer = setTimeout(() => setSearched(query), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    setFullText(null)
    setFullTextFailed(false)
    if (scope !== 'project' || !project || !searched.trim() || (kind && kind !== 'literature')) return
    let cancelled = false
    void window.api.searchLiteratureFullText(project.id, searched).then(
      (result) => { if (!cancelled) setFullText({ query: searched, result }) },
      () => { if (!cancelled) setFullTextFailed(true) }
    )
    return () => { cancelled = true }
  }, [project?.id, searched, retry, scope, kind, library?.literature])

  const trimmedQuery = searched.trim()
  const globalKind = recordKind === 'entry' ? 'knowledge' : recordKind || undefined
  const globalKey = JSON.stringify([trimmedQuery, globalKind, knowledgeStatus, knowledgeTier,
    projectRevisions, sharedRevision, recordsRevision])

  const search = useMemo(() => scope === 'project' ? createKnowledgeSearch([
    ...(project && library ? assetRecords(project, library.literature, library.entries, inherited, t) : []),
    ...records.flatMap((study) => studyRecords(study, t))
  ]) : null, [scope, project, library, records, inherited, t])
  const fullTextResult = query === searched && fullText?.query === searched ? fullText.result : null
  const searchingFullText = scope === 'project' && (!kind || kind === 'literature') && !!query.trim() &&
    (query !== searched || !fullTextResult && !fullTextFailed)
  const matches = useMemo(() => search ? withFullText(search(query, kind, { knowledgeStatus, knowledgeTier }),
    library?.literature ?? [], fullTextResult, searched, kind) : [],
    [search, query, kind, knowledgeStatus, knowledgeTier, library?.literature, fullTextResult, searched])

  const resetLimit = () => setLimit(PAGE_SIZE)

  return (
    <>
      <div className="card pad-lg col gap-md">
        {project && <div className="row wrap gap-sm" role="group" aria-label={t('knowledge.searchScope')}>
          <button type="button" className={scope === 'project' ? 'btn btn-primary btn-sm' : 'btn btn-sm'}
            aria-pressed={scope === 'project'} onClick={() => { setScope('project'); setRecordKind(kind); resetLimit() }}>
            {t('knowledge.scopeProject')}
          </button>
          <button type="button" className={scope === 'global' ? 'btn btn-primary btn-sm' : 'btn btn-sm'}
            aria-pressed={scope === 'global'} onClick={() => { setScope('global'); resetLimit() }}>
            {t('knowledge.scopeGlobal')}
          </button>
        </div>}
        <div className="knowledge-filters">
          <label className="field">
            <span>{t(scope === 'project' ? 'knowledge.search' : 'knowledge.searchAcrossProjects')}</span>
            <input type="search" value={query} maxLength={300}
              placeholder={t(scope === 'project' ? 'knowledge.searchPlaceholder' : 'knowledge.globalSearchPlaceholder')}
              onChange={(event) => { setQuery(event.target.value); resetLimit() }} />
          </label>
          <label className="field">
            <span>{t('knowledge.recordType')}</span>
            <select value={recordKind} onChange={(event) => {
              setRecordKind(GLOBAL_KINDS.find((value) => value === event.target.value) ?? '')
              resetLimit()
            }}>
              <option value="">{t('knowledge.allTypes')}</option>
              {(scope === 'project' ? knowledgeKinds : GLOBAL_KINDS).map((value) => (
                <option key={value} value={value}>{t(`knowledge.${value}`)}</option>
              ))}
            </select>
          </label>
        </div>
        {kind === 'entry' && <div className="knowledge-filters">
          <label className="field">
            <span>{t('knowledge.status')}</span>
            <select value={status} onChange={(event) => {
              setStatus(knowledgeEntryStatuses.find((value) => value === event.target.value) ?? '')
              resetLimit()
            }}>
              <option value="">{t('knowledge.allStatuses')}</option>
              {knowledgeEntryStatuses.map((value) => <option key={value} value={value}>{t(`knowledge.entryStatus.${value}`)}</option>)}
            </select>
          </label>
          <label className="field">
            <span>{t('knowledge.shared.tier')}</span>
            <select value={tier} onChange={(event) => {
              setTier(knowledgeEntryTiers.find((value) => value === event.target.value) ?? '')
              resetLimit()
            }}>
              <option value="">{t('knowledge.shared.allTiers')}</option>
              {knowledgeEntryTiers.map((value) => <option key={value} value={value}>{t(`knowledge.tier.${value}`)}</option>)}
            </select>
          </label>
        </div>}
      </div>

      {scope === 'project' ? (
        <>
          {fullTextFailed && <div className="card row gap-sm wrap" role="alert">
            <span>{t('knowledge.fullTextError')}</span>
            <button className="btn btn-sm" onClick={() => { setFullTextFailed(false); setRetry((count) => count + 1) }}>
              {t('common.retry')}
            </button>
          </div>}
          {recordsLoading && <p role="status" className="hint">{t('knowledge.recordsLoading')}</p>}
          {searchingFullText && <p role="status" className="hint">{t('knowledge.fullTextSearching')}</p>}
          {fullTextResult && fullTextResult.status.unreadable > 0 && <p className="hint">
            {t('knowledge.fullTextUnreadable', { count: fullTextResult.status.unreadable })}
          </p>}
          {matches.length > 0 ? (
            <section className="col gap-sm" aria-label={t('knowledge.results')}>
              <div className="hint" role="status">{t('knowledge.matchCount', { count: matches.length })}</div>
              <ul className="knowledge-list col gap-sm">
                {matches.slice(0, limit).map((entry) => (
                  <KnowledgeItem key={`${entry.study?.id ?? (entry.kind === 'entry' ? entry.tier ?? 'project' : 'project')}:${entry.kind}:${entry.sourceId}`} entry={entry} date={date}
                    showStudy={records.length > 1}
                    onOpen={() => entry.kind === 'entry' && entry.tier
                      ? openSharedEntry(entry.sourceId)
                      : openSource(entry.kind, entry.sourceId, entry.study?.id)} />
                ))}
              </ul>
              {matches.length > limit && <div>
                <button className="btn" onClick={() => setLimit((value) => value + PAGE_SIZE)}>{t('knowledge.showMore')}</button>
              </div>}
            </section>
          ) : !recordsLoading && !searchingFullText && (
            <Empty title={t(query.trim() || kind || fullTextFailed ? 'knowledge.noMatches' : 'knowledge.empty')} />
          )}
        </>
      ) : query !== searched ? (
        <p role="status" className="hint">{t('knowledge.globalSearchSearching')}</p>
      ) : (
        <GlobalKnowledgeResults key={globalKey} query={trimmedQuery} kind={globalKind}
          knowledgeStatus={knowledgeStatus} knowledgeTier={knowledgeTier} />
      )}
    </>
  )
}

const globalRecordKey = (hit: GlobalSearchHit) => `${hit.campaignId}:${hit.kind}:${hit.recordId}`

/** A new query or index revision remounts this list, cancelling any outstanding page. */
function GlobalKnowledgeResults({ query, kind, knowledgeStatus, knowledgeTier }: {
  query: string
} & Pick<GlobalSearchOptions, 'kind' | 'knowledgeStatus' | 'knowledgeTier'>): JSX.Element {
  const { t, date } = useI18n()
  const openGlobalHit = useStore((state) => state.openGlobalKnowledgeHit)
  const [hits, setHits] = useState<GlobalSearchHit[]>([])
  const [offset, setOffset] = useState(0)
  const [retry, setRetry] = useState(0)
  const [state, setState] = useState<'loading' | 'failed' | 'more' | 'done'>('loading')

  useEffect(() => {
    let cancelled = false
    // One extra record tells us whether the next page exists, even at exact page boundaries.
    void window.api.searchGlobalKnowledge(query, {
      kind, knowledgeStatus, knowledgeTier, offset, limit: PAGE_SIZE + 1
    }).then((page) => {
      if (cancelled) return
      setHits((previous) => {
        const unique = new Map([...previous, ...page.slice(0, PAGE_SIZE)].map((hit) =>
          [globalRecordKey(hit), hit]))
        return [...unique.values()]
      })
      setState(page.length > PAGE_SIZE ? 'more' : 'done')
    }, () => { if (!cancelled) setState('failed') })
    return () => { cancelled = true }
  }, [query, kind, knowledgeStatus, knowledgeTier, offset, retry])

  return (
    <section className="col gap-sm" aria-label={t('knowledge.results')}>
      {hits.length > 0 && <>
        <div className="hint" role="status">{t(state === 'done' ? 'knowledge.matchCount' : 'knowledge.loadedCount',
          { count: hits.length })}</div>
        <ul className="knowledge-list col gap-sm">
          {hits.map((hit) => (
            <li key={globalRecordKey(hit)} className="card knowledge-item">
              <div className="col gap-sm">
                <div className="row gap-sm wrap">
                  <span className="badge accent">{t(hit.kind === 'knowledge' ? 'knowledge.entry' : `knowledge.${hit.kind}`)}</span>
                  {hit.owner.kind !== 'shared' && <span className="badge">{hit.campaignTitle}</span>}
                  {hit.knowledgeTier && <span className="badge">{t(`knowledge.tier.${hit.knowledgeTier}`)}</span>}
                  {hit.knowledgeStatus && <EntryStatusBadge status={hit.knowledgeStatus} />}
                  {hit.date !== undefined && Number.isFinite(hit.date) && <span className="hint">{date(hit.date)}</span>}
                </div>
                <button type="button" className="text-button knowledge-source" onClick={() => void openGlobalHit(hit)}>
                  {hit.title}
                </button>
                {hit.snippet && hit.snippet !== hit.title && <Excerpt
                  parts={hit.snippetParts ?? [{ text: hit.snippet, match: false }]} />}
              </div>
            </li>
          ))}
        </ul>
      </>}
      {state === 'failed' && <div className="card row gap-sm wrap" role="alert">
        <span>{t('knowledge.globalSearchError')}</span>
        <button className="btn btn-sm" onClick={() => { setState('loading'); setRetry((value) => value + 1) }}>
          {t('common.retry')}
        </button>
      </div>}
      {state === 'loading' && <p role="status" className="hint">
        {t(query ? 'knowledge.globalSearchSearching' : 'knowledge.recordsLoading')}
      </p>}
      {state === 'more' && <div>
        <button className="btn" onClick={() => { setState('loading'); setOffset((value) => value + PAGE_SIZE) }}>
          {t('knowledge.showMore')}
        </button>
      </div>}
      {state === 'done' && !hits.length && <Empty title={t(query || kind ? 'knowledge.noMatches' : 'knowledge.globalEmpty')} />}
    </section>
  )
}

function Excerpt({ parts }: { parts: { text: string; match: boolean }[] }): JSX.Element {
  return <p className="knowledge-excerpt">
    {parts.map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : part.text)}
  </p>
}

function KnowledgeItem({ entry, date, showStudy, onOpen }: {
  entry: KnowledgeMatch
  date: (value: number) => string
  showStudy: boolean
  onOpen: () => void
}): JSX.Element {
  const { t } = useI18n()
  return (
    <li className="card knowledge-item">
      <div className="col gap-sm">
        <div className="row gap-sm wrap">
          <span className="badge accent">{t(entry.kind === 'entry' ? 'knowledge.entry' : `knowledge.${entry.kind}`)}</span>
          {entry.kind === 'entry' && <span className="badge">{t(`knowledge.tier.${entry.tier ?? 'project'}`)}</span>}
          {entry.passages && <span className="badge">{t('knowledge.fullText')}</span>}
          {entry.study && showStudy && <span className="badge">{entry.study.title}</span>}
          <span className="hint">{date(entry.date)}</span>
        </div>
        <button className="text-button knowledge-source" onClick={onOpen}>{entry.title}</button>
        {entry.details && <div className="muted">{entry.details}</div>}
        {entry.excerpt && <Excerpt parts={entry.excerpt.parts} />}
        {entry.passages?.map((passage, index) => (
          <div className="knowledge-passage" key={`${passage.fileId}:${index}`}>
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
