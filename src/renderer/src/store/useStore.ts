import type { MessageKey } from '../i18n/locale'
import { create } from 'zustand'
import type {
  AppSettings,
  Campaign,
  CampaignSnapshot
} from '@shared/domain'
import type { PlanningStage } from '@shared/engineering'
import type { EngineEvent, PreloadBridge } from '@shared/ipc'
import type { MetabolicReference } from '@shared/metabolicReference'
import type { KnowledgeKind } from '../knowledgeSearch'
import { useChatStore } from './useChatStore'

export type ViewKey =
  | 'dashboard'
  | 'monitor'
  | 'campaigns'
  | 'literature'
  | 'knowledge'
  | 'literature-research'
  | 'hosts'
  | 'pathways'
  | 'designs'
  | 'tournament'
  | 'proximity'
  | 'overview'
  | 'experiments'
  | 'expert'
  | 'log'
  | 'settings'

export type ExperimentSection = 'queue' | 'record' | 'notebook' | 'lineage' | 'calibration'
export type SettingsTabKey = 'engine' | 'assistant' | 'models' | 'providers' | 'appearance' | 'grounding' | 'storage'

const knowledgeSourceViews = {
  literature: 'literature', design: 'designs', result: 'experiments', roadmap: 'overview', entry: 'knowledge'
} as const satisfies Record<KnowledgeKind, ViewKey>

type WorkspaceTask = {
  view: ViewKey
  campaignId?: string
} & ({ labelKey: MessageKey; label?: never } | { label: string; labelKey?: never })

type WorkspaceTaskState =
  | (WorkspaceTask & { status: 'running' })
  | (WorkspaceTask & { status: 'failed'; message: string })

export const REFERENCE_TASK = 'reference'
export type PlanningSuggestion =
  | { status: 'running'; startedAt: number }
  | { status: 'complete'; addedIds: string[] }
  | { status: 'failed'; message: string }

interface State {
  experimentSection: ExperimentSection
  openExperiments: (section: ExperimentSection) => void
  sourceRecordId: string | null
  knowledgeTab: 'search' | 'entries'
  openKnowledgeSource: (kind: KnowledgeKind, id: string) => void
  /** Open the knowledge base on one of its tabs, clearing a focused record. */
  selectKnowledgeTab: (tab: 'search' | 'entries') => void
  ready: boolean
  error: string | null
  loadingSnapshot: boolean
  settings: AppSettings | null
  campaigns: Campaign[]
  selectedId: string | null
  snapshot: CampaignSnapshot | null
  view: ViewKey
  settingsTab: SettingsTabKey
  openSettings: (tab?: SettingsTabKey) => void
  selectedDesignId: string | null
  workspaceTasks: ReadonlyMap<string, WorkspaceTaskState>
  referenceLookup: { query: string; result?: MetabolicReference }
  planningSuggestions: Record<string, Partial<Record<PlanningStage, PlanningSuggestion>> | undefined>

  init: () => Promise<void>
  dispose: () => void
  clearError: () => void
  reportError: (error: unknown) => void
  setView: (v: ViewKey) => void
  selectCampaign: (id: string | null) => Promise<void>
  refreshCampaigns: () => Promise<void>
  refreshSnapshot: () => Promise<void>
  setSettings: (s: AppSettings) => void
  openDesign: (id: string | null) => void
  suggestOptions: (id: string, stage: PlanningStage) => Promise<void>
  applyEvent: (e: EngineEvent) => void
  runWorkspaceTask: (key: string, task: WorkspaceTask, action: () => Promise<unknown>) => Promise<boolean>
  setReferenceQuery: (query: string) => void
  lookupReference: (query: string) => Promise<boolean>
}

const MAX_EVENTS = 600

