import { useEffect, useState } from 'react'
import type { Campaign, HostContext } from '@shared/domain'
import {
  availablePathways, effectiveHost, formatHost, hostKey, PATHWAY_EVIDENCE, PATHWAY_EVIDENCE_LABELS,
  selectedHost, YIELD_KINDS,
  type EngineeringDecision, type PathwayDraft, type PlanningStage
} from '@shared/engineering'
import { HOST_PRESET_LIST, HOST_PRESETS } from '@shared/hosts'
import { pathwayDraftSchema } from '@shared/validation'
import { useStore, type PlanningSuggestion } from '../store/useStore'
import { IconBeaker, IconCheck } from '../components/Icons'
import { Empty } from '../components/ui'
import { HostExplorer } from './HostExplorer'
import { MetabolicReference } from './MetabolicReference'
import { PathwayExplorer } from './PathwayExplorer'

export function EngineeringPlanning({ stage }: { stage: PlanningStage }): JSX.Element {
  const { snapshot, setView, suggestOptions, planningSuggestions } = useStore()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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
  const requests = planningSuggestions[campaign.id]
  const otherStage = stage === 'hosts' ? 'pathways' : 'hosts'
  const activeStage = requests?.[stage]?.status === 'running' ? stage
    : requests?.[otherStage]?.status === 'running' ? otherStage : undefined
  const feedbackStage = activeStage ?? stage
  const suggestion = requests?.[feedbackStage]
  const suggesting = activeStage === stage
  const editingDisabled = busy || !!activeStage || campaign.status === 'running'

  const run = async (action: () => Promise<Campaign>): Promise<boolean> => {
    if (editingDisabled) return false
    setBusy(true)
    setError('')
    try {
      await action()
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setBusy(false)
    }
  }
  const decide = (decision: EngineeringDecision) => run(() => window.api.updateEngineeringPlan(campaign.id, decision))
  const suggest = () => {
    if (editingDisabled) return
    setError('')
    void suggestOptions(campaign.id, stage)
  }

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
      {busy && <div className="hint" role="status">Updating the plan…</div>}
      {campaign.status === 'running' && <p className="hint">Pause research to change the host or pathway for the next round.</p>}

      {stage === 'hosts' ? (
        <>
          <section className="card pad-lg">
            <div className="card-head row wrap gap-sm">
              <div className="col gap-sm">
                <h2 className="card-title">Host options</h2>
                <div className="hint row wrap gap-sm">
                  {host.preset === 'agnostic' ? 'No host selected' : <>
                    <span className="host-is-selected"><IconCheck size={14} /> Current host</span>
                    <strong>{formatHost(host)}</strong>
                    {!hostOption && <span>From project brief</span>}
                  </>}
                </div>
              </div>
              <button className="btn btn-primary" disabled={editingDisabled} onClick={suggest}>
                {suggesting ? 'Suggesting hosts…' : suggestion?.status === 'failed' ? 'Retry host suggestions' : 'Suggest hosts'}
              </button>
            </div>
            <SuggestionFeedback stage={feedbackStage} suggestion={suggestion} />
            {hosts.length > 0 ? (
              <HostExplorer hosts={hosts} selectedId={hostOption?.id} disabled={editingDisabled}
                addedIds={requests?.hosts?.status === 'complete' ? requests.hosts.addedIds : undefined}
                onSelect={(optionId) => void decide({ action: 'select-host', optionId })} />
            ) : !suggesting && (
              <div className="host-empty">
                <Empty icon={<IconBeaker size={24} />} title="No candidate hosts yet"
                  hint="Request suggestions for this project or specify a host manually below." />
              </div>
            )}
          </section>
          <HostEditor key={hostOption?.id ?? 'brief'} host={host} disabled={editingDisabled} onSave={decide} />
        </>
      ) : host.preset === 'agnostic' ? (
        <>
          <SuggestionFeedback stage={feedbackStage} suggestion={suggestion} />
          <Empty title="Choose a host to compare pathways"
            action={<button className="btn btn-primary" onClick={() => setView('hosts')}>Choose host</button>} />
        </>
      ) : (
        <>
          <section className="card pad-lg col gap-md">
            <div>
              <div className="card-head row wrap gap-sm">
                <h2 className="card-title">Pathway options</h2>
                <div className="row wrap gap-sm">
                  {pathwayId && <button className="btn" disabled={editingDisabled}
                    onClick={() => void decide({ action: 'clear-pathway' })}>Clear pathway selection</button>}
                  <button className="btn btn-primary" disabled={editingDisabled} onClick={suggest}>
                    {suggesting ? 'Suggesting pathways…' : 'Suggest pathways'}
                  </button>
                </div>
              </div>
              <SuggestionFeedback stage={feedbackStage} suggestion={suggestion} />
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

function SuggestionFeedback({ stage, suggestion }: {
  stage: PlanningStage; suggestion?: PlanningSuggestion
}): JSX.Element {
  const startedAt = suggestion?.status === 'running' ? suggestion.startedAt : undefined
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (startedAt === undefined) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [startedAt])

  const elapsed = startedAt === undefined ? 0 : Math.max(0, Math.floor((now - startedAt) / 1000))
  const duration = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`
  const subject = stage === 'hosts' ? 'host' : 'pathway'
  const added = suggestion?.status === 'complete' ? suggestion.addedIds.length : 0

  return (
    <div className="suggestion-feedback">
      <div role="status">
        {startedAt !== undefined && <div className="suggestion-progress">
          <div className="row wrap gap-sm suggestion-progress-heading">
            <strong>Generating {subject} suggestions</strong>
            <span className="hint mono" aria-hidden="true">{duration} elapsed</span>
          </div>
          <p className="hint">Waiting for the model to return options for this project.</p>
          <div className="suggestion-progress-track" role="progressbar" aria-label={`Generating ${subject} suggestions`}><span /></div>
        </div>}
        {suggestion?.status === 'complete' && <p className="hint suggestion-complete">
          <IconCheck size={16} />{added ? `${added} new ${subject} option${added === 1 ? '' : 's'} added` : `No new ${subject} options added`}
        </p>}
      </div>
      {suggestion?.status === 'failed' && <p className="form-error" role="alert">
        Could not suggest {stage}. {suggestion.message}
      </p>}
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
