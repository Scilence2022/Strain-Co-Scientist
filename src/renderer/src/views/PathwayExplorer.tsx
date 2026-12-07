import { useI18n } from '../i18n'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import {
  filterPathways, PATHWAY_EVIDENCE, pathwayLeaders,
  type EngineeringDecision, type PathwayDraft, type PathwayOption, type PathwayReaction
} from '@shared/engineering'
import { analyzePathwayReactions } from '@shared/pathwayAnalysis'
import { IconCheck, IconGraph, IconOverview } from '../components/Icons'
import { MetabolicNetwork } from '../components/MetabolicNetwork'
import { Empty, References } from '../components/ui'
import { PathwayReactionsEditor } from './PathwayReactionsEditor'

export function PathwayExplorer({ pathways, selectedId, disabled, saveError, onDecision, onEditPathway }: {
  pathways: PathwayOption[]
  selectedId?: string
  disabled: boolean
  saveError: string
  onDecision: (decision: EngineeringDecision) => Promise<boolean>
  onEditPathway?: (pathway: PathwayOption) => void
}): JSX.Element {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [evidence, setEvidence] = useState<PathwayDraft['evidence'] | ''>('')
  const [view, setView] = useState<'network' | 'comparison'>('network')
  const [previewId, setPreviewId] = useState<string>()
  const [editingId, setEditingId] = useState<string>()
  const [networkRevision, setNetworkRevision] = useState(0)
  const matches = filterPathways(pathways, query, evidence)
  const preview = matches.find((pathway) => pathway.id === previewId) ??
    matches.find((pathway) => pathway.id === selectedId) ?? matches[0]
  const selected = pathways.find((pathway) => pathway.id === selectedId)
  const editing = pathways.find((pathway) => pathway.id === editingId)

  const select = (optionId: string) => void onDecision({ action: 'select-pathway', optionId })
  const viewNetwork = (id: string) => {
    setPreviewId(id)
    setView('network')
  }
  const saveReactions = async (optionId: string, reactions: PathwayReaction[]) => {
    if (!await onDecision({ action: 'set-pathway-reactions', optionId, reactions })) return false
    setNetworkRevision((revision) => revision + 1)
    setEditingId(undefined)
    return true
  }

  return (
    <div className="pathway-explorer col gap-md">
      <div className="pathway-filters">
        <div className="field">
          <label htmlFor="pathway-search">{t('pathways.searchPathways')}</label>
          <input type="search" id="pathway-search" value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder={t('pathways.pathwayMetaboliteReactionOrReference')} />
        </div>
        <div className="field">
          <label htmlFor="pathway-evidence-filter">{t('pathways.filterByEvidence')}</label>
          <select id="pathway-evidence-filter" value={evidence} onChange={(event) => setEvidence(event.target.value as typeof evidence)}>
            <option value="">{t('pathways.allEvidenceStatuses')}</option>
            {PATHWAY_EVIDENCE.map((status) => <option value={status} key={status}>{t(`pathwayEvidence.${status}`)}</option>)}
          </select>
        </div>
        <div className="pathway-view-switch" role="group" aria-label={t('pathways.pathwayView')}>
          <button className="btn" aria-pressed={view === 'network'} onClick={() => setView('network')}><IconGraph />{' '}{t('pathways.network')}</button>
          <button className="btn" aria-pressed={view === 'comparison'} onClick={() => setView('comparison')}><IconOverview />{' '}{t('common.compare')}</button>
        </div>
      </div>
      <div className="pathway-filter-status row wrap gap-sm">
        <p className="hint" role="status">{t('pathways.filteredCount', { visible: matches.length, count: pathways.length })}</p>
        {selected && <p className="hint pathway-current"><IconCheck size={14} />{' '}{t('pathways.selectedForResearch', { pathway: selected.title })}</p>}
      </div>
      {!preview ? (
        <Empty title={t('pathways.noMatchingPathways')} hint={t('pathways.searchADifferentTermOrClear')}
          action={<button className="btn btn-sm" onClick={() => { setQuery(''); setEvidence('') }}>{t('common.clearFilters')}</button>} />
      ) : view === 'comparison' ? (
        <>
          <p className="hint">{t('pathways.compareStepCountsOnSharedBasis')}</p>
          <PathwayTable pathways={matches} selectedId={selectedId} disabled={disabled} onSelect={select} onPreview={viewNetwork} />
        </>
      ) : (
        <div className="pathway-workspace">
          <nav className="pathway-list" aria-label={t('pathways.matchingPathways')}>
            {matches.map((pathway) => (
              <button className="pathway-list-option" key={pathway.id} aria-current={preview.id === pathway.id}
                onClick={() => setPreviewId(pathway.id)}>
                <strong>{pathway.title}</strong>
                <span className="hint">
                  {t(`pathwayEvidence.${pathway.evidence}`)}
                  {pathway.reactions?.length ? ` · ${t('pathways.reactionCount', { count: pathway.reactions.length })}` : ''}
                </span>
                {pathway.id === selectedId && <span className="badge accent">{t('common.selected')}</span>}
              </button>
            ))}
          </nav>
          <section className="pathway-preview col gap-md" aria-label={t('pathways.pathwayPreview')}>
            <header className="pathway-preview-heading">
              <div className="col gap-sm">
                <h3>{preview.title}</h3>
                <div className="row wrap gap-sm">
                  <span className={`badge${preview.evidence === 'hypothetical' ? ' warn' : ''}`}>{t(`pathwayEvidence.${preview.evidence}`)}</span>
                  <span className="hint">{preview.source === 'model' ? t('common.modelSuggestion') : t('common.scientistEntry')}</span>
                  {preview.steps && (
                    <span className="badge">{t('pathways.stepsBadge', { count: preview.steps.count })}</span>
                  )}
                  {preview.yield && (
                    <span className="badge">{preview.yield.value} {preview.yield.unit}</span>
                  )}
                  {preview.timeToValidation && (
                    <span className="badge">{t('pathways.daysBadge', { days: preview.timeToValidation.days })}</span>
                  )}
                </div>
              </div>
              <div className="row wrap gap-sm">
                {onEditPathway && (
                  <button className="btn btn-sm" disabled={disabled} onClick={() => onEditPathway(preview)}>
                    {t('pathways.editPathwayDetails')}
                  </button>
                )}
                <button className={preview.id === selectedId ? 'btn' : 'btn btn-primary'}
                  disabled={disabled || preview.id === selectedId} onClick={() => select(preview.id)}>
                  {preview.id === selectedId ? t('pathways.pathwaySelected') : t('pathways.useThisPathway')}
                </button>
              </div>
            </header>
            <p className="prose">{preview.summary}</p>
            {(preview.steps?.basis || preview.yield?.basis || preview.timeToValidation?.basis) && (
              <div className="pathway-metrics-strip row wrap gap-sm">
                {preview.steps && <span className="hint">{t('planning.reactionSteps')}: <strong>{preview.steps.count}</strong> ({preview.steps.basis})</span>}
                {preview.yield && <span className="hint">{t('planning.yieldEstimate')}: <strong>{preview.yield.value} {preview.yield.unit}</strong> ({preview.yield.basis})</span>}
                {preview.timeToValidation && <span className="hint">{t('planning.validationTime')}: <strong>{t('pathways.daysBadge', { days: preview.timeToValidation.days })}</strong> ({preview.timeToValidation.basis})</span>}
              </div>
            )}
            <div className="pathway-network-heading row wrap gap-sm">
              <h4>{t('pathways.reactionNetwork')}{preview.reactions?.length ? ` (${preview.reactions.length})` : ''}</h4>
              <button className="btn btn-sm" disabled={disabled} onClick={() => setEditingId(preview.id)}>
                {preview.reactions?.length ? t('pathways.editReactions') : t('pathways.addReactions')}
              </button>
            </div>
            {preview.reactions?.length ? (
              <>
                {(() => {
                  const topology = analyzePathwayReactions(preview.reactions)
                  if (!topology.entryMetabolites.length && !topology.terminalMetabolites.length) return null
                  return (
                    <div className="pathway-topology-inline row wrap gap-sm">
                      {topology.entryMetabolites.length > 0 && (
                        <span className="hint">{t('builder.precursors')}: <strong>{topology.entryMetabolites.slice(0, 3).join(', ')}</strong></span>
                      )}
                      {topology.terminalMetabolites.length > 0 && (
                        <span className="hint">{t('builder.endProducts')}: <strong>{topology.terminalMetabolites.slice(0, 3).join(', ')}</strong></span>
                      )}
                      {topology.ecNumbers.length > 0 && (
                        <span className="hint">EC: {topology.ecNumbers.slice(0, 5).join(', ')}{topology.ecNumbers.length > 5 ? ` +${topology.ecNumbers.length - 5}` : ''}</span>
                      )}
                    </div>
                  )
                })()}
                <MetabolicNetwork key={`${preview.id}-${networkRevision}`} reactions={preview.reactions} />
              </>
            ) : (
              <div className="pathway-network-empty">
                <Empty icon={<IconGraph size={25} />} title={t('pathways.noReactionsRecorded')}
                  hint={t('pathways.addReactantsAndProductsToMap')} />
              </div>
            )}
            <p className="hint">{preview.limitations}</p>
            <References citations={preview.citations} />
          </section>
        </div>
      )}
      {editing && createPortal(
        <PathwayReactionsEditor key={editing.id} pathway={editing} disabled={disabled} saveError={saveError}
          onClose={() => setEditingId(undefined)} onSave={(reactions) => saveReactions(editing.id, reactions)} />,
        document.body
      )}
    </div>
  )
}

