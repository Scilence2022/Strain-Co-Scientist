import { create } from 'zustand'
import type { AssistantEffort, UiLocale } from '@shared/domain'
import {
  CHAT_ALL_SCOPES,
  chatScopeForCampaign,
  type ChatConversation,
  type ChatMessage,
  type ChatStreamPhase,
  type ChatToolTrace,
  type ChatViewContext,
  type ListChatConversationsOptions,
  type UpdateChatConversationInput
} from '@shared/chat'
import type { EngineEvent, PreloadBridge } from '@shared/ipc'

export type ChatEngineEvent = Extract<
  EngineEvent,
  {
    kind:
      | 'chat-conversation-upsert'
      | 'chat-conversation-deleted'
      | 'chat-message-upsert'
      | 'chat-delta'
      | 'chat-status'
      | 'chat-cleared'
  }
>

export type ViewContextPatch = Omit<Partial<ChatViewContext>, 'view' | 'campaignId'>

export const CHAT_PANEL_MIN = 320
export const CHAT_PANEL_MAX = 780
const CHAT_OPEN_KEY = 'chat-panel-open'
const CHAT_WIDTH_KEY = 'chat-panel-width'
const CHAT_ACTIVE_CONV_KEY = 'chat-active-conversations'

export function clampChatWidth(width: number): number {
  return Math.max(CHAT_PANEL_MIN, Math.min(CHAT_PANEL_MAX, Math.round(width)))
}

function readStorage(key: string): string | null {
  try {
    return typeof window !== 'undefined' && typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch {
    // ignore storage errors in restricted contexts
  }
}

function readActiveMap(): Record<string, string | null> {
  const raw = readStorage(CHAT_ACTIVE_CONV_KEY)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') return parsed as Record<string, string | null>
  } catch {
    // ignore malformed storage
  }
  return {}
}

function writeActiveMap(map: Record<string, string | null>): void {
  writeStorage(CHAT_ACTIVE_CONV_KEY, JSON.stringify(map))
}

export interface ChatStreamStatus {
  phase: ChatStreamPhase
  messageId?: string
  detail?: string
  toolTraces?: ChatToolTrace[]
}

export function sortConversations(list: ChatConversation[]): ChatConversation[] {
  return [...list].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
    if (pinDiff !== 0) return pinDiff
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
    return b.createdAt - a.createdAt
  })
}

export function isConversationStreaming(
  conversationId: string | null | undefined,
  streamStatusByConversation: Record<string, ChatStreamStatus>,
  messagesByConversation: Record<string, ChatMessage[]>
): boolean {
  if (!conversationId) return false
  const status = streamStatusByConversation[conversationId]
  if (status && status.phase !== 'idle') return true
  const msgs = messagesByConversation[conversationId]
  return Boolean(msgs?.some((m) => m.status === 'streaming'))
}

export interface ChatActionContinueOptions {
  context: ChatViewContext
  locale?: UiLocale
  useTools?: boolean
  effort?: AssistantEffort
}

function shouldContinueAfterAction(
  updated: ChatMessage,
  conversationMessages: ChatMessage[],
  streamStatus: ChatStreamStatus | undefined,
  actedProposalId: string,
  trigger: 'execute' | 'dismiss'
): boolean {
  const proposals = updated.proposals
  if (!proposals?.length) return false
  if (proposals.some((p) => p.status === 'pending')) return false
  if (!proposals.some((p) => p.status === 'applied')) return false
  if (trigger === 'execute') {
    const acted = proposals.find((p) => p.id === actedProposalId)
    if (!acted || acted.status !== 'applied') return false
  }
  const latest = conversationMessages[conversationMessages.length - 1]
  if (latest && latest.id !== updated.id) return false
  if (streamStatus && streamStatus.phase !== 'idle') return false
  if (conversationMessages.some((m) => m.status === 'streaming')) return false
  return true
}

