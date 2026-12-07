import { useEffect, useMemo, useRef, useState } from 'react'
import { chatScopeForCampaign, type ChatMessage, type ChatViewContext, type ChatViewKey } from '@shared/chat'
import { getProvider, getProviderProfile } from '@shared/providers'
import { useI18n, type MessageKey } from '../i18n'
import { destinations } from '../navigation'
import { useStore } from '../store/useStore'
import { useChatStore } from '../store/useChatStore'
import { useEffectiveAiContext } from '../hooks/useAiContext'
import { ChatActionCard } from './ChatActionCard'
import { ChatMarkdown } from './ChatMarkdown'
import { IconChat, IconClose, IconLock, IconSend, IconStop, IconTool, IconTrash, IconUnlock } from './Icons'

function viewTitleKey(view: ChatViewKey): MessageKey {
  return destinations.find((d) => d.key === view)?.label ?? 'common.settings'
}

function quickPromptKeys(ctx: ChatViewContext): MessageKey[] {
  if (ctx.selectedDesignId) {
    return ['chat.prompt.explainFocusedDesign', 'chat.prompt.compareTopDesigns', 'chat.prompt.summarizeModule']
  }
  switch (ctx.view) {
    case 'pathways':
      return ['chat.prompt.pathwayBottlenecks', 'chat.prompt.summarizeModule']
    case 'tournament':
      return ['chat.prompt.tournamentWhy', 'chat.prompt.compareTopDesigns']
    case 'experiments':
      return ['chat.prompt.experimentNext', 'chat.prompt.summarizeModule']
    case 'overview':
      return ['chat.prompt.roadmapGaps', 'chat.prompt.summarizeModule']
    case 'literature':
    case 'literature-research':
      return ['chat.prompt.literatureGaps', 'chat.prompt.summarizeModule']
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

export function AiChatPanel(): JSX.Element {
  const { t, locale, number } = useI18n()
  const { snapshot, settings, setView } = useStore()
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
  const listRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)

  const scopeId = chatScopeForCampaign(effective.campaignId)
  const messages = messagesByScope[scopeId] ?? []
  const streamStatus = streamStatusByScope[scopeId] ?? { phase: 'idle' }
  const isStreaming =
    streamStatus.phase !== 'idle' || messages.some((m) => m.status === 'streaming')

  const llm = settings?.llm
  const activeChatRef = llm?.chatModel?.model?.trim() ? llm.chatModel : llm?.tiers.highTier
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

  const submit = async (textOverride?: string) => {
    const content = (textOverride ?? draft).trim()
    if (!content || isStreaming || !hasApiKey) return
    if (!textOverride) setDraft('')
    stickToBottomRef.current = true
    await sendMessage(content, effective, { locale, useTools: true })
  }

  const promptKeys = quickPromptKeys(effective)

  return (
    <aside className="chat-panel" aria-label={t('chat.title')}>
      <header className="chat-head">
        <div className="row gap-sm chat-head-title">
          <IconChat size={16} />
          <h2>{t('chat.title')}</h2>
          {activeChatRef && (
            <button
              type="button"
              className="badge chat-model-pill"
              onClick={() => setView('settings')}
              title={t('chat.modelBadge', { model: activeChatRef.model })}
            >
              {activeChatRef.model}
            </button>
          )}
        </div>
        <div className="row gap-xs">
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
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setView('settings')}>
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
            <div className="row gap-xs chat-composer-actions">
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
  formatNumber
}: {
  message: ChatMessage
  liveStatus?: { phase: string; detail?: string; toolTraces?: ChatMessage['toolTraces'] }
  busyActions: Record<string, boolean>
  onConfirmAction: (proposalId: string) => void
  onDismissAction: (proposalId: string) => void
  formatNumber: (n: number) => string
}): JSX.Element {
  const { t } = useI18n()
  const isUser = message.role === 'user'
  const traces = message.toolTraces ?? liveStatus?.toolTraces
  const streaming = message.status === 'streaming'
  const phaseKey = liveStatus?.phase && liveStatus.phase !== 'idle'
    ? (`chat.phase.${liveStatus.phase}` as MessageKey)
    : undefined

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
                <code>{trace.tool}</code>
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

      {!isUser && message.status === 'complete' && (message.model || message.usage) && (
        <div className="chat-meta">
          {message.model && <span>{message.model}</span>}
          {message.usage && (
            <span>
              {formatNumber(message.usage.inputTokens)}↑ · {formatNumber(message.usage.outputTokens)}↓
            </span>
          )}
        </div>
      )}
    </div>
  )
}
