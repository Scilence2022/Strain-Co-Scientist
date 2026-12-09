import { useId, useState } from 'react'
import type { Campaign } from '@shared/domain'
import { useI18n } from '../i18n'
import { labelsDiffer, savedStudyLabels } from '../studyComparison'

export function StudyConfigurationComparison({
  campaigns, projectId
}: {
  campaigns: readonly Campaign[]
  projectId: string
}): JSX.Element | null {
  const { t } = useI18n()
  const referenceInputId = useId()
  const [referenceId, setReferenceId] = useState<string | null>(null)
  const rows = savedStudyLabels(campaigns, projectId, t)
  const reference = rows.find(({ id }) => id === referenceId) ?? rows[0]
  if (!reference) return null

  const renderLabel = (label: string | null, referenceLabel: string | null) => {
    if (label === null) return <span className="muted">{t('common.notSpecified')}</span>
    return (
      <>
        {label}
        {labelsDiffer(label, referenceLabel) && (
          <span className="study-comparison-difference">{t('projects.comparisonDifferent')}</span>
        )}
      </>
    )
  }

  return (
    <details className="card study-comparison">
      <summary>{t('projects.compareConfigurations')}</summary>
      <div className="col gap-sm study-comparison-content">
        <p className="muted">{t('projects.comparisonHint')}</p>
        {rows.length > 1 ? (
          <div className="row gap-sm wrap study-comparison-reference">
            <label htmlFor={referenceInputId}>{t('projects.comparisonReference')}</label>
            <select id={referenceInputId} value={reference.id} onChange={(event) => setReferenceId(event.currentTarget.value)}>
              {rows.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
            </select>
          </div>
        ) : (
          <p className="muted">{t('projects.comparisonSingleStudy')}</p>
        )}
        <div className="study-table-wrap">
          <table className="table study-comparison-table">
            <caption className="visually-hidden">{t('projects.compareConfigurations')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('projects.studyColumn')}</th>
                <th scope="col">{t('common.host')}</th>
                <th scope="col">{t('common.synthesisPathways')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row">
                    <span className="study-comparison-title" style={{ paddingInlineStart: Math.min(row.depth, 5) * 12 }}>
                      {row.title}
                    </span>
                  </th>
                  <td>{renderLabel(row.host, reference.host)}</td>
                  <td>{renderLabel(row.pathway, reference.pathway)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  )
}
