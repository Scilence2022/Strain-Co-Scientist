import { create } from 'zustand'
import type { AssistantEffort, UiLocale } from '@shared/domain'
import {
  chatScopeForCampaign,
  type ChatMessage,
  type ChatStreamPhase,
  type ChatToolTrace,
  type ChatViewContext
} from '@shared/chat'
import type { EngineEvent, PreloadBridge } from '@shared/ipc'

export type ChatEngineEvent = Extract<
  EngineEvent,
  { kind: 'chat-message-upsert' | 'chat-delta' | 'chat-status' | 'chat-cleared' }
>

export type ViewContextPatch = Omit<Partial<ChatViewContext>, 'view' | 'campaignId'>

export const CHAT_PANEL_MIN = 320
export const CHAT_PANEL_MAX = 780
const CHAT_OPEN_KEY = 'chat-panel-open'
const CHAT_WIDTH_KEY = 'chat-panel-width'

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

export interface ChatStreamStatus {
  phase: ChatStreamPhase
  messageId?: string
  detail?: string
  toolTraces?: ChatToolTrace[]
}

export interface ChatStoreState {
  open: boolean
  width: number
  panelMode: 'chat' | 'settings'
  viewContext: ViewContextPatch | null
  lockedContext: ChatViewContext | null
  messagesByScope: Record<string, ChatMessage[]>
  loadedScopes: Record<string, boolean>
  loadingScopes: Record<string, boolean>
  streamStatusByScope: Record<string, ChatStreamStatus>
  busyActions: Record<string, boolean>
  error: string | null

  setOpen: (open: boolean) => void
  toggleOpen: () => void
  setWidth: (width: number) => void
  setPanelMode: (mode: 'chat' | 'settings') => void
  toggleSettingsMode: () => void
  setViewContext: (patch: ViewContextPatch | null) => void
  lockContext: (context: ChatViewContext) => void
  unlockContext: () => void
  clearError: () => void
  loadMessages: (scopeId: string, force?: boolean) => Promise<void>
  sendMessage: (
    content: string,
    context: ChatViewContext,
    opts?: { locale?: UiLocale; useTools?: boolean; effort?: AssistantEffort }
  ) => Promise<void>
  cancelStream: (scopeId: string) => Promise<void>
  clearMessages: (scopeId: string) => Promise<void>
  executeAction: (scopeId: string, messageId: string, proposalId: string) => Promise<void>
  dismissAction: (scopeId: string, messageId: string, proposalId: string) => Promise<void>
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
      : 390

