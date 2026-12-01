import { useId, useState } from 'react'
import { clearResultDraft, useResultDrafts, type ResultDraft } from '../store/resultDrafts'
import { controlChange } from '@shared/resultNotebook'
import { useStore } from '../store/useStore'
import { METRIC_LABELS, METRIC_UNITS, predictionLabel } from '@shared/workbench'
import type { ExperimentalResult, QuantPrediction, ResultOutcome } from '@shared/domain'
import { RESULT_OUTCOME_LABELS, type StrainDesign } from '@shared/domain'
import { METABOLIC_TARGET_LABELS, resultScopeLabel } from '@shared/engineering'
import { OutcomeBadge, timeAgo } from './ui'

const OUTCOMES = Object.keys(RESULT_OUTCOME_LABELS) as ResultOutcome[]
const METRICS: QuantPrediction['metric'][] = ['titer', 'rate', 'yield', 'tolerance', 'other']

/**
 * Record a wet-lab result against one design. This is the ingestion point that
 * closes the DBTL loop — on submit the engine re-derives the design's evidence
 * grade and the campaign's calibration.
 */
export function RecordResultForm({
  campaignId,
  designId,
  initialTargetId,
  onDone
}: {
  campaignId: string
  designId: string
  initialTargetId?: string
  onDone?: () => void
}): JSX.Element {
  const { snapshot } = useStore()
  const design = snapshot?.designs.find((d) => d.id === designId)
  const lab = design?.engineeringScope
    ? design.engineeringScope.labContext
    : snapshot?.campaign.labContext
  const initialMetric = design?.quantPrediction?.metric ?? lab?.metric ?? 'titer'
  const prefix = useId()
  const draftKey = JSON.stringify([campaignId, designId, initialTargetId ?? ''])
  const draft = useResultDrafts((state) => state.drafts[draftKey])
  const busy = useResultDrafts((state) => state.saving[draftKey])
  const [lastEntry, setLastEntry] =
    useState<Pick<ResultDraft, 'targetId' | 'metric' | 'unit' | 'author'>>()
  const defaults: ResultDraft = {
    targetId: initialTargetId ?? '',
    outcome: '',
    metric: initialMetric,
    unit: lab?.metric === initialMetric ? (lab.unit ?? '') : METRIC_UNITS[initialMetric],
    measuredValue: '',
    baselineValue: '',
    replicates: '',
    observations: '',
    author: '',
    runLabel: '',
    strainLabel: '',
    controlStrain: '',
    assay: '',
    samplingPoint: '',
    conditions: '',
    ...lastEntry
  }
  const {
    targetId,
    outcome,
    metric,
    measuredValue,
    baselineValue,
    unit,
    replicates,
    observations,
    author,
    runLabel,
    strainLabel,
    controlStrain,
    assay,
    samplingPoint,
    conditions
  } = draft ?? defaults
  const target = design?.metabolicTargets?.find((entry) => entry.id === targetId)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const updateDraft = (change: Partial<ResultDraft>): void => {
    setSaved(false)
    setError('')
    useResultDrafts.setState(({ drafts }) => ({
      drafts: { ...drafts, [draftKey]: { ...(drafts[draftKey] ?? defaults), ...change } }
    }))
  }
  const num = (s: string): number | undefined =>
    s.trim() && Number.isFinite(Number(s)) ? Number(s) : undefined
  const hasValues = measuredValue.trim() !== '' || baselineValue.trim() !== ''
  const validValues =
    !hasValues ||
    (num(measuredValue) !== undefined && num(baselineValue) !== undefined && !!unit.trim())
  const validReplicates =
    !replicates.trim() ||
    (Number.isInteger(Number(replicates)) &&
      Number(replicates) >= 1 &&
      Number(replicates) <= 1000000)
  const valid =
    (!targetId || !!target) && !!outcome && !!observations.trim() && validValues && validReplicates
  const measured = num(measuredValue),
    baseline = num(baselineValue)
  const delta = controlChange(measured, baseline)

  const submit = async (): Promise<void> => {
    if (!valid || !outcome || useResultDrafts.getState().saving[draftKey]) return
    useResultDrafts.setState(({ saving }) => ({ saving: { ...saving, [draftKey]: true } }))
    setError('')
    setSaved(false)
    try {
      await window.api.recordExperimentalResult({
        campaignId,
        designId,
        targetId: target?.id,
        outcome,
        metric,
        measuredValue: num(measuredValue),
        baselineValue: num(baselineValue),
        unit: unit.trim() || undefined,
        replicates: num(replicates),
        observations: observations.trim(),
        author: author.trim() || undefined,
        runLabel: runLabel.trim() || undefined,
        strainLabel: strainLabel.trim() || undefined,
        controlStrain: controlStrain.trim() || undefined,
        assay: assay.trim() || undefined,
        samplingPoint: samplingPoint.trim() || undefined,
        conditions: conditions.trim() || undefined
      })
      setLastEntry({ targetId, metric, unit, author })
      clearResultDraft(draftKey)
      setSaved(true)
      onDone?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      useResultDrafts.setState(({ saving }) => {
        const next = { ...saving }
        delete next[draftKey]
        return { saving: next }
      })
    }
  }
  return (
    <fieldset className="result-entry col gap-md" disabled={busy}>
      {(!!design?.metabolicTargets?.length || !!targetId) && (
        <div className="field">
          <label htmlFor={`${prefix}-target`}>Result scope</label>
          <select
            id={`${prefix}-target`}
            value={targetId}
            onChange={(e) => {
              updateDraft({ targetId: e.target.value, outcome: '' })
            }}
          >
            <option value="">Whole design</option>
            {design?.metabolicTargets?.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name} · {METABOLIC_TARGET_LABELS[entry.category]}
              </option>
            ))}
          </select>
        </div>
      )}
      {targetId && !target && (
        <p className="form-error">
          The selected target is unavailable. Choose the scope for this observation.
        </p>
      )}
      {target && (
        <div className="brief-summary">
          <b>{target.name}</b>
          <div className="hint">{target.hypothesis}</div>
          <div className="hint">Readout: {target.readout}</div>
        </div>
      )}
      {design && !target && (
        <div className="brief-summary">
          <b>{predictionLabel(design)}</b>
          <div className="hint">
            Prediction reference: {design.quantPrediction?.baselineNote || 'Not specified'}. Choose
            the conclusion from your experiment; the model does not assign it for you.
          </div>
        </div>
      )}
      <h4 className="entry-section">Batch and control</h4>
      <div className="grid grid-2">
        <div className="field">
          <label htmlFor={`${prefix}-run`}>Experiment / batch ID</label>
          <input
            id={`${prefix}-run`}
            value={runLabel}
            onChange={(e) => updateDraft({ runLabel: e.target.value })}
            placeholder="Lab notebook reference"
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-strain`}>Tested strain ID</label>
          <input
            id={`${prefix}-strain`}
            value={strainLabel}
            onChange={(e) => updateDraft({ strainLabel: e.target.value })}
            placeholder="Your strain collection identifier"
          />
        </div>
      </div>
      <div className="grid grid-2">
        <div className="field">
          <label htmlFor={`${prefix}-control`}>Actual control strain ID</label>
          <input
            id={`${prefix}-control`}
            value={controlStrain}
            onChange={(e) => updateDraft({ controlStrain: e.target.value })}
            placeholder="Reference used in this batch"
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-sample`}>Sampling point</label>
          <input
            id={`${prefix}-sample`}
            value={samplingPoint}
            onChange={(e) => updateDraft({ samplingPoint: e.target.value })}
            placeholder="Time with unit, or sample stage"
          />
        </div>
      </div>
      <h4 className="entry-section">Measurements</h4>
      <div className="grid grid-2">
        <div className="field">
          <label htmlFor={`${prefix}-assay`}>Assay or method ID</label>
          <input
            id={`${prefix}-assay`}
            value={assay}
            onChange={(e) => updateDraft({ assay: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-metric`}>Measured phenotype</label>
          <select
            id={`${prefix}-metric`}
            value={metric}
            onChange={(e) => {
              const next = e.target.value as QuantPrediction['metric']
              updateDraft({
                metric: next,
                unit: lab?.metric === next ? (lab.unit ?? '') : METRIC_UNITS[next],
                measuredValue: '',
                baselineValue: ''
              })
            }}
          >
            {METRICS.map((m) => (
              <option key={m} value={m}>
                {METRIC_LABELS[m]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="grid grid-2">
        <div className="field">
          <label htmlFor={`${prefix}-measured`}>Engineered strain value</label>
          <input
            id={`${prefix}-measured`}
            type="number"
            step="any"
            value={measuredValue}
            onChange={(e) => updateDraft({ measuredValue: e.target.value })}
            placeholder="Measured value"
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-baseline`}>Reference strain value (same conditions)</label>
          <input
            id={`${prefix}-baseline`}
            type="number"
            step="any"
            value={baselineValue}
            onChange={(e) => updateDraft({ baselineValue: e.target.value })}
            placeholder={
              lab?.metric === metric && lab.baselineValue !== undefined
                ? `Planning reference: ${lab.baselineValue}; enter actual control`
                : 'Measured control / parental strain'
            }
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-unit`}>Shared unit</label>
          <input
            id={`${prefix}-unit`}
            value={unit}
            onChange={(e) => updateDraft({ unit: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-replicates`}>Biological replicates (n)</label>
          <input
            id={`${prefix}-replicates`}
            type="number"
            min={1}
            step={1}
            value={replicates}
            onChange={(e) => updateDraft({ replicates: e.target.value })}
            placeholder="Leave blank if unknown"
          />
        </div>
      </div>
      {hasValues && !validValues && (
        <p className="form-error">
          Enter both measured values and a shared unit, or leave both values blank for a qualitative
          observation.
        </p>
      )}
      {!validReplicates && (
        <p className="form-error">Replicates must be a positive whole number.</p>
      )}
      {baseline === 0 && (
        <p className="hint">
          A zero reference is retained; a relative percentage cannot be calculated.
        </p>
      )}
      {delta !== undefined && (
        <div className="measurement-preview">
          Observed change: <b>{delta}</b> vs this control. Interpret direction against your
          objective.
        </div>
      )}
      <div className="field">
        <label htmlFor={`${prefix}-conditions`}>
          Actual conditions & differences from the project reference
        </label>
        <textarea
          id={`${prefix}-conditions`}
          rows={2}
          value={conditions}
          onChange={(e) => updateDraft({ conditions: e.target.value })}
          placeholder="Medium, substrate, scale, time point, aeration; state if conditions match the project reference."
        />
      </div>
      <h4 className="entry-section">Interpretation</h4>
      <div className="field">
        <label htmlFor={`${prefix}-outcome`}>Experimental conclusion *</label>
        <select
          id={`${prefix}-outcome`}
          value={outcome}
          onChange={(e) => updateDraft({ outcome: e.target.value as ResultOutcome })}
        >
          <option value="">Select after reviewing the data…</option>
          {OUTCOMES.map((o) => (
            <option key={o} value={o}>
              {RESULT_OUTCOME_LABELS[o]}
            </option>
          ))}
        </select>
      </div>
      <div className="hint">
        {target
          ? 'Choose the conclusion for this target hypothesis and describe the controls that isolate its effect.'
          : 'Choose the conclusion for the combined design. Confirmed means the measured effect meets the prediction.'}{' '}
        Use Inconclusive for uncertain assays and Build failed for construction failures.
      </div>
      <div className="field">
        <label htmlFor={`${prefix}-observations`}>Observations & interpretation *</label>
        <textarea
          id={`${prefix}-observations`}
          rows={3}
          value={observations}
          onChange={(e) => updateDraft({ observations: e.target.value })}
          placeholder="Product, growth, substrate uptake, byproducts, variability and failure modes. What should the next design preserve or change?"
        />
      </div>
      <div className="field">
        <label htmlFor={`${prefix}-author`}>Reported by</label>
        <input
          id={`${prefix}-author`}
          value={author}
          onChange={(e) => updateDraft({ author: e.target.value })}
          placeholder="Name / lab (optional)"
        />
      </div>
      {error && (
        <div className="form-error" role="alert">
          {error} Your entries are preserved. Retry when ready.
        </div>
      )}
      {saved && !draft && (
        <div className="measurement-preview" role="status">
          {target ? 'Target feedback saved.' : 'Whole-design result saved.'}
        </div>
      )}
      <div className="row">
        <span className="hint">{draft && 'Draft kept in this window until saved.'}</span>
        <span className="spacer" />
        <button className="btn btn-primary" disabled={!valid || busy} onClick={() => void submit()}>
          {busy ? 'Saving result…' : 'Save experimental result'}
        </button>
      </div>
    </fieldset>
  )
}

