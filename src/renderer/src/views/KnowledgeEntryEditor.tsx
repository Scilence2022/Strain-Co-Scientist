import { useMemo, useState, type FormEvent } from 'react'
import {
  knowledgeEntryHosts, knowledgeEntryInputSchema, knowledgeEntryKinds, knowledgeEntryStatuses, knowledgeScope,
  knowledgeSourceKinds, sameKnowledge,
  type KnowledgeEntry, type KnowledgeEntryHost, type KnowledgeEntryInput, type KnowledgeEntryKind,
  type KnowledgeEntryStatus, type KnowledgeProposal, type KnowledgeSource, type KnowledgeSourceKind
} from '@shared/knowledge'
import { HOST_PRESETS } from '@shared/hosts'
import { Drawer } from '../components/Drawer'
import { IconClose, IconPlus } from '../components/Icons'
import { useI18n } from '../i18n'
import { ipcMessage } from '../store/useStore'

export type EntryDraft =
  /** A project entry: new, edited, prefilled from an agent proposal, or closed with a reason. */
  | { tierScope: 'project'; entry?: KnowledgeEntry; proposal?: KnowledgeProposal; status?: KnowledgeEntryStatus }
  /** Shared chassis or lab knowledge: new at a tier, or edited. */
  | { tierScope: 'shared'; entry?: KnowledgeEntry; tier: 'chassis' | 'lab' }

export type SourceOptions = Record<KnowledgeSourceKind, { id: string; label: string; studyId?: string }[]>

