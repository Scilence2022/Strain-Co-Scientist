import { useEffect, useRef, useState } from 'react'
import type { Project } from '@shared/domain'
import type { ProjectShareFileCandidate } from '@shared/projectShare'
import { useI18n } from '../i18n'
import { Drawer } from './Drawer'

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

export function ProjectShareForm({ project, onClose }: {
  project: Project
  onClose: () => void
}): JSX.Element {
  const { t, number } = useI18n()
  const [files, setFiles] = useState<ProjectShareFileCandidate[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [chat, setChat] = useState(false)
  const [attachments, setAttachments] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const submission = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void window.api.listShareableProjectFiles(project.id).then(
      (candidates) => { if (!cancelled) setFiles(candidates) },
      (err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)) }
    )
    return () => { cancelled = true }
  }, [project.id])

  const changeScope = () => { setConfirmed(false); setError(null) }
  const toggle = (path: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (checked) next.add(path)
      else next.delete(path)
      return next
    })
    changeScope()
  }

  const total = (files ?? []).reduce((sum, file) => sum + (selected.has(file.path) ? file.bytes : 0), 0)
  const submit = async () => {
    if (!confirmed || !files || busy || submission.current || saved) return
    submission.current = true
    setBusy(true)
    setError(null)
    try {
      const res = await window.api.exportProjectShare(project.id, {
        confirmedScope: true,
        includeChat: chat,
        includeLiteratureAttachments: attachments,
        selectedFiles: [...selected]
      })
      if (res.ok && res.path) setSaved(res.path)
      else if (!res.cancelled) setError(res.message ?? t('projects.shareFailed'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      submission.current = false
      setBusy(false)
    }
  }

  return (
    <Drawer title={t('projects.shareProject')} subtitle={project.title}
      wide onClose={() => { if (!submission.current) onClose() }}>
      <div className="drawer-body col gap-md">
        {saved ? (
          <div role="status" className="col gap-sm">
            <strong>{t('projects.shareSaved')}</strong>
            <span style={{ overflowWrap: 'anywhere' }}>{saved}</span>
            <span className="hint">{t('projects.shareTransferHint')}</span>
          </div>
        ) : (
          <>
            <div className="hint">{t('projects.shareScopeHint')}</div>
            <div role="note" className="card col gap-xs">
              <strong>{t('projects.sharePrivacyTitle')}</strong>
              <span>{t('projects.sharePrivacyHint')}</span>
              <span>{t('projects.shareLimitsHint')}</span>
            </div>
            <label className="checkbox-row">
              <input type="checkbox" checked={chat} disabled={busy}
                onChange={(e) => { setChat(e.target.checked); changeScope() }} />
              {t('projects.shareChat')}
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={attachments} disabled={busy}
                onChange={(e) => { setAttachments(e.target.checked); changeScope() }} />
              {t('projects.shareAttachments')}
            </label>
            <div className="col gap-xs">
              <strong>{t('projects.shareFiles')}</strong>
              <div className="hint">{t('projects.shareFilesHint')}</div>
              {files === null && !error && <div role="status">{t('projects.shareLoading')}</div>}
              {files?.length === 0 && <div className="hint">{t('projects.shareNoFiles')}</div>}
              {files && files.length > 0 && (
                <>
                  <div className="hint">{t('projects.shareSelection', { count: number(selected.size), size: sizeLabel(total) })}</div>
                  <div className="col gap-xs card" style={{ maxHeight: 280, overflowY: 'auto' }}>
                    {files.map((file) => (
                      <label key={file.path} className="checkbox-row" style={{ alignItems: 'start' }}>
                        <input type="checkbox" disabled={busy} checked={selected.has(file.path)}
                          onChange={(e) => toggle(file.path, e.target.checked)} />
                        <span style={{ overflowWrap: 'anywhere', flex: 1 }}>{file.path}</span>
                        <span className="hint" style={{ whiteSpace: 'nowrap' }}>{sizeLabel(file.bytes)}</span>
                      </label>
                    ))}
                  </div>
                </>
              )}
            </div>
            <label className="checkbox-row">
              <input type="checkbox" checked={confirmed} disabled={busy || files === null}
                onChange={(e) => setConfirmed(e.target.checked)} />
              {t('projects.shareConfirmScope')}
            </label>
          </>
        )}
        {error && <div className="form-error" role="alert">{error}</div>}
      </div>
      <div className="drawer-footer">
        <span className="spacer" />
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{saved ? t('common.closeDialog') : t('common.cancel')}</button>
        {!saved && <button type="button" className="btn btn-primary" disabled={!confirmed || files === null || busy}
          onClick={() => void submit()}>{busy ? t('common.saving') : t('projects.shareReview')}</button>}
      </div>
    </Drawer>
  )
}
