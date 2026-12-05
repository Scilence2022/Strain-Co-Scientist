import { resultScopeText } from '../i18n/display'
import { useI18n, type MessageKey, type Translate } from '../i18n'
import { createPortal } from 'react-dom'
import { Fragment, useMemo, useState } from 'react'
import {
  RESULT_OUTCOME_LABELS,
  type CampaignSnapshot,
  type ExperimentalResult,
  type ResultOutcome
} from '@shared/domain'
import {
  ALL_RECORDS,
  controlChange,
  filterNotebook,
  notebookEntries,
  type NotebookEntry,
  type NotebookFilters
} from '@shared/resultNotebook'
import { exportName, resultsCsv } from '@shared/workbench'
import { Drawer } from '../components/Drawer'
import { ExportButton } from '../components/ExportButton'
import { ResultsList } from '../components/Results'
import { Empty, OutcomeBadge } from '../components/ui'

function reading(value: number | undefined, unit?: string): string | undefined {
  return value === undefined ? undefined : `${value}${unit ? ' ' + unit : ''}`
}

function batchName(t: Translate, r: ExperimentalResult): string {
  return r.runLabel || t('notebook.record', { id: r.id })
}

interface ComparisonRow {
  label: MessageKey
  value: (entry: NotebookEntry) => string | undefined
  context?: boolean
}

function comparisonRows(t: Translate, dateTime: (timestamp: number) => string): ComparisonRow[] {
  return [
    { label: 'common.design', value: ({ design, result }) => design?.title ?? result.designId },
    { label: 'scientist.chassis', value: ({ design }) => design?.chassis, context: true },
    { label: 'common.pathway', value: ({ design }) => design?.engineeringScope?.pathway?.title },
    {
      label: 'common.resultScope',
      value: ({ result, design }) => resultScopeText(t, result, design),
      context: true
    },
    { label: 'notebook.testedStrain', value: ({ result }) => result.strainLabel },
    { label: 'notebook.controlStrain', value: ({ result }) => result.controlStrain, context: true },
    { label: 'notebook.assay', value: ({ result }) => result.assay, context: true },
    { label: 'notebook.samplingPoint', value: ({ result }) => result.samplingPoint, context: true },
    { label: 'notebook.conditions', value: ({ result }) => result.conditions, context: true },
    {
      label: 'notebook.phenotype',
      value: ({ result }) => result.metric && t(`metric.${result.metric}`),
      context: true
    },
    { label: 'common.unit', value: ({ result }) => result.unit, context: true },
    { label: 'notebook.measured', value: ({ result }) => reading(result.measuredValue, result.unit) },
    { label: 'notebook.controlValue', value: ({ result }) => reading(result.baselineValue, result.unit) },
    {
      label: 'notebook.changeVsOwnControl',
      value: ({ result }) =>
        controlChange(result.measuredValue, result.baselineValue) ??
        (result.baselineValue === 0 ? t('notebook.undefinedZeroControl') : undefined)
    },
    { label: 'notebook.biologicalReplicates', value: ({ result }) => result.replicates?.toString() },
    { label: 'notebook.conclusion', value: ({ result }) => t(`outcome.${result.outcome}`) },
    { label: 'notebook.observations', value: ({ result }) => result.observations },
    { label: 'planning.evidenceStatus', value: ({ result }) => t(`resultStatus.${result.status}`) },
    { label: 'notebook.reportedBy', value: ({ result }) => result.author },
    { label: 'notebook.recordedAt', value: ({ result }) => dateTime(result.createdAt) },
    { label: 'notebook.recordId', value: ({ result }) => result.id }
  ]
}

