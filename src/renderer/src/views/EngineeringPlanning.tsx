import { hostLabel } from '../i18n/display'
import { useI18n } from '../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { HostContext } from '@shared/domain'
import {
  availablePathways, effectiveHost, formatHost, hostKey,
  selectedHost, selectedPathway,
  type EngineeringDecision, type PathwayOption, type PlanningStage
} from '@shared/engineering'
import { HOST_PRESET_LIST } from '@shared/hosts'
import {
  analyzePathwayReactions,
  mergeUniqueReactions,
  referenceReactionToPathwayReaction
} from '@shared/pathwayAnalysis'
import type { MetabolicReference as MetabolicReferenceData, ReferenceReaction } from '@shared/metabolicReference'
import { getProvider, getProviderProfile } from '@shared/providers'
import { chatScopeForCampaign, type ChatViewContext } from '@shared/chat'
import { useStore, type PlanningSuggestion } from '../store/useStore'
import { useChatStore } from '../store/useChatStore'
import { IconBeaker, IconChat, IconCheck } from '../components/Icons'
import { Empty } from '../components/ui'
import { HostExplorer } from './HostExplorer'
import { MetabolicReference } from './MetabolicReference'
import { PathwayExplorer } from './PathwayExplorer'
import {
  builderRowToPathwayReaction,
  createDraftFromReference,
  emptyPathwayDraft,
  ManualPathwayBuilder,
  pathwayOptionToBuilderDraft,
  pathwayReactionToBuilderRow,
  type PathwayBuilderDraft
} from './ManualPathwayBuilder'
import { useAiContext } from '../hooks/useAiContext'

export function EngineeringPlanning({ stage }: { stage: PlanningStage }): JSX.Element {
  const { t, locale } = useI18n()
  const { snapshot, settings, setView, suggestOptions, planningSuggestions, workspaceTasks, runWorkspaceTask } = useStore()
  const campaign = snapshot?.campaign
  const currentHostOpt = campaign ? selectedHost(campaign) : undefined
  const currentPathwayOpt = campaign ? selectedPathway(campaign) : undefined
  const currentHostKey = campaign ? `${campaign.id}:${hostKey(effectiveHost(campaign))}` : ''
  const [pathwayDraft, setPathwayDraft] = useState<PathwayBuilderDraft>(() => emptyPathwayDraft())
  const [builderNote, setBuilderNote] = useState('')
  const builderSectionRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setPathwayDraft(emptyPathwayDraft())
    setBuilderNote('')
  }, [currentHostKey])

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

  const startEditingPathway = (option: PathwayOption) => {
    setPathwayDraft(pathwayOptionToBuilderDraft(option))
    setBuilderNote(t('builder.loadedForEditing', { title: option.title }))
    requestAnimationFrame(() => {
      builderSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }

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
                disabled={editingDisabled} saveError={error} onDecision={decide}
                onEditPathway={startEditingPathway} />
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
          <ManualPathwayStudio
            key={`${campaign.id}:${hostKey(host)}`}
            productTarget={campaign.productTarget}
            selectedPathwayId={pathwayId}
            disabled={editingDisabled}
            draft={pathwayDraft}
            statusNote={builderNote}
            builderRef={builderSectionRef}
            onDraftChange={setPathwayDraft}
            onStatusNote={setBuilderNote}
            onSave={decide}
          />
        </>
      )}
      {stage === 'pathways' && host.preset === 'agnostic' && <MetabolicReference productTarget={campaign.productTarget} />}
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

