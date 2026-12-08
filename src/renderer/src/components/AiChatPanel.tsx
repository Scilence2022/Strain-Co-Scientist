import { useEffect, useMemo, useRef, useState } from 'react'
import { chatScopeForCampaign, type ChatMessage, type ChatViewContext, type ChatViewKey } from '@shared/chat'
import { DEFAULT_ASSISTANT_SETTINGS, type AppSettings, type AssistantEffort, type ModelRef } from '@shared/domain'
import { getProvider, getProviderProfile } from '@shared/providers'
import { useI18n, type MessageKey } from '../i18n'
import { modelProviderLabel } from '../i18n/display'
import { destinations } from '../navigation'
import { useStore } from '../store/useStore'
import { useChatStore } from '../store/useChatStore'
import { useEffectiveAiContext } from '../hooks/useAiContext'
import { ChatActionCard } from './ChatActionCard'
import { ChatMarkdown } from './ChatMarkdown'
import {
  IconChat,
  IconCheck,
  IconClose,
  IconCopy,
  IconDownload,
  IconLock,
  IconRefresh,
  IconSend,
  IconSettings,
  IconStop,
  IconTool,
  IconTrash,
  IconUnlock
} from './Icons'

const EFFORT_OPTIONS: AssistantEffort[] = ['low', 'medium', 'high', 'max']

function sameRef(a?: ModelRef, b?: ModelRef): boolean {
  return Boolean(a && b && a.provider === b.provider && a.profileId === b.profileId && a.model === b.model)
}

function viewTitleKey(view: ChatViewKey): MessageKey {
  return destinations.find((d) => d.key === view)?.label ?? 'common.settings'
}

function quickPromptKeys(ctx: ChatViewContext): MessageKey[] {
  if (!ctx.campaignId) {
    return ['chat.prompt.workspaceOverview', 'chat.prompt.summarizeModule']
  }
  if (ctx.selectedDesignId) {
    return ['chat.prompt.explainFocusedDesign', 'chat.prompt.compareTopDesigns', 'chat.prompt.summarizeModule']
  }
  switch (ctx.view) {
    case 'hosts':
      return ['chat.prompt.recommendHost', 'chat.prompt.hostSelection', 'chat.prompt.summarizeModule']
    case 'pathways':
      return ['chat.prompt.recommendPathway', 'chat.prompt.pathwayBottlenecks', 'chat.prompt.summarizeModule']
    case 'tournament':
      return ['chat.prompt.tournamentWhy', 'chat.prompt.compareTopDesigns']
    case 'experiments':
      return ['chat.prompt.experimentNext', 'chat.prompt.summarizeModule']
    case 'overview':
      return ['chat.prompt.roadmapGaps', 'chat.prompt.summarizeModule']
    case 'literature':
    case 'literature-research':
      return ['chat.prompt.literatureGaps', 'chat.prompt.summarizeModule']
    case 'knowledge':
      return ['chat.prompt.knowledgeGaps', 'chat.prompt.summarizeModule']
    case 'monitor':
      return ['chat.prompt.monitorBottlenecks', 'chat.prompt.summarizeModule']
    case 'proximity':
      return ['chat.prompt.diversityClusters', 'chat.prompt.compareTopDesigns']
    case 'expert':
      return ['chat.prompt.expertGuidance', 'chat.prompt.summarizeModule']
    case 'designs':
      return ['chat.prompt.compareTopDesigns', 'chat.prompt.summarizeModule']
    default:
      return ['chat.prompt.summarizeModule', 'chat.prompt.compareTopDesigns']
  }
}

function contextSignature(ctx?: ChatViewContext): string {
  if (!ctx) return ''
  return `${ctx.view}|${ctx.subView ?? ''}|${ctx.selectedDesignId ?? ''}`
}

