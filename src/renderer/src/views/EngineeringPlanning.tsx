import { hostLabel } from '../i18n/display'
import { useI18n } from '../i18n'
import { useEffect, useState } from 'react'
import type { HostContext } from '@shared/domain'
import {
  availablePathways, effectiveHost, formatHost, hostKey, PATHWAY_EVIDENCE,
  selectedHost, selectedPathway,
  type EngineeringDecision, type PathwayDraft, type PlanningStage
} from '@shared/engineering'
import { HOST_PRESET_LIST } from '@shared/hosts'
import { getProvider, getProviderProfile } from '@shared/providers'
import { chatScopeForCampaign, type ChatViewContext } from '@shared/chat'
import { pathwayDraftSchema } from '@shared/validation'
import { useStore, type PlanningSuggestion } from '../store/useStore'
import { useChatStore } from '../store/useChatStore'
import { IconBeaker, IconChat, IconCheck } from '../components/Icons'
import { Empty } from '../components/ui'
import { HostExplorer } from './HostExplorer'
import { MetabolicReference } from './MetabolicReference'
import { PathwayExplorer } from './PathwayExplorer'
import { useAiContext } from '../hooks/useAiContext'

export function EngineeringPlanning({ stage }: { stage: PlanningStage }): JSX.Element {
  const { t, locale } = useI18n()
  const { snapshot, settings, setView, suggestOptions, planningSuggestions, workspaceTasks, runWorkspaceTask } = useStore()
  const campaign = snapshot?.campaign
  const currentHostOpt = campaign ? selectedHost(campaign) : undefined
  const currentPathwayOpt = campaign ? selectedPathway(campaign) : undefined
  useAiContext(
    campaign
      ? {
          subView: stage,
          ...(currentHostOpt ? { selectedHostOptionId: currentHostOpt.id } : {}),
          ...(currentPathwayOpt ? { selectedPathwayId: currentPathwayOpt.id } : {}),
          summary:
            stage === 'hosts'
              ? `Host selection (${formatHost(effectiveHost(campaign))})`
              : `Pathways (${currentPathwayOpt?.title ?? 'none selected'})`
        }
      : { subView: stage, summary: `Engineering planning (${stage})` }
  )
  if (!campaign) return (
    <div className="page col gap-lg">
      {stage === 'pathways' && <MetabolicReference />}
      <Empty title={t('planning.chooseAResearchProject')} />
    </div>
  )

  const host = effectiveHost(campaign)
  const hostOption = selectedHost(campaign)
  const hosts = campaign.engineering?.hosts ?? []
  const pathways = availablePathways(campaign)
  const pathwayId = selectedPathway(campaign)?.id
  const requests = planningSuggestions[campaign.id]
  const otherStage = stage === 'hosts' ? 'pathways' : 'hosts'
  const activeStage = requests?.[stage]?.status === 'running' ? stage
    : requests?.[otherStage]?.status === 'running' ? otherStage : undefined
  const feedbackStage = activeStage ?? stage
  const suggestion = requests?.[feedbackStage]
  const suggesting = activeStage === stage
  const taskKey = `planning:${campaign.id}`
  const task = workspaceTasks.get(taskKey)
  const busy = task?.status === 'running'
  const error = task?.status === 'failed' && task.view === stage ? task.message : ''
  const editingDisabled = busy || !!activeStage || campaign.status === 'running'

  const decide = (decision: EngineeringDecision): Promise<boolean> => {
    if (editingDisabled) return Promise.resolve(false)
    return runWorkspaceTask(taskKey, { view: stage, campaignId: campaign.id, labelKey: 'planning.updatingThePlan' },
      () => window.api.updateEngineeringPlan(campaign.id, decision))
  }
  const suggest = () => {
    if (!editingDisabled) void suggestOptions(campaign.id, stage)
  }

  const askAiRecommend = (targetStage: PlanningStage) => {
    const chat = useChatStore.getState()
    chat.setOpen(true)
    chat.setPanelMode('chat')
    chat.unlockContext()

    const llm = settings?.llm
    const configured = settings?.assistant?.model ?? llm?.chatModel
    const activeRef = configured?.model?.trim() ? configured : llm?.tiers.highTier
    const acct = activeRef ? llm?.providers[activeRef.provider] : undefined
    const profile = getProviderProfile(acct, activeRef?.profileId)
    const hasKey = Boolean(
      activeRef &&
      acct?.enabled &&
      profile &&
      (profile.apiKey.trim() || getProvider(activeRef.provider)?.requiresApiKey === false)
    )
    if (!hasKey) return

    const scopeId = chatScopeForCampaign(campaign.id)
    const status = chat.streamStatusByScope[scopeId]
    const msgs = chat.messagesByScope[scopeId] ?? []
    if ((status && status.phase !== 'idle') || msgs.some((m) => m.status === 'streaming')) return

    const ctx: ChatViewContext = {
      view: targetStage,
      campaignId: campaign.id,
      subView: targetStage,
      ...(hostOption ? { selectedHostOptionId: hostOption.id } : {}),
      ...(currentPathwayOpt ? { selectedPathwayId: currentPathwayOpt.id } : {}),
      summary:
        targetStage === 'hosts'
          ? `Host selection (${formatHost(host)})`
          : `Pathways (${currentPathwayOpt?.title ?? 'none selected'})`
    }
    const prompt = t(targetStage === 'hosts' ? 'chat.prompt.recommendHost' : 'chat.prompt.recommendPathway')
    void chat.sendMessage(prompt, ctx, {
      locale,
      useTools: settings?.assistant?.enableTools ?? true,
      effort: settings?.assistant?.effort
    })
  }

  return (
    <div className="page col gap-lg engineering-planning">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{campaign.title}</div>
          <h1>{stage === 'hosts' ? t('common.chooseAHost') : t('planning.compareSynthesisPathways')}</h1>
          <p className="muted">
            {stage === 'hosts'
              ? t('planning.compareHostFitStrainBackgroundAnd')
              : t('planning.hostComparePathwayEvidence', { host: hostLabel(t, host) })}
          </p>
        </div>
        <div className="row wrap gap-sm">
          <button className="btn" onClick={() => setView(stage === 'hosts' ? 'pathways' : 'hosts')}>
            {stage === 'hosts' ? t('planning.comparePathways') : t('planning.changeHost')}
          </button>
          {stage === 'pathways' && host.preset !== 'agnostic' && pathwayId &&
            <button className="btn btn-primary" onClick={() => setView('literature-research')}>{t('literature.openResearchStep')}</button>}
        </div>
      </div>

      {error && <div className="form-error" role="alert">{error}</div>}
      {busy && <div className="hint" role="status">{t('planning.updatingPlanInProgress')}</div>}
      {campaign.status === 'running' && <p className="hint">{t('planning.pauseResearchToChangeTheHost')}</p>}

      {stage === 'hosts' ? (
        <>
          <section className="card pad-lg">
            <div className="card-head row wrap gap-sm">
              <div className="col gap-sm">
                <h2 className="card-title">{t('planning.hostOptions')}</h2>
                <div className="hint row wrap gap-sm">
                  {host.preset === 'agnostic' ? t('planning.noHostSelected') : <>
                    <span className="host-is-selected"><IconCheck size={14} />{' '}{t('planning.currentHost')}</span>
                    <strong>{hostLabel(t, host)}</strong>
                    {!hostOption && <span>{t('planning.fromProjectBrief')}</span>}
                  </>}
                </div>
              </div>
              <div className="row wrap gap-sm">
                <button type="button" className="btn" onClick={() => askAiRecommend('hosts')}>
                  <IconChat size={14} />{' '}{t('planning.aiRecommendHost')}
                </button>
                <button className="btn btn-primary" disabled={editingDisabled} onClick={suggest}>
                  {suggesting ? t('planning.suggestingHosts') : suggestion?.status === 'failed' ? t('planning.retryHostSuggestions') : t('planning.suggestHosts')}
                </button>
              </div>
            </div>
            <SuggestionFeedback stage={feedbackStage} suggestion={suggestion} />
            {hosts.length > 0 ? (
              <HostExplorer hosts={hosts} selectedId={hostOption?.id} disabled={editingDisabled}
                addedIds={requests?.hosts?.status === 'complete' ? requests.hosts.addedIds : undefined}
                onSelect={(optionId) => void decide({ action: 'select-host', optionId })} />
            ) : !suggesting && (
              <div className="host-empty">
                <Empty icon={<IconBeaker size={24} />} title={t('planning.noCandidateHostsYet')}
                  hint={t('planning.requestSuggestionsForThisProjectOr')}
                  action={
                    <div className="row wrap gap-sm">
                      <button type="button" className="btn btn-primary" onClick={() => askAiRecommend('hosts')}>
                        <IconChat size={14} />{' '}{t('planning.aiRecommendHost')}
                      </button>
                      <button type="button" className="btn" disabled={editingDisabled} onClick={suggest}>
                        {t('planning.suggestHosts')}
                      </button>
                    </div>
                  } />
              </div>
            )}
          </section>
          <HostEditor key={hostOption?.id ?? 'brief'} host={host} disabled={editingDisabled} onSave={decide} />
        </>
      ) : host.preset === 'agnostic' ? (
        <>
          <SuggestionFeedback stage={feedbackStage} suggestion={suggestion} />
          <Empty title={t('planning.chooseAHostToComparePathways')}
            action={
              <div className="row wrap gap-sm">
                <button className="btn btn-primary" onClick={() => setView('hosts')}>{t('planning.chooseHost')}</button>
                <button type="button" className="btn" onClick={() => askAiRecommend('hosts')}>
                  <IconChat size={14} />{' '}{t('planning.aiRecommendHost')}
                </button>
              </div>
            } />
        </>
      ) : (
        <>
          <section className="card pad-lg col gap-md">
            <div>
              <div className="card-head row wrap gap-sm">
                <h2 className="card-title">{t('planning.pathwayOptions')}</h2>
                <div className="row wrap gap-sm">
                  {pathwayId && <button className="btn" disabled={editingDisabled}
                    onClick={() => void decide({ action: 'clear-pathway' })}>{t('planning.clearPathwaySelection')}</button>}
                  <button type="button" className="btn" onClick={() => askAiRecommend('pathways')}>
                    <IconChat size={14} />{' '}{t('planning.aiRecommendPathway')}
                  </button>
                  <button className="btn btn-primary" disabled={editingDisabled} onClick={suggest}>
                    {suggesting ? t('planning.suggestingPathways') : t('planning.suggestPathways')}
                  </button>
                </div>
              </div>
              <SuggestionFeedback stage={feedbackStage} suggestion={suggestion} />
            </div>
            {pathways.length > 0 ? (
              <PathwayExplorer key={hostKey(host)} pathways={pathways} selectedId={pathwayId}
                disabled={editingDisabled} saveError={error} onDecision={decide} />
            ) : (
              <Empty title={t('planning.noPathwaysListedForThisHost')} hint={t('planning.addAPathwayOrRequestModel')}
                action={
                  <div className="row wrap gap-sm">
                    <button type="button" className="btn btn-primary" onClick={() => askAiRecommend('pathways')}>
                      <IconChat size={14} />{' '}{t('planning.aiRecommendPathway')}
                    </button>
                    <button type="button" className="btn" disabled={editingDisabled} onClick={suggest}>
                      {t('planning.suggestPathways')}
                    </button>
                  </div>
                } />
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
  const { t } = useI18n()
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
  const subject = t(stage === 'hosts' ? 'planning.hostSubject' : 'planning.pathwaySubject')
  const added = suggestion?.status === 'complete' ? suggestion.addedIds.length : 0

  return (
    <div className="suggestion-feedback">
      <div role="status">
        {startedAt !== undefined && <div className="suggestion-progress">
          <div className="row wrap gap-sm suggestion-progress-heading">
            <strong>{t('planning.generatingSuggestions', { stage: subject })}</strong>
            <span className="hint mono" aria-hidden="true">{t('planning.elapsed', { elapsed: duration })}</span>
          </div>
          <p className="hint">{t('planning.waitingForTheModelToReturn')}</p>
          <div className="suggestion-progress-track" role="progressbar" aria-label={t('planning.generatingSuggestions', { stage: subject })}><span /></div>
        </div>}
        {suggestion?.status === 'complete' && <p className="hint suggestion-complete">
          <IconCheck size={16} />{added ? t('planning.optionsAdded', { count: added, stage: subject }) : t('planning.noNewOptionsAdded', { stage: subject })}
        </p>}
      </div>
      {suggestion?.status === 'failed' && <p className="form-error" role="alert">{t('planning.couldNotSuggest', { stage: subject, error: suggestion.message })}</p>}
    </div>
  )
}

function HostEditor({ host, disabled, onSave }: {
  host: HostContext; disabled: boolean; onSave: (decision: EngineeringDecision) => Promise<boolean>
}): JSX.Element {
  const { t } = useI18n()
  const [draft, setDraft] = useState(host)
  return (
    <details className="card advanced">
      <summary>{t('planning.specifyAHostManually')}</summary>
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
            <label htmlFor="plan-host-preset">{t('common.host')}</label>
            <select id="plan-host-preset" required value={draft.preset === 'agnostic' ? '' : draft.preset}
              onChange={(e) => setDraft({ preset: (e.target.value || 'agnostic') as HostContext['preset'] })}>
              <option value="" disabled>{t('planning.chooseHostPlaceholder')}</option>
              {HOST_PRESET_LIST.filter((preset) => preset.id !== 'agnostic').map((preset) => (
                <option value={preset.id} key={preset.id}>{preset.id === 'custom' ? t('host.custom') : preset.name}</option>
              ))}
            </select>
          </div>
          {draft.preset === 'custom' && <div className="field">
            <label htmlFor="plan-host-name">{t('planning.organismName')}</label>
            <input id="plan-host-name" required value={draft.customName ?? ''} onChange={(e) => setDraft({ ...draft, customName: e.target.value })} />
          </div>}
          <div className="field">
            <label htmlFor="plan-host-strain">{t('planning.strainBackground')}</label>
            <input id="plan-host-strain" value={draft.strainBackground ?? ''} onChange={(e) => setDraft({ ...draft, strainBackground: e.target.value })} />
          </div>
        </div>
        {draft.preset !== 'agnostic' && <p className="hint">{t(`host.strengths.${draft.preset}`)}</p>}
        <div className="field">
          <label htmlFor="plan-host-notes">{t('planning.selectionRationaleAndHostNotes')}</label>
          <textarea id="plan-host-notes" rows={2} value={draft.notes ?? ''} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
        </div>
        <div><button className="btn btn-primary" type="submit" disabled={disabled || draft.preset === 'agnostic'}>{t('planning.saveHostSelection')}</button></div>
      </form>
    </details>
  )
}

function PathwayEditor({ disabled, onSave }: {
  disabled: boolean; onSave: (decision: EngineeringDecision) => Promise<boolean>
}): JSX.Element {
  const { t } = useI18n()
  const [evidence, setEvidence] = useState<PathwayDraft['evidence']>('unknown')
  const [error, setError] = useState('')
  return (
    <details className="card advanced">
      <summary>{t('planning.addAPathwayManually')}</summary>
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
          <PlanField name="title" label={t('planning.pathwayName')} required />
          <div className="field">
            <label htmlFor="pathway-evidence">{t('planning.evidenceStatus')}</label>
            <select id="pathway-evidence" value={evidence} onChange={(e) => setEvidence(e.target.value as PathwayDraft['evidence'])}>
              {PATHWAY_EVIDENCE.map((status) => <option value={status} key={status}>{t(`pathwayEvidence.${status}`)}</option>)}
            </select>
          </div>
          <PlanField name="summary" label={t('planning.routeConceptAndStartingMaterial')} required multiline />
          <PlanField name="limitations" label={t('planning.tradeoffsAndEvidenceGaps')} required multiline />
        </div>
        <fieldset className="card grid grid-2">
          <legend>{t('planning.reactionSteps')}</legend>
          <PlanField name="steps" label={t('planning.numberOfSteps')} type="number" />
          <PlanField name="stepBasis" label={t('planning.startEndAndCountingConvention')} />
        </fieldset>
        <div className="grid grid-2">
          <PlanField name="reference" label={t('planning.referenceTitleOrDoi')} />
          <PlanField name="referenceUrl" label={t('planning.referenceUrl')} type="url" />
        </div>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div><button className="btn btn-primary" type="submit" disabled={disabled}>{t('planning.addToComparison')}</button></div>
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
