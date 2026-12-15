import { useEffect, useState, type FormEvent } from 'react'
import {
  DEFAULT_LITERATURE_COLLECTION_LIMIT, LITERATURE_COLLECTION_LIMITS, literatureEditSchema,
  type LiteratureAttachment, type LiteratureCandidate,
  type LiteratureCollection, type LiteratureEdit, type LiteraturePreview, type LiteratureRecord
} from '@shared/literature'
import { projectIdOf } from '@shared/studyTree'
import { useI18n, type MessageKey } from '../i18n'
import { useStore } from '../store/useStore'
import { Drawer } from '../components/Drawer'
import { CitationReview } from './CitationReview'
import { useAiContext } from '../hooks/useAiContext'

export function LiteratureWorkspace({ active }: { active: boolean }): JSX.Element {
  const { t } = useI18n()
  const project = useStore((state) =>
    state.projects.find(({ id }) => id === state.selectedProjectId) ??
    state.campaigns.find(({ id }) => id === state.selectedId)
  )
  const setView = useStore((state) => state.setView)
  const sourceRecordId = useStore((state) => active ? state.sourceRecordId : null)
  const [checking, setChecking] = useState(false)
  useEffect(() => { if (!active) setChecking(false) }, [active])
  useAiContext(
    {
      subView: checking ? 'citation-review' : 'library',
      ...(sourceRecordId ? { selectedLiteratureId: sourceRecordId } : {}),
      summary: checking ? 'Citation review' : project ? `Literature for ${project.title}` : 'Literature workspace'
    },
    active
  )
  return (
    <>
      <div className="page literature-nav row gap-sm wrap" role="group" aria-label={t('literature.title')}>
        <button className={checking ? 'btn' : 'btn btn-primary'} aria-pressed={!checking} onClick={() => setChecking(false)}>
          {t('literature.title')}
        </button>
        <button className={checking ? 'btn btn-primary' : 'btn'} aria-pressed={checking} onClick={() => setChecking(true)}>
          {t('citationReview.title')}
        </button>
      </div>
      <div hidden={checking}>
        {project ? (
          <div className="page col gap-lg literature-page">
            <header className="page-heading">
              <div>
                <h1>{t('literature.title')}</h1>
                <p className="muted">{project.title}</p>
              </div>
            </header>
            <ProjectLiterature key={project.id} projectId={project.id} view="literature" initialQuery={project.productTarget}
              active={active && !checking} sourceRecordId={sourceRecordId} onClearSource={() => setView('literature')} />
          </div>
        ) : (
          <div className="page col gap-md">
            <h1>{t('literature.title')}</h1>
            <p className="muted">{t('literature.noProject')}</p>
            <div><button className="btn btn-primary" onClick={() => setView('campaigns')}>{t('common.researchProjects')}</button></div>
          </div>
        )}
      </div>
      <div hidden={!checking}><CitationReview /></div>
    </>
  )
}

