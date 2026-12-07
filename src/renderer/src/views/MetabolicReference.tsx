import { useI18n } from '../i18n'
import { useMemo, useState } from 'react'
import { METABOLIC_REFERENCE_PATHWAYS, type MetabolicSearchHit } from '@shared/metabolicReference'
import { selectedPathway } from '@shared/engineering'
import { MetabolicNetwork } from '../components/MetabolicNetwork'
import { REFERENCE_TASK, useStore } from '../store/useStore'

export function MetabolicReference(): JSX.Element {
  const { t } = useI18n()
  const { query, result } = useStore((state) => state.referenceLookup)
  const snapshot = useStore((state) => state.snapshot)
  const refreshSnapshot = useStore((state) => state.refreshSnapshot)
  const task = useStore((state) => state.workspaceTasks.get(REFERENCE_TASK))
  const setQuery = useStore((state) => state.setReferenceQuery)
  const lookup = useStore((state) => state.lookupReference)
  const [searchQuery, setSearchQuery] = useState('')
  const [hits, setHits] = useState<MetabolicSearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [importNote, setImportNote] = useState('')
  const loading = task?.status === 'running'
  const error = task?.status === 'failed' ? task.message : ''
  const activePathway = snapshot ? selectedPathway(snapshot.campaign) : undefined
  const network = useMemo(() => result && result.kind !== 'enzyme'
    ? result.reactions.map(({ networkReaction }) => networkReaction)
    : undefined, [result])

  return (
    <section className="card pad-lg col gap-md" aria-labelledby="metabolic-reference-heading">
      <h2 className="card-title" id="metabolic-reference-heading">{t('database.metabolicDatabaseLookup')}</h2>
      <form className="col gap-sm" onSubmit={(event) => {
        event.preventDefault()
        if (query.trim() && !loading) void lookup(query.trim())
      }}>
        <div className="field">
          <label htmlFor="metabolic-reference-id">{t('database.referencePathwayReactionOrEcNumber')}</label>
          <input id="metabolic-reference-id" type="search" placeholder={t('database.map00010R13199Or531')}
            maxLength={32} value={query} disabled={loading} onChange={(event) => setQuery(event.target.value)} />
        </div>
        <div className="row wrap gap-sm">
          <button className="btn btn-primary" type="submit" disabled={!query.trim() || loading}>{t('database.lookUp')}</button>
          {METABOLIC_REFERENCE_PATHWAYS.map(({ id }) => (
            <button className="btn" key={id} type="button" disabled={loading} onClick={() => void lookup(id)}>{t(`database.reference.${id}`)}</button>
          ))}
        </div>
        <p className="hint">{t('database.browseRepresentativeReactionsAndEcNumbers')}{' '}
          <a href="https://www.kegg.jp/kegg/rest/" target="_blank" rel="noreferrer">{t('database.terms')}</a>
        </p>
      </form>
      <div className="row wrap gap-sm">
        <input
          type="search"
          style={{ flex: 1, minWidth: 220 }}
          value={searchQuery}
          disabled={searching}
          placeholder={t('database.searchKeywordPlaceholder')}
          onChange={(event) => setSearchQuery(event.target.value)}
        />
        <button
          className="btn"
          type="button"
          disabled={!searchQuery.trim() || searching}
          onClick={async () => {
            setSearching(true)
            try {
              setHits(await window.api.searchMetabolicDatabase(searchQuery.trim()))
            } catch {
              setHits([])
            } finally {
              setSearching(false)
            }
          }}
        >
          {t('database.searchCatalog')}
        </button>
      </div>
      {hits.length > 0 && (
        <div className="row wrap gap-sm">
          {hits.slice(0, 10).map((hit) => (
            <button
              key={`${hit.kind}:${hit.id}`}
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setQuery(hit.id)
                void lookup(hit.id)
              }}
            >
              {hit.id} · {hit.name.slice(0, 48)}
            </button>
          ))}
        </div>
      )}
      {loading && <p className="hint" role="status">{t('database.retrievingDatabaseRecords')}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {result && (
        <div className="col gap-md" aria-label={t('database.databaseLookupResults')} role="region">
          <div className="row wrap gap-sm">
            <h3>{result.name}</h3>
            <a href={result.url} target="_blank" rel="noreferrer">
              {result.kind === 'enzyme' ? t('database.expasyEnzymeEc', { ec: result.id }) : t('database.kegg', { id: result.id })}
            </a>
            {result.kind !== 'enzyme' && snapshot && activePathway && snapshot.campaign.status !== 'running' && result.reactions.length > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  const merged = [...(activePathway.reactions ?? []), ...result.reactions.map((r) => r.networkReaction)].slice(0, 40)
                  await window.api.updateEngineeringPlan(snapshot.campaign.id, {
                    action: 'set-pathway-reactions',
                    optionId: activePathway.id,
                    reactions: merged
                  })
                  await refreshSnapshot()
                  setImportNote(t('database.importedToPathway', { count: result.reactions.length, pathway: activePathway.title }))
                }}
              >
                {t('database.importToPathway')}
              </button>
            )}
          </div>
          {importNote && <p className="hint">{importNote}</p>}
          {result.kind === 'enzyme' ? (
            <p className="prose">{result.activity || t('database.thisEntryHasNoCatalyticActivity')}</p>
          ) : (
            <>
              <div className="table-scroll" tabIndex={0} aria-label={t('database.databaseReactions')} role="region">
                <table className="table">
                  <thead><tr><th scope="col">{t('database.keggReaction')}</th><th scope="col">{t('database.equation')}</th><th scope="col">{t('database.ecNumbers')}</th></tr></thead>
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
              <p className="hint">{t('database.graphArrowsFollowKeggEquationsStoichiometric')}</p>
              {network && <MetabolicNetwork key={result.id} reactions={network} />}
            </>
          )}
        </div>
      )}
    </section>
  )
}
