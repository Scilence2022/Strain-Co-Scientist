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
import { studiesOfProject } from '@shared/studyTree'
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

type PathwayTab = 'options' | 'builder' | 'database'

export function EngineeringPlanning({ stage }: { stage: PlanningStage }): JSX.Element {
  const { t, locale } = useI18n()
  const { projects, selectedProjectId, campaigns, snapshot, settings, setView, suggestOptions, planningSuggestions, workspaceTasks, runWorkspaceTask } = useStore()
  // The plan is the project's: it is chosen here once and every study of the project shares it.
  const project = projects.find((item) => item.id === selectedProjectId)
  const currentHostOpt = project ? selectedHost(project) : undefined
  const currentPathwayOpt = project ? selectedPathway(project) : undefined
  const currentHostKey = project ? `${project.id}:${hostKey(effectiveHost(project))}` : ''
  const [pathwayTab, setPathwayTab] = useState<PathwayTab>('options')
  const [pathwayDraft, setPathwayDraft] = useState<PathwayBuilderDraft>(() => emptyPathwayDraft())
  const [builderNote, setBuilderNote] = useState('')
  const tabRefs = useRef<Partial<Record<PathwayTab, HTMLButtonElement | null>>>({})

  const activePathwayTab: PathwayTab =
    project && effectiveHost(project).preset === 'agnostic' && pathwayTab === 'builder'
      ? 'options'
      : pathwayTab

  const selectPathwayTab = (next: PathwayTab, focusTab = false) => {
    setPathwayTab(next)
    requestAnimationFrame(() => {
      const el = tabRefs.current[next]
      if (focusTab) el?.focus()
      el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }

  useEffect(() => {
    setPathwayDraft(emptyPathwayDraft())
    setBuilderNote('')
    setPathwayTab('options')
  }, [currentHostKey])

  const draftReactions = useMemo(
    () => pathwayDraft.reactions.map(builderRowToPathwayReaction),
    [pathwayDraft.reactions]
  )

  useAiContext(
    project
      ? {
          subView: stage === 'pathways' ? activePathwayTab : stage,
          ...(currentHostOpt ? { selectedHostOptionId: currentHostOpt.id } : {}),
          ...(currentPathwayOpt ? { selectedPathwayId: currentPathwayOpt.id } : {}),
          summary:
            stage === 'hosts'
              ? `Host selection (${formatHost(effectiveHost(project))})`
              : `Pathways — ${activePathwayTab} (${currentPathwayOpt?.title ?? 'none selected'})`
        }
      : { subView: stage, summary: `Engineering planning (${stage})` }
  )
  if (!project) return (
    <div className="page col gap-lg">
      {stage === 'pathways' && <MetabolicReference />}
      <Empty title={t('planning.chooseAResearchProject')} />
    </div>
  )

  const startEditingPathway = (option: PathwayOption) => {
    setPathwayDraft(pathwayOptionToBuilderDraft(option))
    setBuilderNote(t('builder.loadedForEditing', { title: option.title }))
    selectPathwayTab('builder')
  }

  const handleLoadAsDraft = (
    ref: Exclude<MetabolicReferenceData, { kind: 'enzyme' }>,
    selectedReactions: ReferenceReaction[]
  ) => {
    setPathwayDraft(createDraftFromReference(ref, selectedReactions, t('builder.defaultImportedLimitations')))
    setBuilderNote(t('database.replacedBuilderDraft', { count: selectedReactions.length, name: ref.name }))
    selectPathwayTab('builder')
  }

  const handleAddReactionsToDraft = (
    ref: Exclude<MetabolicReferenceData, { kind: 'enzyme' }>,
    selectedReactions: ReferenceReaction[]
  ) => {
    const incoming = selectedReactions.map((r) => referenceReactionToPathwayReaction(r, ref.id))
    const previewMerged = mergeUniqueReactions(draftReactions, incoming)

    setPathwayDraft((current) => {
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
      setBuilderNote(
        previewMerged.skippedDuplicates > 0
          ? t('builder.appendedWithDuplicates', { added: previewMerged.added, skipped: previewMerged.skippedDuplicates })
          : t('database.appendedToBuilder', { count: previewMerged.added })
      )
    } else if (previewMerged.skippedDuplicates > 0) {
      setBuilderNote(t('builder.allReactionsAlreadyInDraft'))
    }
  }

  const handleRemoveDraftReaction = (reactionId: string) => {
    const normalized = reactionId.trim().toUpperCase()
    setPathwayDraft((current) => ({
      ...current,
      reactions: current.reactions.filter((row) =>
        row.reactionId.trim().toUpperCase() !== normalized &&
        !row.name.trim().toUpperCase().startsWith(normalized)
      )
    }))
  }

  const host = effectiveHost(project)
  const hostOption = selectedHost(project)
  const hosts = project.engineering?.hosts ?? []
  const pathways = availablePathways(project)
  const pathwayId = selectedPathway(project)?.id
  const requests = planningSuggestions[project.id]
  const otherStage = stage === 'hosts' ? 'pathways' : 'hosts'
  const activeStage = requests?.[stage]?.status === 'running' ? stage
    : requests?.[otherStage]?.status === 'running' ? otherStage : undefined
  const feedbackStage = activeStage ?? stage
  const suggestion = requests?.[feedbackStage]
  const suggesting = activeStage === stage
  const taskKey = `planning:${project.id}`
  const task = workspaceTasks.get(taskKey)
  const busy = task?.status === 'running'
  const error = task?.status === 'failed' && task.view === stage ? task.message : ''
  // A running study keeps reading the project's plan, so the plan waits for it.
  const projectRunning = studiesOfProject(campaigns, project.id).some((study) => study.status === 'running')
  const editingDisabled = busy || !!activeStage || projectRunning

  const decide = (decision: EngineeringDecision): Promise<boolean> => {
    if (editingDisabled) return Promise.resolve(false)
    return runWorkspaceTask(taskKey, { view: stage, projectId: project.id, labelKey: 'planning.updatingThePlan' },
      () => window.api.updateEngineeringPlan(project.id, decision))
  }
  const suggest = () => {
    if (!editingDisabled) void suggestOptions(project.id, stage)
  }

  const askAiRecommend = (targetStage: PlanningStage) => {
    const chat = useChatStore.getState()
    chat.setOpen(true)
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

    // The plan is the project's; the conversation stays with the study in view, when there is one.
    const studyId = snapshot?.campaign.id ?? null
    const scopeId = chatScopeForCampaign(studyId)
    const activeConvId = chat.activeConversationIdByScope[scopeId]
    const activeStatus = activeConvId ? chat.streamStatusByConversation[activeConvId] : undefined
    const activeMsgs = activeConvId ? (chat.messagesByConversation[activeConvId] ?? []) : []
    const activeBusy = Boolean(
      (activeStatus && activeStatus.phase !== 'idle') || activeMsgs.some((m) => m.status === 'streaming')
    )

    const ctx: ChatViewContext = {
      view: targetStage,
      campaignId: studyId,
      projectId: project.id,
      subView: targetStage,
      ...(hostOption ? { selectedHostOptionId: hostOption.id } : {}),
      ...(currentPathwayOpt ? { selectedPathwayId: currentPathwayOpt.id } : {}),
      summary:
        targetStage === 'hosts'
          ? `Host selection (${formatHost(host)})`
          : `Pathways (${currentPathwayOpt?.title ?? 'none selected'})`
    }
    const prompt = t(targetStage === 'hosts' ? 'chat.prompt.recommendHost' : 'chat.prompt.recommendPathway')
    void (async () => {
      let targetConversationId = activeConvId ?? undefined
      if (activeBusy || !targetConversationId) {
        const created = await chat.createConversation(scopeId)
        targetConversationId = created?.id
      }
      await chat.sendMessage(prompt, ctx, {
        conversationId: targetConversationId,
        locale,
        useTools: settings?.assistant?.enableTools ?? true,
        effort: settings?.assistant?.effort
      })
    })()
  }

  const saveFromBuilder = async (decision: EngineeringDecision): Promise<boolean> => {
    const ok = await decide(decision)
    if (ok) selectPathwayTab('options')
    return ok
  }

  const pathwayTabs: { id: PathwayTab; label: string; count?: number; highlight?: boolean }[] =
    host.preset === 'agnostic'
      ? [
          { id: 'options', label: t('planning.tabs.options') },
          { id: 'database', label: t('planning.tabs.database') }
        ]
      : [
          { id: 'options', label: t('planning.tabs.options'), count: pathways.length },
          {
            id: 'builder',
            label: t('planning.tabs.builder'),
            count: pathwayDraft.reactions.length > 0 ? pathwayDraft.reactions.length : undefined,
            highlight: !!pathwayDraft.editingOptionId
          },
          { id: 'database', label: t('planning.tabs.database') }
        ]

  const hasDraftContent = pathwayDraft.reactions.length > 0 || !!pathwayDraft.title.trim() || !!pathwayDraft.summary.trim()

  return (
    <div className="page col gap-lg engineering-planning">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{project.title}</div>
          <h1>{stage === 'hosts' ? t('common.chooseAHost') : t('planning.compareSynthesisPathways')}</h1>
          <p className="muted">
            {stage === 'hosts'
              ? t('planning.compareHostFitStrainBackgroundAnd')
              : t('planning.hostComparePathwayEvidence', { host: hostLabel(t, host) })}
          </p>
          <p className="hint">{t('planning.sharedByEveryStudy')}</p>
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
      {projectRunning && <p className="hint">{t('planning.pauseResearchToChangeTheHost')}</p>}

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
      ) : (
        <>
          <div
            className="tabs pathway-tabs"
            role="tablist"
            aria-label={t('planning.pathwaySections')}
            onKeyDown={(event) => {
              const index = pathwayTabs.findIndex((item) => item.id === activePathwayTab)
              const offsets: Record<string, number> = {
                ArrowLeft: index - 1,
                ArrowRight: index + 1,
                Home: 0,
                End: pathwayTabs.length - 1
              }
              const nextIndex = offsets[event.key]
              if (nextIndex === undefined) return
              event.preventDefault()
              const target = pathwayTabs[(nextIndex + pathwayTabs.length) % pathwayTabs.length]
              selectPathwayTab(target.id, true)
            }}
          >
            {pathwayTabs.map((item) => {
              const isSelected = activePathwayTab === item.id
              return (
                <button
                  key={item.id}
                  ref={(el) => { tabRefs.current[item.id] = el }}
                  type="button"
                  id={`pathway-tab-${item.id}`}
                  role="tab"
                  aria-selected={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  className={`tab${isSelected ? ' active' : ''}`}
                  onClick={() => selectPathwayTab(item.id)}
                >
                  {item.label}
                  {item.count !== undefined && <span className="tab-count">{item.count}</span>}
                  {item.highlight && <span className="tab-dot" aria-label={t('builder.editingBadge')} />}
                </button>
              )
            })}
          </div>

          <div className="pathway-tab-panels">
            <div role="tabpanel" aria-labelledby="pathway-tab-options" hidden={activePathwayTab !== 'options'}>
              {host.preset === 'agnostic' ? (
                <section className="card pad-lg col gap-md">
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
                </section>
              ) : (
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
              )}
            </div>

            {host.preset !== 'agnostic' && (
              <div role="tabpanel" aria-labelledby="pathway-tab-builder" hidden={activePathwayTab !== 'builder'}>
                <section className="card pad-lg col gap-md manual-pathway-studio">
                  <div className="card-head row wrap gap-sm">
                    <div className="col gap-xs">
                      <h2 className="card-title">{t('builder.studioHeading')}</h2>
                      <p className="hint">{t('builder.studioSubtitle')}</p>
                    </div>
                    <div className="row wrap gap-xs">
                      {pathwayDraft.editingOptionId && (
                        <span className="badge warn">{t('builder.editingBadge')}</span>
                      )}
                      <span className={`badge${pathwayDraft.reactions.length ? ' accent' : ''}`}>
                        {t('builder.draftReactionCount', { count: pathwayDraft.reactions.length })}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => selectPathwayTab('database')}
                      >
                        {t('builder.openDatabaseTab')}
                      </button>
                    </div>
                  </div>
                  <ManualPathwayBuilder
                    key={`${project.id}:${hostKey(host)}`}
                    draft={pathwayDraft}
                    selectedPathwayId={pathwayId}
                    disabled={editingDisabled}
                    statusNote={builderNote}
                    onChange={setPathwayDraft}
                    onReset={() => {
                      setPathwayDraft(emptyPathwayDraft())
                      setBuilderNote('')
                    }}
                    onSave={saveFromBuilder}
                  />
                </section>
              </div>
            )}

            <div role="tabpanel" aria-labelledby="pathway-tab-database" hidden={activePathwayTab !== 'database'}>
              <section className="card pad-lg col gap-md">
                {host.preset !== 'agnostic' && (
                  <div className="row wrap gap-sm" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <div className="row wrap gap-xs">
                      {pathwayDraft.editingOptionId && (
                        <span className="badge warn">{t('builder.editingBadge')}</span>
                      )}
                      <span className={`badge${pathwayDraft.reactions.length ? ' accent' : ''}`}>
                        {t('builder.draftReactionCount', { count: pathwayDraft.reactions.length })}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => selectPathwayTab('builder')}
                    >
                      {t('builder.openBuilderTab')}
                    </button>
                  </div>
                )}
                <MetabolicReference
                  embedded
                  disabled={editingDisabled}
                  productTarget={project.productTarget}
                  draftReactions={host.preset !== 'agnostic' ? draftReactions : undefined}
                  hasDraftContent={host.preset !== 'agnostic' ? hasDraftContent : false}
                  onLoadAsDraft={host.preset !== 'agnostic' ? handleLoadAsDraft : undefined}
                  onAddReactionsToDraft={host.preset !== 'agnostic' ? handleAddReactionsToDraft : undefined}
                  onRemoveDraftReaction={host.preset !== 'agnostic' ? handleRemoveDraftReaction : undefined}
                />
              </section>
            </div>
          </div>
        </>
      )}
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
