import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { CampaignSnapshot, Project } from '@shared/domain'
import { effectiveHost } from '@shared/engineering'
import {
  knowledgeEntryHosts, knowledgeEntryInputSchema, knowledgeEntryKinds, knowledgeEntryStatuses, knowledgeScope,
  knowledgeSourceKinds,
  type KnowledgeEntry, type KnowledgeEntryHost, type KnowledgeEntryInput, type KnowledgeEntryKind, type KnowledgeEntryStatus,
  type KnowledgeProposal, type KnowledgeSource, type KnowledgeSourceKind
} from '@shared/knowledge'
import type { LiteratureRecord } from '@shared/literature'
import { HOST_PRESETS } from '@shared/hosts'
import { Drawer } from '../components/Drawer'
import { IconClose, IconPlus } from '../components/Icons'
import { useI18n } from '../i18n'
import { useStore } from '../store/useStore'

const STATUS_ORDER: Record<KnowledgeEntryStatus, number> = { active: 0, refuted: 1, retired: 1 }

export function EntryStatusBadge({ status }: { status: KnowledgeEntryStatus }): JSX.Element {
  const { t } = useI18n()
  return <span className={`badge ${status === 'active' ? 'ok' : status === 'refuted' ? 'err' : ''}`}>
    {t(`knowledge.entryStatus.${status}`)}
  </span>
}