function ManualPathwayStudio({
  productTarget,
  selectedPathwayId,
  disabled,
  draft,
  statusNote,
  builderRef,
  onDraftChange,
  onStatusNote,
  onSave
}: {
  productTarget: string
  selectedPathwayId?: string
  disabled: boolean
  draft: PathwayBuilderDraft
  statusNote: string
  builderRef: React.RefObject<HTMLDivElement>
  onDraftChange: React.Dispatch<React.SetStateAction<PathwayBuilderDraft>>
  onStatusNote: (note: string) => void
  onSave: (decision: EngineeringDecision) => Promise<boolean>
}): JSX.Element {
  const { t } = useI18n()
  const draftReactions = useMemo(
    () => draft.reactions.map(builderRowToPathwayReaction),
    [draft.reactions]
  )

  const handleLoadAsDraft = (
    ref: Exclude<MetabolicReferenceData, { kind: 'enzyme' }>,
    selectedReactions: ReferenceReaction[]
  ) => {
    onDraftChange(createDraftFromReference(ref, selectedReactions, t('builder.defaultImportedLimitations')))
    onStatusNote(t('database.replacedBuilderDraft', { count: selectedReactions.length, name: ref.name }))
    requestAnimationFrame(() => {
      builderRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }

  const handleAddReactionsToDraft = (
    ref: Exclude<MetabolicReferenceData, { kind: 'enzyme' }>,
    selectedReactions: ReferenceReaction[]
  ) => {
    const incoming = selectedReactions.map((r) => referenceReactionToPathwayReaction(r, ref.id))
    const previewMerged = mergeUniqueReactions(draftReactions, incoming)

    onDraftChange((current) => {
      const existing = current.reactions.map(builderRowToPathwayReaction)
      const prevTopology = analyzePathwayReactions(existing)
      const merged = mergeUniqueReactions(existing, incoming)
      const nextRows = [
        ...current.reactions,
        ...merged.reactions.slice(existing.length).map((r) => pathwayReactionToBuilderRow(r, false))
      ]
      const topology = analyzePathwayReactions(merged.reactions)

      // Ensure the KEGG source citation is recorded if not already present.
      const hasUrl = current.citations.some((c) => c.url.trim() === ref.url)
      const nonEmptyCitations = current.citations.filter((c) => c.title.trim() || c.url.trim())
      const nextCitations = hasUrl
        ? current.citations
        : [
            ...nonEmptyCitations,
            { id: Date.now() + Math.floor(Math.random() * 1000), title: `KEGG ${ref.id}: ${ref.name}`, url: ref.url, note: '' }
          ]

      const autoSteps = !current.stepsCount.trim() || current.stepsCount.trim() === String(existing.length)
      const autoBasis = !current.stepBasis.trim() || (!!prevTopology.suggestedBasis && current.stepBasis.trim() === prevTopology.suggestedBasis)

      return {
        ...current,
        title: current.title.trim() ? current.title : `${ref.name} (${ref.id})`,
        evidence: current.title.trim() ? current.evidence : 'reported-other-host',
        summary: current.summary.trim()
          ? current.summary
          : (ref.description?.trim() || `${ref.name} (${ref.id})${topology.suggestedBasis ? ` — ${topology.suggestedBasis}` : ''}`),
        limitations: current.limitations.trim()
          ? current.limitations
          : t('builder.defaultImportedLimitations'),
        stepsCount: autoSteps ? String(merged.reactions.length) : current.stepsCount,
        stepBasis: autoBasis ? (topology.suggestedBasis || `${ref.id} (${merged.reactions.length})`) : current.stepBasis,
        citations: nextCitations.length ? nextCitations : current.citations,
        reactions: nextRows
      }
    })

    if (previewMerged.added > 0) {
      onStatusNote(
        previewMerged.skippedDuplicates > 0
          ? t('builder.appendedWithDuplicates', { added: previewMerged.added, skipped: previewMerged.skippedDuplicates })
          : t('database.appendedToBuilder', { count: previewMerged.added })
      )
    } else if (previewMerged.skippedDuplicates > 0) {
      onStatusNote(t('builder.allReactionsAlreadyInDraft'))
    }
  }

  const handleRemoveDraftReaction = (reactionId: string) => {
    const normalized = reactionId.trim().toUpperCase()
    onDraftChange((current) => ({
      ...current,
      reactions: current.reactions.filter((row) =>
        row.reactionId.trim().toUpperCase() !== normalized &&
        !row.name.trim().toUpperCase().startsWith(normalized)
      )
    }))
  }

  return (
    <section className="card pad-lg col gap-lg manual-pathway-studio" aria-labelledby="manual-pathway-studio-heading">
      <div className="card-head row wrap gap-sm">
        <div className="col gap-xs">
          <h2 className="card-title" id="manual-pathway-studio-heading">{t('builder.studioHeading')}</h2>
          <p className="hint">{t('builder.studioSubtitle')}</p>
        </div>
        <div className="row wrap gap-xs">
          {draft.editingOptionId && (
            <span className="badge warn">{t('builder.editingBadge')}</span>
          )}
          <span className={`badge${draft.reactions.length ? ' accent' : ''}`}>
            {t('builder.draftReactionCount', { count: draft.reactions.length })}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => builderRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          >
            {t('builder.jumpToBuilder')}
          </button>
        </div>
      </div>

      <MetabolicReference
        embedded
        disabled={disabled}
        productTarget={productTarget}
        draftReactions={draftReactions}
        hasDraftContent={draft.reactions.length > 0 || !!draft.title.trim() || !!draft.summary.trim()}
        onLoadAsDraft={handleLoadAsDraft}
        onAddReactionsToDraft={handleAddReactionsToDraft}
        onRemoveDraftReaction={handleRemoveDraftReaction}
      />

      <div ref={builderRef} className="manual-pathway-divider">
        <ManualPathwayBuilder
          draft={draft}
          selectedPathwayId={selectedPathwayId}
          disabled={disabled}
          statusNote={statusNote}
          onChange={onDraftChange}
          onReset={() => {
            onDraftChange(emptyPathwayDraft())
            onStatusNote('')
          }}
          onSave={onSave}
        />
      </div>
    </section>
  )
}