function PathwayTable({ pathways, selectedId, disabled, onSelect, onPreview }: {
  pathways: PathwayOption[]; selectedId?: string; disabled: boolean
  onSelect: (id: string) => void; onPreview: (id: string) => void
}): JSX.Element {
  const { t } = useI18n()
  const { steps: stepLeaders } = pathwayLeaders(pathways)
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={t('pathways.pathwayComparison')}>
      <table className="table pathway-table">
        <thead><tr>
          <th scope="col">{t('pathways.pathwayAndEvidence')}</th>
          <th scope="col">{t('planning.reactionSteps')}</th>
          <th scope="col">{t('pathways.selection')}</th>
        </tr></thead>
        <tbody>
          {pathways.map((p) => (
            <tr key={p.id} className={selectedId === p.id ? 'pathway-selected' : undefined}>
              <th scope="row">
                <h3><button className="text-button" onClick={() => onPreview(p.id)}>{p.title}</button></h3>
                <div className="row wrap gap-sm">
                  <span className={p.evidence === 'hypothetical' ? 'badge warn' : 'badge'}>{t(`pathwayEvidence.${p.evidence}`)}</span>
                  <span className="hint">{p.source === 'model' ? t('common.modelSuggestion') : t('common.scientistEntry')}</span>
                </div>
                <p className="prose">{p.summary}</p>
                <p className="hint">{p.limitations}</p>
                <References citations={p.citations} />
              </th>
              <td><Metric value={p.steps && String(p.steps.count)} basis={p.steps?.basis}
                leader={stepLeaders.has(p.id) ? t('pathways.fewestSteps') : undefined} /></td>
              <td><button className={selectedId === p.id ? 'btn btn-sm' : 'btn btn-primary btn-sm'}
                disabled={disabled || selectedId === p.id} onClick={() => onSelect(p.id)}>
                {selectedId === p.id ? t('common.selected') : t('pathways.usePathway')}
              </button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Metric({ value, basis, leader }: { value?: string; basis?: string; leader?: string }): JSX.Element {
  const { t } = useI18n()
  if (!value) return <span className="hint">{t('pathways.unknown')}</span>
  return <div className="col gap-sm">
    <b>{value}</b>
    <span className="hint">{basis}</span>
    {leader && <span className="badge accent">{leader}</span>}
  </div>
}