export function KnowledgeEntriesView({ project, snapshot, proposals, onProposalsChange }: {
  project: Pick<Project, 'id' | 'host' | 'engineering'>
  snapshot: CampaignSnapshot | null
  proposals: KnowledgeProposal[]
  onProposalsChange: (proposals: KnowledgeProposal[]) => void
}): JSX.Element {
  const { t, date } = useI18n()
  const projectHost = effectiveHost(project)
  const sourceRecordId = useStore((state) => state.sourceRecordId)
  const setView = useStore((state) => state.setView)
  const openSource = useStore((state) => state.openKnowledgeSource)
  const openDesign = useStore((state) => state.openDesign)
  const [entries, setEntries] = useState<KnowledgeEntry[] | null>(null)
  const [sharedEntries, setSharedEntries] = useState<KnowledgeEntry[]>([])
  const [literature, setLiterature] = useState<LiteratureRecord[]>([])
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [status, setStatus] = useState<KnowledgeEntryStatus | ''>('')
  const [filter, setFilter] = useState('')
  const [editor, setEditor] = useState<{
    entry?: KnowledgeEntry; status?: KnowledgeEntryStatus; proposal?: KnowledgeProposal
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pathways = useMemo(() => new Map(project.engineering?.pathways.map(({ id, title }) => [id, title])),
    [project.engineering?.pathways])

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    void Promise.all([
      window.api.listKnowledgeEntries(project.id),
      window.api.listLiterature(project.id),
      window.api.listSharedKnowledgeEntries().catch(() => [] as KnowledgeEntry[])
    ]).then(
      ([list, papers, shared]) => { if (!cancelled) { setEntries(list); setLiterature(papers); setSharedEntries(shared) } },
      () => { if (!cancelled) setFailed(true) }
    )
    return () => { cancelled = true }
  }, [project.id, retry])

  const options = useMemo(() => ({
    design: (snapshot?.designs ?? []).map(({ id, title }) => ({ id, label: title })),
    result: (snapshot?.results ?? []).map((result) => ({
      id: result.id,
      label: [result.runLabel || snapshot?.designs.find(({ id }) => id === result.designId)?.title, result.observations.slice(0, 60)]
        .filter(Boolean).join(' — ') || t('notebook.record', { id: result.id })
    })),
    literature: literature.map(({ id, title }) => ({ id, label: title })),
    roadmap: (snapshot?.metaReviews ?? []).map((meta) => ({ id: meta.id, label: t('knowledge.roadmapCycle', { cycle: meta.cycle }) }))
  }), [snapshot, literature, t])
  const sourceLabel = (source: KnowledgeSource) => options[source.kind].find(({ id }) => id === source.id)?.label

  const visible = useMemo(() => (entries ?? [])
    .filter((entry) => (!status || entry.status === status) && (!sourceRecordId || entry.id === sourceRecordId))
    .filter((entry) => {
      const words = filter.trim().toLowerCase()
      return !words || [entry.statement, entry.scope, pathways.get(entry.pathwayId ?? ''), entry.notes, entry.refutation,
        ...entry.sources.map(({ note }) => note)]
        .some((value) => value?.toLowerCase().includes(words))
    })
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.updatedAt - a.updatedAt),
  [entries, status, filter, sourceRecordId, pathways])

  const scopeLabel = (record: KnowledgeEntry | KnowledgeProposal) => {
    const pathway = record.pathwayId ? pathways.get(record.pathwayId) ?? t('knowledge.pathwayUnavailable') : undefined
    const scope = knowledgeScope(record, pathway)
    return scope && <span className="hint">{t('knowledge.scopeLabel', { scope })}</span>
  }

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const remove = (entry: KnowledgeEntry) => {
    if (!window.confirm(t('knowledge.confirmDeleteEntry'))) return
    void run(async () => {
      setEntries(await window.api.removeKnowledgeEntry(project.id, entry.id))
      if (sourceRecordId === entry.id) setView('knowledge')
    })
  }

  const dismiss = (proposal: KnowledgeProposal) => {
    if (!window.confirm(t('knowledge.confirmDismissProposal'))) return
    void run(async () => onProposalsChange(await window.api.removeKnowledgeProposal(project.id, proposal.id)))
  }

  return (
    <div className="col gap-lg">
      {!sourceRecordId && proposals.length > 0 && <section className="card pad-lg col gap-md">
        <div className="card-head">
          <h2 className="card-title">{t('knowledge.proposalsHeading', { count: proposals.length })}</h2>
        </div>
        <p className="hint">{t('knowledge.proposalsHelp')}</p>
        {proposals.map((proposal) => (
          <article className="card knowledge-entry knowledge-proposal col gap-sm" key={proposal.id}>
            <div className="row gap-sm wrap">
              <span className="badge blue">{t(`knowledge.entryKind.${proposal.kind}`)}</span>
              <span className="hint">{t('knowledge.proposalFrom', {
                design: snapshot?.designs.find(({ id }) => id === proposal.designId)?.title ?? t('knowledge.sourceUnavailable')
              })}</span>
            </div>
            <p className="knowledge-entry-statement">{proposal.statement}</p>
            {scopeLabel(proposal)}
            {proposal.notes && <p className="muted knowledge-entry-notes">{proposal.notes}</p>}
            <div className="row gap-sm wrap">
              <span className="hint">{t('knowledge.proposalSources', { count: proposal.sources.length })}</span>
              <span className="spacer" />
              <button className="btn btn-sm btn-primary" disabled={busy}
                onClick={() => setEditor({ proposal })}>{t('knowledge.reviewProposal')}</button>
              <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => dismiss(proposal)}>{t('knowledge.dismissProposal')}</button>
            </div>
          </article>
        ))}
      </section>}
      <section className="card pad-lg col gap-md">
        <div className="card-head">
          <h2 className="card-title">{t('knowledge.entriesHeading', { count: entries?.length ?? 0 })}</h2>
          {sourceRecordId ? <button className="btn btn-sm" onClick={() => setView('knowledge')}>{t('knowledge.showAllEntries')}</button> : (
            <button className="btn btn-primary" disabled={busy || !entries} onClick={() => setEditor({})}>
              <IconPlus size={14} /> {t('knowledge.newEntry')}
            </button>
          )}
        </div>
        <p className="hint">{t('knowledge.entriesHelp')}</p>
        <div className="knowledge-filters">
          <label className="field">
            <span>{t('knowledge.filterEntries')}</span>
            <input type="search" value={filter} maxLength={300} onChange={(event) => setFilter(event.target.value)} />
          </label>
          <label className="field">
            <span>{t('knowledge.status')}</span>
            <select value={status} onChange={(event) => setStatus(knowledgeEntryStatuses.find((value) => value === event.target.value) ?? '')}>
              <option value="">{t('knowledge.allStatuses')}</option>
              {knowledgeEntryStatuses.map((value) => <option key={value} value={value}>{t(`knowledge.entryStatus.${value}`)}</option>)}
            </select>
          </label>
        </div>
        {failed && <div className="row gap-sm wrap" role="alert">
          <span>{t('knowledge.entriesError')}</span>
          <button className="btn btn-sm" onClick={() => { setFailed(false); setRetry((count) => count + 1) }}>{t('common.retry')}</button>
        </div>}
        {error && <p role="alert" className="form-error">{error}</p>}
        {!entries && !failed && <p role="status" className="hint">{t('knowledge.entriesLoading')}</p>}
        {entries && !visible.length && <p className="muted">{t(entries.length ? 'knowledge.entriesNoMatches' : 'knowledge.entriesEmpty')}</p>}
        {visible.map((entry) => (
          <article className="card knowledge-entry col gap-sm" key={entry.id}>
            <div className="row gap-sm wrap">
              <span className="badge accent">{t(`knowledge.entryKind.${entry.kind}`)}</span>
              <EntryStatusBadge status={entry.status} />
              {scopeLabel(entry)}
            </div>
            <p className="knowledge-entry-statement">{entry.statement}</p>
            {entry.sources.length > 0 && <div className="row gap-sm wrap">
              {entry.sources.map((source) => {
                const label = sourceLabel(source)
                return <button className="btn btn-sm" key={`${source.kind}:${source.id}`} title={source.note}
                  onClick={() => openSource(source.kind, source.id)}>
                  {t(`knowledge.${source.kind}`)}: {label ?? t('knowledge.sourceUnavailable')}
                  {source.note ? ` — ${source.note}` : ''}
                </button>
              })}
            </div>}
            {entry.notes && <p className="muted knowledge-entry-notes">{entry.notes}</p>}
            {entry.refutation && <div className="knowledge-refutation">
              <strong>{t(`knowledge.entryStatus.${entry.status}`)}</strong> {entry.refutation}
            </div>}
            <div className="row gap-sm wrap">
              <span className="hint">{entry.author} · {t('knowledge.updatedAt', { date: date(entry.updatedAt) })}</span>
              <span className="spacer" />
              {entry.status === 'active' && (entry.host || projectHost.preset !== 'agnostic') && (
                <button
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void run(async () => setSharedEntries(await window.api.promoteKnowledgeEntry(project.id, entry.id, 'chassis')))}
                >
                  {t('knowledge.promoteToChassis')}
                </button>
              )}
              {entry.status === 'active' && (
                <button
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void run(async () => setSharedEntries(await window.api.promoteKnowledgeEntry(project.id, entry.id, 'lab')))}
                >
                  {t('knowledge.promoteToLab')}
                </button>
              )}
              {entry.status === 'active' && <button className="btn btn-sm" disabled={busy}
                onClick={() => setEditor({ entry, status: 'refuted' })}>{t('knowledge.refuteEntry')}</button>}
              <button className="btn btn-sm" disabled={busy} onClick={() => setEditor({ entry })}>{t('workbench.edit')}</button>
              <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => remove(entry)}>{t('projects.delete')}</button>
            </div>
          </article>
        ))}
      </section>
      {sharedEntries.length > 0 && (
        <section className="col gap-sm">
          <div className="col" style={{ gap: 2 }}>
            <h3>{t('knowledge.sharedHeading', { count: sharedEntries.length })}</h3>
            <p className="hint">{t('knowledge.sharedHelp')}</p>
          </div>
          {sharedEntries.map((entry) => (
            <article className="card knowledge-entry col gap-sm" key={entry.id}>
              <div className="row gap-sm wrap">
                <span className="badge">{t(`knowledge.tier.${entry.tier ?? 'chassis'}`)}</span>
                <span className="badge accent">{t(`knowledge.entryKind.${entry.kind}`)}</span>
                <EntryStatusBadge status={entry.status} />
                {scopeLabel(entry)}
              </div>
              <p className="knowledge-entry-statement">{entry.statement}</p>
              {entry.notes && <p className="muted knowledge-entry-notes">{entry.notes}</p>}
              <div className="row gap-sm wrap">
                <span className="hint">
                  {entry.author}
                  {entry.originProjectTitle ? ` · ${entry.originProjectTitle}` : ''}
                  {' · '}{t('knowledge.updatedAt', { date: date(entry.updatedAt) })}
                </span>
                <span className="spacer" />
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={busy}
                  onClick={() => void run(async () => setSharedEntries(await window.api.removeSharedKnowledgeEntry(entry.id)))}
                >
                  {t('projects.delete')}
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
      {editor && <EntryEditor key={editor.entry?.id ?? editor.proposal?.id ?? 'new'} entry={editor.entry} proposal={editor.proposal}
        status={editor.status} sourceOptions={options} pathways={pathways} disabled={busy}
        onSave={(input, id) => void run(async () => {
          setEntries(await window.api.saveKnowledgeEntry(project.id, input, id))
          if (editor.proposal) onProposalsChange(await window.api.removeKnowledgeProposal(project.id, editor.proposal.id))
          setEditor(null)
        })}
        onClose={() => setEditor(null)} />}
    </div>
  )
}

function EntryEditor({ entry, proposal, status, sourceOptions, pathways, onSave, onClose, disabled }: {
  entry?: KnowledgeEntry
  /** Prefills the form from an agent proposal; saving confirms it. */
  proposal?: KnowledgeProposal
  status?: KnowledgeEntryStatus
  sourceOptions: Record<KnowledgeSourceKind, { id: string; label: string }[]>
  pathways: ReadonlyMap<string, string>
  onSave: (input: KnowledgeEntryInput, id: string | null) => void
  onClose: () => void
  disabled: boolean
}): JSX.Element {
  const { t } = useI18n()
  const draft = entry ?? proposal
  const [statement, setStatement] = useState(draft?.statement ?? '')
  const [kind, setKind] = useState<KnowledgeEntryKind>(draft?.kind ?? 'finding')
  const [host, setHost] = useState<KnowledgeEntryHost | ''>(draft?.host ?? '')
  const [hostName, setHostName] = useState(draft?.host === 'custom' ? draft.hostName ?? '' : '')
  const [pathwayId, setPathwayId] = useState(draft?.pathwayId ?? '')
  const [scope, setScope] = useState(draft?.scope ?? '')
  const [sources, setSources] = useState<KnowledgeSource[]>(draft?.sources ?? [])
  const [notes, setNotes] = useState(draft?.notes ?? '')
  const [entryStatus, setEntryStatus] = useState<KnowledgeEntryStatus>(status ?? entry?.status ?? 'active')
  const [refutation, setRefutation] = useState(entry?.refutation ?? '')
  const [author, setAuthor] = useState(entry?.author ?? 'Scientist')
  const [error, setError] = useState('')
  const update = (index: number, change: Partial<KnowledgeSource>) =>
    setSources(sources.map((source, at) => at === index ? { ...source, ...change } : source))

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsed = knowledgeEntryInputSchema.safeParse({
      statement, kind, status: entryStatus, host: host || undefined,
      hostName: host === 'custom' ? hostName.trim() || undefined : undefined,
      pathwayId: pathwayId || undefined, scope: scope.trim() || undefined,
      sources: sources.filter(({ id }) => id).map(({ kind: sourceKind, id, note }) => ({ kind: sourceKind, id, note: note?.trim() || undefined })),
      notes: notes.trim() || undefined, refutation: refutation.trim() || undefined, author: author.trim() || undefined
    })
    if (!parsed.success) {
      setError(t('knowledge.invalidEntry'))
      return
    }
    onSave(parsed.data, entry?.id ?? null)
  }

  return (
    <Drawer title={t(entry ? 'knowledge.editEntry' : 'knowledge.newEntry')} onClose={onClose}>      <form className="drawer-body col gap-sm" onSubmit={submit}>
        <fieldset disabled={disabled} className="citation-review-form col gap-sm">
          <label className="field">
            <span>{t('knowledge.statement')}</span>
            <textarea rows={3} value={statement} maxLength={2000} required autoFocus placeholder={t('knowledge.statementPlaceholder')}
              onChange={(event) => setStatement(event.target.value)} />
          </label>
          <div className="literature-fields">
            <label className="field">
              <span>{t('knowledge.kind')}</span>
              <select value={kind} onChange={(event) => setKind(event.target.value as KnowledgeEntryKind)}>
                {knowledgeEntryKinds.map((value) => <option key={value} value={value}>{t(`knowledge.entryKind.${value}`)}</option>)}
              </select>
            </label>
            <label className="field">
              <span>{t('knowledge.author')}</span>
              <input value={author} maxLength={300} onChange={(event) => setAuthor(event.target.value)} />
            </label>
            <label className="field">
              <span>{t('knowledge.host')}</span>
              <select value={host} onChange={(event) => setHost(event.target.value as KnowledgeEntryHost | '')}>
                <option value="">{t('knowledge.anyHost')}</option>
                {knowledgeEntryHosts.filter((value) => value !== 'custom').map((value) =>
                  <option key={value} value={value}>{HOST_PRESETS[value].name}</option>)}
                <option value="custom">{t('host.custom')}</option>
              </select>
            </label>
            {host === 'custom' && <label className="field">
              <span>{t('knowledge.customHostName')}</span>
              <input value={hostName} maxLength={200} required onChange={(event) => setHostName(event.target.value)} />
            </label>}
          </div>
          {(pathways.size > 0 || !!pathwayId) && <label className="field">
            <span>{t('knowledge.pathway')}</span>
            <select value={pathwayId} onChange={(event) => setPathwayId(event.target.value)}>
              <option value="">{t('knowledge.anyPathway')}</option>
              {pathwayId && !pathways.has(pathwayId) &&
                <option value={pathwayId}>{t('knowledge.pathwayUnavailable')}</option>}
              {[...pathways].map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>}
          <label className="field">
            <span>{t('knowledge.scope')}</span>
            <input value={scope} maxLength={500} placeholder={t('knowledge.scopePlaceholder')} onChange={(event) => setScope(event.target.value)} />
          </label>

          <div className="field">
            <span>{t('knowledge.sources')}</span>
            <div className="col gap-sm">
              {sources.map((source, index) => (
                <div className="knowledge-source-row" key={index}>
                  <select aria-label={t('knowledge.recordType')} value={source.kind}
                    onChange={(event) => update(index, { kind: event.target.value as KnowledgeSourceKind, id: '' })}>
                    {knowledgeSourceKinds.map((value) => <option key={value} value={value}>{t(`knowledge.${value}`)}</option>)}
                  </select>
                  <select aria-label={t('knowledge.chooseRecord')} value={source.id} onChange={(event) => update(index, { id: event.target.value })}>
                    <option value="">{t('knowledge.chooseRecord')}</option>
                    {source.id && !sourceOptions[source.kind].some(({ id }) => id === source.id) &&
                      <option value={source.id}>{t('knowledge.sourceUnavailable')}</option>}
                    {sourceOptions[source.kind].map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                  <input placeholder={t('knowledge.sourceNote')} value={source.note ?? ''} maxLength={1000}
                    onChange={(event) => update(index, { note: event.target.value })} />
                  <button type="button" className="btn btn-icon btn-ghost" aria-label={t('literature.remove')} onClick={() =>
                    setSources(sources.filter((_, at) => at !== index))}><IconClose size={14} /></button>
                </div>
              ))}
              <button type="button" className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }}
                onClick={() => setSources([...sources, { kind: 'design', id: '' }])}>
                <IconPlus size={13} /> {t('knowledge.addSource')}
              </button>
            </div>
          </div>

          <label className="field">
            <span>{t('knowledge.notes')}</span>
            <textarea rows={3} value={notes} maxLength={4000} placeholder={t('knowledge.notesPlaceholder')}
              onChange={(event) => setNotes(event.target.value)} />
          </label>
          <label className="field">
            <span>{t('knowledge.status')}</span>
            <select value={entryStatus} onChange={(event) => setEntryStatus(event.target.value as KnowledgeEntryStatus)}>
              {knowledgeEntryStatuses.map((value) => <option key={value} value={value}>{t(`knowledge.entryStatus.${value}`)}</option>)}
            </select>
          </label>
          {entryStatus !== 'active' && <label className="field">
            <span>{t('knowledge.refutation')} <span className="hint">{t('knowledge.refutationHint')}</span></span>
            <textarea rows={2} value={refutation} maxLength={2000} required onChange={(event) => setRefutation(event.target.value)} />
          </label>}
          {error && <p role="alert" className="form-error">{error}</p>}
          <div className="row gap-sm">
            <button className="btn btn-primary" type="submit">{t('common.saveChanges')}</button>
            <button className="btn" type="button" onClick={onClose}>{t('common.cancel')}</button>
          </div>
        </fieldset>
      </form>
    </Drawer>
  )
}
