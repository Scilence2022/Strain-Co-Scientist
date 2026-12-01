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
  const openDesign = useStore(s => s.openDesign)
  const { campaign, designs, results } = snapshot
  const related = useMemo(() => buildEvidenceGraph(campaign.id, designs, results).relatedTo(designId),
    [campaign.id, designs, results, designId])

  return <section className="detail-block">
    <h3>Related designs &amp; evidence ({related.length})</h3>
    {!related.length && <p className="hint">No other design in this project shares a lineage link, source URL or target name.</p>}
    <div className="col gap-sm">
      {related.map(({ design, lineage, sharedSources, matchingNames, results: records }) =>
        <article className="lineage-node" key={design.id}>
          <div className="row wrap gap-sm">
            <button className="btn btn-sm" onClick={() => openDesign(design.id)}>{design.title}</button>
            {lineage.map(label => <span className="badge" key={label}>{label}</span>)}
            {hasConflictingResults(records) && <span className="badge warn">Conflicting results</span>}
          </div>
          {sharedSources.map(c => <p className="hint" key={c.url}>Shared source · <a href={c.url} target="_blank" rel="noreferrer">{c.title || c.url}</a></p>)}
          {matchingNames.length > 0 && <p className="hint">Matching target names (verify identity) · {matchingNames.join(', ')}</p>}
          {records.length ? <details className="advanced">
            <summary>Experimental records for {design.title} ({records.length})</summary>
            <ResultsList results={records} design={design} readOnly />
          </details> : <p className="hint">No experimental records for this design.</p>}
        </article>)}
    </div>
  </section>
}
