import { create } from 'zustand'
import type { AssistantEffort, ModelRef, UiLocale } from '@shared/domain'
import {
  CHAT_ALL_SCOPES,
  chatScopeForContext,
  conversationMatchesScope,
  threadScopeForConversation,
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

export type ViewContextPatch = Omit<Partial<ChatViewContext>, 'view' | 'campaignId' | 'projectId'>
type ViewContextRegistration = Pick<ChatViewContext, 'view' | 'campaignId' | 'projectId'> & { patch: ViewContextPatch }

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

export function activeChatConversation(
  state: Pick<ChatStoreState, 'activeConversationIdByScope' | 'conversationsById'>,
  scopeId: string
): ChatConversation | undefined {
  const conversation = state.conversationsById[state.activeConversationIdByScope[scopeId] ?? '']
  return conversation && threadScopeForConversation(conversation) === scopeId ? conversation : undefined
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
  viewContext: ViewContextRegistration | null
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
  viewedConversationId: string | null
  draftByKey: Record<string, string>
  modelByKey: Record<string, ModelRef>
  busyActions: Record<string, boolean>
  error: string | null

  setOpen: (open: boolean) => void
  toggleOpen: () => void
  setWidth: (width: number) => void
  setViewContext: (registration: ViewContextRegistration | null) => void
  lockContext: (context: ChatViewContext) => void
  unlockContext: () => void
  detachProject: (projectId: string) => void
  clearError: () => void
  setDraft: (key: string, value: string) => void
  setModelOverride: (key: string, model?: ModelRef) => void
  setViewedConversation: (conversationId: string | null) => void

  loadConversations: (
    scopeId: string,
    opts?: ListChatConversationsOptions & { force?: boolean; preferredStudyId?: string | null }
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
    const conversationLoads = new Map<string, Promise<ChatConversation[]>>()
    const messageLoads = new Map<string, symbol>()

    const removeConversations = (state: ChatStoreState, ids: string[]): Partial<ChatStoreState> => {
      const conversationsById = { ...state.conversationsById }
      const messagesByConversation = { ...state.messagesByConversation }
      const loadedConversations = { ...state.loadedConversations }
      const loadingConversations = { ...state.loadingConversations }
      const streamStatusByConversation = { ...state.streamStatusByConversation }
      const unreadConversations = { ...state.unreadConversations }
      const draftByKey = { ...state.draftByKey }
      const modelByKey = { ...state.modelByKey }
      for (const id of ids) {
        messageLoads.delete(id)
        delete conversationsById[id]
        delete messagesByConversation[id]
        delete loadedConversations[id]
        delete loadingConversations[id]
        delete streamStatusByConversation[id]
        delete unreadConversations[id]
        delete draftByKey[id]
        delete modelByKey[id]
      }
      const activeConversationIdByScope = { ...state.activeConversationIdByScope }
      for (const [scopeId, id] of Object.entries(activeConversationIdByScope)) {
        if (id && ids.includes(id)) {
          activeConversationIdByScope[scopeId] = sortConversations(Object.values(conversationsById).filter(
            (conversation) => !conversation.archived && threadScopeForConversation(conversation) === scopeId
          ))[0]?.id ?? null
        }
      }
      writeActiveMap(activeConversationIdByScope)
      return {
        conversationsById, messagesByConversation, loadedConversations, loadingConversations,
        streamStatusByConversation, unreadConversations, draftByKey, modelByKey, activeConversationIdByScope
      }
    }

    const runContinueAfterAction = async (
      scopeId: string,
      messageId: string,
      convId: string,
      continueOpts: ChatActionContinueOptions
    ): Promise<void> => {
      const model = get().modelByKey[convId]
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
          ...(continueOpts.effort ? { effort: continueOpts.effort } : {}),
          ...(model ? { model } : {})
        })
        if (finalMsg) {
          const resolvedConvId = finalMsg.conversationId || convId
          set((state) => ({
            messagesByConversation: {
              ...state.messagesByConversation,
              [resolvedConvId]: upsertMessage(state.messagesByConversation[resolvedConvId] ?? [], finalMsg)
            },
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
    viewedConversationId: null,
    draftByKey: {},
    modelByKey: {},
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
    detachProject: (projectId) => set((state) => {
      const conversationsById = { ...state.conversationsById }
      for (const conversation of Object.values(conversationsById)) {
        if (conversation.projectId === projectId) {
          conversationsById[conversation.id] = { ...conversation, projectId: undefined }
        }
      }
      return {
        conversationsById,
        ...(state.lockedContext?.projectId === projectId ? { lockedContext: null } : {})
      }
    }),
    clearError: () => set({ error: null }),
    setDraft: (key, value) =>
      set((state) => ({
        draftByKey: { ...state.draftByKey, [key]: value }
      })),
    setModelOverride: (key, model) => set((state) => {
      const modelByKey = { ...state.modelByKey }
      if (model) modelByKey[key] = model
      else delete modelByKey[key]
      return { modelByKey }
    }),
    setViewedConversation: (conversationId) =>
      set((state) => {
        if (!conversationId || !state.unreadConversations[conversationId]) return { viewedConversationId: conversationId }
        const next = { ...state.unreadConversations }
        delete next[conversationId]
        return { viewedConversationId: conversationId, unreadConversations: next }
      }),

    loadConversations: async (scopeId, opts) => {
      const query = opts?.query?.trim()
      const includeArchived = opts?.includeArchived
      const loadKey = `${scopeId}:${includeArchived ? 'all' : 'active'}`
      const matches = (conversation: ChatConversation): boolean =>
        conversationMatchesScope(conversation, scopeId) && Boolean(includeArchived || !conversation.archived)
      const baseline = get().conversationsById
      const inFlight = conversationLoads.get(loadKey)
      if (!query && inFlight) return inFlight
      if (!query && !opts?.force && get().loadedConversationScopes[loadKey]) {
        return sortConversations(Object.values(baseline).filter(matches))
      }

      if (!query) {
        set((state) => ({
          loadingConversationScopes: { ...state.loadingConversationScopes, [loadKey]: true },
          error: null
        }))
      }
      const load = async (): Promise<ChatConversation[]> => {
        try {
          const list = await bridge().listChatConversations(scopeId, { includeArchived, ...(query ? { query } : {}) })
          if (query) return list
          set((state) => {
            const listed = new Set(list.map((conversation) => conversation.id))
            // Keep mutations delivered while this snapshot was in flight.
            const missing = Object.values(state.conversationsById)
              .filter((conversation) => baseline[conversation.id] === conversation && matches(conversation) && !listed.has(conversation.id))
              .map((conversation) => conversation.id)
            const removed = missing.length ? removeConversations(state, missing) : {}
            const nextById = { ...(removed.conversationsById ?? state.conversationsById) }
            for (const conversation of list) {
              if (state.conversationsById[conversation.id] === baseline[conversation.id]) {
                nextById[conversation.id] = conversation
              }
            }
            const nextActive = { ...(removed.activeConversationIdByScope ?? state.activeConversationIdByScope) }
            if (scopeId !== CHAT_ALL_SCOPES &&
              !activeChatConversation({ activeConversationIdByScope: nextActive, conversationsById: nextById }, scopeId)) {
              const candidates = Object.values(nextById).filter((conversation) => threadScopeForConversation(conversation) === scopeId)
              // Older versions saved the selection by study. Restore it the first time the project is opened.
              const legacySelections = candidates.filter((conversation) => nextActive[conversation.scopeId] === conversation.id)
              const preferred = legacySelections.find((conversation) => conversation.scopeId === opts?.preferredStudyId)
                ?? legacySelections.sort((a, b) => b.updatedAt - a.updatedAt)[0]
              const fallback = preferred ?? sortConversations(candidates.filter((conversation) => !conversation.archived))[0]
              // A cached selection may be archived and absent from an active-only result.
              if (fallback && (includeArchived || !nextActive[scopeId])) {
                nextActive[scopeId] = fallback.id
                writeActiveMap(nextActive)
              }
            }
            return {
              ...removed,
              conversationsById: nextById,
              activeConversationIdByScope: nextActive,
              loadedConversationScopes: { ...state.loadedConversationScopes, [loadKey]: true },
              loadingConversationScopes: { ...state.loadingConversationScopes, [loadKey]: false }
            }
          })
          return list
        } catch (err) {
          set((state) => ({
            ...(!query ? { loadingConversationScopes: { ...state.loadingConversationScopes, [loadKey]: false } } : {}),
            error: messageOf(err)
          }))
          return []
        }
      }
      if (query) return load()
      const request = load().finally(() => conversationLoads.delete(loadKey))
      conversationLoads.set(loadKey, request)
      return request
    },

    createConversation: async (scopeId, title) => {
      set({ error: null })
      try {
        const created = await bridge().createChatConversation(scopeId, title)
        set((state) => {
          const nextActive = { ...state.activeConversationIdByScope, [scopeId]: created.id }
          const draftKey = `draft:${scopeId}`
          const modelByKey = { ...state.modelByKey }
          if (modelByKey[draftKey]) {
            modelByKey[created.id] = modelByKey[draftKey]
            delete modelByKey[draftKey]
          }
          writeActiveMap(nextActive)
          return {
            conversationsById: { ...state.conversationsById, [created.id]: created },
            activeConversationIdByScope: nextActive,
            messagesByConversation: { ...state.messagesByConversation, [created.id]: [] },
            loadedConversations: { ...state.loadedConversations, [created.id]: true },
            modelByKey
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
      try {
        await bridge().deleteChatConversation(conversationId)
        set((state) => removeConversations(state, [conversationId]))
      } catch (err) {
        set({ error: messageOf(err) })
      }
    },

    duplicateConversation: async (conversationId, upToMessageId) => {
      set({ error: null })
      try {
        const cloned = await bridge().duplicateChatConversation(conversationId, upToMessageId)
        set((state) => {
          const nextActive = { ...state.activeConversationIdByScope, [threadScopeForConversation(cloned)]: cloned.id }
          const model = state.modelByKey[conversationId]
          writeActiveMap(nextActive)
          return {
            conversationsById: { ...state.conversationsById, [cloned.id]: cloned },
            activeConversationIdByScope: nextActive,
            ...(model ? { modelByKey: { ...state.modelByKey, [cloned.id]: model } } : {})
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
      if (get().loadingConversations[conversationId] || (!force && get().loadedConversations[conversationId])) {
        return
      }
      const baseline = get().messagesByConversation[conversationId]
      const request = Symbol()
      messageLoads.set(conversationId, request)
      set((state) => ({
        loadingConversations: { ...state.loadingConversations, [conversationId]: true },
        error: null
      }))
      try {
        const list = await bridge().listChatMessages(scopeId, conversationId)
        if (messageLoads.get(conversationId) !== request) return
        set((state) => {
          const sinceLoad = (state.messagesByConversation[conversationId] ?? []).filter((message) => !baseline?.includes(message))
          const messages = sinceLoad.reduce(upsertMessage, list).sort((a, b) => a.createdAt - b.createdAt)
          return {
            messagesByConversation: { ...state.messagesByConversation, [conversationId]: messages },
            loadedConversations: { ...state.loadedConversations, [conversationId]: true },
            loadingConversations: { ...state.loadingConversations, [conversationId]: false }
          }
        })
      } catch (err) {
        if (messageLoads.get(conversationId) !== request) return
        set((state) => ({
          loadingConversations: { ...state.loadingConversations, [conversationId]: false },
          error: messageOf(err)
        }))
      } finally {
        if (messageLoads.get(conversationId) === request) messageLoads.delete(conversationId)
      }
    },

    sendMessage: async (content, context, opts) => {
      const trimmed = content.trim()
      if (!trimmed) return undefined
      const scopeId = chatScopeForContext(context)
      set({ error: null })

      if (!opts?.conversationId && !activeChatConversation(get(), scopeId)) {
        await get().loadConversations(scopeId, { includeArchived: true, preferredStudyId: context.campaignId })
        if (!get().loadedConversationScopes[`${scopeId}:all`]) return undefined
      }
      const state = get()
      let conversationId = opts?.conversationId ?? activeChatConversation(state, scopeId)?.id
      const model = state.modelByKey[conversationId ?? `draft:${scopeId}`]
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
          ...(opts?.effort ? { effort: opts.effort } : {}),
          ...(model ? { model } : {})
        })
        const resolvedConvId = finalMsg.conversationId || conversationId
        set((state) => !state.conversationsById[resolvedConvId] ? state : ({
          messagesByConversation: {
            ...state.messagesByConversation,
            [resolvedConvId]: upsertMessage(state.messagesByConversation[resolvedConvId] ?? [], finalMsg)
          }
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
            messageLoads.delete(conversationId)
            return {
              messagesByConversation: { ...state.messagesByConversation, [conversationId]: [] },
              loadingConversations: { ...state.loadingConversations, [conversationId]: false },
              streamStatusByConversation: {
                ...state.streamStatusByConversation,
                [conversationId]: { phase: 'idle' }
              }
            }
          }
          const ids = Object.values(state.conversationsById).filter((conv) => conv.scopeId === scopeId).map((conv) => conv.id)
          return removeConversations(state, ids)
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
          set((state) => removeConversations(state, [event.conversationId]))
          break
        case 'chat-message-upsert':
          set((state) => ({
            messagesByConversation: {
              ...state.messagesByConversation,
              [event.conversationId]: upsertMessage(
                state.messagesByConversation[event.conversationId] ?? [],
                event.message
              )
            }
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
            const isActiveViewed = state.open && state.viewedConversationId === event.conversationId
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
              messageLoads.delete(event.conversationId)
              return {
                messagesByConversation: { ...state.messagesByConversation, [event.conversationId]: [] },
                loadingConversations: { ...state.loadingConversations, [event.conversationId]: false },
                streamStatusByConversation: {
                  ...state.streamStatusByConversation,
                  [event.conversationId]: { phase: 'idle' }
                }
              }
            }
            const ids = Object.values(state.conversationsById)
              .filter((conv) => conv.scopeId === event.scopeId)
              .map((conv) => conv.id)
            return removeConversations(state, ids)
          })
          break
      }
    }
    }
  })
}

export const useChatStore = createChatStore(() => window.api)