/** Render a design's recorded results, with an optional dispute/restore control. */
export function ResultsList({
  results,
  design,
  onChanged,
  readOnly = false
}: {
  results: ExperimentalResult[]
  design?: StrainDesign
  onChanged?: () => void
  readOnly?: boolean
}): JSX.Element {
  if (results.length === 0) return <span className="faint">No results recorded yet.</span>
  return (
    <div className="col gap-sm">
      {[...results]
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((r) => {
          const delta = controlChange(r.measuredValue, r.baselineValue)
          const disputed = r.status !== 'recorded'
          return (
            <div key={r.id} className="lineage-node" style={{ opacity: disputed ? 0.55 : 1 }}>
              <div className="row wrap gap-sm" style={{ marginBottom: 4 }}>
                <OutcomeBadge outcome={r.outcome} />
                <span className="badge">{resultScopeLabel(r, design)}</span>
                {r.metric && <span className="badge">{r.metric}</span>}
                {delta && (
                  <span className="mono" style={{ color: 'var(--text)' }}>
                    {delta}
                    {typeof r.measuredValue === 'number' && r.unit
                      ? ` (${r.measuredValue} ${r.unit})`
                      : ''}
                  </span>
                )}
                {r.replicates ? (
                  <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
                    n={r.replicates}
                  </span>
                ) : null}
                {disputed && (
                  <span className="badge warn">
                    {r.status === 'superseded' ? 'Superseded' : 'Disputed'}
                  </span>
                )}
                <span className="spacer" />
                <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
                  {r.author} · {timeAgo(r.createdAt)}
                </span>
                {!readOnly && <button
                  className="btn btn-sm btn-ghost"
                  onClick={async () => {
                    await window.api.disputeResult(r.campaignId, r.id, !disputed)
                    onChanged?.()
                  }}
                >
                  {disputed ? 'Restore to evidence' : 'Exclude from evidence'}
                </button>}
              </div>
              <div className="muted prose">{r.observations}</div>
              {(r.runLabel || r.strainLabel) && (
                <div className="hint">
                  Batch: {r.runLabel || 'unspecified'} · Strain: {r.strainLabel || 'unspecified'}
                </div>
              )}
              {(r.measuredValue !== undefined || r.baselineValue !== undefined) && (
                <div className="hint">
                  Measured: {r.measuredValue ?? '—'} vs reference {r.baselineValue ?? '—'} {r.unit}
                </div>
              )}
              {(r.controlStrain || r.assay || r.samplingPoint) && (
                <div className="hint">
                  Control strain: {r.controlStrain || 'Unspecified'} · Assay:{' '}
                  {r.assay || 'Unspecified'} · Sampling point: {r.samplingPoint || 'Unspecified'}
                </div>
              )}
              <div className="hint">Conditions: {r.conditions || 'Not recorded'}</div>
            </div>
          )
        })}
    </div>
  )
}