export interface ChatStoreState {
  open: boolean
  width: number
  viewContext: ViewContextPatch | null
  lockedContext: ChatViewContext | null
  conversationsById: Record<string, ChatConversation>
  loadedConversationScopes: Record<string, boolean>
  loadingConversationScopes: Record<string, boolean>
  activeConversationIdByScope: Record<string, string | null>
  messagesByConversation: Record<string, ChatMessage[]>
  loadedConversations: Record<string, boolean>
  loadingConversations: Record<string, boolean>
  streamStatusByConversation: Record<string, ChatStreamStatus>
  unreadConversations: Record<string, boolean>
  draftByKey: Record<string, string>
  busyActions: Record<string, boolean>
  error: string | null

  setOpen: (open: boolean) => void
  toggleOpen: () => void
  setWidth: (width: number) => void
  setViewContext: (patch: ViewContextPatch | null) => void
  lockContext: (context: ChatViewContext) => void
  unlockContext: () => void
  clearError: () => void
  setDraft: (key: string, value: string) => void
  markConversationRead: (conversationId: string) => void

  loadConversations: (
    scopeId: string,
    opts?: ListChatConversationsOptions & { force?: boolean }
  ) => Promise<ChatConversation[]>
  createConversation: (scopeId: string, title?: string) => Promise<ChatConversation | null>
  selectConversation: (scopeId: string, conversationId: string | null) => void
  updateConversation: (
    conversationId: string,
    patch: UpdateChatConversationInput
  ) => Promise<ChatConversation | null>
  deleteConversation: (conversationId: string) => Promise<void>
  duplicateConversation: (
    conversationId: string,
    upToMessageId?: string
  ) => Promise<ChatConversation | null>

  loadMessages: (scopeId: string, conversationId: string, force?: boolean) => Promise<void>
  sendMessage: (
    content: string,
    context: ChatViewContext,
    opts?: { conversationId?: string; locale?: UiLocale; useTools?: boolean; effort?: AssistantEffort }
  ) => Promise<ChatMessage | undefined>
  cancelStream: (scopeId: string, conversationId?: string) => Promise<void>
  cancelAllStreams: () => Promise<void>
  clearMessages: (scopeId: string, conversationId?: string) => Promise<void>
  executeAction: (
    scopeId: string,
    messageId: string,
    proposalId: string,
    conversationId?: string,
    continueOpts?: ChatActionContinueOptions
  ) => Promise<void>
  dismissAction: (
    scopeId: string,
    messageId: string,
    proposalId: string,
    conversationId?: string,
    continueOpts?: ChatActionContinueOptions
  ) => Promise<void>
  applyChatEvent: (event: ChatEngineEvent) => void
}

function upsertMessage(list: ChatMessage[], msg: ChatMessage): ChatMessage[] {
  const idx = list.findIndex((m) => m.id === msg.id)
  if (idx < 0) return [...list, msg]
  return list.map((m, i) => (i === idx ? msg : m))
}

function messageOf(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}