export function ProjectLiterature({ projectId, view, initialQuery, active = true, sourceRecordId, onClearSource }: {
  /** The project's library; a study of the project is accepted in its place. */
  projectId: string
  /** The sidebar entry this workspace is embedded in: it carries the running indicator. */
  view: 'literature' | 'literature-research'
  initialQuery: string
  active?: boolean
  sourceRecordId?: string | null
  onClearSource?: () => void
}): JSX.Element {
  const { t } = useI18n()
  const [records, setRecords] = useState<LiteratureRecord[] | null>(null)
  const [query, setQuery] = useState(initialQuery.slice(0, 300))
  const [collectionLimit, setCollectionLimit] = useState<number>(DEFAULT_LITERATURE_COLLECTION_LIMIT)
  const [results, setResults] = useState<LiteratureCandidate[] | null>(null)
  const [filter, setFilter] = useState('')
  const [filesOnly, setFilesOnly] = useState(false)
  const [editor, setEditor] = useState<LiteratureRecord | 'new' | null>(null)
  const [message, setMessage] = useState('')
  const [loadError, setLoadError] = useState('')
  const [retry, setRetry] = useState(0)
  const [preview, setPreview] = useState<{ name: string; recordId: string; fileId: string; value: LiteraturePreview } | null>(null)
  // The library is the project's, so its work is reported for the project: a study names the one it belongs to.
  const ownerProjectId = useStore((state) => {
    const study = state.campaigns.find((campaign) => campaign.id === projectId)
    return study ? projectIdOf(study) : projectId
  })
  const taskKey = `literature:${projectId}`
  const task = useStore((state) => state.workspaceTasks.get(taskKey))
  const runWorkspaceTask = useStore((state) => state.runWorkspaceTask)
  const busy = task?.status === 'running'
  const error = loadError || (task?.status === 'failed' ? task.message : '')

  useEffect(() => {
    if (!active) return
    let cancelled = false
    void window.api.listLiterature(projectId).then(
      (list) => { if (!cancelled) setRecords(list) },
      (reason: unknown) => { if (!cancelled) setLoadError(String(reason)) }
    )
    return () => { cancelled = true }
  }, [active, projectId, retry])

  // Workspace tasks are what the sidebar reads, so a running indicator follows the tab this workspace is in.
  const run = (labelKey: MessageKey, action: () => Promise<void>) => {
    setMessage('')
    return runWorkspaceTask(taskKey, { view, projectId: ownerProjectId, labelKey }, action)
  }

  const reportCollection = ({ records, saved, downloadFailed }: LiteratureCollection) => {
    setRecords(records)
    setMessage([
      t('literature.collected', { count: saved }),
      downloadFailed ? t('literature.downloadFailed', { count: downloadFailed }) : ''
    ].filter(Boolean).join(' '))
  }

  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!query.trim()) return
    setResults(null)
    void run('workspace.searchLiterature', async () => setResults(await window.api.searchLiterature(projectId, query)))
  }

  const collect = () => {
    if (!query.trim()) return
    setResults(null)
    void run('workspace.collectLiterature', async () => {
      try {
        reportCollection(await window.api.collectLiterature(projectId, query, collectionLimit))
      } catch (reason) {
        setRetry((value) => value + 1)
        throw reason
      }
    })
  }

  const importFiles = (recordId: string | null) => void run('workspace.importLiterature', async () => {
    const result = await window.api.importLiterature(projectId, recordId)
    if (!result) return
    setRecords(result.records)
    const summary = recordId ? t('literature.attachFinished') : t('literature.imported', { count: result.added + result.updated })
    setMessage([
      summary,
      result.duplicates ? t('literature.duplicates', { count: result.duplicates }) : '',
      result.unrecognized ? t('literature.unrecognized', { count: result.unrecognized }) : '',
      result.fullText.unreadable ? t('literature.unreadable', { count: result.fullText.unreadable }) : '',
      result.failed ? t('literature.importFailed', { count: result.failed }) : ''
    ].filter(Boolean).join(' '))
  })

  const save = (input: LiteratureEdit) => void run('literature.working', async () => {
    setRecords(await window.api.saveLiterature(projectId, input, editor === 'new' ? null : editor?.id ?? null))
    setEditor(null)
    setMessage(t('literature.saved'))
  })

  const remove = (record: LiteratureRecord) => {
    if (!window.confirm(t('literature.confirmRemove', { title: record.title }))) return
    void run('literature.working', async () => {
      setRecords(await window.api.removeLiterature(projectId, record.id))
      if (editor && editor !== 'new' && editor.id === record.id) setEditor(null)
      setPreview(null)
      setMessage(t('literature.removed'))
    })
  }

  const openAttachment = (recordId: string, file: LiteratureAttachment) => void run('literature.working', async () => {
    if (file.format === 'pdf') {
      await window.api.openLiteratureFile(projectId, recordId, file.id)
    } else {
      setPreview({ name: file.name, recordId, fileId: file.id, value: await window.api.previewLiteratureFile(projectId, recordId, file.id) })
    }
  })

  const visible = (records ?? []).filter((record) => sourceRecordId
    ? record.id === sourceRecordId
    : (!filesOnly || record.attachments.length > 0) &&
      [record.title, record.doi, record.firstAuthor, record.year].some((value) =>
        value?.toString().toLowerCase().includes(filter.trim().toLowerCase())))

  return (
    <div className="col gap-lg">
      {!sourceRecordId && <section className="card pad-lg col gap-sm">
        <h2 className="card-title">{t('literature.searchHeading')}</h2>
        <form className="literature-search" onSubmit={search}>
          <label className="field">
            <span>{t('literature.query')}</span>
            <input value={query} maxLength={300} onChange={(event) => setQuery(event.target.value)} required />
          </label>
          <button type="submit" className="btn" disabled={busy || !query.trim()}>{t('literature.search')}</button>
          <label className="field literature-collection-limit">
            <span>{t('literature.collectionLimit')}</span>
            <select value={collectionLimit} disabled={busy} onChange={(event) => setCollectionLimit(Number(event.target.value))}>
              {LITERATURE_COLLECTION_LIMITS.map((limit) => <option key={limit} value={limit}>{limit}</option>)}
            </select>
          </label>
          <button type="button" className="btn btn-primary" disabled={busy || !records || !query.trim()} onClick={collect}>
            {t('literature.autoCollect')}
          </button>
        </form>
        <p className="hint">{t('literature.searchHelp')}</p>
        {results && <div className="col gap-sm">
          <h3>{t('literature.searchResults')}</h3>
          {!results.length && <p className="muted">{t('literature.noResults')}</p>}
          {results.map((item) => {
            const existing = item.doi
              ? records?.find((record) => record.doi?.toLowerCase() === item.doi?.toLowerCase())
              : records?.find((record) => record.title === item.title)
            const canCollect = !existing || (!!item.fullTextId && !existing.attachments.length)
            return <div className="literature-result" key={item.key}>
              <div>
                <LiteratureTitle item={item} />
                {item.fullTextId && <div className="hint">{t('literature.openFullText')}</div>}
              </div>
              <button className="btn btn-sm" disabled={busy || !records || !canCollect} onClick={() =>
                void run('workspace.addLiterature', async () => reportCollection(await window.api.addLiteratureCandidate(projectId, item)))}>
                {canCollect ? t(existing ? 'literature.getFullText' : 'literature.addResult') : t('literature.inLibrary')}
              </button>
            </div>
          })}
        </div>}
      </section>}

      <div className="literature-feedback col gap-sm" aria-live="polite">
        {busy && <p role="status">{t('literature.working')}</p>}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert" className="form-error">{error}</p>}
      </div>

      <section className="card pad-lg col gap-md">
        <div className="card-head">
          <h2 className="card-title">{sourceRecordId ? t('knowledge.literature') : t('literature.savedHeading', { count: records?.length ?? 0 })}</h2>
          {sourceRecordId ? <button className="btn btn-sm" onClick={onClearSource}>{t('knowledge.showAllLiterature')}</button> : (
            <div className="row gap-sm wrap">
              <button className="btn" disabled={busy || !records} onClick={() => setEditor('new')}>{t('literature.manualAdd')}</button>
              <button className="btn btn-primary" disabled={busy || !records} onClick={() => importFiles(null)}>{t('literature.importFiles')}</button>
            </div>
          )}
        </div>
        {editor && (!sourceRecordId || (editor !== 'new' && editor.id === sourceRecordId)) && <LiteratureEditor key={editor === 'new' ? editor : editor.id} record={editor === 'new' ? undefined : editor}
          disabled={busy} onSave={save} onClose={() => setEditor(null)} />}
        {!sourceRecordId && records?.length ? <div className="literature-filters row gap-md wrap">
          <input aria-label={t('literature.filter')} placeholder={t('literature.filter')} value={filter} onChange={(event) => setFilter(event.target.value)} />
          <label className="checkbox-row">
            <input type="checkbox" checked={filesOnly} onChange={(event) => setFilesOnly(event.target.checked)} />
            {t('literature.fullTextOnly')}
          </label>
        </div> : null}
        {!records && (error
          ? <div><button className="btn btn-sm" onClick={() => { setLoadError(''); setRetry((value) => value + 1) }}>{t('common.retry')}</button></div>
          : <p role="status">{t('literature.loading')}</p>)}
        {records && !visible.length && <p className="muted">{t(sourceRecordId ? 'knowledge.sourceUnavailable'
          : records.length ? 'literature.noMatches' : 'literature.empty')}</p>}
        {visible.map((record) => (
          <article className="literature-record col gap-sm" key={record.id}>
            <div className="literature-result">
              <LiteratureTitle item={record} />
              <div className="row gap-sm wrap">
                <button className="btn btn-sm" disabled={busy} onClick={() => importFiles(record.id)}>{t('literature.attach')}</button>
                <button className="btn btn-sm" disabled={busy} onClick={() => setEditor(record)}>{t('workbench.edit')}</button>
                <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => remove(record)} aria-label={t('literature.removeNamed', { title: record.title })}>
                  {t('literature.remove')}
                </button>
              </div>
            </div>
            {record.attachments.length ? <div className="row wrap gap-sm">
              {record.attachments.map((file) => (
                <button className="btn btn-sm" key={file.id} disabled={busy} onClick={() => openAttachment(record.id, file)}>
                  {file.name}
                </button>
              ))}
            </div> : <span className="hint">{t('literature.metadataOnly')}</span>}
          </article>
        ))}
      </section>

      {active && preview && (!sourceRecordId || preview.recordId === sourceRecordId) && <Drawer title={preview.name} onClose={() => setPreview(null)} actions={
        <button className="btn btn-sm" disabled={busy} onClick={() => void run('literature.working', () =>
          window.api.openLiteratureFile(projectId, preview.recordId, preview.fileId))}>{t('literature.openOriginal')}</button>
      }>
        <div className="drawer-body col gap-sm">
          {error && <p role="alert" className="form-error">{error}</p>}
          {preview.value.truncated && <p className="hint">{t('literature.previewTruncated')}</p>}
          <div className="prose" tabIndex={0}>{previewText(preview.value)}</div>
        </div>
      </Drawer>}
    </div>
  )
}

