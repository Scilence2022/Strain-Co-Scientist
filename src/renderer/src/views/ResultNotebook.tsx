import { createPortal } from 'react-dom'
import { Fragment, useMemo, useState } from 'react'
import {
  RESULT_OUTCOME_LABELS,
  type CampaignSnapshot,
  type ExperimentalResult
} from '@shared/domain'
import { resultScopeLabel } from '@shared/engineering'
import {
  ALL_RECORDS,
  controlChange,
  filterNotebook,
  notebookEntries,
  type NotebookEntry,
  type NotebookFilters
} from '@shared/resultNotebook'
import { exportName, METRIC_LABELS, resultsCsv } from '@shared/workbench'
import { Drawer } from '../components/Drawer'
import { ExportButton } from '../components/ExportButton'
import { ResultsList } from '../components/Results'
import { Empty, OutcomeBadge } from '../components/ui'

function reading(value: number | undefined, unit?: string): string | undefined {
  return value === undefined ? undefined : `${value}${unit ? ' ' + unit : ''}`
}

function batchName(r: ExperimentalResult): string {
  return r.runLabel || `Record ${r.id}`
}

interface ComparisonRow {
  label: string
  value: (entry: NotebookEntry) => string | undefined
  context?: boolean
}

const comparisonRows: ComparisonRow[] = [
  { label: 'Design', value: ({ design, result }) => design?.title ?? result.designId },
  { label: 'Chassis', value: ({ design }) => design?.chassis, context: true },
  { label: 'Pathway', value: ({ design }) => design?.engineeringScope?.pathway?.title },
  {
    label: 'Result scope',
    value: ({ result, design }) => resultScopeLabel(result, design),
    context: true
  },
  { label: 'Tested strain', value: ({ result }) => result.strainLabel },
  { label: 'Control strain', value: ({ result }) => result.controlStrain, context: true },
  { label: 'Assay', value: ({ result }) => result.assay, context: true },
  { label: 'Sampling point', value: ({ result }) => result.samplingPoint, context: true },
  { label: 'Conditions', value: ({ result }) => result.conditions, context: true },
  {
    label: 'Phenotype',
    value: ({ result }) => result.metric && METRIC_LABELS[result.metric],
    context: true
  },
  { label: 'Unit', value: ({ result }) => result.unit, context: true },
  { label: 'Measured', value: ({ result }) => reading(result.measuredValue, result.unit) },
  { label: 'Control value', value: ({ result }) => reading(result.baselineValue, result.unit) },
  {
    label: 'Change vs own control',
    value: ({ result }) =>
      controlChange(result.measuredValue, result.baselineValue) ??
      (result.baselineValue === 0 ? 'Undefined (zero control)' : undefined)
  },
  { label: 'Biological replicates', value: ({ result }) => result.replicates?.toString() },
  { label: 'Conclusion', value: ({ result }) => RESULT_OUTCOME_LABELS[result.outcome] },
  { label: 'Observations', value: ({ result }) => result.observations },
  { label: 'Evidence status', value: ({ result }) => result.status },
  { label: 'Reported by', value: ({ result }) => result.author },
  { label: 'Recorded at', value: ({ result }) => new Date(result.createdAt).toLocaleString() },
  { label: 'Record ID', value: ({ result }) => result.id }
]

