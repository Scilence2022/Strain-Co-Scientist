import { useRef, useState } from 'react'
import {
  CITATION_REVIEWER_LIMIT, CITATION_REVIEW_FIELDS, CITATION_VERDICTS, citationReviewInputSchema,
  citationReviewersSchema, type CitationReviewer, type CitationReviewResult
} from '@shared/citationReview'
import type { ModelRef } from '@shared/domain'
import { PROVIDERS_ORDERED, effectiveModelIds, getProviderProfile } from '@shared/providers'
import { ModelRefField } from '../components/ModelRefField'
import { useI18n } from '../i18n'
import { modelProviderLabel } from '../i18n/display'
import { useStore } from '../store/useStore'

const REVIEWERS_STORAGE_KEY = 'citation-reviewers'
type ReviewerRow = Omit<CitationReviewer, 'weight'> & { id: number; weight: number | '' }

function loadReviewers(defaultModel: ModelRef | undefined): ReviewerRow[] {
  try {
    const saved = citationReviewersSchema.safeParse(JSON.parse(localStorage.getItem(REVIEWERS_STORAGE_KEY) ?? 'null'))
    if (saved.success) return saved.data.map((reviewer, id) => ({ ...reviewer, id }))
  } catch {
    // The editor can run with in-memory settings when local storage is unavailable.
  }
  return defaultModel ? [{ id: 0, model: defaultModel, weight: 1 }] : []
}

