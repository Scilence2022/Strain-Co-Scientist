import { predictionText, resultScopeText } from '../i18n/display'
import { useI18n } from '../i18n'
import { useId, useState } from 'react'
import { clearResultDraft, useResultDrafts, type ResultDraft } from '../store/resultDrafts'
import { controlChange } from '@shared/resultNotebook'
import { useStore } from '../store/useStore'
import { METRIC_UNITS } from '@shared/workbench'
import { objectiveMetric } from '@shared/studyResearch'
import type { ExperimentalResult, QuantPrediction, ResultOutcome } from '@shared/domain'
import { QUANT_METRICS, RESULT_OUTCOME_LABELS, type StrainDesign } from '@shared/domain'
import { OutcomeBadge } from './ui'

const OUTCOMES = Object.keys(RESULT_OUTCOME_LABELS) as ResultOutcome[]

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
  const { t, locale, number } = useI18n()
  const { snapshot } = useStore()
  const design = snapshot?.designs.find((d) => d.id === designId)
  const lab = design?.engineeringScope
    ? design.engineeringScope.labContext
    : snapshot?.campaign.labContext
  const initialMetric = design?.quantPrediction?.metric ?? lab?.metric ?? objectiveMetric(snapshot?.campaign.objective ?? 'increase-titer')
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
          <label htmlFor={`${prefix}-target`}>{t('common.resultScope')}</label>
          <select
            id={`${prefix}-target`}
            value={targetId}
            onChange={(e) => {
              updateDraft({ targetId: e.target.value, outcome: '' })
            }}
          >
            <option value="">{t('notebook.wholeDesign')}</option>
            {design?.metabolicTargets?.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name} · {t(`target.${entry.category}`)}
              </option>
            ))}
          </select>
        </div>
      )}
      {targetId && !target && (
        <p className="form-error">{t('results.theSelectedTargetIsUnavailableChoose')}</p>
      )}
      {target && (
        <div className="brief-summary">
          <b>{target.name}</b>
          <div className="hint">{target.hypothesis}</div>
          <div className="hint">{t('designs.readout', { readout: target.readout })}</div>
        </div>
      )}
      {design && !target && (
        <div className="brief-summary">
          <b>{predictionText(t, locale, number, design)}</b>
          <div className="hint">{t('results.predictionReferenceChooseTheConclusionFrom', { reference: design.quantPrediction?.baselineNote || t('common.notSpecified') })}</div>
          <div className="hint">{t('results.calibrationRecordHint')}</div>
        </div>
      )}
      <h4 className="entry-section">{t('results.batchAndControl')}</h4>
      <div className="grid grid-2">
        <div className="field">
          <label htmlFor={`${prefix}-run`}>{t('results.experimentBatchId')}</label>
          <input
            id={`${prefix}-run`}
            value={runLabel}
            onChange={(e) => updateDraft({ runLabel: e.target.value })}
            placeholder={t('results.labNotebookReference')}
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-strain`}>{t('results.testedStrainId')}</label>
          <input
            id={`${prefix}-strain`}
            value={strainLabel}
            onChange={(e) => updateDraft({ strainLabel: e.target.value })}
            placeholder={t('results.yourStrainCollectionIdentifier')}
          />
        </div>
      </div>
      <div className="grid grid-2">
        <div className="field">
          <label htmlFor={`${prefix}-control`}>{t('results.actualControlStrainId')}</label>
          <input
            id={`${prefix}-control`}
            value={controlStrain}
            onChange={(e) => updateDraft({ controlStrain: e.target.value })}
            placeholder={t('results.referenceUsedInThisBatch')}
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-sample`}>{t('notebook.samplingPoint')}</label>
          <input
            id={`${prefix}-sample`}
            value={samplingPoint}
            onChange={(e) => updateDraft({ samplingPoint: e.target.value })}
            placeholder={t('results.timeWithUnitOrSampleStage')}
          />
        </div>
      </div>
      <h4 className="entry-section">{t('results.measurements')}</h4>
      <div className="grid grid-2">
        <div className="field">
          <label htmlFor={`${prefix}-assay`}>{t('results.assayOrMethodId')}</label>
          <input
            id={`${prefix}-assay`}
            value={assay}
            onChange={(e) => updateDraft({ assay: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-metric`}>{t('results.measuredPhenotype')}</label>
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
            {QUANT_METRICS.map((m) => (
              <option key={m} value={m}>
                {t(`metric.${m}`)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="grid grid-2">
        <div className="field">
          <label htmlFor={`${prefix}-measured`}>{t('results.engineeredStrainValue')}</label>
          <input
            id={`${prefix}-measured`}
            type="number"
            step="any"
            value={measuredValue}
            onChange={(e) => updateDraft({ measuredValue: e.target.value })}
            placeholder={t('results.measuredValue')}
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-baseline`}>{t('results.referenceStrainValueSameConditions')}</label>
          <input
            id={`${prefix}-baseline`}
            type="number"
            step="any"
            value={baselineValue}
            onChange={(e) => updateDraft({ baselineValue: e.target.value })}
            placeholder={
              lab?.metric === metric && lab.baselineValue !== undefined
                ? t('results.planningReferenceEnterActualControl', { baseline: lab.baselineValue })
                : t('results.measuredControlParentalStrain')
            }
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-unit`}>{t('results.sharedUnit')}</label>
          <input
            id={`${prefix}-unit`}
            value={unit}
            onChange={(e) => updateDraft({ unit: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-replicates`}>{t('results.biologicalReplicatesN')}</label>
          <input
            id={`${prefix}-replicates`}
            type="number"
            min={1}
            step={1}
            value={replicates}
            onChange={(e) => updateDraft({ replicates: e.target.value })}
            placeholder={t('results.leaveBlankIfUnknown')}
          />
        </div>
      </div>
      {hasValues && !validValues && (
        <p className="form-error">{t('results.enterBothMeasuredValuesAndA')}</p>
      )}
      {!validReplicates && (
        <p className="form-error">{t('results.replicatesMustBeAPositiveWhole')}</p>
      )}
      {baseline === 0 && (
        <p className="hint">{t('results.aZeroReferenceIsRetainedA')}</p>
      )}
      {delta !== undefined && (
        <div className="measurement-preview">{t('results.observedChange')}{' '}<b>{delta}</b>{' '}{t('results.vsThisControlInterpretDirectionAgainst')}</div>
      )}
      <div className="field">
        <label htmlFor={`${prefix}-conditions`}>{t('results.actualConditionsDifferencesFromTheProject')}</label>
        <textarea
          id={`${prefix}-conditions`}
          rows={2}
          value={conditions}
          onChange={(e) => updateDraft({ conditions: e.target.value })}
          placeholder={t('results.mediumSubstrateScaleTimePointAeration')}
        />
      </div>
      <h4 className="entry-section">{t('results.interpretation')}</h4>
      <div className="field">
        <label htmlFor={`${prefix}-outcome`}>{t('results.experimentalConclusion')}</label>
        <select
          id={`${prefix}-outcome`}
          value={outcome}
          onChange={(e) => updateDraft({ outcome: e.target.value as ResultOutcome })}
        >
          <option value="">{t('results.selectAfterReviewingTheData')}</option>
          {OUTCOMES.map((o) => (
            <option key={o} value={o}>
              {t(`outcome.${o}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="hint">
        {target
          ? t('results.chooseTheConclusionForThisTarget')
          : t('results.chooseTheConclusionForTheCombined')}{' '}{t('results.useInconclusiveForUncertainAssaysAnd')}</div>
      <div className="field">
        <label htmlFor={`${prefix}-observations`}>{t('results.observationsInterpretation')}</label>
        <textarea
          id={`${prefix}-observations`}
          rows={3}
          value={observations}
          onChange={(e) => updateDraft({ observations: e.target.value })}
          placeholder={t('results.productGrowthSubstrateUptakeByproductsVariability')}
        />
      </div>
      <div className="field">
        <label htmlFor={`${prefix}-author`}>{t('notebook.reportedBy')}</label>
        <input
          id={`${prefix}-author`}
          value={author}
          onChange={(e) => updateDraft({ author: e.target.value })}
          placeholder={t('results.nameLabOptional')}
        />
      </div>
      {error && (
        <div className="form-error" role="alert">{t('results.yourEntriesArePreservedRetryWhen', { error })}</div>
      )}
      {saved && !draft && (
        <div className="measurement-preview" role="status">
          {target ? t('results.targetFeedbackSaved') : t('results.wholeDesignResultSaved')}
        </div>
      )}
      <div className="row">
        <span className="hint">{draft && t('results.draftKeptInThisWindowUntil')}</span>
        <span className="spacer" />
        <button className="btn btn-primary" disabled={!valid || busy} onClick={() => void submit()}>
          {busy ? t('results.savingResult') : t('results.saveExperimentalResult')}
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
  const { t, timeAgo } = useI18n()
  if (results.length === 0) return <span className="faint">{t('results.noResultsRecordedYet')}</span>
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
                <span className="badge">{resultScopeText(t, r, design)}</span>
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
                  <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>{t('results.replicateCount', { count: r.replicates })}</span>
                ) : null}
                {disputed && (
                  <span className="badge warn">
                    {r.status === 'superseded' ? t('results.superseded') : t('results.disputed')}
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
                  {disputed ? t('results.restoreToEvidence') : t('results.excludeFromEvidence')}
                </button>}
              </div>
              <div className="muted prose">{r.observations}</div>
              {(r.runLabel || r.strainLabel) && (
                <div className="hint">{t('results.batchStrain', { batch: r.runLabel || t('common.unspecified'), strain: r.strainLabel || t('common.unspecified') })}</div>
              )}
              {(r.measuredValue !== undefined || r.baselineValue !== undefined) && (
                <div className="hint">{t('results.measuredVsReference', { measured: r.measuredValue ?? '—', baseline: r.baselineValue ?? '—', unit: r.unit })}</div>
              )}
              {(r.controlStrain || r.assay || r.samplingPoint) && (
                <div className="hint">{t('results.controlStrainAssay', { strain: r.controlStrain || t('common.unspecified') })}{' '}{t('results.samplingPoint', { assay: r.assay || t('common.unspecified'), samplingPoint: r.samplingPoint || t('common.unspecified') })}</div>
              )}
              <div className="hint">{t('results.conditions', { conditions: r.conditions || t('notebook.notRecorded') })}</div>
            </div>
          )
        })}
    </div>
  )
}
