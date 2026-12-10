import { useI18n } from '../i18n'
import { useEffect, useMemo, useState } from 'react'
import {
  METABOLIC_REFERENCE_PATHWAYS,
  type MetabolicReference as MetabolicReferenceData,
  type MetabolicSearchHit,
  type MetabolicSearchKind,
  type ReferenceReaction
} from '@shared/metabolicReference'
import { MAX_PATHWAY_REACTIONS, selectedPathway, type PathwayReaction } from '@shared/engineering'
import { mergeUniqueReactions, referenceReactionToPathwayReaction } from '@shared/pathwayAnalysis'
import { studiesOfProject } from '@shared/studyTree'
import { MetabolicNetwork } from '../components/MetabolicNetwork'
import { REFERENCE_TASK, useStore } from '../store/useStore'

const DIRECT_LOOKUP_PATTERN = /^(?:map\d{5}|M\d{5}|R\d{5}|C\d{5}|(?:ec[:\s]*)?\d+\.\d+\.\d+\.\d+)$/i
const SEARCH_KINDS: MetabolicSearchKind[] = ['pathway', 'module', 'reaction', 'compound', 'enzyme']

export interface MetabolicReferenceProps {
  embedded?: boolean
  disabled?: boolean
  productTarget?: string
  draftReactions?: PathwayReaction[]
  hasDraftContent?: boolean
  onLoadAsDraft?: (
    ref: Exclude<MetabolicReferenceData, { kind: 'enzyme' }>,
    selectedReactions: ReferenceReaction[]
  ) => void
  onAddReactionsToDraft?: (
    ref: Exclude<MetabolicReferenceData, { kind: 'enzyme' }>,
    selectedReactions: ReferenceReaction[]
  ) => void
  onRemoveDraftReaction?: (reactionId: string) => void
}