function BatchComparison({ entries }: { entries: NotebookEntry[] }): JSX.Element {
  return (
    <div className="table-scroll">
      <table className="table notebook-comparison">
        <caption className="hint">
          Compare each measurement with its own control. Highlighted rows identify missing or
          differing context.
        </caption>
        <thead>
          <tr>
            <th scope="col">Recorded field</th>
            {entries.map(({ result }) => (
              <th scope="col" key={result.id}>
                {batchName(result)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {comparisonRows.map(({ label, value, context }) => {
            const values = entries.map(value)
            const note =
              context &&
              (values.some((v) => !v?.trim())
                ? 'Missing'
                : values[0]?.trim() !== values[1]?.trim() && 'Different')
            return (
              <tr key={label} className={note ? 'context-review' : undefined}>
                <th scope="row">
                  {label}
                  {note && <small>{note}</small>}
                </th>
                {values.map((v, i) => (
                  <td key={entries[i].result.id}>{v || 'Not recorded'}</td>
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
          title="No experimental records yet"
          hint="Quantitative measurements, qualitative observations and failed builds can all be recorded."
          action={
            <button className="btn" disabled={!snapshot.designs.length} onClick={onRecord}>
              Record a result
            </button>
          }
        />
      </section>
    )

  return (
    <section className="card pad-lg notebook">
      <div className="card-head row wrap">
        <h2 className="card-title">Result notebook</h2>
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
              ? 'Export all records (CSV)'
              : `Export ${visible.length} matching records (CSV)`
          }
        />
      </div>
      <div className="notebook-filters">
        <label className="field notebook-search">
          Search records
          <input
            type="search"
            value={filters.search}
            onChange={(e) => update('search', e.target.value)}
            placeholder="Batch, strain, design, assay or observation…"
          />
        </label>
        <label className="field">
          Engineering plan
          <select
            value={filters.plan}
            onChange={(e) => update('plan', e.target.value as NotebookFilters['plan'])}
          >
            <option value="">All plans</option>
            <option value="current">Current plan</option>
            <option value="previous">Previous plans</option>
          </select>
        </label>
        <label className="field">
          Result scope
          <select
            value={filters.scope}
            onChange={(e) => update('scope', e.target.value as NotebookFilters['scope'])}
          >
            <option value="">All scopes</option>
            <option value="design">Whole design</option>
            <option value="target">Target-specific</option>
          </select>
        </label>
        <label className="field">
          Evidence status
          <select
            value={filters.evidence}
            onChange={(e) => update('evidence', e.target.value as NotebookFilters['evidence'])}
          >
            <option value="">All statuses</option>
            <option value="active">Active evidence</option>
            <option value="excluded">Excluded evidence</option>
          </select>
        </label>
        <label className="field">
          Conclusion
          <select
            value={filters.outcome}
            onChange={(e) => update('outcome', e.target.value as NotebookFilters['outcome'])}
          >
            <option value="">All conclusions</option>
            {Object.entries(RESULT_OUTCOME_LABELS).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Needs review
          <select
            value={filters.review}
            onChange={(e) => update('review', e.target.value as NotebookFilters['review'])}
          >
            <option value="">All records</option>
            <option value="missing">Missing measurement context</option>
            <option value="conflict">Conflicting conclusions</option>
          </select>
        </label>
      </div>
      <div className="row wrap notebook-summary">
        <strong role="status">
          {visible.length} of {entries.length} records
        </strong>
        {Object.values(filters).some(Boolean) && (
          <button className="text-button" onClick={() => setFilters(ALL_RECORDS)}>
            Clear filters
          </button>
        )}
        <span className="spacer" />
        <span className="hint">
          {comparison.length
            ? `${comparison.length} of 2 selected`
            : 'Select two records to compare batches.'}
        </span>
        {!!comparison.length && (
          <button className="btn btn-sm" onClick={() => setSelected([])}>
            Clear selection
          </button>
        )}
      </div>
      {!!comparison.length && (
        <div className="notebook-pair row wrap">
          {comparison.map(({ result }) => (
            <span className="badge" key={result.id}>
              {batchName(result)}
            </span>
          ))}
          <span className="spacer" />
          <button
            className="btn btn-sm btn-primary"
            disabled={comparison.length !== 2}
            onClick={() => setComparing(true)}
          >
            Compare batches
          </button>
        </div>
      )}
      {comparing && comparison.length === 2 && createPortal(
        <Drawer wide title="Batch comparison" onClose={() => setComparing(false)}>
          <div className="drawer-body">
            <BatchComparison entries={comparison} />
          </div>
        </Drawer>, document.body
      )}
      {!visible.length ? (
        <Empty
          title="No matching records"
          hint="Change a filter or clear the search to see more batches."
        />
      ) : (
        <div className="table-scroll">
          <table className="table notebook-ledger" aria-label="Experimental records, newest first">
            <thead>
              <tr>
                <th>Compare</th>
                <th>Batch / design</th>
                <th>Measured / control</th>
                <th>Conclusion</th>
                <th>Record</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(({ result: r, design, currentPlan, conflicting, missingContext }) => {
                const picked = selected.includes(r.id)
                const name = batchName(r)
                return (
                  <Fragment key={r.id}>
                    <tr className={picked ? 'selected' : undefined}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Compare ${name}, ${r.id}`}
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
                          {resultScopeLabel(r, design)}
                          {currentPlan === false && ' · Previous plan'}
                        </small>
                      </td>
                      <td>
                        {r.measuredValue === undefined && r.baselineValue === undefined ? (
                          'Qualitative'
                        ) : (
                          <span className="mono">
                            {r.measuredValue ?? '—'} / {r.baselineValue ?? '—'} {r.unit}
                          </span>
                        )}
                        <small>
                          {[
                            r.metric && METRIC_LABELS[r.metric],
                            controlChange(r.measuredValue, r.baselineValue),
                            r.replicates && `n=${r.replicates}`
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                      </td>
                      <td>
                        <OutcomeBadge outcome={r.outcome} />
                        {r.status !== 'recorded' && <small>Excluded · {r.status}</small>}
                        {conflicting && (
                          <small className="context-note">Conflicting conclusions</small>
                        )}
                        {!!missingContext.length && (
                          <small title={missingContext.join(', ')}>Incomplete context</small>
                        )}
                      </td>
                      <td>
                        <button
                          className="btn btn-sm"
                          aria-label={`${expanded === r.id ? 'Hide' : 'View'} details for ${name}`}
                          aria-expanded={expanded === r.id}
                          onClick={() => setExpanded(expanded === r.id ? null : r.id)}
                        >
                          {expanded === r.id ? 'Hide details' : 'Details'}
                        </button>
                        <small>{new Date(r.createdAt).toLocaleDateString()}</small>
                      </td>
                    </tr>
                    {expanded === r.id && (
                      <tr>
                        <td colSpan={5}>
                          {!!missingContext.length && (
                            <p className="hint">
                              Missing measurement context · {missingContext.join(', ')}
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
