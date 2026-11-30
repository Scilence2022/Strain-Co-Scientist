import { useMemo, useState } from 'react'
import {
  METABOLIC_REFERENCE_PATHWAYS, type MetabolicReference as LookupResult
} from '@shared/metabolicReference'
import { MetabolicNetwork } from '../components/MetabolicNetwork'

export function MetabolicReference(): JSX.Element {
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<LookupResult>()
  const network = useMemo(() => result && result.kind !== 'enzyme'
    ? result.reactions.map(({ networkReaction }) => networkReaction)
    : undefined, [result])

  async function lookup(id: string): Promise<void> {
    setQuery(id)
    setLoading(true)
    setResult(undefined)
    setError('')
    try {
      setResult(await window.api.lookupMetabolicReference(id))
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure)
      setError(message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''))
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="card pad-lg col gap-md" aria-labelledby="metabolic-reference-heading">
      <h2 className="card-title" id="metabolic-reference-heading">Metabolic database lookup</h2>
      <form className="col gap-sm" onSubmit={(event) => {
        event.preventDefault()
        if (query.trim() && !loading) void lookup(query.trim())
      }}>
        <div className="field">
          <label htmlFor="metabolic-reference-id">Reference pathway, reaction or EC number</label>
          <input id="metabolic-reference-id" type="search" placeholder="map00010, R13199 or 5.3.1.9"
            maxLength={32} value={query} disabled={loading} onChange={(event) => setQuery(event.target.value)} />
        </div>
        <div className="row wrap gap-sm">
          <button className="btn btn-primary" type="submit" disabled={!query.trim() || loading}>Look up</button>
          {METABOLIC_REFERENCE_PATHWAYS.map(({ id, title }) => (
            <button className="btn" key={id} type="button" disabled={loading} onClick={() => void lookup(id)}>{title}</button>
          ))}
        </div>
        <p className="hint">Browse representative reactions and EC numbers for these two reference pathways.{' '}
          <a href="https://www.kegg.jp/kegg/rest/" target="_blank" rel="noreferrer">KEGG API terms</a>
        </p>
      </form>
      {loading && <p className="hint" role="status">Retrieving database records…</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {result && (
        <div className="col gap-md" aria-label="Database lookup results" role="region">
          <div className="row wrap gap-sm">
            <h3>{result.name}</h3>
            <a href={result.url} target="_blank" rel="noreferrer">
              {result.kind === 'enzyme' ? `ExPASy ENZYME · EC ${result.id}` : `KEGG · ${result.id}`}
            </a>
          </div>
          {result.kind === 'enzyme' ? (
            <p className="prose">{result.activity || 'This entry has no catalytic activity field.'}</p>
          ) : (
            <>
              <div className="table-scroll" tabIndex={0} aria-label="Database reactions" role="region">
                <table className="table">
                  <thead><tr><th scope="col">KEGG reaction</th><th scope="col">Equation</th><th scope="col">EC numbers</th></tr></thead>
                  <tbody>
                    {result.reactions.map((reaction) => (
                      <tr key={reaction.id}>
                        <th scope="row">
                          <a href={reaction.url} target="_blank" rel="noreferrer">{reaction.id}</a>
                          <div className="hint">{reaction.name}</div>
                        </th>
                        <td>{reaction.definition}<div className="hint">{reaction.equation}</div></td>
                        <td>{reaction.ecNumbers.length ? (
                          <div className="row wrap gap-sm">
                            {reaction.ecNumbers.map((ec) => (
                              <a key={ec} href={`https://enzyme.expasy.org/EC/${ec}`} target="_blank" rel="noreferrer">{ec}</a>
                            ))}
                          </div>
                        ) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="hint">Graph arrows follow KEGG equations. Stoichiometric coefficients are shown in the table.</p>
              {network && <MetabolicNetwork key={result.id} reactions={network} />}
            </>
          )}
        </div>
      )}
    </section>
  )
}