export function MetabolicReference({
  embedded = false,
  disabled = false,
  productTarget,
  draftReactions,
  hasDraftContent = false,
  onLoadAsDraft,
  onAddReactionsToDraft,
  onRemoveDraftReaction
}: MetabolicReferenceProps = {}): JSX.Element {
  const { t } = useI18n()
  const { query, result } = useStore((state) => state.referenceLookup)
  // The selected pathway is the project's plan, which every study of the project shares.
  const project = useStore((state) => state.projects.find((item) => item.id === state.selectedProjectId))
  const campaigns = useStore((state) => state.campaigns)
  const refreshProjects = useStore((state) => state.refreshProjects)
  const task = useStore((state) => state.workspaceTasks.get(REFERENCE_TASK))
  const setQuery = useStore((state) => state.setReferenceQuery)
  const lookup = useStore((state) => state.lookupReference)

  const [hits, setHits] = useState<MetabolicSearchHit[]>([])
  const [hitFilter, setHitFilter] = useState<MetabolicSearchKind | 'all'>('all')
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [hasSearched, setHasSearched] = useState(false)
  const [reactionFilter, setReactionFilter] = useState('')
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set())
  const [previewSelectedOnly, setPreviewSelectedOnly] = useState(false)
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append')
  const [importNote, setImportNote] = useState('')

  const loading = task?.status === 'running'
  const lookupError = task?.status === 'failed' ? task.message : ''
  const activePathway = project ? selectedPathway(project) : undefined
  const projectRunning = project
    ? studiesOfProject(campaigns, project.id).some((study) => study.status === 'running')
    : false
  const canEditPlan = !disabled && !!project && !projectRunning
  const canConnectDraft = !!onLoadAsDraft && !!onAddReactionsToDraft
  const existingDraftCount = draftReactions?.length ?? 0
  const hasExistingDraft = hasDraftContent || existingDraftCount > 0

  // Reset checked reactions and table filter whenever a new KEGG entry loads.
  useEffect(() => {
    setReactionFilter('')
    setImportNote('')
    setPreviewSelectedOnly(false)
    if (result && result.kind !== 'enzyme') {
      setCheckedIds(new Set(result.reactions.slice(0, MAX_PATHWAY_REACTIONS).map((r) => r.id)))
    } else {
      setCheckedIds(new Set())
    }
  }, [result])

  const draftReactionIds = useMemo(() => {
    const ids = new Set<string>()
    for (const r of draftReactions ?? []) {
      if (r.reactionId?.trim()) ids.add(r.reactionId.trim().toUpperCase())
      else if (/^R\d{5}/i.test(r.name.trim())) ids.add(r.name.trim().slice(0, 6).toUpperCase())
    }
    return ids
  }, [draftReactions])

  const filteredHits = useMemo(() => {
    if (hitFilter === 'all') return hits
    return hits.filter((hit) => hit.kind === hitFilter)
  }, [hits, hitFilter])

  const hitCounts = useMemo(() => {
    const counts = new Map<MetabolicSearchKind, number>()
    for (const hit of hits) counts.set(hit.kind, (counts.get(hit.kind) ?? 0) + 1)
    return counts
  }, [hits])

  const filteredReactions = useMemo(() => {
    if (!result || result.kind === 'enzyme') return []
    const term = reactionFilter.trim().toLowerCase()
    if (!term) return result.reactions
    return result.reactions.filter((reaction) => {
      const hay = [
        reaction.id,
        reaction.name,
        reaction.definition,
        reaction.equation,
        ...reaction.ecNumbers,
        ...reaction.networkReaction.reactants,
        ...reaction.networkReaction.products
      ].join(' ').toLowerCase()
      return hay.includes(term)
    })
  }, [result, reactionFilter])

  const checkedReactions = useMemo(() => {
    if (!result || result.kind === 'enzyme') return []
    return result.reactions.filter((r) => checkedIds.has(r.id))
  }, [result, checkedIds])

  const networkReactions = useMemo(() => {
    if (!result || result.kind === 'enzyme') return undefined
    const source = previewSelectedOnly && checkedReactions.length > 0 ? checkedReactions : result.reactions
    return source.map(({ networkReaction }) => networkReaction)
  }, [result, previewSelectedOnly, checkedReactions])

  const runSearch = async (term: string) => {
    const trimmed = term.trim()
    if (!trimmed) return
    setQuery(trimmed)
    setSearchError('')
    setImportNote('')
    setSearching(true)
    setHasSearched(true)
    setHitFilter('all')
    try {
      const found = await window.api.searchMetabolicDatabase(trimmed)
      setHits(found)
    } catch (err) {
      setHits([])
      setSearchError(err instanceof Error ? err.message : String(err))
    } finally {
      setSearching(false)
    }
  }

  const runSmartSubmit = async (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed || loading || searching) return
    if (DIRECT_LOOKUP_PATTERN.test(trimmed)) {
      setSearchError('')
      await lookup(trimmed)
    } else {
      await runSearch(trimmed)
    }
  }

  const toggleReaction = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const content = (
    <div className="metabolic-reference col gap-md">
      <div className="col gap-xs">
        {embedded ? (
          <h3 className="card-subtitle" id="metabolic-reference-heading">{t('database.stepQueryDatabase')}</h3>
        ) : (
          <h2 className="card-title" id="metabolic-reference-heading">{t('database.metabolicDatabaseLookup')}</h2>
        )}
        <p className="hint">
          {t('database.browseRepresentativeReactionsAndEcNumbers')}{' '}
          <a href="https://www.kegg.jp/kegg/rest/" target="_blank" rel="noreferrer">{t('database.terms')}</a>
        </p>
      </div>

      <form className="col gap-sm" onSubmit={(event) => {
        event.preventDefault()
        void runSmartSubmit(query)
      }}>
        <div className="field">
          <label htmlFor="metabolic-reference-id">{t('database.unifiedSearchLabel')}</label>
          <div className="row wrap gap-sm">
            <input
              id="metabolic-reference-id"
              type="search"
              style={{ flex: 1, minWidth: 260 }}
              placeholder={t('database.unifiedSearchPlaceholder')}
              maxLength={160}
              value={query}
              disabled={loading || searching}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button className="btn btn-primary" type="submit" disabled={!query.trim() || loading || searching}>
              {searching ? t('database.searchingCatalog') : t('database.searchOrLookUp')}
            </button>
          </div>
        </div>

        <div className="row wrap gap-sm">
          {productTarget?.trim() && (
            <button
              className="btn btn-sm"
              type="button"
              disabled={loading || searching}
              onClick={() => void runSearch(productTarget.trim())}
            >
              {t('database.searchProjectProduct', { product: productTarget.trim() })}
            </button>
          )}
          {METABOLIC_REFERENCE_PATHWAYS.map(({ id }) => (
            <button
              className="btn btn-sm"
              key={id}
              type="button"
              disabled={loading || searching}
              onClick={() => {
                setQuery(id)
                void lookup(id)
              }}
            >
              {t(`database.reference.${id}`)}
            </button>
          ))}
        </div>
      </form>

      {searching && <p className="hint" role="status">{t('database.searchingCatalog')}</p>}
      {searchError && <p className="form-error" role="alert">{searchError}</p>}

      {hasSearched && !searching && !searchError && hits.length === 0 && (
        <p className="hint" role="status">{t('database.noSearchHits')}</p>
      )}

      {hits.length > 0 && (
        <div className="metabolic-hits col gap-sm" role="region" aria-label={t('database.searchResults')}>
          <div className="row wrap gap-xs">
            <button
              type="button"
              className={`btn btn-sm${hitFilter === 'all' ? ' btn-primary' : ''}`}
              onClick={() => setHitFilter('all')}
            >
              {t('database.hitKindAll', { count: hits.length })}
            </button>
            {SEARCH_KINDS.filter((kind) => (hitCounts.get(kind) ?? 0) > 0).map((kind) => (
              <button
                key={kind}
                type="button"
                className={`btn btn-sm${hitFilter === kind ? ' btn-primary' : ''}`}
                onClick={() => setHitFilter(kind)}
              >
                {t(`database.hitKind.${kind}`)} ({hitCounts.get(kind)})
              </button>
            ))}
          </div>
          <div className="metabolic-hit-grid">
            {filteredHits.map((hit) => (
              <button
                key={`${hit.kind}:${hit.id}`}
                type="button"
                className={`metabolic-hit-item${result?.id === hit.id ? ' active' : ''}`}
                disabled={loading}
                onClick={() => {
                  setQuery(hit.id)
                  void lookup(hit.id)
                }}
              >
                <div className="row wrap gap-xs">
                  <span className="badge">{t(`database.hitKind.${hit.kind}`)}</span>
                  <strong className="mono">{hit.id}</strong>
                </div>
                <span className="metabolic-hit-name">{hit.name}</span>
                {hit.subtitle && <span className="hint metabolic-hit-subtitle">{hit.subtitle}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      {loading && <p className="hint" role="status">{t('database.retrievingDatabaseRecords')}</p>}
      {lookupError && <p className="form-error" role="alert">{lookupError}</p>}

      {result && (
        <div className="metabolic-result-panel col gap-md" aria-label={t('database.databaseLookupResults')} role="region">
          <div className="row wrap gap-sm" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div className="col gap-xs">
              <div className="row wrap gap-sm">
                <span className="badge accent">{t(`database.hitKind.${result.kind}`)}</span>
                <h4>{result.name}</h4>
                <a href={result.url} target="_blank" rel="noreferrer" className="hint">
                  {result.kind === 'enzyme'
                    ? t('database.expasyEnzymeEc', { ec: result.id })
                    : t('database.kegg', { id: result.id })}
                </a>
                {result.kind !== 'enzyme' && result.formula && (
                  <span className="badge mono">{result.formula}</span>
                )}
              </div>
              {result.kind !== 'enzyme' && result.description && (
                <p className="hint">{result.description}</p>
              )}
            </div>
          </div>

          {result.kind !== 'enzyme' && result.linkedPathways && result.linkedPathways.length > 0 && (
            <div className="col gap-xs">
              <span className="hint">
                {result.kind === 'pathway' ? t('database.relatedModules') : t('database.relatedPathways')}
              </span>
              <div className="row wrap gap-xs">
                {result.linkedPathways.slice(0, 14).map((ref) => (
                  <button
                    key={ref.id}
                    type="button"
                    className="btn btn-sm"
                    disabled={loading}
                    onClick={() => {
                      setQuery(ref.id)
                      void lookup(ref.id)
                    }}
                  >
                    <span className="mono">{ref.id}</span> · {ref.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {result.kind === 'enzyme' ? (
            <div className="col gap-sm">
              <p className="prose">{result.activity || t('database.thisEntryHasNoCatalyticActivity')}</p>
              <div className="row wrap gap-sm">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={searching || loading}
                  onClick={() => void runSearch(result.id)}
                >
                  {t('database.findReactionsForEnzyme')}
                </button>
              </div>
            </div>
          ) : result.reactions.length === 0 ? (
            <p className="hint">{t('database.noReactionsForEntry')}</p>
          ) : (
            <>
              {result.totalReactions && result.totalReactions > result.reactions.length && (
                <p className="hint">
                  {t('database.truncatedReactionNotice', {
                    shown: result.reactions.length,
                    total: result.totalReactions
                  })}
                </p>
              )}

              <div className="metabolic-selection-bar row wrap gap-sm">
                <input
                  type="search"
                  className="metabolic-reaction-filter"
                  value={reactionFilter}
                  placeholder={t('database.filterReactionsPlaceholder')}
                  onChange={(event) => setReactionFilter(event.target.value)}
                />
                <div className="row wrap gap-xs">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setCheckedIds((prev) => {
                        const next = new Set(prev)
                        for (const r of filteredReactions) next.add(r.id)
                        return next
                      })
                    }}
                  >
                    {t('database.selectAllVisible')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setCheckedIds(new Set())}
                  >
                    {t('database.clearSelection')}
                  </button>
                  <span className="hint" role="status">
                    {t('database.selectedReactionCount', { selected: checkedReactions.length, total: result.reactions.length })}
                  </span>
                </div>
              </div>

              <div className="table-scroll metabolic-reaction-table" tabIndex={0} aria-label={t('database.databaseReactions')} role="region">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col" style={{ width: 38 }} aria-label={t('database.selectColumn')}>
                        <input
                          type="checkbox"
                          aria-label={t('database.selectAllVisible')}
                          checked={filteredReactions.length > 0 && filteredReactions.every((r) => checkedIds.has(r.id))}
                          onChange={(event) => {
                            const checked = event.target.checked
                            setCheckedIds((prev) => {
                              const next = new Set(prev)
                              for (const r of filteredReactions) {
                                if (checked) next.add(r.id)
                                else next.delete(r.id)
                              }
                              return next
                            })
                          }}
                        />
                      </th>
                      <th scope="col">{t('database.keggReaction')}</th>
                      <th scope="col">{t('database.equation')}</th>
                      <th scope="col">{t('database.ecNumbers')}</th>
                      {canConnectDraft && <th scope="col">{t('database.draftAction')}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredReactions.map((reaction) => {
                      const inDraft = draftReactionIds.has(reaction.id.toUpperCase())
                      const isChecked = checkedIds.has(reaction.id)
                      return (
                        <tr key={reaction.id} className={isChecked ? 'metabolic-row-selected' : undefined}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={t('database.toggleReactionAria', { id: reaction.id })}
                              checked={isChecked}
                              onChange={() => toggleReaction(reaction.id)}
                            />
                          </td>
                          <th scope="row">
                            <div className="row wrap gap-xs">
                              <a href={reaction.url} target="_blank" rel="noreferrer" className="mono">{reaction.id}</a>
                              {inDraft && <span className="badge accent">{t('database.inDraftBadge')}</span>}
                            </div>
                            <div className="hint">{reaction.name}</div>
                          </th>
                          <td>
                            <div>{reaction.definition}</div>
                            <div className="hint mono">{reaction.equation}</div>
                          </td>
                          <td>
                            {reaction.ecNumbers.length ? (
                              <div className="row wrap gap-xs">
                                {reaction.ecNumbers.map((ec) => (
                                  <button
                                    key={ec}
                                    type="button"
                                    className="btn btn-sm btn-ghost mono"
                                    title={t('database.inspectEcEnzyme', { ec })}
                                    onClick={() => {
                                      setQuery(ec)
                                      void lookup(ec)
                                    }}
                                  >
                                    {ec}
                                  </button>
                                ))}
                              </div>
                            ) : '—'}
                          </td>
                          {canConnectDraft && (
                            <td>
                              {inDraft && onRemoveDraftReaction ? (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-ghost"
                                  disabled={disabled}
                                  onClick={() => onRemoveDraftReaction(reaction.id)}
                                >
                                  {t('database.removeFromDraft')}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={disabled}
                                  onClick={() => {
                                    onAddReactionsToDraft?.(result, [reaction])
                                    setImportNote(t('database.addedSingleToDraft', { id: reaction.id }))
                                  }}
                                >
                                  {t('database.addSingleToDraft')}
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              <div className="metabolic-action-bar col gap-sm">
                <div className="row wrap gap-sm" style={{ alignItems: 'center' }}>
                  {canConnectDraft && (
                    <>
                      <div className="metabolic-import-mode" role="radiogroup" aria-label={t('database.draftImportModeLabel')}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={importMode === 'append'}
                          className="btn btn-sm"
                          disabled={disabled}
                          onClick={() => setImportMode('append')}
                        >
                          {t('database.draftModeAppend')}
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={importMode === 'replace'}
                          className="btn btn-sm"
                          disabled={disabled}
                          onClick={() => setImportMode('replace')}
                        >
                          {t('database.draftModeReplace')}
                        </button>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={disabled || checkedReactions.length === 0}
                        onClick={() => {
                          if (importMode === 'replace' && hasExistingDraft) {
                            onLoadAsDraft?.(result, checkedReactions)
                            setImportNote(t('database.replacedBuilderDraft', { count: checkedReactions.length, name: result.name }))
                          } else {
                            onAddReactionsToDraft?.(result, checkedReactions)
                            setImportNote(
                              hasExistingDraft
                                ? t('database.appendedToBuilder', { count: checkedReactions.length })
                                : t('database.loadedToBuilder', { count: checkedReactions.length, name: result.name })
                            )
                          }
                        }}
                      >
                        {!hasExistingDraft
                          ? t('database.addToNewDraft', { count: checkedReactions.length })
                          : importMode === 'replace'
                            ? t('database.replaceDraftWithSelected', { count: checkedReactions.length })
                            : t('database.appendSelectedToDraft', { count: checkedReactions.length })}
                      </button>
                    </>
                  )}
                  {canEditPlan && activePathway && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={checkedReactions.length === 0}
                      onClick={async () => {
                        const incoming = checkedReactions.map((r) => referenceReactionToPathwayReaction(r, result.id))
                        const merged = mergeUniqueReactions(activePathway.reactions ?? [], incoming, MAX_PATHWAY_REACTIONS)
                        await window.api.updateEngineeringPlan(project.id, {
                          action: 'set-pathway-reactions',
                          optionId: activePathway.id,
                          reactions: merged.reactions
                        })
                        await refreshProjects()
                        setImportNote(t('database.importedToPathway', { count: merged.added, pathway: activePathway.title }))
                      }}
                    >
                      {t('database.importSelectedToActivePathway', { count: checkedReactions.length, pathway: activePathway.title })}
                    </button>
                  )}
                </div>
                {canConnectDraft && hasExistingDraft && (
                  <p className="hint">
                    {importMode === 'replace'
                      ? t('database.draftModeReplaceHint', { count: existingDraftCount })
                      : t('database.draftModeAppendHint', { count: existingDraftCount })}
                  </p>
                )}
              </div>

              {importNote && <p className="hint" role="status">{importNote}</p>}

              <div className="row wrap gap-sm" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <p className="hint">{t('database.graphArrowsFollowKeggEquationsStoichiometric')}</p>
                {checkedReactions.length > 0 && checkedReactions.length < result.reactions.length && (
                  <label className="checkbox-row hint">
                    <input
                      type="checkbox"
                      checked={previewSelectedOnly}
                      onChange={(event) => setPreviewSelectedOnly(event.target.checked)}
                    />
                    {t('database.previewCheckedOnly', { count: checkedReactions.length })}
                  </label>
                )}
              </div>

              {networkReactions && networkReactions.length > 0 && (
                <MetabolicNetwork
                  key={`${result.id}-${previewSelectedOnly ? checkedReactions.map((r) => r.id).join(',') : 'all'}`}
                  reactions={networkReactions}
                />
              )}
            </>
          )}
        </div>
      )}
    </div>
  )

  if (embedded) return content
  return (
    <section className="card pad-lg col gap-md" aria-labelledby="metabolic-reference-heading">
      {content}
    </section>
  )
}