  return create<ChatStoreState>((set, get) => ({
    open: readStorage(CHAT_OPEN_KEY) === 'true',
    width: initialWidth,
    panelMode: 'chat',
    viewContext: null,
    lockedContext: null,
    messagesByScope: {},
    loadedScopes: {},
    loadingScopes: {},
    streamStatusByScope: {},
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
    setPanelMode: (panelMode) => set({ panelMode }),
    toggleSettingsMode: () => set((state) => ({ panelMode: state.panelMode === 'settings' ? 'chat' : 'settings' })),
    setViewContext: (viewContext) => set({ viewContext }),
    lockContext: (lockedContext) => set({ lockedContext }),
    unlockContext: () => set({ lockedContext: null }),
    clearError: () => set({ error: null }),

    loadMessages: async (scopeId, force = false) => {
      if (!force && (get().loadedScopes[scopeId] || get().loadingScopes[scopeId])) return
      set((state) => ({
        loadingScopes: { ...state.loadingScopes, [scopeId]: true },
        error: null
      }))
      try {
        const list = await bridge().listChatMessages(scopeId)
        set((state) => ({
          messagesByScope: { ...state.messagesByScope, [scopeId]: list },
          loadedScopes: { ...state.loadedScopes, [scopeId]: true },
          loadingScopes: { ...state.loadingScopes, [scopeId]: false }
        }))
      } catch (err) {
        set((state) => ({
          loadingScopes: { ...state.loadingScopes, [scopeId]: false },
          error: messageOf(err)
        }))
      }
    },

    sendMessage: async (content, context, opts) => {
      const trimmed = content.trim()
      if (!trimmed) return
      const scopeId = chatScopeForCampaign(context.campaignId)
      set({ error: null })
      try {
        const finalMsg = await bridge().sendChatMessage({
          content: trimmed,
          context,
          locale: opts?.locale,
          useTools: opts?.useTools,
          ...(opts?.effort ? { effort: opts.effort } : {})
        })
        set((state) => ({
          messagesByScope: {
            ...state.messagesByScope,
            [scopeId]: upsertMessage(state.messagesByScope[scopeId] ?? [], finalMsg)
          },
          loadedScopes: { ...state.loadedScopes, [scopeId]: true }
        }))
      } catch (err) {
        set({ error: messageOf(err) })
      }
    },

    cancelStream: async (scopeId) => {
      try {
        await bridge().cancelChatStream(scopeId)
      } catch (err) {
        set({ error: messageOf(err) })
      }
    },

    clearMessages: async (scopeId) => {
      try {
        await bridge().clearChatMessages(scopeId)
        set((state) => ({
          messagesByScope: { ...state.messagesByScope, [scopeId]: [] },
          streamStatusByScope: { ...state.streamStatusByScope, [scopeId]: { phase: 'idle' } }
        }))
      } catch (err) {
        set({ error: messageOf(err) })
      }
    },

    executeAction: async (scopeId, messageId, proposalId) => {
      const key = `${messageId}:${proposalId}`
      if (get().busyActions[key]) return
      set((state) => ({
        busyActions: { ...state.busyActions, [key]: true },
        error: null
      }))
      try {
        const updated = await bridge().executeChatAction(scopeId, messageId, proposalId)
        set((state) => ({
          messagesByScope: {
            ...state.messagesByScope,
            [scopeId]: upsertMessage(state.messagesByScope[scopeId] ?? [], updated)
          }
        }))
      } catch (err) {
        set({ error: messageOf(err) })
      } finally {
        set((state) => {
          const next = { ...state.busyActions }
          delete next[key]
          return { busyActions: next }
        })
      }
    },

    dismissAction: async (scopeId, messageId, proposalId) => {
      const key = `${messageId}:${proposalId}`
      if (get().busyActions[key]) return
      set((state) => ({
        busyActions: { ...state.busyActions, [key]: true },
        error: null
      }))
      try {
        const updated = await bridge().dismissChatAction(scopeId, messageId, proposalId)
        set((state) => ({
          messagesByScope: {
            ...state.messagesByScope,
            [scopeId]: upsertMessage(state.messagesByScope[scopeId] ?? [], updated)
          }
        }))
      } catch (err) {
        set({ error: messageOf(err) })
      } finally {
        set((state) => {
          const next = { ...state.busyActions }
          delete next[key]
          return { busyActions: next }
        })
      }
    },

    applyChatEvent: (event) => {
      switch (event.kind) {
        case 'chat-message-upsert':
          set((state) => ({
            messagesByScope: {
              ...state.messagesByScope,
              [event.scopeId]: upsertMessage(state.messagesByScope[event.scopeId] ?? [], event.message)
            },
            loadedScopes: { ...state.loadedScopes, [event.scopeId]: true }
          }))
          break
        case 'chat-delta':
          set((state) => {
            const list = state.messagesByScope[event.scopeId] ?? []
            const idx = list.findIndex((m) => m.id === event.messageId)
            if (idx < 0) return state
            const target = list[idx]
            const updated: ChatMessage = { ...target, content: target.content + event.delta }
            return {
              messagesByScope: {
                ...state.messagesByScope,
                [event.scopeId]: list.map((m, i) => (i === idx ? updated : m))
              }
            }
          })
          break
        case 'chat-status':
          set((state) => ({
            streamStatusByScope: {
              ...state.streamStatusByScope,
              [event.scopeId]: {
                phase: event.phase,
                messageId: event.messageId,
                detail: event.detail,
                toolTraces: event.toolTraces
              }
            }
          }))
          break
        case 'chat-cleared':
          set((state) => ({
            messagesByScope: { ...state.messagesByScope, [event.scopeId]: [] },
            streamStatusByScope: { ...state.streamStatusByScope, [event.scopeId]: { phase: 'idle' } }
          }))
          break
      }
    }
  }))
}

export const useChatStore = createChatStore(() => window.api)
