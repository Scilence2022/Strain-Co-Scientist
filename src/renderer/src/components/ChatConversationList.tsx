import { useEffect, useMemo, useState } from 'react'
import {
  CHAT_ALL_SCOPES,
  conversationMatchesScope,
  projectIdFromChatScope,
  type ChatConversation
} from '@shared/chat'
import { useI18n, type MessageKey } from '../i18n'
import { useStore } from '../store/useStore'
import {
  isConversationStreaming,
  sortConversations,
  useChatStore
} from '../store/useChatStore'
import {
  IconArchive,
  IconBranch,
  IconCheck,
  IconClose,
  IconEdit,
  IconPin,
  IconPlus,
  IconSearch,
  IconStop,
  IconTrash
} from './Icons'

export type HistoryFilterTab = 'current' | 'running' | 'all' | 'archived'

interface Props {
  scopeId: string
  activeConversationId: string | null
  onSelectConversation: (conv: ChatConversation) => void
  onNewConversation: () => void
  onClose: () => void
}

type TimeBucket = 'pinned' | 'today' | 'yesterday' | 'week' | 'earlier'

function classifyBucket(conv: ChatConversation, now: Date): TimeBucket {
  if (conv.pinned) return 'pinned'
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const dayMs = 24 * 60 * 60 * 1000
  if (conv.updatedAt >= startOfToday) return 'today'
  if (conv.updatedAt >= startOfToday - dayMs) return 'yesterday'
  if (conv.updatedAt >= startOfToday - 7 * dayMs) return 'week'
  return 'earlier'
}

const BUCKET_ORDER: TimeBucket[] = ['pinned', 'today', 'yesterday', 'week', 'earlier']

const BUCKET_LABELS: Record<TimeBucket, MessageKey> = {
  pinned: 'chat.history.group.pinned',
  today: 'chat.history.group.today',
  yesterday: 'chat.history.group.yesterday',
  week: 'chat.history.group.week',
  earlier: 'chat.history.group.earlier'
}

function formatShortTime(ts: number, locale: string): string {
  const date = new Date(ts)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  try {
    if (sameDay) {
      return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date)
    }
    const sameYear = date.getFullYear() === now.getFullYear()
    return new Intl.DateTimeFormat(locale, {
      ...(sameYear ? {} : { year: 'numeric' }),
      month: 'short',
      day: 'numeric'
    }).format(date)
  } catch {
    return date.toLocaleDateString()
  }
}