export function createChatStore(bridge: () => PreloadBridge) {
  const initialWidthRaw = Number(readStorage(CHAT_WIDTH_KEY))
  const initialWidth =
    Number.isFinite(initialWidthRaw) && initialWidthRaw >= CHAT_PANEL_MIN && initialWidthRaw <= CHAT_PANEL_MAX
      ? initialWidthRaw
      : 420

  return create<ChatStoreState>((set, get) => {
    const runContinueAfterAction = async (
      scopeId: string,
      messageId: string,
      convId: string,
      continueOpts: ChatActionContinueOptions
    ): Promise<void> => {
      set((state) => ({
        streamStatusByConversation: {
          ...state.streamStatusByConversation,
          [convId]: { phase: 'planning' }
        }
      }))
      try {
        const finalMsg = await bridge().continueChatAfterAction({
          scopeId,
          messageId,
          conversationId: convId,
          context: continueOpts.context,
          locale: continueOpts.locale,
          useTools: continueOpts.useTools,
          ...(continueOpts.effort ? { effort: continueOpts.effort } : {})
        })
        if (finalMsg) {
          const resolvedConvId = finalMsg.conversationId || convId
          set((state) => ({
            messagesByConversation: {
              ...state.messagesByConversation,
              [resolvedConvId]: upsertMessage(state.messagesByConversation[resolvedConvId] ?? [], finalMsg)
            },
            loadedConversations: { ...state.loadedConversations, [resolvedConvId]: true },
            streamStatusByConversation: {
              ...state.streamStatusByConversation,
              [resolvedConvId]: { phase: 'idle' }
            }
          }))
        } else {
          set((state) => ({
            streamStatusByConversation: {
              ...state.streamStatusByConversation,
              [convId]: { phase: 'idle' }
            }
          }))
        }
      } catch (err) {
        set((state) => ({
          error: messageOf(err),
          streamStatusByConversation: {
            ...state.streamStatusByConversation,
            [convId]: { phase: 'idle' }
          }
        }))
      }
    }

    return {
    open: readStorage(CHAT_OPEN_KEY) === 'true',
    width: initialWidth,
    viewContext: null,
    lockedContext: null,
    conversationsById: {},
    loadedConversationScopes: {},
    loadingConversationScopes: {},
    activeConversationIdByScope: readActiveMap(),
    messagesByConversation: {},
    loadedConversations: {},
    loadingConversations: {},
    streamStatusByConversation: {},
    unreadConversations: {},
    draftByKey: {},
    busyActions: {},
    error: null,

    setOpen: (open) => {
      writeStorage(CHAT_OPEN_KEY, String(open))
      set({ open })
    },
    toggleOpen: () => {
      const next = !get().open
      writeStorage(CHAT_OPEN_KEY, String(next))
      set({ open: next })
    },
    setWidth: (width) => {
      const next = clampChatWidth(width)
      writeStorage(CHAT_WIDTH_KEY, String(next))
      set({ width: next })
    },
    setViewContext: (viewContext) => set({ viewContext }),
    lockContext: (lockedContext) => set({ lockedContext }),
    unlockContext: () => set({ lockedContext: null }),
    clearError: () => set({ error: null }),
    setDraft: (key, value) =>
      set((state) => ({
        draftByKey: { ...state.draftByKey, [key]: value }
      })),
    markConversationRead: (conversationId) =>
      set((state) => {
        if (!state.unreadConversations[conversationId]) return state
        const next = { ...state.unreadConversations }
        delete next[conversationId]
        return { unreadConversations: next }
      }),

    loadConversations: async (scopeId, opts) => {
      const force = Boolean(opts?.force)
      const isQuery = Boolean(opts?.query?.trim())
      const loadKey = `${scopeId}:${opts?.includeArchived ? 'all' : 'active'}`
      if (!force && !isQuery && (get().loadedConversationScopes[loadKey] || get().loadingConversationScopes[loadKey])) {
        const all = Object.values(get().conversationsById)
        return sortConversations(
          all.filter(
            (c) =>
              (scopeId === CHAT_ALL_SCOPES || c.scopeId === scopeId) &&
              (opts?.includeArchived || !c.archived)
          )
        )
      }

      set((state) => ({
        loadingConversationScopes: { ...state.loadingConversationScopes, [loadKey]: true },
        error: null
      }))
      try {
        const list = await bridge().listChatConversations(scopeId, {
          ...(opts?.includeArchived !== undefined ? { includeArchived: opts.includeArchived } : {}),
          ...(opts?.query?.trim() ? { query: opts.query.trim() } : {})
        })
        set((state) => {
          const nextById = { ...state.conversationsById }
          for (const conv of list) {
            nextById[conv.id] = conv
          }
          const nextActive = { ...state.activeConversationIdByScope }
          if (scopeId !== CHAT_ALL_SCOPES && !isQuery) {
            const currentActive = nextActive[scopeId]
            const activeExists = currentActive && Boolean(nextById[currentActive])
            if (!activeExists && currentActive !== null) {
              const firstActive = sortConversations(list.filter((c) => !c.archived))[0]
              nextActive[scopeId] = firstActive?.id ?? null
              writeActiveMap(nextActive)
            } else if (currentActive === undefined) {
              const firstActive = sortConversations(list.filter((c) => !c.archived))[0]
              nextActive[scopeId] = firstActive?.id ?? null
              writeActiveMap(nextActive)
            }
          }
          return {
            conversationsById: nextById,
            activeConversationIdByScope: nextActive,
            loadedConversationScopes: isQuery
              ? state.loadedConversationScopes
              : { ...state.loadedConversationScopes, [loadKey]: true },
            loadingConversationScopes: { ...state.loadingConversationScopes, [loadKey]: false }
          }
        })
        return list
      } catch (err) {
        set((state) => ({
          loadingConversationScopes: { ...state.loadingConversationScopes, [loadKey]: false },
          error: messageOf(err)
        }))
        return []
      }
    },

    createConversation: async (scopeId, title) => {
      set({ error: null })
      try {
        const created = await bridge().createChatConversation(scopeId, title)
        set((state) => {
          const nextActive = { ...state.activeConversationIdByScope, [scopeId]: created.id }
          writeActiveMap(nextActive)
          return {
            conversationsById: { ...state.conversationsById, [created.id]: created },
            activeConversationIdByScope: nextActive,
            messagesByConversation: { ...state.messagesByConversation, [created.id]: [] },
            loadedConversations: { ...state.loadedConversations, [created.id]: true }
          }
        })
        return created
      } catch (err) {
        set({ error: messageOf(err) })
        return null
      }
    },

    selectConversation: (scopeId, conversationId) => {
      set((state) => {
        const nextActive = { ...state.activeConversationIdByScope, [scopeId]: conversationId }
        writeActiveMap(nextActive)
        const nextUnread = { ...state.unreadConversations }
        if (conversationId) delete nextUnread[conversationId]
        return {
          activeConversationIdByScope: nextActive,
          unreadConversations: nextUnread
        }
      })
    },

    updateConversation: async (conversationId, patch) => {
      set({ error: null })
      try {
        const updated = await bridge().updateChatConversation(conversationId, patch)
        set((state) => ({
          conversationsById: { ...state.conversationsById, [updated.id]: updated }
        }))
        return updated
      } catch (err) {
        set({ error: messageOf(err) })
        return null
      }
    },

    deleteConversation: async (conversationId) => {
      set({ error: null })
      const existing = get().conversationsById[conversationId]
      try {
        await bridge().deleteChatConversation(conversationId)
        set((state) => {
          const nextById = { ...state.conversationsById }
          delete nextById[conversationId]
          const nextMessages = { ...state.messagesByConversation }
          delete nextMessages[conversationId]
          const nextLoaded = { ...state.loadedConversations }
          delete nextLoaded[conversationId]
          const nextStatus = { ...state.streamStatusByConversation }
          delete nextStatus[conversationId]
          const nextUnread = { ...state.unreadConversations }
          delete nextUnread[conversationId]
          const nextDrafts = { ...state.draftByKey }
          delete nextDrafts[conversationId]
          const nextActive = { ...state.activeConversationIdByScope }
          if (existing && nextActive[existing.scopeId] === conversationId) {
            const remaining = sortConversations(
              Object.values(nextById).filter((c) => c.scopeId === existing.scopeId && !c.archived)
            )
            nextActive[existing.scopeId] = remaining[0]?.id ?? null
            writeActiveMap(nextActive)
          }
          return {
            conversationsById: nextById,
            messagesByConversation: nextMessages,
            loadedConversations: nextLoaded,
            streamStatusByConversation: nextStatus,
            unreadConversations: nextUnread,
            draftByKey: nextDrafts,
            activeConversationIdByScope: nextActive
          }
        })
      } catch (err) {
        set({ error: messageOf(err) })
      }
    },

    duplicateConversation: async (conversationId, upToMessageId) => {
      set({ error: null })
      try {
        const cloned = await bridge().duplicateChatConversation(conversationId, upToMessageId)
        set((state) => {
          const nextActive = { ...state.activeConversationIdByScope, [cloned.scopeId]: cloned.id }
          writeActiveMap(nextActive)
          return {
            conversationsById: { ...state.conversationsById, [cloned.id]: cloned },
            activeConversationIdByScope: nextActive
          }
        })
        await get().loadMessages(cloned.scopeId, cloned.id, true)
        return cloned
      } catch (err) {
        set({ error: messageOf(err) })
        return null
      }
    },

    loadMessages: async (scopeId, conversationId, force = false) => {
      if (!force && (get().loadedConversations[conversationId] || get().loadingConversations[conversationId])) {
        return
      }
      set((state) => ({
        loadingConversations: { ...state.loadingConversations, [conversationId]: true },
        error: null
      }))
      try {
        const list = await bridge().listChatMessages(scopeId, conversationId)
        set((state) => ({
          messagesByConversation: { ...state.messagesByConversation, [conversationId]: list },
          loadedConversations: { ...state.loadedConversations, [conversationId]: true },
          loadingConversations: { ...state.loadingConversations, [conversationId]: false }
        }))
      } catch (err) {
        set((state) => ({
          loadingConversations: { ...state.loadingConversations, [conversationId]: false },
          error: messageOf(err)
        }))
      }
    },

    sendMessage: async (content, context, opts) => {
      const trimmed = content.trim()
      if (!trimmed) return undefined
      const scopeId = chatScopeForCampaign(context.campaignId)
      set({ error: null })

      let conversationId = opts?.conversationId ?? get().activeConversationIdByScope[scopeId] ?? undefined
      if (!conversationId) {
        const created = await get().createConversation(scopeId)
        if (!created) return undefined
        conversationId = created.id
      }

      try {
        const finalMsg = await bridge().sendChatMessage({
          content: trimmed,
          context,
          conversationId,
          locale: opts?.locale,
          useTools: opts?.useTools,
          ...(opts?.effort ? { effort: opts.effort } : {})
        })
        const resolvedConvId = finalMsg.conversationId || conversationId
        set((state) => ({
          messagesByConversation: {
            ...state.messagesByConversation,
            [resolvedConvId]: upsertMessage(state.messagesByConversation[resolvedConvId] ?? [], finalMsg)
          },
          loadedConversations: { ...state.loadedConversations, [resolvedConvId]: true }
        }))
        return finalMsg
      } catch (err) {
        set({ error: messageOf(err) })
        return undefined
      }
    },

    cancelStream: async (scopeId, conversationId) => {
      try {
        await bridge().cancelChatStream(scopeId, conversationId)
      } catch (err) {
        set({ error: messageOf(err) })
      }
    },

    cancelAllStreams: async () => {
      const state = get()
      const runningIds = new Set<string>()
      for (const [convId, status] of Object.entries(state.streamStatusByConversation)) {
        if (status.phase !== 'idle') runningIds.add(convId)
      }
      for (const [convId, msgs] of Object.entries(state.messagesByConversation)) {
        if (msgs.some((m) => m.status === 'streaming')) runningIds.add(convId)
      }
      await Promise.all(
        Array.from(runningIds).map((convId) => {
          const scopeId = state.conversationsById[convId]?.scopeId ?? '__workspace__'
          return bridge().cancelChatStream(scopeId, convId).catch(() => {})
        })
      )
    },

    clearMessages: async (scopeId, conversationId) => {
      try {
        await bridge().clearChatMessages(scopeId, conversationId)
        set((state) => {
          if (conversationId) {
            return {
              messagesByConversation: { ...state.messagesByConversation, [conversationId]: [] },
              streamStatusByConversation: {
                ...state.streamStatusByConversation,
                [conversationId]: { phase: 'idle' }
              }
            }
          }
          const nextMessages = { ...state.messagesByConversation }
          const nextStatus = { ...state.streamStatusByConversation }
          const nextById = { ...state.conversationsById }
          for (const conv of Object.values(state.conversationsById)) {
            if (conv.scopeId === scopeId) {
              delete nextMessages[conv.id]
              delete nextStatus[conv.id]
              delete nextById[conv.id]
            }
          }
          const nextActive = { ...state.activeConversationIdByScope, [scopeId]: null }
          writeActiveMap(nextActive)
          return {
            conversationsById: nextById,
            messagesByConversation: nextMessages,
            streamStatusByConversation: nextStatus,
            activeConversationIdByScope: nextActive
          }
        })
      } catch (err) {
        set({ error: messageOf(err) })
      }
    },

    executeAction: async (scopeId, messageId, proposalId, conversationId, continueOpts) => {
      const key = `${messageId}:${proposalId}`
      if (get().busyActions[key]) return
      set((state) => ({
        busyActions: { ...state.busyActions, [key]: true },
        error: null
      }))
      let updated: ChatMessage | undefined
      let convId: string | undefined
      try {
        updated = await bridge().executeChatAction(scopeId, messageId, proposalId, conversationId)
        convId = updated.conversationId || conversationId
        if (convId) {
          const resolvedConvId = convId
          const updatedMsg = updated
          set((state) => ({
            messagesByConversation: {
              ...state.messagesByConversation,
              [resolvedConvId]: upsertMessage(state.messagesByConversation[resolvedConvId] ?? [], updatedMsg)
            }
          }))
        }
      } catch (err) {
        set({ error: messageOf(err) })
      } finally {
        set((state) => {
          const next = { ...state.busyActions }
          delete next[key]
          return { busyActions: next }
        })
      }

      if (
        updated &&
        convId &&
        continueOpts &&
        typeof bridge().continueChatAfterAction === 'function' &&
        shouldContinueAfterAction(
          updated,
          get().messagesByConversation[convId] ?? [],
          get().streamStatusByConversation[convId],
          proposalId,
          'execute'
        )
      ) {
        await runContinueAfterAction(scopeId, messageId, convId, continueOpts)
      }
    },

    dismissAction: async (scopeId, messageId, proposalId, conversationId, continueOpts) => {
      const key = `${messageId}:${proposalId}`
      if (get().busyActions[key]) return
      set((state) => ({
        busyActions: { ...state.busyActions, [key]: true },
        error: null
      }))
      let updated: ChatMessage | undefined
      let convId: string | undefined
      try {
        updated = await bridge().dismissChatAction(scopeId, messageId, proposalId, conversationId)
        convId = updated.conversationId || conversationId
        if (convId) {
          const resolvedConvId = convId
          const updatedMsg = updated
          set((state) => ({
            messagesByConversation: {
              ...state.messagesByConversation,
              [resolvedConvId]: upsertMessage(state.messagesByConversation[resolvedConvId] ?? [], updatedMsg)
            }
          }))
        }
      } catch (err) {
        set({ error: messageOf(err) })
      } finally {
        set((state) => {
          const next = { ...state.busyActions }
          delete next[key]
          return { busyActions: next }
        })
      }

      if (
        updated &&
        convId &&
        continueOpts &&
        typeof bridge().continueChatAfterAction === 'function' &&
        shouldContinueAfterAction(
          updated,
          get().messagesByConversation[convId] ?? [],
          get().streamStatusByConversation[convId],
          proposalId,
          'dismiss'
        )
      ) {
        await runContinueAfterAction(scopeId, messageId, convId, continueOpts)
      }
    },

    applyChatEvent: (event) => {
      switch (event.kind) {
        case 'chat-conversation-upsert':
          set((state) => ({
            conversationsById: {
              ...state.conversationsById,
              [event.conversation.id]: event.conversation
            }
          }))
          break
        case 'chat-conversation-deleted':
          set((state) => {
            const nextById = { ...state.conversationsById }
            delete nextById[event.conversationId]
            const nextMessages = { ...state.messagesByConversation }
            delete nextMessages[event.conversationId]
            const nextLoaded = { ...state.loadedConversations }
            delete nextLoaded[event.conversationId]
            const nextStatus = { ...state.streamStatusByConversation }
            delete nextStatus[event.conversationId]
            const nextUnread = { ...state.unreadConversations }
            delete nextUnread[event.conversationId]
            const nextActive = { ...state.activeConversationIdByScope }
            if (nextActive[event.scopeId] === event.conversationId) {
              const remaining = sortConversations(
                Object.values(nextById).filter((c) => c.scopeId === event.scopeId && !c.archived)
              )
              nextActive[event.scopeId] = remaining[0]?.id ?? null
              writeActiveMap(nextActive)
            }
            return {
              conversationsById: nextById,
              messagesByConversation: nextMessages,
              loadedConversations: nextLoaded,
              streamStatusByConversation: nextStatus,
              unreadConversations: nextUnread,
              activeConversationIdByScope: nextActive
            }
          })
          break
        case 'chat-message-upsert':
          set((state) => ({
            messagesByConversation: {
              ...state.messagesByConversation,
              [event.conversationId]: upsertMessage(
                state.messagesByConversation[event.conversationId] ?? [],
                event.message
              )
            },
            loadedConversations: { ...state.loadedConversations, [event.conversationId]: true }
          }))
          break
        case 'chat-delta':
          set((state) => {
            const list = state.messagesByConversation[event.conversationId] ?? []
            const idx = list.findIndex((m) => m.id === event.messageId)
            if (idx < 0) return state
            const target = list[idx]
            const updated: ChatMessage = { ...target, content: target.content + event.delta }
            return {
              messagesByConversation: {
                ...state.messagesByConversation,
                [event.conversationId]: list.map((m, i) => (i === idx ? updated : m))
              }
            }
          })
          break
        case 'chat-status':
          set((state) => {
            const prevPhase = state.streamStatusByConversation[event.conversationId]?.phase ?? 'idle'
            const isActiveViewed =
              state.open && state.activeConversationIdByScope[event.scopeId] === event.conversationId
            const nextUnread = { ...state.unreadConversations }
            if (prevPhase !== 'idle' && event.phase === 'idle' && !isActiveViewed) {
              nextUnread[event.conversationId] = true
            }
            return {
              streamStatusByConversation: {
                ...state.streamStatusByConversation,
                [event.conversationId]: {
                  phase: event.phase,
                  messageId: event.messageId,
                  detail: event.detail,
                  toolTraces: event.toolTraces
                }
              },
              unreadConversations: nextUnread
            }
          })
          break
        case 'chat-cleared':
          set((state) => {
            if (event.conversationId) {
              return {
                messagesByConversation: { ...state.messagesByConversation, [event.conversationId]: [] },
                streamStatusByConversation: {
                  ...state.streamStatusByConversation,
                  [event.conversationId]: { phase: 'idle' }
                }
              }
            }
            const nextMessages = { ...state.messagesByConversation }
            const nextStatus = { ...state.streamStatusByConversation }
            for (const conv of Object.values(state.conversationsById)) {
              if (conv.scopeId === event.scopeId) {
                nextMessages[conv.id] = []
                nextStatus[conv.id] = { phase: 'idle' }
              }
            }
            return {
              messagesByConversation: nextMessages,
              streamStatusByConversation: nextStatus
            }
          })
          break
      }
    }
    }
  })
}

export const useChatStore = createChatStore(() => window.api)
