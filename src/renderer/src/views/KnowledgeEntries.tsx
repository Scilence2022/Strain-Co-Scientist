import { useEffect, useMemo, useState } from 'react'
import type { Project } from '@shared/domain'
import { effectiveHost } from '@shared/engineering'
import {
  knowledgeEntryKinds, knowledgeEntryStatuses, knowledgeEntryInputSchema, knowledgeScope, sharedTwin,
  type KnowledgeEntry, type KnowledgeEntryInput, type KnowledgeEntryKind, type KnowledgeEntryStatus,
  type KnowledgeProposal, type KnowledgeSource
} from '@shared/knowledge'
import { hostDisplayName } from '@shared/hosts'
import type { LiteratureRecord } from '@shared/literature'
import { IconPlus } from '../components/Icons'
import { useI18n } from '../i18n'
import { ipcMessage, useStore } from '../store/useStore'
import type { StudySource } from '../knowledgeSearch'
import { EntryEditor, type EntryDraft, type SourceOptions } from './KnowledgeEntryEditor'

const STATUS_ORDER: Record<KnowledgeEntryStatus, number> = { active: 0, refuted: 1, retired: 1 }

export function EntryStatusBadge({ status }: { status: KnowledgeEntryStatus }): JSX.Element {
  const { t } = useI18n()
  return <span className={`badge ${status === 'active' ? 'ok' : status === 'refuted' ? 'err' : ''}`}>
    {t(`knowledge.entryStatus.${status}`)}
  </span>
}