export function ChatConversationList({
  scopeId,
  activeConversationId,
  onSelectConversation,
  onNewConversation,
  onClose
}: Props): JSX.Element {
  const { t, locale } = useI18n()
  const campaigns = useStore((s) => s.campaigns)
  const projects = useStore((s) => s.projects)
  const {
    conversationsById,
    messagesByConversation,
    streamStatusByConversation,
    unreadConversations,
    error,
    clearError,
    loadConversations,
    updateConversation,
    deleteConversation,
    duplicateConversation,
    cancelStream,
    cancelAllStreams
  } = useChatStore()

  const [tab, setTab] = useState<HistoryFilterTab>('current')
  const [query, setQuery] = useState('')
  const [searchResults, setSearchResults] = useState<{ key: string; ids: string[] } | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const campaignNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const c of campaigns) map.set(c.id, c.title)
    return map
  }, [campaigns])
  const targetScope = tab === 'current' ? scopeId : CHAT_ALL_SCOPES
  const includeArchived = tab === 'archived' || tab === 'running'
  const trimmedQuery = query.trim()
  const searchKey = trimmedQuery ? JSON.stringify([trimmedQuery, tab, targetScope]) : ''
  const searching = Boolean(searchKey && searchResults?.key !== searchKey)

  useEffect(() => {
    void loadConversations(targetScope, { includeArchived, force: true })
  }, [tab, targetScope, includeArchived, loadConversations])

  useEffect(() => {
    if (!searchKey) {
      setSearchResults(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void loadConversations(targetScope, { includeArchived, query: trimmedQuery }).then((res) => {
        if (!cancelled) {
          setSearchResults({ key: searchKey, ids: res.map((conversation) => conversation.id) })
        }
      })
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [searchKey, targetScope, includeArchived, trimmedQuery, loadConversations, conversationsById])

  const runningIds = useMemo(() => {
    const set = new Set<string>()
    for (const [id, status] of Object.entries(streamStatusByConversation)) {
      if (status.phase !== 'idle') set.add(id)
    }
    for (const [id, msgs] of Object.entries(messagesByConversation)) {
      if (msgs.some((m) => m.status === 'streaming')) set.add(id)
    }
    return set
  }, [streamStatusByConversation, messagesByConversation])

  const visibleList = useMemo(() => {
    const base = searchKey
      ? (searchResults?.key === searchKey ? searchResults.ids.flatMap((id) => conversationsById[id] ?? []) : [])
      : Object.values(conversationsById)
    const filtered = base.filter((c) => {
      if (tab === 'running') return runningIds.has(c.id)
      if (tab === 'archived') return Boolean(c.archived)
      if (tab === 'current') return conversationMatchesScope(c, scopeId) && !c.archived
      return !c.archived
    })
    return sortConversations(filtered)
  }, [searchKey, searchResults, conversationsById, tab, scopeId, runningIds])

  const grouped = useMemo(() => {
    const now = new Date()
    const buckets = new Map<TimeBucket, ChatConversation[]>()
    for (const conv of visibleList) {
      const b = classifyBucket(conv, now)
      const list = buckets.get(b) ?? []
      list.push(conv)
      buckets.set(b, list)
    }
    return BUCKET_ORDER.filter((b) => (buckets.get(b)?.length ?? 0) > 0).map((b) => ({
      bucket: b,
      items: buckets.get(b)!
    }))
  }, [visibleList])

  const startRename = (conv: ChatConversation) => {
    setEditingId(conv.id)
    setEditTitle(conv.title || '')
    setConfirmDeleteId(null)
  }

  const commitRename = async (convId: string) => {
    const trimmed = editTitle.trim()
    setEditingId(null)
    if (!trimmed) return
    await updateConversation(convId, { title: trimmed })
  }

  const scopeLabel = (conversation: ChatConversation): string => {
    const projectId = conversation.projectId ?? projectIdFromChatScope(conversation.scopeId)
    return campaignNameById.get(conversation.scopeId)
      ?? projects.find((project) => project.id === projectId)?.title
      ?? t('chat.workspaceScope')
  }

  return (
    <div className="chat-history-pane" role="region" aria-label={t('chat.history.title')}>
      <div className="chat-history-header">
        <div className="row gap-xs">
          <strong>{t('chat.history.title')}</strong>
          <span className="hint">({visibleList.length})</span>
        </div>
        <div className="row gap-xs">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={onNewConversation}
          >
            <IconPlus size={12} /> {t('chat.newConversation')}
          </button>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            aria-label={t('chat.history.close')}
            title={t('chat.history.close')}
            onClick={onClose}
          >
            <IconClose size={14} />
          </button>
        </div>
      </div>

      {error && (
        <div className="chat-error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={clearError}>
            {t('common.dismiss')}
          </button>
        </div>
      )}

      {runningIds.size > 0 && (
        <div className="chat-parallel-summary">
          <span className="row gap-xs">
            <span className="chat-pulse-dot" />
            <span>{t('chat.runningCount', { count: runningIds.size })}</span>
          </span>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => void cancelAllStreams()}
          >
            <IconStop size={11} /> {t('chat.stopAll')}
          </button>
        </div>
      )}

      <div className="chat-history-search">
        <IconSearch size={13} className="chat-history-search-icon" />
        <input
          type="text"
          value={query}
          placeholder={t('chat.history.searchPlaceholder')}
          aria-label={t('chat.history.searchPlaceholder')}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            aria-label={t('chat.history.clearSearch')}
            onClick={() => setQuery('')}
          >
            <IconClose size={12} />
          </button>
        )}
      </div>

      <div className="chat-history-tabs" role="tablist">
        {(
          [
            { id: 'current', label: projectIdFromChatScope(scopeId) ? t('chat.history.tab.current') : t('chat.workspaceScope') },
            { id: 'running', label: t('chat.history.tab.running'), count: runningIds.size },
            { id: 'all', label: t('chat.history.tab.all') },
            { id: 'archived', label: t('chat.history.tab.archived') }
          ] as { id: HistoryFilterTab; label: string; count?: number }[]
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`chat-history-tab${tab === item.id ? ' is-active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            <span>{item.label}</span>
            {item.count !== undefined && item.count > 0 && (
              <span className="chat-history-tab-badge">{item.count}</span>
            )}
          </button>
        ))}
      </div>

      <div className="chat-history-list">
        {searching && <div className="chat-history-empty muted">{t('chat.history.searching')}</div>}
        {!searching && !error && grouped.length === 0 && (
          <div className="chat-history-empty muted">
            {query.trim()
              ? t('chat.history.noSearchResults')
              : tab === 'running'
                ? t('chat.history.noRunning')
                : tab === 'archived'
                  ? t('chat.history.noArchived')
                  : t('chat.history.empty')}
          </div>
        )}

        {grouped.map(({ bucket, items }) => (
          <div key={bucket} className="chat-history-group">
            <div className="chat-history-group-label">{t(BUCKET_LABELS[bucket])}</div>
            {items.map((conv) => {
              const isSelected = conv.id === activeConversationId
              const isRunning = isConversationStreaming(
                conv.id,
                streamStatusByConversation,
                messagesByConversation
              )
              const liveStatus = streamStatusByConversation[conv.id]
              const isUnread = Boolean(unreadConversations[conv.id]) && !isSelected
              const isEditing = editingId === conv.id
              const isConfirmingDelete = confirmDeleteId === conv.id
              const displayTitle = conv.title.trim() || t('chat.untitledConversation')

              return (
                <div
                  key={conv.id}
                  className={`chat-history-item${isSelected ? ' is-active' : ''}${isRunning ? ' is-running' : ''}`}
                >
                  {isEditing ? (
                    <form
                      className="chat-history-rename-form"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void commitRename(conv.id)
                      }}
                    >
                      <input
                        type="text"
                        value={editTitle}
                        autoFocus
                        maxLength={160}
                        onChange={(e) => setEditTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setEditingId(null)
                        }}
                      />
                      <button type="submit" className="btn btn-icon btn-primary" aria-label={t('chat.history.saveRename')}>
                        <IconCheck size={12} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon btn-ghost"
                        aria-label={t('common.cancel')}
                        onClick={() => setEditingId(null)}
                      >
                        <IconClose size={12} />
                      </button>
                    </form>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="chat-history-item-main"
                        onClick={() => onSelectConversation(conv)}
                      >
                        <div className="chat-history-item-top">
                          {isRunning ? (
                            <span className="chat-pulse-dot" title={t('chat.running')} />
                          ) : isUnread ? (
                            <span className="chat-unread-dot" title={t('chat.unreadBadge')} />
                          ) : conv.pinned ? (
                            <IconPin size={11} className="chat-pin-icon" />
                          ) : null}
                          <span className="chat-history-item-title" title={displayTitle}>
                            {displayTitle}
                          </span>
                          <span className="chat-history-item-time">
                            {formatShortTime(conv.updatedAt, locale)}
                          </span>
                        </div>

                        {isRunning && liveStatus?.phase && liveStatus.phase !== 'idle' ? (
                          <div className="chat-history-item-status">
                            {t(`chat.phase.${liveStatus.phase}` as MessageKey)}
                            {liveStatus.detail ? ` (${liveStatus.detail})` : ''}
                          </div>
                        ) : conv.lastMessagePreview ? (
                          <div className="chat-history-item-preview">{conv.lastMessagePreview}</div>
                        ) : null}

                        <div className="chat-history-item-meta">
                          <span>{t('chat.history.messageCount', { count: conv.messageCount })}</span>
                          {conv.lastModel && <span className="chat-history-model-tag">{conv.lastModel}</span>}
                          {(tab !== 'current' || projectIdFromChatScope(scopeId)) && (
                            <span className="chat-history-scope-tag" title={scopeLabel(conv)}>
                              {scopeLabel(conv)}
                            </span>
                          )}
                        </div>
                      </button>

                      <div className="chat-history-item-actions">
                        {isConfirmingDelete ? (
                          <div className="row gap-xs">
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              onClick={() => {
                                setConfirmDeleteId(null)
                                void deleteConversation(conv.id)
                              }}
                            >
                              {t('chat.history.confirmDelete')}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              {t('common.cancel')}
                            </button>
                          </div>
                        ) : (
                          <>
                            {isRunning && (
                              <button
                                type="button"
                                className="btn btn-icon btn-ghost chat-micro-icon-btn"
                                title={t('chat.stop')}
                                aria-label={t('chat.stop')}
                                onClick={() => void cancelStream(conv.scopeId, conv.id)}
                              >
                                <IconStop size={12} />
                              </button>
                            )}
                            <button
                              type="button"
                              className={`btn btn-icon btn-ghost chat-micro-icon-btn${conv.pinned ? ' is-active' : ''}`}
                              title={conv.pinned ? t('chat.history.unpin') : t('chat.history.pin')}
                              aria-label={conv.pinned ? t('chat.history.unpin') : t('chat.history.pin')}
                              onClick={() => void updateConversation(conv.id, { pinned: !conv.pinned })}
                            >
                              <IconPin size={12} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-icon btn-ghost chat-micro-icon-btn"
                              title={t('chat.history.rename')}
                              aria-label={t('chat.history.rename')}
                              onClick={() => startRename(conv)}
                            >
                              <IconEdit size={12} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-icon btn-ghost chat-micro-icon-btn"
                              title={t('chat.history.duplicate')}
                              aria-label={t('chat.history.duplicate')}
                              onClick={() => void duplicateConversation(conv.id)}
                            >
                              <IconBranch size={12} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-icon btn-ghost chat-micro-icon-btn"
                              title={conv.archived ? t('chat.history.unarchive') : t('chat.history.archive')}
                              aria-label={conv.archived ? t('chat.history.unarchive') : t('chat.history.archive')}
                              onClick={() => void updateConversation(conv.id, { archived: !conv.archived })}
                            >
                              <IconArchive size={12} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-icon btn-ghost chat-micro-icon-btn"
                              title={t('chat.history.delete')}
                              aria-label={t('chat.history.delete')}
                              onClick={() => setConfirmDeleteId(conv.id)}
                            >
                              <IconTrash size={12} />
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