function BatchComparison({ entries }: { entries: NotebookEntry[] }): JSX.Element {
  const { t, dateTime } = useI18n()
  return (
    <div className="table-scroll">
      <table className="table notebook-comparison">
        <caption className="hint">{t('notebook.compareEachMeasurementWithItsOwn')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('notebook.recordedField')}</th>
            {entries.map(({ result }) => (
              <th scope="col" key={result.id}>
                {batchName(t, result)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {comparisonRows(t, dateTime).map(({ label, value, context }) => {
            const values = entries.map(value)
            const note =
              context &&
              (values.some((v) => !v?.trim())
                ? t('notebook.missing')
                : values[0]?.trim() !== values[1]?.trim() && t('notebook.different'))
            return (
              <tr key={label} className={note ? 'context-review' : undefined}>
                <th scope="row">
                  {t(label)}
                  {note && <small>{note}</small>}
                </th>
                {values.map((v, i) => (
                  <td key={entries[i].result.id}>{v || t('notebook.notRecorded')}</td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function ResultNotebook({
  snapshot,
  onRecord,
  openDesign,
  onChanged
}: {
  snapshot: CampaignSnapshot
  onRecord: () => void
  openDesign: (id: string) => void
  onChanged: () => void
}): JSX.Element {
  const { t, date } = useI18n()
  const [filters, setFilters] = useState(ALL_RECORDS)
  const [selected, setSelected] = useState<string[]>([])
  const [comparing, setComparing] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const entries = useMemo(
    () => notebookEntries(snapshot),
    [snapshot.results, snapshot.designs, snapshot.campaign]
  )
  const visible = useMemo(() => filterNotebook(entries, filters), [entries, filters])
  const comparison = selected.flatMap((id) => entries.find(({ result }) => result.id === id) ?? [])
  const update = <K extends keyof NotebookFilters>(key: K, value: NotebookFilters[K]): void =>
    setFilters((prev) => ({ ...prev, [key]: value }))

  if (!entries.length)
    return (
      <section className="card">
        <Empty
          title={t('notebook.noExperimentalRecordsYet')}
          hint={t('notebook.quantitativeMeasurementsQualitativeObservationsAndFailed')}
          action={
            <button className="btn" disabled={!snapshot.designs.length} onClick={onRecord}>{t('notebook.recordAResult')}</button>
          }
        />
      </section>
    )

  return (
    <section className="card pad-lg notebook">
      <div className="card-head row wrap">
        <h2 className="card-title">{t('experiments.resultNotebook')}</h2>
        <ExportButton
          csv
          disabled={!visible.length}
          name={exportName(snapshot.campaign, 'results.csv')}
          contents={() =>
            resultsCsv(
              snapshot,
              visible.map(({ result }) => result)
            )
          }
          label={
            visible.length === entries.length
              ? t('notebook.exportAllRecordsCsv')
              : t('notebook.exportMatchingRecords', { count: visible.length })
          }
        />
      </div>
      <div className="notebook-filters">
        <label className="field notebook-search">{t('notebook.searchRecords')}<input
            type="search"
            value={filters.search}
            onChange={(e) => update('search', e.target.value)}
            placeholder={t('notebook.batchStrainDesignAssayOrObservation')}
          />
        </label>
        <label className="field">{t('notebook.engineeringPlan')}<select
            value={filters.plan}
            onChange={(e) => update('plan', e.target.value as NotebookFilters['plan'])}
          >
            <option value="">{t('notebook.allPlans')}</option>
            <option value="current">{t('notebook.currentPlan')}</option>
            <option value="previous">{t('notebook.previousPlans')}</option>
          </select>
        </label>
        <label className="field">{t('common.resultScope')}<select
            value={filters.scope}
            onChange={(e) => update('scope', e.target.value as NotebookFilters['scope'])}
          >
            <option value="">{t('notebook.allScopes')}</option>
            <option value="design">{t('notebook.wholeDesign')}</option>
            <option value="target">{t('notebook.targetSpecific')}</option>
          </select>
        </label>
        <label className="field">{t('planning.evidenceStatus')}<select
            value={filters.evidence}
            onChange={(e) => update('evidence', e.target.value as NotebookFilters['evidence'])}
          >
            <option value="">{t('notebook.allStatuses')}</option>
            <option value="active">{t('notebook.activeEvidence')}</option>
            <option value="excluded">{t('notebook.excludedEvidence')}</option>
          </select>
        </label>
        <label className="field">{t('notebook.conclusion')}<select
            value={filters.outcome}
            onChange={(e) => update('outcome', e.target.value as NotebookFilters['outcome'])}
          >
            <option value="">{t('notebook.allConclusions')}</option>
            {(Object.keys(RESULT_OUTCOME_LABELS) as ResultOutcome[]).map((key) => (
              <option key={key} value={key}>
                {t(`outcome.${key}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">{t('notebook.needsReview')}<select
            value={filters.review}
            onChange={(e) => update('review', e.target.value as NotebookFilters['review'])}
          >
            <option value="">{t('notebook.allRecords')}</option>
            <option value="missing">{t('notebook.missingMeasurementContext')}</option>
            <option value="conflict">{t('notebook.conflictingConclusions')}</option>
          </select>
        </label>
      </div>
      <div className="row wrap notebook-summary">
        <strong role="status">{t('notebook.ofRecords', { visible: visible.length, total: entries.length })}</strong>
        {Object.values(filters).some(Boolean) && (
          <button className="text-button" onClick={() => setFilters(ALL_RECORDS)}>{t('common.clearFilters')}</button>
        )}
        <span className="spacer" />
        <span className="hint">
          {comparison.length
            ? t('notebook.of2Selected', { count: comparison.length })
            : t('notebook.selectTwoRecordsToCompareBatches')}
        </span>
        {!!comparison.length && (
          <button className="btn btn-sm" onClick={() => setSelected([])}>{t('notebook.clearSelection')}</button>
        )}
      </div>
      {!!comparison.length && (
        <div className="notebook-pair row wrap">
          {comparison.map(({ result }) => (
            <span className="badge" key={result.id}>
              {batchName(t, result)}
            </span>
          ))}
          <span className="spacer" />
          <button
            className="btn btn-sm btn-primary"
            disabled={comparison.length !== 2}
            onClick={() => setComparing(true)}
          >{t('notebook.compareBatches')}</button>
        </div>
      )}
      {comparing && comparison.length === 2 && createPortal(
        <Drawer wide title={t('notebook.batchComparison')} onClose={() => setComparing(false)}>
          <div className="drawer-body">
            <BatchComparison entries={comparison} />
          </div>
        </Drawer>, document.body
      )}
      {!visible.length ? (
        <Empty
          title={t('notebook.noMatchingRecords')}
          hint={t('notebook.changeAFilterOrClearThe')}
        />
      ) : (
        <div className="table-scroll">
          <table className="table notebook-ledger" aria-label={t('notebook.experimentalRecordsNewestFirst')}>
            <thead>
              <tr>
                <th>{t('common.compare')}</th>
                <th>{t('notebook.batchDesign')}</th>
                <th>{t('notebook.measuredControl')}</th>
                <th>{t('notebook.conclusion')}</th>
                <th>{t('notebook.recordColumn')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(({ result: r, design, currentPlan, conflicting, missingContext }) => {
                const picked = selected.includes(r.id)
                const name = batchName(t, r)
                return (
                  <Fragment key={r.id}>
                    <tr className={picked ? 'selected' : undefined}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={t('notebook.compareRecordAria', { batch: name, design: r.id })}
                          checked={picked}
                          disabled={!picked && comparison.length === 2}
                          onChange={() =>
                            setSelected((ids) =>
                              picked ? ids.filter((id) => id !== r.id) : [...ids, r.id]
                            )
                          }
                        />
                      </td>
                      <td>
                        <strong>{name}</strong>
                        {design ? (
                          <button
                            className="text-button notebook-design"
                            onClick={() => openDesign(design.id)}
                          >
                            {design.title}
                          </button>
                        ) : (
                          <small>{r.designId}</small>
                        )}
                        <small>
                          {resultScopeText(t, r, design)}
                          {currentPlan === false && t('notebook.previousPlan')}
                        </small>
                      </td>
                      <td>
                        {r.measuredValue === undefined && r.baselineValue === undefined ? (
                          t('notebook.qualitative')
                        ) : (
                          <span className="mono">
                            {r.measuredValue ?? '—'} / {r.baselineValue ?? '—'} {r.unit}
                          </span>
                        )}
                        <small>
                          {[
                            r.metric && t(`metric.${r.metric}`),
                            controlChange(r.measuredValue, r.baselineValue),
                            r.replicates && `n=${r.replicates}`
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                      </td>
                      <td>
                        <OutcomeBadge outcome={r.outcome} />
                        {r.status !== 'recorded' && <small>{t('notebook.excluded', { reason: r.status })}</small>}
                        {conflicting && (
                          <small className="context-note">{t('notebook.conflictingConclusions')}</small>
                        )}
                        {!!missingContext.length && (
                          <small title={missingContext.join(', ')}>{t('notebook.incompleteContext')}</small>
                        )}
                      </td>
                      <td>
                        <button
                          className="btn btn-sm"
                          aria-label={t('notebook.detailsFor', { action: expanded === r.id ? t('providers.hide') : t('notebook.view'), batch: name })}
                          aria-expanded={expanded === r.id}
                          onClick={() => setExpanded(expanded === r.id ? null : r.id)}
                        >
                          {expanded === r.id ? t('notebook.hideDetails') : t('notebook.details')}
                        </button>
                        <small>{date(r.createdAt)}</small>
                      </td>
                    </tr>
                    {expanded === r.id && (
                      <tr>
                        <td colSpan={5}>
                          {!!missingContext.length && (
                            <p className="hint">{t('notebook.missingContextPrefix')}{' '}{missingContext.join(', ')}
                            </p>
                          )}
                          <ResultsList results={[r]} design={design} onChanged={onChanged} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
