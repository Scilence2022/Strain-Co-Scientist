import { useState } from 'react'
import { createPortal } from 'react-dom'
import {
  filterPathways, PATHWAY_EVIDENCE, PATHWAY_EVIDENCE_LABELS, pathwayLeaders,
  type EngineeringDecision, type PathwayDraft, type PathwayOption, type PathwayReaction
} from '@shared/engineering'
import { IconCheck, IconGraph, IconOverview } from '../components/Icons'
import { MetabolicNetwork } from '../components/MetabolicNetwork'
import { Empty, References } from '../components/ui'
import { PathwayReactionsEditor } from './PathwayReactionsEditor'

export function PathwayExplorer({ pathways, selectedId, disabled, saveError, onDecision }: {
  pathways: PathwayOption[]
  selectedId?: string
  disabled: boolean
  saveError: string
  onDecision: (decision: EngineeringDecision) => Promise<boolean>
}): JSX.Element {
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
          <label htmlFor="pathway-search">Search pathways</label>
          <input type="search" id="pathway-search" value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder="Pathway, metabolite, reaction or reference" />
        </div>
        <div className="field">
          <label htmlFor="pathway-evidence-filter">Filter by evidence</label>
          <select id="pathway-evidence-filter" value={evidence} onChange={(event) => setEvidence(event.target.value as typeof evidence)}>
            <option value="">All evidence statuses</option>
            {PATHWAY_EVIDENCE.map((status) => <option value={status} key={status}>{PATHWAY_EVIDENCE_LABELS[status]}</option>)}
          </select>
        </div>
        <div className="pathway-view-switch" role="group" aria-label="Pathway view">
          <button className="btn" aria-pressed={view === 'network'} onClick={() => setView('network')}><IconGraph /> Network</button>
          <button className="btn" aria-pressed={view === 'comparison'} onClick={() => setView('comparison')}><IconOverview /> Compare</button>
        </div>
      </div>
      <div className="pathway-filter-status row wrap gap-sm">
        <p className="hint" role="status">{matches.length} of {pathways.length} {pathways.length === 1 ? 'pathway' : 'pathways'}</p>
        {selected && <p className="hint pathway-current"><IconCheck size={14} /> Selected for research · {selected.title}</p>}
      </div>
      {!preview ? (
        <Empty title="No matching pathways" hint="Search a different term or clear the evidence filter."
          action={<button className="btn btn-sm" onClick={() => { setQuery(''); setEvidence('') }}>Clear filters</button>} />
      ) : view === 'comparison' ? (
        <>
          <p className="hint">Highlights compare available values on a shared basis. Review the supplied sources for reported model suggestions.</p>
          <PathwayTable pathways={matches} selectedId={selectedId} disabled={disabled} onSelect={select} onPreview={viewNetwork} />
        </>
      ) : (
        <div className="pathway-workspace">
          <nav className="pathway-list" aria-label="Matching pathways">
            {matches.map((pathway) => (
              <button className="pathway-list-option" key={pathway.id} aria-current={preview.id === pathway.id}
                onClick={() => setPreviewId(pathway.id)}>
                <strong>{pathway.title}</strong>
                <span className="hint">{PATHWAY_EVIDENCE_LABELS[pathway.evidence]}</span>
                {pathway.id === selectedId && <span className="badge accent">Selected</span>}
              </button>
            ))}
          </nav>
          <section className="pathway-preview col gap-md" aria-label="Pathway preview">
            <header className="pathway-preview-heading">
              <div className="col gap-sm">
                <h3>{preview.title}</h3>
                <div className="row wrap gap-sm">
                  <span className={`badge${preview.evidence === 'hypothetical' ? ' warn' : ''}`}>{PATHWAY_EVIDENCE_LABELS[preview.evidence]}</span>
                  <span className="hint">{preview.source === 'model' ? 'Model suggestion' : 'Scientist entry'}</span>
                </div>
              </div>
              <button className={preview.id === selectedId ? 'btn' : 'btn btn-primary'}
                disabled={disabled || preview.id === selectedId} onClick={() => select(preview.id)}>
                {preview.id === selectedId ? 'Pathway selected' : 'Use this pathway'}
              </button>
            </header>
            <p className="prose">{preview.summary}</p>
            <div className="pathway-network-heading row wrap gap-sm">
              <h4>Reaction network</h4>
              <button className="btn btn-sm" disabled={disabled} onClick={() => setEditingId(preview.id)}>
                {preview.reactions?.length ? 'Edit reactions' : 'Add reactions'}
              </button>
            </div>
            {preview.reactions?.length ? (
              <MetabolicNetwork key={`${preview.id}-${networkRevision}`} reactions={preview.reactions} />
            ) : (
              <div className="pathway-network-empty">
                <Empty icon={<IconGraph size={25} />} title="No reactions recorded"
                  hint="Add reactants and products to map this pathway." />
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
  const leaders = pathwayLeaders(pathways)
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label="Pathway comparison">
      <table className="table pathway-table">
        <thead><tr>
          <th scope="col">Pathway and evidence</th>
          <th scope="col">Time to first validation</th>
          <th scope="col">Yield</th>
          <th scope="col">Reaction steps</th>
          <th scope="col">Selection</th>
        </tr></thead>
        <tbody>
          {pathways.map((p) => (
            <tr key={p.id} className={selectedId === p.id ? 'pathway-selected' : undefined}>
              <th scope="row">
                <h3><button className="text-button" onClick={() => onPreview(p.id)}>{p.title}</button></h3>
                <div className="row wrap gap-sm">
                  <span className={p.evidence === 'hypothetical' ? 'badge warn' : 'badge'}>{PATHWAY_EVIDENCE_LABELS[p.evidence]}</span>
                  <span className="hint">{p.source === 'model' ? 'Model suggestion' : 'Scientist entry'}</span>
                </div>
                <p className="prose">{p.summary}</p>
                <p className="hint">{p.limitations}</p>
                <References citations={p.citations} />
              </th>
              <td><Metric value={p.timeToValidation && `${p.timeToValidation.days} days (estimated)`}
                basis={p.timeToValidation?.basis} leader={leaders.time.has(p.id) ? 'Shortest estimate' : undefined} /></td>
              <td><Metric value={p.yield && `${p.yield.value} ${p.yield.unit} (${p.yield.kind})`}
                basis={p.yield?.basis} leader={leaders.yield.has(p.id) ? 'Highest comparable yield' : undefined} /></td>
              <td><Metric value={p.steps && String(p.steps.count)} basis={p.steps?.basis}
                leader={leaders.steps.has(p.id) ? 'Fewest steps' : undefined} /></td>
              <td><button className={selectedId === p.id ? 'btn btn-sm' : 'btn btn-primary btn-sm'}
                disabled={disabled || selectedId === p.id} onClick={() => onSelect(p.id)}>
                {selectedId === p.id ? 'Selected' : 'Use pathway'}
              </button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Metric({ value, basis, leader }: { value?: string; basis?: string; leader?: string }): JSX.Element {
  if (!value) return <span className="hint">Unknown</span>
  return <div className="col gap-sm">
    <b>{value}</b>
    <span className="hint">{basis}</span>
    {leader && <span className="badge accent">{leader}</span>}
  </div>
}