function formatTranscriptMarkdown(scopeTitle: string, messages: ChatMessage[]): string {
  const lines = [`# ${scopeTitle} — AI Research Assistant Transcript`, '']
  for (const msg of messages) {
    lines.push(`## ${msg.role === 'user' ? 'Scientist' : 'AI Research Assistant'}`)
    if (msg.model) lines.push(`*Model: ${msg.model}*`, '')
    lines.push(msg.content || '', '')
    if (msg.toolTraces?.length) {
      lines.push('**Tool lookups:**')
      for (const tr of msg.toolTraces) {
        lines.push(`- \`${tr.tool}\` (${tr.status}${tr.durationMs !== undefined ? `, ${tr.durationMs}ms` : ''}): ${tr.summary}`)
      }
      lines.push('')
    }
    if (msg.citations?.length) {
      lines.push('**Citation checks:**')
      for (const cit of msg.citations) {
        lines.push(`- [${cit.status}] ${cit.canonicalTitle || cit.title}${cit.doi ? ` (DOI: ${cit.doi})` : ''}`)
      }
      lines.push('')
    }
  }
  return lines.join('\n')
}

export function AiChatPanel(): JSX.Element {
  const { t, locale, number } = useI18n()
  const { snapshot, settings, setSettings, view, settingsTab, openSettings } = useStore()
  const onAssistantSettings = view === 'settings' && settingsTab === 'assistant'
  const goToAssistantSettings = () => {
    openSettings('assistant')
    requestAnimationFrame(() => {
      document.querySelector('.main')?.scrollTo({ top: 0, behavior: 'smooth' })
      document.getElementById('settings-tab-assistant')?.focus()
    })
  }
  const {
    open,
    messagesByScope,
    loadedScopes,
    streamStatusByScope,
    busyActions,
    error,
    clearError,
    setOpen,
    lockContext,
    unlockContext,
    loadMessages,
    sendMessage,
    cancelStream,
    clearMessages,
    executeAction,
    dismissAction
  } = useChatStore()
  const { live, effective, isLocked } = useEffectiveAiContext()
  const [draft, setDraft] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [toolsEnabled, setToolsEnabled] = useState<boolean>(() => settings?.assistant?.enableTools ?? true)
  const [effortOverride, setEffortOverride] = useState<AssistantEffort>(
    () => settings?.assistant?.effort ?? DEFAULT_ASSISTANT_SETTINGS.effort
  )
  const listRef = useRef<HTMLDivElement>(null)
  const modelPickerRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)

  useEffect(() => {
    setToolsEnabled(settings?.assistant?.enableTools ?? true)
  }, [settings?.assistant?.enableTools])

  useEffect(() => {
    setEffortOverride(settings?.assistant?.effort ?? DEFAULT_ASSISTANT_SETTINGS.effort)
  }, [settings?.assistant?.effort])

  useEffect(() => {
    if (!modelMenuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (modelPickerRef.current && !modelPickerRef.current.contains(event.target as Node)) {
        setModelMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setModelMenuOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [modelMenuOpen])

  const scopeId = chatScopeForCampaign(effective.campaignId)
  const messages = messagesByScope[scopeId] ?? []
  const streamStatus = streamStatusByScope[scopeId] ?? { phase: 'idle' }
  const isStreaming =
    streamStatus.phase !== 'idle' || messages.some((m) => m.status === 'streaming')

  const llm = settings?.llm
  const configuredAssistantModel = settings?.assistant?.model ?? llm?.chatModel
  const activeChatRef = configuredAssistantModel?.model?.trim()
    ? configuredAssistantModel
    : llm?.tiers.highTier

  const hasApiKey = useMemo(() => {
    if (!llm || !activeChatRef) return false
    const acct = llm.providers[activeChatRef.provider]
    const profile = getProviderProfile(acct, activeChatRef.profileId)
    return (
      Boolean(acct?.enabled) &&
      Boolean(profile) &&
      (Boolean(profile?.apiKey.trim()) || getProvider(activeChatRef.provider)?.requiresApiKey === false)
    )
  }, [llm, activeChatRef])

  useEffect(() => {
    if (open && !loadedScopes[scopeId]) {
      void loadMessages(scopeId)
    }
  }, [open, scopeId, loadedScopes, loadMessages])

  useEffect(() => {
    setConfirmClear(false)
  }, [scopeId])

  useEffect(() => {
    const el = listRef.current
    if (!el || !stickToBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [messages.length, messages.at(-1)?.content, streamStatus.phase])

  const formatContextLabel = (ctx: ChatViewContext): string => {
    const base = t(viewTitleKey(ctx.view))
    const parts = [base]
    if (ctx.subView) parts.push(ctx.subView)
    if (ctx.selectedDesignId && snapshot) {
      const title = snapshot.designs.find((d) => d.id === ctx.selectedDesignId)?.title
      if (title) parts.push(title)
    }
    return parts.join(' · ')
  }

  const effectiveLabel = formatContextLabel(effective)
  const focusedDesign = effective.selectedDesignId && snapshot
    ? snapshot.designs.find((d) => d.id === effective.selectedDesignId)
    : undefined

  const submit = async (textOverride?: string, contextOverride?: ChatViewContext) => {
    const content = (textOverride ?? draft).trim()
    if (!content || isStreaming || !hasApiKey) return
    if (!textOverride) setDraft('')
    stickToBottomRef.current = true
    await sendMessage(content, contextOverride ?? effective, {
      locale,
      useTools: toolsEnabled,
      effort: effortOverride
    })
  }

  const switchModel = async (nextModel?: ModelRef) => {
    if (!settings) return
    setModelMenuOpen(false)
    const nextSettings: AppSettings = structuredClone(settings)
    const assistant = {
      ...DEFAULT_ASSISTANT_SETTINGS,
      ...nextSettings.assistant
    }
    if (nextModel) {
      assistant.model = structuredClone(nextModel)
      nextSettings.llm.chatModel = structuredClone(nextModel)
    } else {
      delete assistant.model
      delete nextSettings.llm.chatModel
    }
    nextSettings.assistant = assistant
    try {
      const persisted = await window.api.saveSettings(nextSettings)
      setSettings(persisted)
    } catch (err) {
      useStore.getState().reportError(err)
    }
  }

  const exportMarkdown = async () => {
    if (!messages.length) return
    const scopeTitle = snapshot?.campaign.title ?? t('chat.workspaceScope')
    await window.api.exportFile({
      defaultName: `assistant-${scopeId}.md`,
      contents: formatTranscriptMarkdown(scopeTitle, messages),
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    })
  }

  const quickSwitchPresets = (() => {
    const raw = settings?.assistant?.modelPresets ?? []
    const list: ModelRef[] = []
    for (const ref of raw) {
      if (!list.some((x) => sameRef(x, ref))) list.push(ref)
    }
    if (configuredAssistantModel?.model?.trim() && !list.some((x) => sameRef(x, configuredAssistantModel))) {
      list.unshift(configuredAssistantModel)
    }
    return list
  })()

  const promptKeys = quickPromptKeys(effective)
  const lastAssistantIdx = messages.reduce((acc, m, idx) => (m.role === 'assistant' ? idx : acc), -1)

  return (
    <aside className="chat-panel" aria-label={t('chat.title')}>
      <header className="chat-head">
        <div className="row gap-sm chat-head-title">
          <IconChat size={16} />
          <h2>{t('chat.title')}</h2>
          {activeChatRef && (
            <div className="chat-model-picker" ref={modelPickerRef}>
              <button
                type="button"
                className="badge chat-model-pill"
                aria-expanded={modelMenuOpen}
                aria-haspopup="menu"
                onClick={() => setModelMenuOpen((v) => !v)}
                title={t('chat.modelBadge', { model: activeChatRef.model })}
              >
                {activeChatRef.model}
              </button>
              {modelMenuOpen && llm && (
                <div className="chat-model-menu" role="menu" aria-label={t('chat.modelMenu.title')}>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!configuredAssistantModel?.model?.trim()}
                    className={`chat-model-option${!configuredAssistantModel?.model?.trim() ? ' is-selected' : ''}`}
                    onClick={() => void switchModel(undefined)}
                  >
                    <span className="col">
                      <strong>{t('chat.modelMenu.highTierDefault', { model: llm.tiers.highTier.model })}</strong>
                      <span className="hint">
                        {modelProviderLabel(t, llm.tiers.highTier, llm.providers[llm.tiers.highTier.provider])}
                      </span>
                    </span>
                    {!configuredAssistantModel?.model?.trim() && <IconCheck size={13} />}
                  </button>
                  {quickSwitchPresets.length > 0 && <div className="chat-model-menu-label">{t('chat.modelMenu.presets')}</div>}
                  {quickSwitchPresets.map((preset) => {
                    const selected = sameRef(preset, configuredAssistantModel)
                    return (
                      <button
                        key={JSON.stringify([preset.provider, preset.profileId, preset.model])}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        className={`chat-model-option${selected ? ' is-selected' : ''}`}
                        onClick={() => void switchModel(preset)}
                      >
                        <span className="col">
                          <strong>{preset.model}</strong>
                          <span className="hint">{modelProviderLabel(t, preset, llm.providers[preset.provider])}</span>
                        </span>
                        {selected && <IconCheck size={13} />}
                      </button>
                    )
                  })}
                  <div className="divider" style={{ margin: '4px 0' }} />
                  <button
                    type="button"
                    role="menuitem"
                    className="chat-model-option"
                    onClick={() => {
                      setModelMenuOpen(false)
                      goToAssistantSettings()
                    }}
                  >
                    <IconSettings size={13} />
                    <span>{t('chat.modelMenu.openFullSettings')}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="row gap-xs">
          {messages.length > 0 && !isStreaming && (
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              aria-label={t('chat.exportMarkdown')}
              title={t('chat.exportMarkdown')}
              onClick={() => void exportMarkdown()}
            >
              <IconDownload size={14} />
            </button>
          )}
          {messages.length > 0 && !isStreaming && (
            confirmClear ? (
              <div className="row gap-xs">
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => {
                    void clearMessages(scopeId)
                    setConfirmClear(false)
                  }}
                >
                  {t('chat.clearConfirm')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setConfirmClear(false)}
                >
                  {t('chat.clearCancel')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                aria-label={t('chat.clear')}
                title={t('chat.clear')}
                onClick={() => setConfirmClear(true)}
              >
                <IconTrash size={14} />
              </button>
            )
          )}
          <button
            type="button"
            className={`btn btn-icon btn-ghost${onAssistantSettings ? ' is-active' : ''}`}
            aria-label={t('chat.openAssistantSettings')}
            aria-pressed={onAssistantSettings}
            title={t('chat.openAssistantSettings')}
            onClick={goToAssistantSettings}
          >
            <IconSettings size={15} />
          </button>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            aria-label={t('chat.close')}
            title={t('chat.close')}
            onClick={() => setOpen(false)}
          >
            <IconClose size={16} />
          </button>
        </div>
      </header>

      <div className={`chat-context-bar${isLocked ? ' is-locked' : ''}`}>
        <div className="chat-context-info">
          <span className="chat-context-badge">
            {isLocked
              ? t('chat.contextLocked', { view: t(viewTitleKey(effective.view)) })
              : `${t('chat.contextLabel')}: ${t(viewTitleKey(effective.view))}`}
          </span>
          {snapshot ? (
            <span className="chat-scope-name" title={snapshot.campaign.title}>
              {snapshot.campaign.title}
            </span>
          ) : (
            <span className="chat-scope-name">{t('chat.workspaceScope')}</span>
          )}
          {focusedDesign && (
            <span className="chat-design-chip" title={focusedDesign.title}>
              {t('chat.focusedDesign', { title: focusedDesign.title })}
            </span>
          )}
        </div>
        <button
          type="button"
          className={`btn btn-sm ${isLocked ? 'btn-primary' : 'btn-ghost'}`}
          onClick={() => (isLocked ? unlockContext() : lockContext(live))}
          title={isLocked ? t('chat.unlockContext') : t('chat.lockContext')}
        >
          {isLocked ? <IconLock size={13} /> : <IconUnlock size={13} />}
          <span>{isLocked ? t('chat.followLiveView') : ''}</span>
        </button>
      </div>

      {error && (
        <div className="chat-error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={clearError}>
            {t('common.dismiss')}
          </button>
        </div>
      )}

      <div
        ref={listRef}
        className="chat-messages"
        onScroll={() => {
          const el = listRef.current
          if (!el) return
          const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
          stickToBottomRef.current = distanceFromBottom < 48
        }}
      >
        {messages.length === 0 ? (
          <div className="chat-empty">
            <IconChat size={28} />
            <h3>{t('chat.emptyTitle')}</h3>
            <p className="muted">{t('chat.emptyHint')}</p>
            {hasApiKey && (
              <div className="chat-prompts col gap-xs">
                {promptKeys.map((key) => (
                  <button
                    key={key}
                    type="button"
                    className="chat-prompt-btn"
                    onClick={() => void submit(t(key))}
                  >
                    {t(key)}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          messages.map((msg, idx) => {
            const prev = idx > 0 ? messages[idx - 1] : undefined
            const showDivider =
              msg.role === 'user' &&
              msg.context &&
              (!prev?.context || contextSignature(prev.context) !== contextSignature(msg.context))

            const priorUser = idx === lastAssistantIdx
              ? [...messages.slice(0, idx)].reverse().find((m) => m.role === 'user')
              : undefined

            return (
              <div key={msg.id} className="col gap-xs">
                {showDivider && msg.context && (
                  <div className="chat-context-divider">
                    <span>{t('chat.contextSwitched', { context: formatContextLabel(msg.context) })}</span>
                  </div>
                )}
                <MessageBubble
                  message={msg}
                  liveStatus={streamStatus.messageId === msg.id ? streamStatus : undefined}
                  busyActions={busyActions}
                  onConfirmAction={(proposalId) => void executeAction(scopeId, msg.id, proposalId)}
                  onDismissAction={(proposalId) => void dismissAction(scopeId, msg.id, proposalId)}
                  onRetry={
                    priorUser && !isStreaming
                      ? () => void submit(priorUser.content, priorUser.context)
                      : undefined
                  }
                  formatNumber={number}
                />
              </div>
            )
          })
        )}
      </div>

      {messages.length > 0 && hasApiKey && !isStreaming && (
        <div className="chat-quick-strip">
          {promptKeys.slice(0, 2).map((key) => (
            <button
              key={key}
              type="button"
              className="chat-prompt-chip"
              onClick={() => void submit(t(key))}
            >
              {t(key)}
            </button>
          ))}
        </div>
      )}

      <footer className="chat-composer">
        {!hasApiKey ? (
          <div className="chat-setup-notice">
            <span>{t('chat.setupNeeded')}</span>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => openSettings('providers')}>
              {t('chat.openSettings')}
            </button>
          </div>
        ) : (
          <form
            className="chat-composer-form"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <textarea
              rows={2}
              value={draft}
              disabled={isStreaming}
              placeholder={t('chat.placeholder', { context: effectiveLabel })}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />
            <div className="row gap-xs chat-composer-toolbar">
              <button
                type="button"
                className={`chat-toggle-chip${toolsEnabled ? ' is-active' : ''}`}
                aria-pressed={toolsEnabled}
                disabled={isStreaming}
                onClick={() => setToolsEnabled((v) => !v)}
              >
                <IconTool size={12} /> {toolsEnabled ? t('chat.toolsOn') : t('chat.toolsOff')}
              </button>
              <label className="chat-effort-chip">
                <span className="visually-hidden">{t('chat.effortLabel')}</span>
                <select
                  aria-label={t('chat.effortLabel')}
                  value={effortOverride}
                  disabled={isStreaming}
                  onChange={(e) => setEffortOverride(e.target.value as AssistantEffort)}
                >
                  {EFFORT_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {t('chat.effortLabel')}: {t(`chat.effort.${opt}`)}
                    </option>
                  ))}
                </select>
              </label>
              <span className="spacer" />
              {isStreaming ? (
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => void cancelStream(scopeId)}
                >
                  <IconStop size={13} /> {t('chat.stop')}
                </button>
              ) : (
                <button
                  type="submit"
                  className="btn btn-sm btn-primary"
                  disabled={!draft.trim()}
                >
                  <IconSend size={13} /> {t('chat.send')}
                </button>
              )}
            </div>
          </form>
        )}
      </footer>
    </aside>
  )
}

function MessageBubble({
  message,
  liveStatus,
  busyActions,
  onConfirmAction,
  onDismissAction,
  onRetry,
  formatNumber
}: {
  message: ChatMessage
  liveStatus?: { phase: string; detail?: string; toolTraces?: ChatMessage['toolTraces'] }
  busyActions: Record<string, boolean>
  onConfirmAction: (proposalId: string) => void
  onDismissAction: (proposalId: string) => void
  onRetry?: () => void
  formatNumber: (n: number) => string
}): JSX.Element {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const isUser = message.role === 'user'
  const traces = message.toolTraces ?? liveStatus?.toolTraces
  const streaming = message.status === 'streaming'
  const phaseKey = liveStatus?.phase && liveStatus.phase !== 'idle'
    ? (`chat.phase.${liveStatus.phase}` as MessageKey)
    : undefined

  const copyContent = async () => {
    if (!message.content) return
    try {
      await navigator.clipboard.writeText(message.content)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // clipboard unavailable in restricted contexts
    }
  }

  return (
    <div className={`chat-bubble ${isUser ? 'is-user' : 'is-assistant'}`}>
      {!isUser && traces && traces.length > 0 && (
        <details className="chat-tool-traces">
          <summary>
            <IconTool size={12} /> {t('chat.toolTraces', { count: traces.length })}
          </summary>
          <div className="col gap-xs chat-tool-list">
            {traces.map((trace) => (
              <div key={trace.id} className={`chat-tool-item status-${trace.status}`}>
                <div className="row gap-xs">
                  <code>{trace.tool}</code>
                  <span className="spacer" />
                  {trace.durationMs !== undefined && <span className="hint">{trace.durationMs}ms</span>}
                </div>
                <span>{trace.summary}</span>
              </div>
            ))}
          </div>
        </details>
      )}

      {!isUser && streaming && phaseKey && !message.content && (
        <div className="chat-phase-status" role="status">
          {t(phaseKey)}
          {liveStatus?.detail ? ` (${liveStatus.detail})` : ''}
        </div>
      )}

      {message.content && (
        isUser ? (
          <div className="chat-user-text">{message.content}</div>
        ) : (
          <ChatMarkdown content={message.content} streaming={streaming} />
        )
      )}

      {!isUser && streaming && phaseKey && message.content && liveStatus?.phase === 'verifying-citations' && (
        <div className="chat-phase-status" role="status">{t(phaseKey)}</div>
      )}

      {message.status === 'cancelled' && (
        <div className="chat-cancelled-note">{t('chat.status.cancelled')}</div>
      )}

      {message.error && <div className="chat-error-inline">{message.error}</div>}

      {!isUser && message.citations && message.citations.length > 0 && (
        <div className="chat-citations">
          <div className="chat-citations-title">{t('chat.citationsTitle')}</div>
          <div className="col gap-xs">
            {message.citations.map((cit, idx) => (
              <div key={`${cit.doi ?? cit.title}-${idx}`} className="chat-citation-row">
                <span className={`badge ${cit.status === 'verified' ? 'ok' : 'warn'}`}>
                  {cit.status === 'verified' ? t('chat.citationVerified') : t('chat.citationUnverified')}
                </span>
                {cit.url ? (
                  <a href={cit.url} target="_blank" rel="noreferrer" title={cit.note}>
                    {cit.canonicalTitle || cit.title}
                  </a>
                ) : (
                  <span title={cit.note}>{cit.canonicalTitle || cit.title}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {!isUser && message.proposals && message.proposals.length > 0 && (
        <div className="col gap-xs chat-proposals">
          {message.proposals.map((proposal) => (
            <ChatActionCard
              key={proposal.id}
              proposal={proposal}
              busy={Boolean(busyActions[`${message.id}:${proposal.id}`])}
              onConfirm={() => onConfirmAction(proposal.id)}
              onDismiss={() => onDismissAction(proposal.id)}
            />
          ))}
        </div>
      )}

      {!isUser && !streaming && (message.model || message.usage || message.content || onRetry) && (
        <div className="chat-meta">
          <div className="row gap-xs">
            {message.model && <span>{message.model}</span>}
            {message.usage && (
              <span>
                {formatNumber(message.usage.inputTokens)}↑ · {formatNumber(message.usage.outputTokens)}↓
              </span>
            )}
          </div>
          <div className="chat-bubble-actions row gap-xs">
            {message.content && (
              <button
                type="button"
                className="btn btn-sm btn-ghost chat-micro-btn"
                onClick={() => void copyContent()}
                title={t('chat.copy')}
              >
                {copied ? <IconCheck size={11} /> : <IconCopy size={11} />}
                <span>{copied ? t('chat.copied') : t('chat.copy')}</span>
              </button>
            )}
            {onRetry && (
              <button
                type="button"
                className="btn btn-sm btn-ghost chat-micro-btn"
                onClick={onRetry}
                title={t('chat.retry')}
              >
                <IconRefresh size={11} />
                <span>{t('chat.retry')}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