function LiteratureTitle({ item }: { item: Pick<LiteratureRecord, 'title' | 'firstAuthor' | 'year' | 'doi' | 'url'> }): JSX.Element {
  const details = [item.firstAuthor, item.year, item.doi].filter(Boolean)
  return <div className="literature-title">
    <strong>{item.url ? <a href={item.url} target="_blank" rel="noreferrer">{item.title}</a> : item.title}</strong>
    {!!details.length && <div className="hint">{details.join(' · ')}</div>}
  </div>
}

function LiteratureEditor({ record, onSave, onClose, disabled }: {
  record?: LiteratureRecord
  onSave: (input: LiteratureEdit) => void
  onClose: () => void
  disabled: boolean
}): JSX.Element {
  const { t } = useI18n()
  const [error, setError] = useState('')
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const get = (name: string) => String(data.get(name) ?? '').trim() || undefined
    const year = get('year')
    const parsed = literatureEditSchema.safeParse({
      title: get('title'), doi: get('doi'), firstAuthor: get('firstAuthor'), url: get('url'),
      year: year ? Number(year) : undefined, fullText: get('fullText')
    })
    if (!parsed.success) {
      setError(t('literature.invalidMetadata'))
      return
    }
    onSave(parsed.data)
  }
  return (
    <form className="literature-editor col gap-sm" onSubmit={submit}>
      <h3>{t(record ? 'literature.editHeading' : 'literature.manualAdd')}</h3>
      <fieldset disabled={disabled} className="citation-review-form col gap-sm">
        <div className="literature-fields">
          <label className="field">
            <span>{t('citationReview.field.title')}</span>
            <input name="title" defaultValue={record?.title} maxLength={1000} required autoFocus />
          </label>
          <label className="field">
            <span>DOI</span>
            <input name="doi" defaultValue={record?.doi} maxLength={300} />
          </label>
          <label className="field">
            <span>{t('citationReview.firstAuthorOptional')}</span>
            <input name="firstAuthor" defaultValue={record?.firstAuthor} maxLength={300} />
          </label>
          <label className="field">
            <span>{t('citationReview.yearOptional')}</span>
            <input name="year" type="number" min={1000} max={9999} step={1} defaultValue={record?.year} />
          </label>
        </div>
        <label className="field">
          <span>{t('literature.sourceUrl')}</span>
          <input name="url" type="url" defaultValue={record?.url} maxLength={4096} />
        </label>
        <label className="field">
          <span>{t('literature.pasteFullText')}</span>
          <textarea name="fullText" rows={4} maxLength={2_000_000} />
        </label>
        {error && <p role="alert" className="form-error">{error}</p>}
        <div className="row gap-sm">
          <button className="btn btn-primary" type="submit">{t('common.saveChanges')}</button>
          <button className="btn" type="button" onClick={onClose}>{t('common.cancel')}</button>
        </div>
      </fieldset>
    </form>
  )
}

function previewText({ text, format, truncated }: LiteraturePreview): string {
  if (format === 'txt' || truncated) return text
  const xml = new DOMParser().parseFromString(text.replace(/<!DOCTYPE[^>[\]]*(?:\[[\s\S]*?\]\s*)?>/i, ''), 'text/xml')
  if (xml.querySelector('parsererror')) return text
  const display = [...xml.querySelectorAll('article-title, abstract > p, body title, body p, ref-list > ref')]
    .map((node) => node.textContent?.trim())
    .filter(Boolean)
  return display.length ? display.join('\n\n') : xml.documentElement.textContent?.trim() || text
}
