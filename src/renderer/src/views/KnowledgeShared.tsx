import { useEffect, useMemo, useState } from 'react'
import type { HostContext } from '@shared/domain'
import { inheritedKnowledge, knowledgeEntryStatuses, knowledgeScope, type KnowledgeEntry } from '@shared/knowledge'
import { useI18n } from '../i18n'
import { ipcMessage, useStore } from '../store/useStore'
import { EntryEditor, type EntryDraft } from './KnowledgeEntryEditor'
import { EntryStatusBadge } from './KnowledgeEntries'

const EMPTY_PATHWAYS = new Map<string, string>()
const EMPTY_SOURCES = { design: [], result: [], literature: [], roadmap: [] }

export function KnowledgeSharedView({ shared, host, unreadable, onSharedChange, onRetry }: {
  shared: KnowledgeEntry[]
  host?: HostContext
  unreadable: boolean
  onSharedChange: (entries: KnowledgeEntry[]) => void
  onRetry: () => void
}): JSX.Element {
  const { t, date } = useI18n()
  const focusedId = useStore((state) => state.sourceRecordId)
  const clearFocus = useStore((state) => state.openSharedKnowledgeEntry)
  const openOrigin = useStore((state) => state.openProjectKnowledgeEntry)
  const projects = useStore((state) => state.projects)
  const [tier, setTier] = useState('')
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<Extract<EntryDraft, { tierScope: 'shared' }> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inherited = useMemo(() => new Set(inheritedKnowledge(shared, host).map(({ id }) => id)), [shared, host])
  const visible = useMemo(() => {
    if (focusedId) return shared.filter(({ id }) => id === focusedId)
    const needle = query.normalize('NFKC').trim().toLowerCase()
    return shared.filter((entry) => (!tier || (entry.tier ?? 'chassis') === tier)
      && (!status || entry.status === status)
      && (!needle || [entry.statement, knowledgeScope(entry), entry.notes, entry.refutation, entry.originProjectTitle]
        .some((field) => field?.normalize('NFKC').toLowerCase().includes(needle))))
      .sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active') || b.updatedAt - a.updatedAt)
  }, [shared, focusedId, query, status, tier])

  useEffect(() => {
    if (focusedId) document.getElementById(`shared-entry-${focusedId}`)?.scrollIntoView({ block: 'nearest' })
  }, [focusedId, shared])

  const remove = async (id: string) => {
    if (!window.confirm(t('knowledge.confirmDeleteEntry'))) return
    setBusy(true)
    setError('')
    try {
      onSharedChange(await window.api.removeSharedKnowledgeEntry(id))
      if (focusedId === id) clearFocus(null)
    } catch (reason) {
      setError(ipcMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card pad-lg col gap-md">
      <div className="card-head row wrap gap-sm">
        <h2 className="card-title">{t('knowledge.sharedHeading', { count: shared.length })}</h2>
        {focusedId ? (
          <button className="btn btn-sm" onClick={() => clearFocus(null)}>{t('knowledge.showAllEntries')}</button>
        ) : (
          <button className="btn btn-primary" disabled={busy || unreadable} onClick={() =>
            setEditor({ tierScope: 'shared', tier: tier === 'lab' ? 'lab' : 'chassis' })}>
            {t('knowledge.shared.newEntry')}
          </button>
        )}
      </div>
      <p className="hint">{t('knowledge.sharedHelp')}</p>
      {unreadable ? (
        <div className="row wrap gap-sm" role="alert">
          <span>{t('knowledge.sharedUnreadable')}</span>
          <button className="btn btn-sm" onClick={onRetry}>{t('common.retry')}</button>
        </div>
      ) : <>
        {!focusedId && <div className="knowledge-filters knowledge-filters-three">
          <label className="field">
            <span>{t('knowledge.filterEntries')}</span>
            <input type="search" value={query} maxLength={300} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <label className="field">
            <span>{t('knowledge.shared.tier')}</span>
            <select value={tier} onChange={(event) => setTier(event.target.value)}>
              <option value="">{t('knowledge.shared.allTiers')}</option>
              <option value="chassis">{t('knowledge.tier.chassis')}</option>
              <option value="lab">{t('knowledge.tier.lab')}</option>
            </select>
          </label>
          <label className="field">
            <span>{t('knowledge.status')}</span>
            <select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">{t('knowledge.allStatuses')}</option>
              {knowledgeEntryStatuses.map((value) => <option key={value} value={value}>{t(`knowledge.entryStatus.${value}`)}</option>)}
            </select>
          </label>
        </div>}
        {error && <p className="form-error" role="alert">{error}</p>}
        {!visible.length && <p className="muted">
          {t(focusedId ? 'knowledge.sourceUnavailable' : shared.length ? 'knowledge.entriesNoMatches' : 'knowledge.shared.empty')}
        </p>}
        {visible.map((entry) => {
          const scope = knowledgeScope(entry)
          const origin = entry.origin
          const project = origin && projects.find(({ id }) => id === origin.projectId)
          return (
            <article className={`card knowledge-entry col gap-sm ${focusedId === entry.id ? 'knowledge-focused' : ''}`}
              id={`shared-entry-${entry.id}`} key={entry.id}>
              <div className="row gap-sm wrap">
                <span className="badge accent">{t(`knowledge.tier.${entry.tier === 'lab' ? 'lab' : 'chassis'}`)}</span>
                <span className="badge">{t(`knowledge.entryKind.${entry.kind}`)}</span>
                <EntryStatusBadge status={entry.status} />
                {host && entry.status === 'active' && inherited.has(entry.id) &&
                  <span className="badge blue">{t('knowledge.shared.appliesHere')}</span>}
                {scope && <span className="hint">{t('knowledge.scopeLabel', { scope })}</span>}
              </div>
              <p className="knowledge-entry-statement">{entry.statement}</p>
              {entry.notes && <p className="muted knowledge-entry-notes">{entry.notes}</p>}
              {entry.refutation && <p className="knowledge-refutation">{entry.refutation}</p>}
              {origin && project ? (
                <button type="button" className="text-button knowledge-source"
                  onClick={() => void openOrigin(origin.projectId, origin.entryId)}>
                  {t('knowledge.shared.fromProject', { project: project.title })}
                </button>
              ) : entry.originProjectTitle && <span className="hint">
                {t('knowledge.shared.fromProject', { project: entry.originProjectTitle })}
              </span>}
              <div className="row gap-sm wrap">
                <span className="hint">{entry.author} · {t('knowledge.updatedAt', { date: date(entry.updatedAt) })}</span>
                <span className="spacer" />
                <button className="btn btn-sm" disabled={busy} onClick={() => setEditor({
                  tierScope: 'shared', entry, tier: entry.tier === 'lab' ? 'lab' : 'chassis'
                })}>{t('workbench.edit')}</button>
                <button className="btn btn-sm btn-ghost" disabled={busy}
                  onClick={() => void remove(entry.id)}>{t('projects.delete')}</button>
              </div>
            </article>
          )
        })}
      </>}
      {editor && <EntryEditor key={editor.entry?.id ?? 'new'} draft={editor} pathways={EMPTY_PATHWAYS}
        sourceOptions={EMPTY_SOURCES} known={shared}
        onSave={async (input, id) => {
          onSharedChange(await window.api.saveSharedKnowledgeEntry(input, id))
          setEditor(null)
        }}
        onClose={() => setEditor(null)} />}
    </section>
  )
}