export function EntryEditor({ draft, pathways, sourceOptions, known, onSave, onClose }: {
  draft: EntryDraft
  /** The project's pathways; only a project entry can be scoped to one. */
  pathways: ReadonlyMap<string, string>
  /** Records of the project a project entry can cite. */
  sourceOptions: SourceOptions
  /** Saved entries, compared with the statement to warn of a repeated conclusion. */
  known: readonly KnowledgeEntry[]
  onSave: (input: KnowledgeEntryInput, id: string | null) => Promise<void>
  onClose: () => void
}): JSX.Element {
  const { t } = useI18n()
  const shared = draft.tierScope === 'shared'
  const source = draft.entry ?? (draft.tierScope === 'project' ? draft.proposal : undefined)
  const editing = !!draft.entry
  const [statement, setStatement] = useState(source?.statement ?? '')
  const [kind, setKind] = useState<KnowledgeEntryKind>(source?.kind ?? 'finding')
  const [tier, setTier] = useState<'chassis' | 'lab'>(draft.tierScope === 'shared' ? draft.tier : 'chassis')
  const [host, setHost] = useState<KnowledgeEntryHost | ''>(source?.host ?? '')
  const [hostName, setHostName] = useState(source?.host === 'custom' ? source.hostName ?? '' : '')
  const [pathwayId, setPathwayId] = useState(source?.pathwayId ?? '')
  const [scope, setScope] = useState(source?.scope ?? '')
  const [sources, setSources] = useState<KnowledgeSource[]>(source?.sources ?? [])
  const [notes, setNotes] = useState(source?.notes ?? '')
  const [entryStatus, setEntryStatus] = useState<KnowledgeEntryStatus>(
    (draft.tierScope === 'project' ? draft.status : undefined) ?? draft.entry?.status ?? 'active'
  )
  const [refutation, setRefutation] = useState(draft.entry?.refutation ?? '')
  const [author, setAuthor] = useState(draft.entry?.author ?? 'Scientist')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const update = (index: number, change: Partial<KnowledgeSource>) =>
    setSources(sources.map((source, at) => at === index ? { ...source, ...change } : source))

  // The same claim saved twice would be retrieved twice and reviewed twice.
  const repeated = useMemo(() => statement.trim() ? known.filter((entry) =>
    entry.id !== source?.id && entry.host === (host || undefined) &&
    entry.hostName === (host === 'custom' ? hostName.trim() || undefined : undefined) &&
    entry.pathwayId === (pathwayId || undefined) && sameKnowledge(entry, { statement, scope })).slice(0, 2) : [],
  [statement, scope, host, hostName, pathwayId, known, source?.id])
  const scopeLine = knowledgeScope(
    { host: shared && tier === 'lab' ? undefined : host || undefined, hostName, scope: scope.trim() || undefined },
    !shared && pathwayId ? pathways.get(pathwayId) : undefined
  )
  const title = shared
    ? t(editing ? 'knowledge.editEntry' : 'knowledge.shared.newEntry')
    : t(draft.tierScope === 'project' && draft.status ? 'knowledge.refuteEntry'
      : draft.tierScope === 'project' && draft.proposal && !editing ? 'knowledge.reviewProposal'
        : editing ? 'knowledge.editEntry' : 'knowledge.newEntry')

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return
    if (shared && tier === 'chassis' && !host) {
      setError(t('knowledge.chassisNeedsHost'))
      return
    }
    const parsed = knowledgeEntryInputSchema.safeParse({
      statement, kind, status: entryStatus, tier: shared ? tier : undefined,
      host: shared ? (tier === 'chassis' ? host || undefined : undefined) : host || undefined,
      hostName: host === 'custom' ? hostName.trim() || undefined : undefined,
      pathwayId: !shared && pathwayId ? pathwayId : undefined, scope: scope.trim() || undefined,
      sources: shared ? source?.sources ?? [] : sources.filter(({ id }) => id).map(({ kind: sourceKind, id, note }) =>
        ({ kind: sourceKind, id, note: note?.trim() || undefined })),
      notes: notes.trim() || undefined,
      refutation: entryStatus === 'active' ? undefined : refutation.trim() || undefined, author: author.trim() || undefined
    })
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path.join('.')
      setError(path === 'statement' ? t('knowledge.statementRequired')
        : path === 'refutation' ? t('knowledge.refutationHint') : t('knowledge.invalidEntry'))
      return
    }
    setSaving(true)
    setError('')
    try {
      await onSave(parsed.data, draft.entry?.id ?? null)
    } catch (reason) {
      setError(ipcMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Drawer title={title} onClose={() => { if (!saving) onClose() }} subtitle={shared ? t('knowledge.shared.tierHelp') : undefined}>
      <form className="drawer-body col gap-sm" onSubmit={submit}>
        <fieldset disabled={saving} className="citation-review-form col gap-sm">
          {shared && <label className="field">
            <span>{t('knowledge.shared.tier')}</span>
            <select value={tier} onChange={(event) => { setTier(event.target.value as 'chassis' | 'lab'); setError('') }}>
              <option value="chassis">{t('knowledge.tier.chassis')}</option>
              <option value="lab">{t('knowledge.tier.lab')}</option>
            </select>
          </label>}
          <label className="field">
            <span>{t('knowledge.statement')}</span>
            <textarea rows={3} value={statement} maxLength={2000} required autoFocus placeholder={t('knowledge.statementPlaceholder')}
              onChange={(event) => setStatement(event.target.value)} />
          </label>
          {repeated.length > 0 && <p className="hint knowledge-repeated" role="status">
            {t('knowledge.repeatedEntry', { count: repeated.length })}
            {repeated.map((entry) => ` “${entry.statement}” (${t(`knowledge.entryStatus.${entry.status}`)})`).join('; ')}
          </p>}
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
            {!(shared && tier === 'lab') && <label className="field">
              <span>{t('knowledge.host')}{shared && tier === 'chassis' ? ` · ${t('knowledge.required')}` : ''}</span>
              <select value={host} required={shared && tier === 'chassis'}
                onChange={(event) => { setHost(event.target.value as KnowledgeEntryHost | ''); setError('') }}>
                <option value="">{t('knowledge.anyHost')}</option>
                {knowledgeEntryHosts.filter((value) => value !== 'custom').map((value) =>
                  <option key={value} value={value}>{HOST_PRESETS[value].name}</option>)}
                <option value="custom">{t('host.custom')}</option>
              </select>
            </label>}
            {host === 'custom' && !(shared && tier === 'lab') && <label className="field">
              <span>{t('knowledge.customHostName')}</span>
              <input value={hostName} maxLength={200} required onChange={(event) => setHostName(event.target.value)} />
            </label>}
          </div>
          {!shared && (pathways.size > 0 || !!pathwayId) && <label className="field">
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
          {scopeLine && <p className="hint">{t('knowledge.appliesTo', { scope: scopeLine })}</p>}

          {!shared && <div className="field">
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
          </div>}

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