/** A factory keeps subscriptions and request versions scoped to one app instance. */
export function createAppStore(bridge: () => PreloadBridge) {
  let initialization: Promise<void> | null = null
  let unsubscribe: (() => void) | null = null
  let requestVersion = 0
  let pending: { id: string; events: EngineEvent[] } | null = null
  let starting: EngineEvent[] | null = null

  return create<State>((set, get) => {
    const setSuggestion = (id: string, stage: PlanningStage, suggestion: PlanningSuggestion) =>
      set(({ planningSuggestions }) => ({
        planningSuggestions: { ...planningSuggestions, [id]: { ...planningSuggestions[id], [stage]: suggestion } }
      }))

    const loadSnapshot = async (id: string | null, clear: boolean): Promise<void> => {
      const version = ++requestVersion
      pending = id ? { id, events: [] } : null
      set({ selectedId: id, loadingSnapshot: !!id && (clear || !get().snapshot), error: null, ...(clear ? {
        snapshot: null, selectedDesignId: null, sourceRecordId: null, experimentSection: 'queue' as const, knowledgeTab: 'search' as const
      } : {}) })
      if (!id) {
        set({ snapshot: null })
        return
      }
      try {
        let snapshot = await bridge().getSnapshot(id)
        if (version !== requestVersion) return
        for (const event of pending?.events ?? []) {
          if (snapshot) snapshot = patchSnapshot(snapshot, event)
        }
        set({ snapshot, loadingSnapshot: false })
      } catch (err) {
        if (version === requestVersion) set({ error: messageOf(err), loadingSnapshot: false })
      } finally {
        if (version === requestVersion) pending = null
      }
    }

    return {
      ready: false,
      error: null,
      loadingSnapshot: false,
      settings: null,
      campaigns: [],
      selectedId: null,
      snapshot: null,
      view: 'dashboard',
      experimentSection: 'queue',
      openExperiments: (experimentSection) => set({ view: 'experiments', experimentSection, sourceRecordId: null }),
      sourceRecordId: null,
      knowledgeTab: 'search',
      openKnowledgeSource: (kind, id) => set({
        view: knowledgeSourceViews[kind],
        sourceRecordId: kind === 'design' ? null : id,
        selectedDesignId: kind === 'design' ? id : null,
        ...(kind === 'result' ? { experimentSection: 'notebook' as const } : {}),
        ...(kind === 'entry' ? { knowledgeTab: 'entries' as const } : {})
      }),
      selectKnowledgeTab: (knowledgeTab) => set({ view: 'knowledge', sourceRecordId: null, knowledgeTab }),
      settingsTab: 'engine',
      openSettings: (tab) => set((state) => ({
        view: 'settings',
        sourceRecordId: null,
        selectedDesignId: null,
        settingsTab: tab ?? state.settingsTab
      })),
      selectedDesignId: null,
      workspaceTasks: new Map(),
      referenceLookup: { query: '' },

      runWorkspaceTask: async (key, task, action) => {
        if (get().workspaceTasks.get(key)?.status === 'running') return false
        set(({ workspaceTasks }) => ({
          workspaceTasks: new Map(workspaceTasks).set(key, { ...task, status: 'running' })
        }))
        try {
          await action()
          set(({ workspaceTasks }) => {
            const next = new Map(workspaceTasks)
            next.delete(key)
            return { workspaceTasks: next }
          })
          return true
        } catch (error) {
          const message = messageOf(error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
          set(({ workspaceTasks }) => ({
            workspaceTasks: new Map(workspaceTasks).set(key, { ...task, status: 'failed', message })
          }))
          return false
        }
      },
      setReferenceQuery: (query) => set(({ referenceLookup }) => ({
        referenceLookup: { ...referenceLookup, query }
      })),
      lookupReference: (query) => get().runWorkspaceTask(
        REFERENCE_TASK,
        { view: 'pathways', labelKey: 'workspace.lookupReference' },
        async () => {
          set({ referenceLookup: { query } })
          const result = await bridge().lookupMetabolicReference(query)
          set({ referenceLookup: { query, result } })
        }
      ),
      planningSuggestions: {},

      init: () => {
        if (initialization) return initialization
        // Subscribe before reading, and replay events received while loading.
        // React StrictMode calls init twice; both calls share this promise.
        starting = []
        unsubscribe ??= bridge().onEngineEvent((event) => get().applyEvent(event))
        initialization = (async () => {
          try {
            const [settings, campaigns] = await Promise.all([bridge().getSettings(), bridge().listCampaigns()])
            set({ settings, campaigns, error: null })
            await loadSnapshot(campaigns[0]?.id ?? null, true)
            const events = starting ?? []
            starting = null
            for (const event of events) get().applyEvent(event)
            set({ ready: true })
          } catch (err) {
            starting = null
            unsubscribe?.()
            unsubscribe = null
            initialization = null
            set({ error: messageOf(err) })
          }
        })()
        return initialization
      },

      dispose: () => {
        unsubscribe?.()
        unsubscribe = null
        initialization = null
        starting = null
        pending = null
        requestVersion++
      },
      clearError: () => set({ error: null }),
      reportError: (error) => set({ error: messageOf(error) }),
      setView: (view) => set((state) => ({
        view, sourceRecordId: null,
        knowledgeTab: view === 'knowledge' && state.view !== 'knowledge' ? 'search' : state.knowledgeTab
      })),
      selectCampaign: (id) => loadSnapshot(id, true),
      refreshSnapshot: () => loadSnapshot(get().selectedId, false),
      refreshCampaigns: async () => {
        try {
          set({ campaigns: await bridge().listCampaigns() })
        } catch (err) {
          set({ error: messageOf(err) })
        }
      },
      setSettings: (settings) => set({ settings }),
      openDesign: (selectedDesignId) => set({ selectedDesignId }),
      suggestOptions: async (id, stage) => {
        const { campaigns, planningSuggestions, snapshot } = get()
        const campaign = snapshot?.campaign.id === id ? snapshot.campaign : campaigns.find((item) => item.id === id)
        if (!campaign || campaign.status === 'running' ||
          Object.values(planningSuggestions[id] ?? {}).some((suggestion) => suggestion.status === 'running')) return

        const existingIds = new Set(campaign.engineering?.[stage].map((option) => option.id))
        setSuggestion(id, stage, { status: 'running', startedAt: Date.now() })
        try {
          const updated = await bridge().suggestEngineeringOptions(id, stage)
          const addedIds = (updated.engineering?.[stage] ?? []).map((option) => option.id).filter((id) => !existingIds.has(id))
          setSuggestion(id, stage, { status: 'complete', addedIds })
        } catch (err) {
          setSuggestion(id, stage, { status: 'failed', message: messageOf(err) })
        }
      },

      applyEvent: (event) => {
        if (starting) {
          starting.push(event)
          return
        }
        if (
          event.kind === 'chat-conversation-upsert' ||
          event.kind === 'chat-conversation-deleted' ||
          event.kind === 'chat-message-upsert' ||
          event.kind === 'chat-delta' ||
          event.kind === 'chat-status' ||
          event.kind === 'chat-cleared'
        ) {
          useChatStore.getState().applyChatEvent(event)
          return
        }
        if (pending?.id === event.campaignId) pending.events.push(event)
        set((state) => {
          let campaigns = state.campaigns
          if (event.kind === 'campaign-upsert') campaigns = upsert(campaigns, event.campaign)
          if (event.kind === 'campaign-status') {
            campaigns = campaigns.map((c) => c.id === event.campaignId ? { ...c, status: event.status } : c)
          }
          return {
            campaigns,
            snapshot: state.snapshot?.campaign.id === event.campaignId
              ? patchSnapshot(state.snapshot, event)
              : state.snapshot
          }
        })
      }
    }
  })
}

export const useStore = createAppStore(() => window.api)

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const index = list.findIndex((entry) => entry.id === item.id)
  return index < 0 ? [...list, item] : list.map((entry, i) => i === index ? item : entry)
}