export function CitationReview(): JSX.Element {
  const { t } = useI18n()
  const llm = useStore((state) => state.settings?.llm)
  const accounts = llm?.providers ?? {}
  const enabled = PROVIDERS_ORDERED.filter(({ id }) => accounts[id]?.enabled)
  const fast = llm?.tiers.fastTier
  const defaultModel = fast && accounts[fast.provider]?.enabled && getProviderProfile(accounts[fast.provider], fast.profileId) ? fast : enabled[0] && {
    provider: enabled[0].id,
    model: effectiveModelIds(enabled[0], accounts[enabled[0].id])[0] ?? ''
  }
  const [reviewers, setReviewers] = useState(() => loadReviewers(defaultModel))
  const nextReviewerId = useRef(CITATION_REVIEWER_LIMIT)
  const [doi, setDoi] = useState('')
  const [title, setTitle] = useState('')
  const [firstAuthor, setFirstAuthor] = useState('')
  const [year, setYear] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'invalidInput' | 'runFailed'>()
  const [result, setResult] = useState<CitationReviewResult>()

  const updateReviewers = (next: ReviewerRow[]) => {
    setReviewers(next)
    const parsed = citationReviewersSchema.safeParse(next)
    if (parsed.success) {
      try {
        localStorage.setItem(REVIEWERS_STORAGE_KEY, JSON.stringify(parsed.data))
      } catch {
        // Keep the edited reviewers for this session.
      }
    }
  }

  const editReviewer = (id: number, changes: Partial<Pick<ReviewerRow, 'model' | 'weight'>>) => {
    updateReviewers(reviewers.map((reviewer) => reviewer.id === id ? { ...reviewer, ...changes } : reviewer))
  }

  const review = async () => {
    if (busy) return
    const parsed = citationReviewInputSchema.safeParse({
      citation: { doi, title, firstAuthor: firstAuthor.trim() || undefined, year: year ? Number(year) : undefined },
      reviewers
    })
    if (!parsed.success) {
      setError('invalidInput')
      return
    }
    setBusy(true)
    setError(undefined)
    setResult(undefined)
    try {
      setResult(await window.api.runCitationReview(parsed.data))
    } catch {
      setError('runFailed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page col gap-lg">
      <header className="col gap-sm">
        <h1>{t('citationReview.title')}</h1>
        <div className="hint">{t('citationReview.scope')}</div>
      </header>
      <form onSubmit={(event) => { event.preventDefault(); void review() }}>
        <fieldset className="citation-review-form col gap-lg" disabled={busy}>
          <section className="card pad-lg col gap-md" aria-labelledby="citation-input-heading">
            <h2 id="citation-input-heading" className="card-title">{t('citationReview.submitted')}</h2>
            <div className="model-tier-grid">
              <div className="field">
                <label htmlFor="citation-review-doi">DOI</label>
                <input id="citation-review-doi" required maxLength={300} spellCheck={false} value={doi}
                  onChange={(event) => setDoi(event.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="citation-review-title">{t('citationReview.field.title')}</label>
                <input id="citation-review-title" required maxLength={1000} value={title}
                  onChange={(event) => setTitle(event.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="citation-review-author">{t('citationReview.firstAuthorOptional')}</label>
                <input id="citation-review-author" maxLength={300} value={firstAuthor}
                  onChange={(event) => setFirstAuthor(event.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="citation-review-year">{t('citationReview.yearOptional')}</label>
                <input id="citation-review-year" type="number" min={1000} max={9999} value={year}
                  onChange={(event) => setYear(event.target.value)} />
              </div>
            </div>
          </section>
          <section className="card pad-lg col gap-md" aria-labelledby="citation-reviewers-heading">
            <header className="row wrap gap-sm">
              <h2 id="citation-reviewers-heading" className="card-title">{t('citationReview.reviewers')}</h2>
              <span className="spacer" />
              <button className="btn btn-sm" type="button" disabled={!defaultModel || reviewers.length >= CITATION_REVIEWER_LIMIT}
                onClick={() => defaultModel && updateReviewers([...reviewers, { id: nextReviewerId.current++, model: defaultModel, weight: 1 }])}>
                {t('citationReview.addReviewer')}
              </button>
            </header>
            <div className="hint">{t('citationReview.workerHint', { limit: CITATION_REVIEWER_LIMIT })}</div>
            {!enabled.length && <div className="hint">{t('settings.noProvidersEnabledEnableOneOn')}</div>}
            {reviewers.map((reviewer, index) => (
              <fieldset className="model-tier col gap-sm" key={reviewer.id}>
                <legend>{t('citationReview.reviewer', { index: index + 1 })}</legend>
                <ModelRefField value={reviewer.model} accounts={accounts}
                  selectable={PROVIDERS_ORDERED.filter(({ id }) => accounts[id]?.enabled || id === reviewer.model.provider)}
                  onChange={(model) => editReviewer(reviewer.id, { model })} />
                <div className="row wrap gap-sm">
                  <label htmlFor={`citation-weight-${reviewer.id}`}>{t('citationReview.weight')}</label>
                  <input id={`citation-weight-${reviewer.id}`} className="citation-review-weight" type="number" min={0.1} max={100}
                    step={0.1} required value={reviewer.weight}
                    onChange={(event) => editReviewer(reviewer.id, { weight: event.target.value ? event.target.valueAsNumber : '' })} />
                  <span className="spacer" />
                  <button className="btn btn-sm btn-ghost" type="button"
                    aria-label={t('citationReview.removeNamed', { index: index + 1 })}
                    onClick={() => updateReviewers(reviewers.filter(({ id }) => id !== reviewer.id))}>
                    {t('settings.removeModelOption')}
                  </button>
                </div>
              </fieldset>
            ))}
          </section>
          <div className="row wrap gap-sm">
            <button className="btn btn-primary" type="submit" disabled={!reviewers.length}>
              {t(busy ? 'citationReview.running' : 'citationReview.run')}
            </button>
            {busy && <span className="hint" role="status">{t('citationReview.pending')}</span>}
          </div>
        </fieldset>
      </form>
      {error && <div role="alert" className="form-error">{t(`citationReview.${error}`)}</div>}
      {result && (result.status === 'reviewed'
        ? <CitationResults result={result} />
        : <div role="alert" className="form-error">{t(`citationReview.${result.status}`)}</div>)}
    </div>
  )
}

function CitationResults({ result }: { result: Extract<CitationReviewResult, { status: 'reviewed' }> }): JSX.Element {
  const { t, locale, number } = useI18n()
  const accounts = useStore((state) => state.settings?.llm.providers)
  const { citation, source, outcomes, weights, completedWeight, totalWeight } = result
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  const labelWeight = (value: number): string => number(Math.round(value * 100) / 100)
  const fields = CITATION_REVIEW_FIELDS.filter((field) => citation[field] !== undefined)
  const publication = [source.venue, source.publicationType].filter(Boolean).join(' · ')
  const registered: Record<typeof fields[number], string | undefined> = {
    title: source.title, firstAuthor: source.firstAuthor, year: source.years.join(' / ') || undefined
  }
  return (
    <section className="card pad-lg col gap-md citation-review-results" aria-labelledby="citation-results-heading">
      <header className="row wrap gap-sm">
        <h2 id="citation-results-heading" className="card-title">{t('citationReview.results')}</h2>
        <span className="spacer" />
        <a href={`https://api.crossref.org/works/${encodeURIComponent(source.doi)}`} target="_blank" rel="noreferrer">
          {t('citationReview.crossref')} · {source.doi}
        </a>
      </header>
      {publication && <div className="hint">{publication}</div>}
      <div role="status" className="hint">
        {completedWeight ? t('citationReview.coverage', { completed: labelWeight(completedWeight), total: labelWeight(totalWeight) })
          : t('citationReview.noOutcomes')}
      </div>
      <div className="table-scroll">
        <table className="table" aria-label={t('citationReview.results')}>
          <thead><tr>
            <th scope="col">{t('citationReview.fieldLabel')}</th>
            <th scope="col">{t('citationReview.submitted')}</th>
            <th scope="col">{t('citationReview.crossref')}</th>
            {CITATION_VERDICTS.map((verdict) => <th scope="col" key={verdict}>{t(`citationReview.verdict.${verdict}`)}</th>)}
          </tr></thead>
          <tbody>{fields.map((field) => (
            <tr key={field}>
              <th scope="row">{t(`citationReview.field.${field}`)}</th>
              <td>{citation[field]}</td>
              <td>{registered[field] ?? t('common.notSpecified')}</td>
              {CITATION_VERDICTS.map((verdict) => (
                <td key={verdict}>{completedWeight ? percent.format(weights[field][verdict] / completedWeight) : '—'}</td>
              ))}
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="table-scroll">
        <table className="table" aria-label={t('citationReview.reviewers')}>
          <thead><tr>
            <th scope="col">{t('citationReview.reviewers')}</th>
            <th scope="col">{t('citationReview.weight')}</th>
            {fields.map((field) => <th scope="col" key={field}>{t(`citationReview.field.${field}`)}</th>)}
          </tr></thead>
          <tbody>{outcomes.map((outcome, index) => (
            <tr key={index}>
              <th scope="row">
                {t('citationReview.reviewer', { index: index + 1 })}
                <div className="hint">{modelProviderLabel(t, outcome.model, accounts?.[outcome.model.provider])} · {outcome.model.model}</div>
              </th>
              <td>{labelWeight(outcome.weight)}</td>
              {'judgments' in outcome
                ? fields.map((field) => <td key={field}>{t(`citationReview.verdict.${outcome.judgments[field]}`)}</td>)
                : <td colSpan={fields.length}>{t(`citationReview.workerError.${outcome.error}`)}</td>}
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  )
}
