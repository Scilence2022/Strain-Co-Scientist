import { useMemo, useState } from 'react'
import { engineeringScope, inEngineeringScope } from '@shared/engineering'
import {
  compareDesigns,
  INTERVENTION_LABELS,
  type CampaignSnapshot,
  type ExperimentalResult,
  type InterventionType,
  type StrainDesign
} from '@shared/domain'
import { currentBatch } from '@shared/resultNotebook'
import { experimentBrief, exportName } from '@shared/workbench'
import { useStore, type ExperimentSection } from '../store/useStore'
import { Empty, EvidenceBadge } from '../components/ui'
import { RecordResultForm } from '../components/Results'
import { ExportButton } from '../components/ExportButton'
import { IconExperiment } from '../components/Icons'
import { CalibrationScatter, BiasTrend } from '../components/Charts'
import { ResultNotebook } from './ResultNotebook'

export function ExperimentsView(): JSX.Element {
  const { snapshot, refreshSnapshot, openDesign, setView, experimentSection, openExperiments } =
    useStore()
  const [recordingId, setRecordingId] = useState('')
  if (!snapshot)
    return (
      <div className="page">
        <Empty icon={<IconExperiment size={36} />} title="No campaign selected" />
      </div>
    )

  const currentDesigns = snapshot.designs.filter((design) =>
    inEngineeringScope(snapshot.campaign, design)
  )
  const queue = currentBatch(snapshot)
  const shortlisted = queue.map((row) => row.design)
  const pendingCount = queue.filter((row) => !row.whole).length
  const active = snapshot.results.filter((result) => result.status === 'recorded')
  const currentIds = new Set(currentDesigns.map((design) => design.id))
  const terminal = ['completed', 'stopped', 'error'].includes(snapshot.campaign.status)
  const pathway = engineeringScope(snapshot.campaign)?.pathway
  const record = (id?: string): void => {
    if (id) setRecordingId(id)
    openExperiments('record')
  }
  const sections: { id: ExperimentSection; label: string; count?: number }[] = [
    { id: 'queue', label: 'Batch queue', count: shortlisted.length },
    { id: 'record', label: 'Record result' },
    { id: 'notebook', label: 'Result notebook', count: snapshot.results.length },
    { id: 'calibration', label: 'Calibration' }
  ]
  return (
    <div className="page col gap-lg">
      <header className="page-heading">
        <div>
          <div className="eyebrow">{snapshot.campaign.title}</div>
          <h1>Experiments &amp; results</h1>
          <p className="muted">{pathway?.title ?? snapshot.campaign.productTarget}</p>
        </div>
        {terminal && active.some((r) => currentIds.has(r.designId)) && (
          <button className="btn" onClick={() => window.api.reopenCampaign(snapshot.campaign.id)}>
            Start a results-informed round
          </button>
        )}
      </header>
      <nav className="tabs experiment-tabs" aria-label="Experiment workspace">
        {sections.map(({ id, label, count }) => (
          <button
            key={id}
            className={`tab ${experimentSection === id ? 'active' : ''}`}
            aria-current={experimentSection === id ? 'page' : undefined}
            onClick={() => openExperiments(id)}
          >
            {label}
            {count !== undefined && <span>{count}</span>}
          </button>
        ))}
      </nav>
      {experimentSection === 'queue' && (
        <section className="card pad-lg">
          <div className="card-head">
            <h2 className="card-title">Current-plan shortlist</h2>
            <span className="badge warn">{pendingCount} awaiting whole-design results</span>
          </div>
          <p className="hint">
            Designs awaiting their first active whole-design result appear first. Target
            observations stay linked to their own hypotheses.
          </p>
          {!!shortlisted.length && (
            <ExportButton
              name={exportName(snapshot.campaign, 'experiment-brief.md')}
              contents={() => experimentBrief(snapshot, shortlisted)}
              label={`Export shortlist brief (${shortlisted.length})`}
            />
          )}
          {!shortlisted.length ? (
            <Empty
              title="No shortlisted designs in the current plan"
              hint="Compare target designs and choose a small, informative set for your lab."
              action={
                <button className="btn" onClick={() => setView('designs')}>
                  Choose candidates →
                </button>
              }
            />
          ) : (
            <div className="col gap-sm">
              {queue.map(({ design: d, whole, targets }) => (
                <div className="experiment-queue-item" key={d.id}>
                  <div>
                    <button className="text-button design-title" onClick={() => openDesign(d.id)}>
                      {d.title}
                    </button>
                    <div className="hint">
                      {d.interventions.length} proposed changes ·{' '}
                      {whole
                        ? `${whole} whole-design record${whole === 1 ? '' : 's'}`
                        : 'Awaiting whole-design result'}
                      {targets > 0 &&
                        ` · ${targets} target-specific record${targets === 1 ? '' : 's'}`}
                    </div>
                  </div>
                  <EvidenceBadge grade={d.evidence} showPredicted />
                  <button className="btn btn-sm btn-primary" onClick={() => record(d.id)}>
                    Record result
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
      {experimentSection === 'record' && (
        <section className="card pad-lg">
          <div className="card-head">
            <h2 className="card-title">Record an experiment</h2>
          </div>
          <p className="hint">
            Record any design, including a failed build or an inconclusive assay. Keep actual batch
            conditions with the data.
          </p>
          <div className="field">
            <label htmlFor="result-design">Design tested</label>
            <select
              id="result-design"
              value={recordingId}
              onChange={(e) => setRecordingId(e.target.value)}
            >
              <option value="">Choose a design…</option>
              {[...snapshot.designs].sort(compareDesigns).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                  {d.engineeringScope?.pathway && ` · ${d.engineeringScope.pathway.title}`}
                  {!inEngineeringScope(snapshot.campaign, d) && ' · previous plan'}
                  {d.status === 'flagged' ? ' · shortlisted' : ''}
                </option>
              ))}
            </select>
          </div>
          {recordingId && (
            <RecordResultForm
              key={recordingId}
              campaignId={snapshot.campaign.id}
              designId={recordingId}
              onDone={refreshSnapshot}
            />
          )}
        </section>
      )}
      {experimentSection === 'notebook' && (
        <ResultNotebook
          snapshot={snapshot}
          onRecord={() => record()}
          openDesign={openDesign}
          onChanged={refreshSnapshot}
        />
      )}
      {experimentSection === 'calibration' && <Calibration snapshot={snapshot} />}
    </div>
  )
}

function signedPredicted(d: StrainDesign): number | undefined {
  const p = d.quantPrediction
  if (!p || typeof p.relativeChange !== 'number') return undefined
  const mag = Math.abs(p.relativeChange)
  return p.direction === 'decrease' ? -mag : mag
}

function signedMeasured(r: ExperimentalResult): number | undefined {
  if (
    typeof r.measuredValue !== 'number' ||
    typeof r.baselineValue !== 'number' ||
    r.baselineValue === 0
  ) {
    return undefined
  }
  return (r.measuredValue - r.baselineValue) / r.baselineValue
}

function Calibration({ snapshot }: { snapshot: CampaignSnapshot }): JSX.Element {
  const points = useMemo(() => {
    const designs = snapshot.designs
    const results = snapshot.results
    const byId = new Map(designs.map((d) => [d.id, d]))

    // Latest recorded, measurable result per design → a calibration scatter point.
    const latest = new Map<string, ExperimentalResult>()
    for (const r of results) {
      if (r.status !== 'recorded' || r.targetId || signedMeasured(r) === undefined) continue
      const prediction = byId.get(r.designId)?.quantPrediction
      if (r.metric && prediction && r.metric !== prediction.metric) continue
      const prev = latest.get(r.designId)
      if (!prev || r.createdAt >= prev.createdAt) latest.set(r.designId, r)
    }
    const points: { predicted: number; measured: number; label: string }[] = []
    for (const [designId, r] of latest) {
      const d = byId.get(designId)
      if (!d) continue
      const predicted = signedPredicted(d)
      const measured = signedMeasured(r)
      if (predicted === undefined || measured === undefined) continue
      points.push({ predicted, measured, label: d.title })
    }

    return points
  }, [snapshot.designs, snapshot.results])
  const calibration = snapshot.calibration ?? []
  const latestCal = calibration[calibration.length - 1]
  const typeBias = latestCal
    ? (Object.entries(latestCal.biasByInterventionType) as [InterventionType, number][])
        .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
        .slice(0, 6)
    : []
  const maxBias = Math.max(0.01, ...typeBias.map(([, v]) => Math.abs(v)))

  return (
    <section className="card pad-lg">
      <h2 className="card-title">Project prediction accuracy</h2>
      <p className="hint">
        Compares latest active measurements with quantified predictions of the same phenotype.
        Relative changes are comparable only when baseline and culture context are appropriate;
        review the underlying batches.
      </p>
      <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="card">
          <div className="card-head">
            <div className="card-title">Predicted vs measured</div>
            {latestCal && latestCal.nPairs > 1 && (
              <span className="badge">Spearman {latestCal.spearman.toFixed(2)}</span>
            )}
          </div>
          <CalibrationScatter points={points} />
        </div>
        <div className="card">
          <div className="card-head">
            <div className="card-title">Calibration over cycles</div>
            {latestCal && (
              <span className="badge">
                {latestCal.nPairs} pair{latestCal.nPairs === 1 ? '' : 's'}
              </span>
            )}
          </div>
          <BiasTrend profiles={calibration} />
          {typeBias.length > 0 && (
            <div className="col gap-sm" style={{ marginTop: 12 }}>
              <div className="section-title">Bias by intervention type</div>
              {typeBias.map(([t, v]) => (
                <div key={t} className="row gap-md">
                  <span className="muted" style={{ width: 120, fontSize: 'var(--fs-sm)' }}>
                    {INTERVENTION_LABELS[t]}
                  </span>
                  <div className="bar-mini" style={{ flex: 1 }}>
                    <span
                      style={{
                        width: `${(Math.abs(v) / maxBias) * 100}%`,
                        background: v >= 0 ? 'var(--amber)' : 'var(--blue)'
                      }}
                    />
                  </div>
                  <span className="mono" style={{ width: 48, textAlign: 'right' }}>
                    {v >= 0 ? '+' : ''}
                    {Math.round(v * 100)}
                  </span>
                </div>
              ))}
              <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
                Points = signed prediction error (predicted − measured). Positive = over-predicted.
              </span>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