/** Idempotent so replaying a snapshot's overlapping event tail is safe. */
function patchSnapshot(snap: CampaignSnapshot, event: EngineEvent): CampaignSnapshot {
  switch (event.kind) {
    case 'campaign-upsert': return { ...snap, campaign: event.campaign }
    case 'campaign-status': return { ...snap, campaign: { ...snap.campaign, status: event.status } }
    case 'activity': return { ...snap, events: upsert(snap.events, event.event).slice(-MAX_EVENTS) }
    case 'statistics': return {
      ...snap,
      statistics: [...snap.statistics.filter((s) => s.at !== event.stats.at || s.cycle !== event.stats.cycle), event.stats]
    }
    case 'design-upsert': return { ...snap, designs: upsert(snap.designs, event.design) }
    case 'review-added': return { ...snap, reviews: upsert(snap.reviews, event.review) }
    case 'match-added': return { ...snap, matches: upsert(snap.matches, event.match) }
    case 'meta-review': return { ...snap, metaReviews: upsert(snap.metaReviews, event.metaReview) }
    case 'task-upsert': return { ...snap, tasks: upsert(snap.tasks, event.task) }
    case 'result-added': return { ...snap, results: upsert(snap.results ?? [], event.result) }
    case 'strain-upsert': return { ...snap, strains: upsert(snap.strains ?? [], event.strain) }
    case 'strain-removed': return {
      ...snap,
      strains: (snap.strains ?? []).filter((s) => s.id !== event.strainId)
    }
    case 'calibration-updated': return {
      ...snap,
      calibration: [...(snap.calibration ?? []).filter((c) => c.at !== event.calibration.at || c.cycle !== event.calibration.cycle), event.calibration]
    }
    case 'usage-updated': return { ...snap, usage: event.usage }
    case 'chat-conversation-upsert':
    case 'chat-conversation-deleted':
    case 'chat-message-upsert':
    case 'chat-delta':
    case 'chat-status':
    case 'chat-cleared':
      return snap
  }
}
