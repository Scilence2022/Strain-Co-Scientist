import { useState } from 'react'
import type { HostContext } from '@shared/domain'
import {
  availablePathways, effectiveHost, formatHost, hostKey, PATHWAY_EVIDENCE, PATHWAY_EVIDENCE_LABELS,
  selectedHost, YIELD_KINDS,
  type EngineeringDecision, type PathwayDraft, type PlanningStage
} from '@shared/engineering'
import { HOST_PRESET_LIST, HOST_PRESETS } from '@shared/hosts'
import { pathwayDraftSchema } from '@shared/validation'
import { useStore } from '../store/useStore'
import { Empty, References } from '../components/ui'
import { MetabolicReference } from './MetabolicReference'
import { PathwayExplorer } from './PathwayExplorer'

export function EngineeringPlanning({ stage }: { stage: PlanningStage }): JSX.Element {
  const { snapshot, setView, workspaceTasks, runWorkspaceTask } = useStore()
  const campaign = snapshot?.campaign
  if (!campaign) return (
    <div className="page col gap-lg">
      {stage === 'pathways' && <MetabolicReference />}
      <Empty title="Choose a research project" />
    </div>
  )

  const host = effectiveHost(campaign)
  const hostOption = selectedHost(campaign)
  const hosts = campaign.engineering?.hosts ?? []
  const pathways = availablePathways(campaign)
  const pathwayId = campaign.engineering?.selectedPathwayId
  const taskKey = `planning:${campaign.id}`
  const task = workspaceTasks.get(taskKey)
  const busy = task?.status === 'running'
  const error = task?.status === 'failed' && task.view === stage ? task.message : ''
  const editingDisabled = busy || campaign.status === 'running'

  const run = (label: string, action: () => Promise<unknown>): Promise<boolean> => {
    if (editingDisabled) return Promise.resolve(false)
    return runWorkspaceTask(taskKey, { view: stage, campaignId: campaign.id, label }, action)
  }
  const decide = (decision: EngineeringDecision) =>
    run('Updating the plan', () => window.api.updateEngineeringPlan(campaign.id, decision))
  const suggest = () =>
    run(stage === 'hosts' ? 'Generating host suggestions' : 'Generating pathway suggestions',
      () => window.api.suggestEngineeringOptions(campaign.id, stage))

  return (
    <div className="page col gap-lg engineering-planning">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{campaign.title}</div>
          <h1>{stage === 'hosts' ? 'Choose a host' : 'Compare metabolic pathways'}</h1>
          <p className="muted">
            {stage === 'hosts'
              ? 'Compare host fit, strain background and practical tradeoffs for your production goal.'
              : `Host: ${formatHost(host)}. Compare time to first validation, yield, reaction count and evidence.`}
          </p>
        </div>
        <div className="row wrap gap-sm">
          <button className="btn" onClick={() => setView(stage === 'hosts' ? 'pathways' : 'hosts')}>
            {stage === 'hosts' ? 'Compare pathways →' : 'Change host'}
          </button>
          {stage === 'pathways' && pathwayId &&
            <button className="btn btn-primary" onClick={() => setView('designs')}>Open target analysis →</button>}
        </div>
      </div>

      {error && <div className="form-error" role="alert">{error}</div>}
      {busy && <div className="hint" role="status">{task.label}…</div>}
      {campaign.status === 'running' && <p className="hint">Pause research to change the host or pathway for the next round.</p>}

      {stage === 'hosts' ? (
        <>
          <section className="card pad-lg">
            <div className="card-head row wrap gap-sm">
              <h2 className="card-title">Host options</h2>
              <button className="btn btn-primary" disabled={editingDisabled}
                onClick={() => void suggest()}>
                Suggest hosts
              </button>
            </div>
            <p className="hint">{host.preset === 'agnostic' ? 'No host selected.' : `Current host: ${formatHost(host)}.`}</p>
            {hosts.length === 0 && <p className="muted">Add a host yourself or generate options with your configured model.</p>}
            <div className="planning-hosts">
              {hosts.map((option) => (
                <article className="card col gap-sm" key={option.id}>
                  <div className="row wrap gap-sm">
                    <h3>{formatHost(option.host)}</h3>
                    <span className={option.id === hostOption?.id ? 'badge accent' : 'badge'}>
                      {option.id === hostOption?.id ? 'Selected' : option.source === 'model' ? 'Model suggestion' : 'Scientist entry'}
                    </span>
                  </div>
                  {option.rationale && <p className="prose">{option.rationale}</p>}
                  {option.limitations && <p className="hint">{option.limitations}</p>}
                  <References citations={option.citations} />
                  <div>
                    <button className="btn btn-sm" disabled={editingDisabled || option.id === hostOption?.id}
                      onClick={() => void decide({ action: 'select-host', optionId: option.id })}>
                      {option.id === hostOption?.id ? 'Host selected' : 'Use this host'}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
          <HostEditor key={hostOption?.id ?? 'brief'} host={host} disabled={editingDisabled} onSave={decide} />
        </>
      ) : host.preset === 'agnostic' ? (
        <Empty title="Choose a host to compare pathways"
          action={<button className="btn btn-primary" onClick={() => setView('hosts')}>Choose host</button>} />
      ) : (
        <>
          <section className="card pad-lg col gap-md">
            <div className="card-head row wrap gap-sm">
              <h2 className="card-title">Pathway options</h2>
              <div className="row wrap gap-sm">
                {pathwayId && <button className="btn" disabled={editingDisabled}
                  onClick={() => void decide({ action: 'clear-pathway' })}>Clear pathway selection</button>}
                <button className="btn btn-primary" disabled={editingDisabled}
                  onClick={() => void suggest()}>
                  Suggest pathways
                </button>
              </div>
            </div>
            {pathways.length > 0 ? (
              <PathwayExplorer key={hostKey(host)} pathways={pathways} selectedId={pathwayId}
                disabled={editingDisabled} saveError={error} onDecision={decide} />
            ) : (
              <Empty title="No pathways listed for this host" hint="Add a pathway or request model suggestions for this project." />
            )}
          </section>
          <PathwayEditor key={formatHost(host)} disabled={editingDisabled} onSave={decide} />
        </>
      )}
      {stage === 'pathways' && <MetabolicReference />}
    </div>
  )
}

function HostEditor({ host, disabled, onSave }: {
  host: HostContext; disabled: boolean; onSave: (decision: EngineeringDecision) => Promise<boolean>
}): JSX.Element {
  const [draft, setDraft] = useState(host)
  return (
    <details className="card advanced">
      <summary>Specify a host manually</summary>
      <form className="col gap-md" onSubmit={(e) => {
        e.preventDefault()
        if (draft.preset === 'agnostic') return
        void onSave({ action: 'set-host', host: {
          preset: draft.preset,
          customName: draft.preset === 'custom' ? draft.customName?.trim() : undefined,
          strainBackground: draft.strainBackground?.trim(),
          notes: draft.notes?.trim()
        } })
      }}>
        <div className="grid grid-2">
          <div className="field">
            <label htmlFor="plan-host-preset">Host</label>
            <select id="plan-host-preset" required value={draft.preset === 'agnostic' ? '' : draft.preset}
              onChange={(e) => setDraft({ preset: (e.target.value || 'agnostic') as HostContext['preset'] })}>
              <option value="" disabled>Choose a host…</option>
              {HOST_PRESET_LIST.filter((preset) => preset.id !== 'agnostic').map((preset) => (
                <option value={preset.id} key={preset.id}>{preset.name}</option>
              ))}
            </select>
          </div>
          {draft.preset === 'custom' && <div className="field">
            <label htmlFor="plan-host-name">Organism name</label>
            <input id="plan-host-name" required value={draft.customName ?? ''} onChange={(e) => setDraft({ ...draft, customName: e.target.value })} />
          </div>}
          <div className="field">
            <label htmlFor="plan-host-strain">Strain background</label>
            <input id="plan-host-strain" value={draft.strainBackground ?? ''} onChange={(e) => setDraft({ ...draft, strainBackground: e.target.value })} />
          </div>
        </div>
        {draft.preset !== 'agnostic' && <p className="hint">{HOST_PRESETS[draft.preset].strengths}</p>}
        <div className="field">
          <label htmlFor="plan-host-notes">Selection rationale and host notes</label>
          <textarea id="plan-host-notes" rows={2} value={draft.notes ?? ''} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
        </div>
        <div><button className="btn btn-primary" type="submit" disabled={disabled || draft.preset === 'agnostic'}>Save host selection</button></div>
      </form>
    </details>
  )
}

function PathwayEditor({ disabled, onSave }: {
  disabled: boolean; onSave: (decision: EngineeringDecision) => Promise<boolean>
}): JSX.Element {
  const [evidence, setEvidence] = useState<PathwayDraft['evidence']>('unknown')
  const [error, setError] = useState('')
  return (
    <details className="card advanced">
      <summary>Add a pathway manually</summary>
      <form className="col gap-md" onSubmit={async (event) => {
        event.preventDefault()
        const form = event.currentTarget
        const fields = new FormData(form)
        const read = (name: string) => String(fields.get(name) ?? '').trim()
        const reference = read('reference')
        const url = read('referenceUrl')
        const parsed = pathwayDraftSchema.safeParse({
          title: read('title'), summary: read('summary'), evidence, limitations: read('limitations'),
          citations: reference || url ? [{ title: reference || url, url: url || undefined }] : undefined,
          timeToValidation: read('days') ? { days: Number(read('days')), basis: read('timeBasis') } : undefined,
          yield: read('yield') ? { value: Number(read('yield')), unit: read('yieldUnit'), basis: read('yieldBasis'), kind: read('yieldKind') } : undefined,
          steps: read('steps') ? { count: Number(read('steps')), basis: read('stepBasis') } : undefined
        })
        if (!parsed.success) {
          setError(parsed.error.issues.map((issue) => `${issue.path.join(' · ')} — ${issue.message}`).join('. '))
          return
        }
        setError('')
        if (await onSave({ action: 'add-pathway', pathway: parsed.data })) {
          form.reset()
          setEvidence('unknown')
        }
      }}>
        <div className="grid grid-2">
          <PlanField name="title" label="Pathway name" required />
          <div className="field">
            <label htmlFor="pathway-evidence">Evidence status</label>
            <select id="pathway-evidence" value={evidence} onChange={(e) => setEvidence(e.target.value as PathwayDraft['evidence'])}>
              {PATHWAY_EVIDENCE.map((status) => <option value={status} key={status}>{PATHWAY_EVIDENCE_LABELS[status]}</option>)}
            </select>
          </div>
          <PlanField name="summary" label="Route concept and starting material" required multiline />
          <PlanField name="limitations" label="Tradeoffs and evidence gaps" required multiline />
        </div>
        <div className="pathway-metrics">
          <fieldset className="card col gap-sm">
            <legend>Time to first validation</legend>
            <PlanField name="days" label="Estimated days" type="number" />
            <PlanField name="timeBasis" label="Starting point, endpoint and resources" />
          </fieldset>
          <fieldset className="card col gap-sm">
            <legend>Yield</legend>
            <div className="grid grid-2">
              <PlanField name="yield" label="Value" type="number" />
              <PlanField name="yieldUnit" label="Unit" />
            </div>
            <div className="field">
              <label htmlFor="pathway-yieldKind">Yield type</label>
              <select id="pathway-yieldKind" name="yieldKind">
                {YIELD_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
              </select>
            </div>
            <PlanField name="yieldBasis" label="Product, substrate and conditions" />
          </fieldset>
          <fieldset className="card col gap-sm">
            <legend>Reaction steps</legend>
            <PlanField name="steps" label="Number of steps" type="number" />
            <PlanField name="stepBasis" label="Start, end and counting convention" />
          </fieldset>
        </div>
        <div className="grid grid-2">
          <PlanField name="reference" label="Reference title or DOI" />
          <PlanField name="referenceUrl" label="Reference URL" type="url" />
        </div>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div><button className="btn btn-primary" type="submit" disabled={disabled}>Add to comparison</button></div>
      </form>
    </details>
  )
}

function PlanField({ name, label, required, multiline, type = 'text' }: {
  name: string; label: string; required?: boolean; multiline?: boolean; type?: string
}): JSX.Element {
  return <div className="field">
    <label htmlFor={`pathway-${name}`}>{label}</label>
    {multiline
      ? <textarea id={`pathway-${name}`} name={name} required={required} rows={2} />
      : <input id={`pathway-${name}`} name={name} required={required} type={type}
          step={type === 'number' ? 'any' : undefined} />}
  </div>
}
