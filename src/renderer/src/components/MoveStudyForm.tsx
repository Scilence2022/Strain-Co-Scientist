import { useState } from 'react'
import type { Campaign } from '@shared/domain'
import { buildStudyTree, flattenStudyTree, indentedStudyLabel, wouldLoopStudyTree } from '@shared/studyTree'
import { useI18n } from '../i18n'
import { Drawer } from './Drawer'

/**
 * Re-hang a study in the project tree. It may move under any study of its
 * project except itself and its own sub-studies, which would close a loop.
 */
export function MoveStudyForm({
  study,
  studies,
  onClose,
  onMoved
}: {
  study: Campaign
  studies: Campaign[]
  onClose: () => void
  onMoved: () => Promise<void>
}): JSX.Element {
  const { t } = useI18n()
  const [parentId, setParentId] = useState(study.parentStudyId ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const candidates = flattenStudyTree(buildStudyTree(studies)).filter(
    ({ study: candidate }) => !wouldLoopStudyTree(studies, study.id, candidate.id)
  )

  const submit = async () => {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await window.api.updateStudyParent(study.id, parentId || null)
      await onMoved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Drawer
      title={t('projects.moveStudyTitle')}
      subtitle={t('projects.moveStudySubtitle')}
      onClose={() => { if (!saving) onClose() }}
    >
      <div className="drawer-body col gap-md">
        <div>
          <b>{study.title}</b>
        </div>
        <div className="field">
          <label htmlFor="move-study-parent">{t('projects.studyParent')}</label>
          <select id="move-study-parent" value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">{t('projects.topLevelStudy')}</option>
            {candidates.map(({ study: candidate, depth }) => (
              <option key={candidate.id} value={candidate.id}>{indentedStudyLabel(candidate.title, depth)}</option>
            ))}
          </select>
          <span className="hint">{t('projects.moveStudyHint')}</span>
        </div>
        {error && <div className="form-error" role="alert">{error}</div>}
      </div>
      <div className="drawer-footer">
        <span className="spacer" />
        <button type="button" className="btn" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving || parentId === (study.parentStudyId ?? '')}
          onClick={() => void submit()}
        >
          {saving ? t('common.saving') : t('common.save')}
        </button>
      </div>
    </Drawer>
  )
}
