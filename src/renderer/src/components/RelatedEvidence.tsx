import { useI18n } from '../i18n'
import { useMemo } from 'react'
import { buildEvidenceGraph } from '@shared/evidenceGraph'
import type { CampaignSnapshot } from '@shared/domain'
import { hasConflictingResults } from '@shared/workbench'
import { ResultsList } from './Results'
import { useStore } from '../store/useStore'

export default function RelatedEvidence({ snapshot, designId }: {
  snapshot: CampaignSnapshot
  designId: string
}): JSX.Element {
  const { t } = useI18n()
  const openDesign = useStore(s => s.openDesign)
  const { campaign, designs, results } = snapshot
  const related = useMemo(() => buildEvidenceGraph(campaign.id, designs, results).relatedTo(designId),
    [campaign.id, designs, results, designId])

  return <section className="detail-block">
    <h3>{t('evidence.relatedDesignsEvidence', { count: related.length })}</h3>
    {!related.length && <p className="hint">{t('evidence.noOtherDesignInThisProject')}</p>}
    <div className="col gap-sm">
      {related.map(({ design, lineage, sharedSources, matchingNames, results: records }) =>
        <article className="lineage-node" key={design.id}>
          <div className="row wrap gap-sm">
            <button className="btn btn-sm" onClick={() => openDesign(design.id)}>{design.title}</button>
            {lineage.map(label => <span className="badge" key={label}>{t(label === 'Parent design' ? 'evidence.lineage.parent' : 'evidence.lineage.derived')}</span>)}
            {hasConflictingResults(records) && <span className="badge warn">{t('common.conflictingResults')}</span>}
          </div>
          {sharedSources.map(c => <p className="hint" key={c.url}>{t('evidence.sharedSource')}{' '}<a href={c.url} target="_blank" rel="noreferrer">{c.title || c.url}</a></p>)}
          {matchingNames.length > 0 && <p className="hint">{t('evidence.matchingTargetNamesVerifyIdentity')}{' '}{matchingNames.join(', ')}</p>}
          {records.length ? <details className="advanced">
            <summary>{t('evidence.experimentalRecordsFor', { design: design.title, count: records.length })}</summary>
            <ResultsList results={records} design={design} readOnly />
          </details> : <p className="hint">{t('evidence.noExperimentalRecordsForThisDesign')}</p>}
        </article>)}
    </div>
  </section>
}