export function KnowledgeEntriesView({ project, records, entries, shared, literature, proposals, onEntriesChange, onSharedChange, onProposalsChange }: {
  project: Pick<Project, 'id' | 'host' | 'engineering'>
  /** The records of every study in the project; null until they are read. */
  records: StudySource[] | null
  entries: KnowledgeEntry[]
  /** Every shared entry, to recognise a promoted entry whichever host its copy names. */
  shared: KnowledgeEntry[]
  literature: LiteratureRecord[]
  proposals: KnowledgeProposal[]
  onEntriesChange: (entries: KnowledgeEntry[]) => void
  onSharedChange: (shared: KnowledgeEntry[]) => void
  onProposalsChange: (proposals: KnowledgeProposal[]) => void
}): JSX.Element {
  const { t, date } = useI18n()
  const projectHost = effectiveHost(project)
  const sourceRecordId = useStore((state) => state.sourceRecordId)
  const setView = useStore((state) => state.setView)
  const openSource = useStore((state) => state.openKnowledgeSource)
  const openSharedEntry = useStore((state) => state.openSharedKnowledgeEntry)
  const pathways = useMemo(() => new Map(project.engineering?.pathways.map(({ id, title }) => [id, title])),
    [project.engineering?.pathways])
  const [status, setStatus] = useState<KnowledgeEntryStatus | ''>('')
  const [kind, setKind] = useState<KnowledgeEntryKind | ''>('')
  const [filter, setFilter] = useState('')
  const [editor, setEditor] = useState<EntryDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // Sources cite records of any study in the project, since the entry is the project's.
  const options = useMemo<SourceOptions>(() => {
    const designs = (records ?? []).flatMap((study) => study.designs)
    const titleOf = new Map(designs.map(({ id, title }) => [id, title]))
    return {
      design: designs.map(({ id, title, campaignId }) => ({ id, label: title, studyId: campaignId })),
      result: (records ?? []).flatMap((study) => study.results).map((result) => ({
        id: result.id,
        studyId: result.campaignId,
        label: [result.runLabel || titleOf.get(result.designId), result.observations.slice(0, 60)]
          .filter(Boolean).join(' — ') || t('notebook.record', { id: result.id })
      })),
      literature: literature.map(({ id, title }) => ({ id, label: title })),
      roadmap: (records ?? []).flatMap((study) => study.metaReviews)
        .map((meta) => ({ id: meta.id, studyId: meta.campaignId, label: t('knowledge.roadmapCycle', { cycle: meta.cycle }) }))
    }
  }, [records, literature, t])
  const designTitle = (id: string) => options.design.find(({ id: designId }) => designId === id)?.label
  const sourceLabel = (source: KnowledgeSource) => options[source.kind].find(({ id }) => id === source.id)?.label
  const openCitation = (kind: KnowledgeSource['kind'], id: string) => {
    const option = options[kind].find((record) => record.id === id)
    if (option) openSource(kind, id, option.studyId)
  }

  const twins = useMemo(() => new Map(entries.map((entry) => [entry.id, sharedTwin(entry, shared, project.id, projectHost)])),
    [entries, shared, project.id, projectHost])
  const focused = sourceRecordId ? entries.find((entry) => entry.id === sourceRecordId) : undefined
  const visible = useMemo(() => entries
    .filter((entry) => sourceRecordId ? entry.id === sourceRecordId : (!status || entry.status === status) && (!kind || entry.kind === kind))
    .filter((entry) => {
      if (sourceRecordId) return true
      const words = filter.trim().toLowerCase()
      return !words || [entry.statement, entry.scope, pathways.get(entry.pathwayId ?? ''), entry.notes, entry.refutation,
        entry.host ? hostDisplayName(entry.host, entry.hostName) : '', ...entry.sources.map(({ note }) => note)]
        .some((value) => value?.toLowerCase().includes(words))
    })
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.updatedAt - a.updatedAt),
  [entries, status, kind, filter, sourceRecordId, pathways])

  useEffect(() => {
    if (!focused) return
    document.getElementById(`knowledge-entry-${focused.id}`)?.scrollIntoView({ block: 'center' })
  }, [focused])

  const scopeLabel = (record: KnowledgeEntry | KnowledgeProposal) => {
    const pathway = record.pathwayId ? pathways.get(record.pathwayId) ?? t('knowledge.pathwayUnavailable') : undefined
    const scope = knowledgeScope(record, pathway)
    return scope && <span className="hint">{t('knowledge.scopeLabel', { scope })}</span>
  }

  const run = async (action: () => Promise<void>, done?: string) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      if (done) setNotice(done)
    } catch (reason) {
      setError(ipcMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const remove = (entry: KnowledgeEntry) => {
    if (!window.confirm(t('knowledge.confirmDeleteEntry'))) return
    void run(async () => {
      onEntriesChange(await window.api.removeKnowledgeEntry(project.id, entry.id))
      if (sourceRecordId === entry.id) setView('knowledge')
    })
  }

  const dismiss = (proposal: KnowledgeProposal) => {
    if (!window.confirm(t('knowledge.confirmDismissProposal'))) return
    void run(async () => onProposalsChange(await window.api.removeKnowledgeProposal(project.id, proposal.id)))
  }

  const saveProposal = (proposal: KnowledgeProposal) => {
    const parsed = knowledgeEntryInputSchema.safeParse({
      statement: proposal.statement, kind: proposal.kind, status: 'active',
      host: proposal.host, hostName: proposal.hostName, pathwayId: proposal.pathwayId, scope: proposal.scope,
      sources: proposal.sources, notes: proposal.notes
    })
    if (!parsed.success) {
      setError(t('knowledge.invalidEntry'))
      return
    }
    void run(async () => {
      const result = await window.api.acceptKnowledgeProposal(project.id, proposal.id, parsed.data)
      onEntriesChange(result.entries)
      onProposalsChange(result.proposals)
    }, t('knowledge.proposalSaved'))
  }

  const promote = (entry: KnowledgeEntry, tier: 'chassis' | 'lab') => void run(async () => {
    const next = await window.api.promoteKnowledgeEntry(project.id, entry.id, tier)
    onSharedChange(next)
    setNotice(next.every((entry, index) => entry.id === shared[index]?.id && entry.tier === shared[index]?.tier)
      ? t('knowledge.promote.unchanged')
      : t(tier === 'lab' ? 'knowledge.promote.toLab' : 'knowledge.promote.toChassis'))
  })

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
                design: designTitle(proposal.designId) ?? t('knowledge.sourceUnavailable')
              })}</span>
            </div>
            <p className="knowledge-entry-statement">{proposal.statement}</p>
            {scopeLabel(proposal)}
            {proposal.notes && <p className="muted knowledge-entry-notes">{proposal.notes}</p>}
            <div className="row gap-sm wrap">
              <button className="btn btn-sm" disabled={busy || !designTitle(proposal.designId)} onClick={() => openCitation('design', proposal.designId)}>
                {t('knowledge.design')}: {designTitle(proposal.designId) ?? t('knowledge.sourceUnavailable')}
              </button>
              {proposal.sources.map((source) => source.kind !== 'design' && (
                <button className="btn btn-sm" key={`${source.kind}:${source.id}`} disabled={busy || !sourceLabel(source)}
                  title={source.note} onClick={() => openCitation(source.kind, source.id)}>
                  {t(`knowledge.${source.kind}`)}: {sourceLabel(source) ?? t('knowledge.sourceUnavailable')}
                </button>
              ))}
            </div>
            <div className="row gap-sm wrap">
              <span className="hint">{t('knowledge.proposalSources', { count: proposal.sources.length })}</span>
              <span className="spacer" />
              <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => saveProposal(proposal)}>
                {t('knowledge.saveProposal')}
              </button>
              <button className="btn btn-sm" disabled={busy} onClick={() => setEditor({ tierScope: 'project', proposal })}>
                {t('knowledge.editProposal')}
              </button>
              <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => dismiss(proposal)}>
                {t('knowledge.dismissProposal')}
              </button>
            </div>
          </article>
        ))}
      </section>}

      <section className="card pad-lg col gap-md">
        <div className="card-head row wrap gap-sm">
          <h2 className="card-title">{t('knowledge.entriesHeading', { count: entries.length })}</h2>
          {sourceRecordId ? <button className="btn btn-sm" onClick={() => setView('knowledge')}>{t('knowledge.showAllEntries')}</button> : (
            <button className="btn btn-primary" disabled={busy} onClick={() => setEditor({ tierScope: 'project' })}>
              <IconPlus size={14} /> {t('knowledge.newEntry')}
            </button>
          )}
        </div>
        <p className="hint">{t('knowledge.entriesHelp')}</p>
        {!sourceRecordId && <div className="knowledge-filters knowledge-filters-three">
          <label className="field">
            <span>{t('knowledge.filterEntries')}</span>
            <input type="search" value={filter} maxLength={300} onChange={(event) => setFilter(event.target.value)} />
          </label>
          <label className="field">
            <span>{t('knowledge.kind')}</span>
            <select value={kind} onChange={(event) => setKind(knowledgeEntryKinds.find((value) => value === event.target.value) ?? '')}>
              <option value="">{t('knowledge.allKinds')}</option>
              {knowledgeEntryKinds.map((value) => <option key={value} value={value}>{t(`knowledge.entryKind.${value}`)}</option>)}
            </select>
          </label>
          <label className="field">
            <span>{t('knowledge.status')}</span>
            <select value={status} onChange={(event) => setStatus(knowledgeEntryStatuses.find((value) => value === event.target.value) ?? '')}>
              <option value="">{t('knowledge.allStatuses')}</option>
              {knowledgeEntryStatuses.map((value) => <option key={value} value={value}>{t(`knowledge.entryStatus.${value}`)}</option>)}
            </select>
          </label>
        </div>}
        <div className="knowledge-feedback col gap-sm" aria-live="polite">
          {busy && <p role="status">{t('knowledge.working')}</p>}
          {notice && <p role="status">{notice}</p>}
          {error && <p role="alert" className="form-error">{error}</p>}
        </div>
        {sourceRecordId && <p className="hint">{t('knowledge.focusedEntry')}</p>}
        {!visible.length && <p className="muted">
          {t(sourceRecordId ? 'knowledge.sourceUnavailable' : entries.length ? 'knowledge.entriesNoMatches' : 'knowledge.entriesEmpty')}
        </p>}
        {visible.map((entry) => {
          const twin = twins.get(entry.id)
          return (
            <article className={`card knowledge-entry col gap-sm ${focused?.id === entry.id ? 'knowledge-focused' : ''}`}
              id={`knowledge-entry-${entry.id}`} key={entry.id}>
              <div className="row gap-sm wrap">
                <span className="badge accent">{t(`knowledge.entryKind.${entry.kind}`)}</span>
                <EntryStatusBadge status={entry.status} />
                {scopeLabel(entry)}
                {twin && (
                  <button className={`badge knowledge-link ${twin.status === 'active' ? 'blue' : ''}`} disabled={busy}
                    title={twin.status === 'active' ? t('knowledge.openSharedCopy') : t('knowledge.sharedCopyClosed', {
                      status: t(`knowledge.entryStatus.${twin.status}`)
                    })}
                    onClick={() => openSharedEntry(twin.id)}>
                    {twin.status === 'active'
                      ? t('knowledge.inShared', { tier: t(`knowledge.tier.${twin.tier ?? 'chassis'}`) })
                      : t('knowledge.sharedCopyClosed', { status: t(`knowledge.entryStatus.${twin.status}`) })}
                  </button>
                )}
              </div>
              <p className="knowledge-entry-statement">{entry.statement}</p>
              {entry.sources.length > 0 && <div className="row gap-sm wrap">
                {entry.sources.map((source) => {
                  const label = sourceLabel(source)
                  return <button className="btn btn-sm" key={`${source.kind}:${source.id}`} title={source.note}
                    disabled={busy || !label} onClick={() => openCitation(source.kind, source.id)}>
                    {t(`knowledge.${source.kind}`)}: {label ?? t('knowledge.sourceUnavailable')}
                    {source.note ? ` — ${source.note}` : ''}
                  </button>
                })}
              </div>}
              {entry.notes && <p className="muted knowledge-entry-notes">{entry.notes}</p>}
              {entry.refutation && <div className="knowledge-refutation">
                <strong>{t(`knowledge.entryStatus.${entry.status}`)}</strong> {entry.refutation}
              </div>}
              {entry.status !== 'active' && twin?.status === 'active' && <p className="hint knowledge-warning" role="status">
                {t('knowledge.sharedCopyStillActive', { tier: t(`knowledge.tier.${twin.tier ?? 'chassis'}`) })}
              </p>}
              <div className="row gap-sm wrap">
                <span className="hint">
                  {entry.author} · {t('knowledge.updatedAt', { date: date(entry.updatedAt) })}
                  {' · '}{t('knowledge.createdAt', { date: date(entry.createdAt) })}
                </span>
                <span className="spacer" />
                {entry.status === 'active' && !twin && <>
                  <button className="btn btn-sm" disabled={busy || !(entry.host || projectHost.preset !== 'agnostic')}
                    title={entry.host || projectHost.preset !== 'agnostic' ? undefined : t('knowledge.promoteNeedsHost')}
                    onClick={() => promote(entry, 'chassis')}>{t('knowledge.promoteToChassis')}</button>
                  <button className="btn btn-sm" disabled={busy} onClick={() => promote(entry, 'lab')}>{t('knowledge.promoteToLab')}</button>
                </>}
                {entry.status === 'active' && twin?.status === 'active' && twin.tier !== 'lab' && (
                  <button className="btn btn-sm" disabled={busy} onClick={() => promote(entry, 'lab')}>
                    {t('knowledge.widenToLab')}
                  </button>
                )}
                {entry.status === 'active' && <button className="btn btn-sm" disabled={busy}
                  onClick={() => setEditor({ tierScope: 'project', entry, status: 'refuted' })}>{t('knowledge.refuteEntry')}</button>}
                <button className="btn btn-sm" disabled={busy} onClick={() => setEditor({ tierScope: 'project', entry })}>
                  {t('workbench.edit')}
                </button>
                <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => remove(entry)}>{t('projects.delete')}</button>
              </div>
            </article>
          )
        })}
      </section>
      {editor?.tierScope === 'project' && (
        <EntryEditor key={editor.entry?.id ?? editor.proposal?.id ?? 'new'} draft={editor} pathways={pathways}
          sourceOptions={options} known={entries}
          onSave={async (input: KnowledgeEntryInput, id) => {
            if (editor.proposal) {
              const result = await window.api.acceptKnowledgeProposal(project.id, editor.proposal.id, input)
              onEntriesChange(result.entries)
              onProposalsChange(result.proposals)
            } else {
              onEntriesChange(await window.api.saveKnowledgeEntry(project.id, input, id))
            }
            setError('')
            setNotice(t('knowledge.saved'))
            setEditor(null)
          }}
          onClose={() => setEditor(null)} />
      )}
    </div>
  )
}
