import type { MessageKey } from '../i18n/locale'
import { create } from 'zustand'
import type {
  AppSettings,
  Campaign,
  CampaignSnapshot,
  Project,
  UiTheme
} from '@shared/domain'
import type { PlanningStage } from '@shared/engineering'
import type { EngineEvent, GlobalSearchHit, PreloadBridge } from '@shared/ipc'
import type { MetabolicReference } from '@shared/metabolicReference'
import { adoptPlan } from '@shared/projectPlan'
import { studiesOfProject } from '@shared/studyTree'
import type { KnowledgeKind } from '../knowledgeSearch'
import { useChatStore } from './useChatStore'

export type ViewKey =
  | 'dashboard'
  | 'monitor'
  | 'campaigns'
  | 'studies'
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
  | 'strains-plasmids'

export type ExperimentSection = 'queue' | 'record' | 'notebook' | 'lineage' | 'calibration'
export type SettingsTabKey = 'engine' | 'assistant' | 'models' | 'providers' | 'appearance' | 'grounding' | 'storage'
export type AssetTab = 'strains' | 'plasmids'

const knowledgeSourceViews = {
  literature: 'literature', design: 'designs', result: 'experiments', roadmap: 'overview', entry: 'knowledge'
} as const satisfies Record<KnowledgeKind, ViewKey>

const studyScopedViews = new Set<ViewKey>([
  'dashboard',
  'monitor',
  'literature-research',
  'designs',
  'tournament',
  'proximity',
  'overview',
  'experiments',
  'expert',
  'log'
])

export type KnowledgeTab = 'search' | 'entries' | 'shared'

type WorkspaceTask = {
  view: ViewKey
  campaignId?: string
  /** The project a project-level task is running for, such as planning its engineering plan. */
  projectId?: string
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
  knowledgeTab: KnowledgeTab
  openKnowledgeSource: (kind: KnowledgeKind, id: string, studyId?: string) => void
  /** Open shared chassis/lab knowledge on one of its entries. */
  openSharedKnowledgeEntry: (entryId: string | null) => void
  openProjectKnowledgeEntry: (projectId: string, entryId: string) => Promise<void>
  openGlobalKnowledgeHit: (hit: GlobalSearchHit) => Promise<void>
  /** Open the knowledge base on one of its tabs, clearing a focused record. */
  selectKnowledgeTab: (tab: KnowledgeTab) => void
  /**
   * Advances after a burst of study record changes, when the persisted search
   * index and the project-wide records can be refreshed together.
   */
  studyRecordsRevision: number
  knowledgeRevision: number
  projectAssetRevisions: Partial<Record<string, number>>
  projectKnowledgeRevisions: Partial<Record<string, number>>
  sharedKnowledgeRevision: number
  ready: boolean
  error: string | null
  loadingSnapshot: boolean
  settings: AppSettings | null
  projects: Project[]
  selectedProjectId: string | null
  campaigns: Campaign[]
  selectedId: string | null
  snapshot: CampaignSnapshot | null
  view: ViewKey
  settingsTab: SettingsTabKey
  settingsThemePreview: UiTheme | null
  setSettingsThemePreview: (theme: UiTheme) => void
  openSettings: (tab?: SettingsTabKey) => void
  closeSettings: () => void
  selectedDesignId: string | null
  pendingEditor: { kind: 'project' } | { kind: 'new-study'; projectId: string; parentStudyId?: string }
    | { kind: 'edit-study'; studyId: string } | null
  requestCreateProject: () => void
  /** Ask for a new study in `projectId`, optionally as a sub-study of `parentStudyId`. */
  requestCreateStudy: (projectId: string, parentStudyId?: string) => void
  requestEditStudy: (studyId: string) => void
  closeEditor: () => void
  /** Active tab of the project's strain and plasmid lists; the last one used is kept. */
  assetTab: AssetTab
  openAssets: (tab?: AssetTab) => void
  workspaceTasks: ReadonlyMap<string, WorkspaceTaskState>
  referenceLookup: { query: string; result?: MetabolicReference }
  /** Planning suggestions in flight or just finished, keyed by project id: the plan is the project's. */
  planningSuggestions: Record<string, Partial<Record<PlanningStage, PlanningSuggestion>> | undefined>

  init: () => Promise<void>
  dispose: () => void
  clearError: () => void
  reportError: (error: unknown) => void
  setView: (v: ViewKey) => void
  selectProject: (projectId: string | null, clearStudy?: boolean) => Promise<void>
  refreshProjects: () => Promise<void>
  selectCampaign: (id: string | null) => Promise<void>
  refreshCampaigns: () => Promise<void>
  refreshSnapshot: () => Promise<void>
  setSettings: (s: AppSettings) => void
  openDesign: (id: string | null) => void
  /** Ask the model for host or pathway candidates for a project's plan, which every study of it shares. */
  suggestOptions: (projectId: string, stage: PlanningStage) => Promise<void>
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
  let viewBeforeSettings: Exclude<ViewKey, 'settings'> = 'dashboard'
  let recordsTimer: ReturnType<typeof setTimeout> | null = null

  /** Events through which a study gains or changes the records the knowledge base searches. */
  const RECORD_EVENTS = new Set<EngineEvent['kind']>([
    'design-upsert', 'review-added', 'meta-review', 'result-added', 'campaign-upsert'
  ])

  return create<State>((set, get) => {
    const setSuggestion = (id: string, stage: PlanningStage, suggestion: PlanningSuggestion) =>
      set(({ planningSuggestions }) => ({
        planningSuggestions: { ...planningSuggestions, [id]: { ...planningSuggestions[id], [stage]: suggestion } }
      }))

    /** Switch to a project and open one of its records in the knowledge base. */
    const openProjectRecord = async (projectId: string, kind: 'entry' | 'literature', recordId: string) => {
      if (!get().projects.some((project) => project.id === projectId)) return
      if (get().selectedProjectId !== projectId) await get().selectProject(projectId)
      if (get().selectedProjectId === projectId) get().openKnowledgeSource(kind, recordId)
    }

    const loadSnapshot = async (id: string | null, clear: boolean, projectId?: string | null): Promise<void> => {
      const version = ++requestVersion
      pending = id ? { id, events: [] } : null
      const matchedCampaign = id ? get().campaigns.find((c) => c.id === id) : undefined
      const nextProjectId = projectId !== undefined ? projectId
        : matchedCampaign ? (matchedCampaign.projectId ?? matchedCampaign.id) : get().selectedProjectId
      set({
        selectedId: id,
        selectedProjectId: nextProjectId,
        loadingSnapshot: !!id && (clear || !get().snapshot),
        error: null,
        ...(clear ? {
          snapshot: null, selectedDesignId: null, sourceRecordId: null, experimentSection: 'queue' as const, knowledgeTab: 'search' as const
        } : {})
      })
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
        set({
          snapshot,
          ...(snapshot ? { selectedProjectId: snapshot.campaign.projectId ?? snapshot.campaign.id } : {}),
          loadingSnapshot: false
        })
      } catch (err) {
        if (version === requestVersion) set({ error: messageOf(err), loadingSnapshot: false })
      } finally {
        if (version === requestVersion) pending = null
      }
    }

    const fetchProjectsSafe = async (campaigns: Campaign[]): Promise<Project[]> => {
      const api = bridge()
      if (typeof api.listProjects === 'function') {
        return api.listProjects()
      }
      return synthesizeProjectsFromCampaigns(campaigns)
    }

    return {
      ready: false,
      error: null,
      loadingSnapshot: false,
      settings: null,
      projects: [],
      selectedProjectId: null,
      campaigns: [],
      selectedId: null,
      snapshot: null,
      view: 'dashboard',
      pendingEditor: null,
      requestCreateProject: () => set({ view: 'campaigns', pendingEditor: { kind: 'project' }, selectedDesignId: null, sourceRecordId: null }),
      requestCreateStudy: (projectId, parentStudyId) => set({
        pendingEditor: {
          kind: 'new-study',
          projectId,
          ...(parentStudyId ? { parentStudyId } : {})
        },
        selectedDesignId: null
      }),
      requestEditStudy: (studyId) => set({ pendingEditor: { kind: 'edit-study', studyId }, selectedDesignId: null }),
      closeEditor: () => set({ pendingEditor: null }),
      assetTab: 'strains',
      openAssets: (tab) => set({
        view: 'strains-plasmids',
        sourceRecordId: null,
        selectedDesignId: null,
        ...(tab ? { assetTab: tab } : {})
      }),
      experimentSection: 'queue',
      openExperiments: (experimentSection) => set({ view: 'experiments', experimentSection, sourceRecordId: null }),
      sourceRecordId: null,
      knowledgeTab: 'search',
      openKnowledgeSource: (kind, id, studyId) => {
        const open = () => set({
          view: knowledgeSourceViews[kind],
          sourceRecordId: kind === 'design' ? null : id,
          selectedDesignId: kind === 'design' ? id : null,
          ...(kind === 'result' ? { experimentSection: 'notebook' as const } : {}),
          ...(kind === 'entry' ? { knowledgeTab: 'entries' as const } : {})
        })
        if (studyId && get().snapshot?.campaign.id !== studyId) {
          void get().selectCampaign(studyId).then(() => {
            if (get().snapshot?.campaign.id === studyId) open()
          })
        } else open()
      },
      openSharedKnowledgeEntry: (entryId) => set({
        view: 'knowledge', knowledgeTab: 'shared', sourceRecordId: entryId, selectedDesignId: null
      }),
      openProjectKnowledgeEntry: (projectId, entryId) => openProjectRecord(projectId, 'entry', entryId),
      openGlobalKnowledgeHit: async (hit) => {
        const { owner, kind, recordId } = hit
        if (owner.kind === 'shared') {
          get().openSharedKnowledgeEntry(recordId)
          return
        }
        if (owner.kind === 'project') {
          await openProjectRecord(owner.id, kind === 'literature' ? 'literature' : 'entry', recordId)
          return
        }
        if (get().snapshot?.campaign.id !== owner.id) await get().selectCampaign(owner.id)
        const { snapshot } = get()
        if (snapshot?.campaign.id !== owner.id) return
        if (kind === 'review') {
          const review = snapshot.reviews.find((item) => item.id === recordId)
          if (review) get().openKnowledgeSource('design', review.designId)
          else get().setView('designs')
        } else if (kind !== 'knowledge') {
          get().openKnowledgeSource(kind, recordId)
        }
      },
      selectKnowledgeTab: (knowledgeTab) => set({ view: 'knowledge', sourceRecordId: null, knowledgeTab }),
      studyRecordsRevision: 0,
      knowledgeRevision: 0,
      projectAssetRevisions: {},
      projectKnowledgeRevisions: {},
      sharedKnowledgeRevision: 0,
      settingsTab: 'engine',
      settingsThemePreview: null,
      setSettingsThemePreview: (settingsThemePreview) => set({ settingsThemePreview }),
      openSettings: (tab) => {
        const { view, settingsTab } = get()
        if (view !== 'settings') viewBeforeSettings = view
        set({
          view: 'settings',
          sourceRecordId: null,
          selectedDesignId: null,
          settingsTab: tab ?? settingsTab,
          ...(view !== 'settings' ? { settingsThemePreview: null } : {})
        })
      },
      closeSettings: () => {
        if (get().view === 'settings') set({ view: viewBeforeSettings, settingsThemePreview: null })
      },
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
          const message = ipcMessage(error)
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
            const projects = await fetchProjectsSafe(campaigns)
            const initialStudy = campaigns[0] ?? null
            const initialProjectId = initialStudy
              ? (initialStudy.projectId ?? initialStudy.id)
              : (projects[0]?.id ?? null)
            set({ settings, campaigns, projects, selectedProjectId: initialProjectId, error: null })
            await loadSnapshot(initialStudy?.id ?? null, true)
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
        if (recordsTimer) clearTimeout(recordsTimer)
        recordsTimer = null
      },
      clearError: () => set({ error: null }),
      reportError: (error) => set({ error: messageOf(error) }),
      setView: (view) => {
        if (view === 'settings') {
          get().openSettings()
          return
        }
        set((state) => ({
          view, sourceRecordId: null,
          knowledgeTab: view === 'knowledge' && state.view !== 'knowledge' ? 'search' : state.knowledgeTab
        }))
        if (!studyScopedViews.has(view)) return
        const { selectedId, selectedProjectId, campaigns } = get()
        if (selectedId || !selectedProjectId) return
        const projectStudies = studiesOfProject(campaigns, selectedProjectId)
        if (!projectStudies.length) return
        const preferred = projectStudies.find((s) => s.status === 'running') ?? projectStudies[0]
        void loadSnapshot(preferred.id, true)
      },
      selectProject: async (projectId, clearStudy = false) => {
        if (!projectId || clearStudy) {
          await loadSnapshot(null, true, projectId)
          return
        }
        const { campaigns, selectedId } = get()
        const projectStudies = campaigns.filter((c) => (c.projectId ?? c.id) === projectId)
        const currentStillInProject = selectedId && projectStudies.some((c) => c.id === selectedId)
        if (currentStillInProject) {
          set({ selectedProjectId: projectId })
          return
        }
        await loadSnapshot(projectStudies[0]?.id ?? null, true, projectId)
      },
      refreshProjects: async () => {
        try {
          const campaigns = await bridge().listCampaigns()
          const projects = await fetchProjectsSafe(campaigns)
          set((state) => {
            const hasSelectedProject = state.selectedProjectId && projects.some((p) => p.id === state.selectedProjectId)
            return {
              campaigns,
              projects,
              selectedProjectId: hasSelectedProject ? state.selectedProjectId : (projects[0]?.id ?? null)
            }
          })
        } catch (err) {
          set({ error: messageOf(err) })
        }
      },
      selectCampaign: (id) => loadSnapshot(id, true),
      refreshSnapshot: () => loadSnapshot(get().selectedId, false),
      refreshCampaigns: async () => {
        try {
          const campaigns = await bridge().listCampaigns()
          const projects = await fetchProjectsSafe(campaigns)
          set((state) => {
            const hasSelectedProject = state.selectedProjectId && projects.some((p) => p.id === state.selectedProjectId)
            return {
              campaigns,
              projects,
              selectedProjectId: hasSelectedProject ? state.selectedProjectId : (projects[0]?.id ?? null)
            }
          })
        } catch (err) {
          set({ error: messageOf(err) })
        }
      },
      setSettings: (settings) => set({ settings }),
      openDesign: (selectedDesignId) => set({ selectedDesignId }),
      suggestOptions: async (projectId, stage) => {
        const { campaigns, planningSuggestions, projects } = get()
        const project = projects.find((item) => item.id === projectId)
        // A running study keeps reading the project's plan, so the plan waits for it.
        const projectRunning = studiesOfProject(campaigns, projectId).some((study) => study.status === 'running')
        if (!project || projectRunning ||
          Object.values(planningSuggestions[projectId] ?? {}).some((suggestion) => suggestion.status === 'running')) return

        const existingIds = new Set(project.engineering?.[stage].map((option) => option.id))
        setSuggestion(projectId, stage, { status: 'running', startedAt: Date.now() })
        try {
          const updated = await bridge().suggestEngineeringOptions(projectId, stage)
          const addedIds = (updated.engineering?.[stage] ?? []).map((option) => option.id).filter((id) => !existingIds.has(id))
          setSuggestion(projectId, stage, { status: 'complete', addedIds })
        } catch (err) {
          setSuggestion(projectId, stage, { status: 'failed', message: messageOf(err) })
        }
      },

      applyEvent: (event) => {
        if (starting) {
          starting.push(event)
          return
        }
        if (event.kind === 'project-upsert') {
          set((state) => ({
            projects: upsert(state.projects, event.project).sort((a, b) => b.updatedAt - a.updatedAt)
          }))
          return
        }
        if (event.kind === 'project-assets-changed' || event.kind === 'project-knowledge-changed') {
          const key = event.kind === 'project-assets-changed' ? 'projectAssetRevisions' : 'projectKnowledgeRevisions'
          set((state) => {
            const revisions = state[key]
            return { ...state, [key]: { ...revisions, [event.projectId]: (revisions[event.projectId] ?? 0) + 1 } }
          })
          return
        }
        if (event.kind === 'shared-knowledge-changed') {
          set((state) => ({ sharedKnowledgeRevision: state.sharedKnowledgeRevision + 1 }))
          return
        }
        if (event.kind === 'knowledge-proposals-changed') {
          const { campaigns, selectedProjectId } = get()
          const campaign = campaigns.find(({ id }) => id === event.campaignId)
          if ((campaign?.projectId ?? event.campaignId) === selectedProjectId) {
            set((state) => ({ knowledgeRevision: state.knowledgeRevision + 1 }))
          }
          return
        }
        if (event.kind === 'project-deleted') {
          useChatStore.getState().detachProject(event.projectId)
          if (get().selectedProjectId === event.projectId) {
            requestVersion++
            pending = null
          }
          set((state) => {
            const projects = state.projects.filter((p) => p.id !== event.projectId)
            const campaigns = state.campaigns.filter((c) => (c.projectId ?? c.id) !== event.projectId)
            return {
              projects,
              campaigns,
              ...(state.selectedProjectId === event.projectId ? {
                selectedProjectId: projects[0]?.id ?? null,
                selectedId: null,
                snapshot: null,
                loadingSnapshot: false,
                selectedDesignId: null,
                sourceRecordId: null
              } : {})
            }
          })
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
        if (RECORD_EVENTS.has(event.kind) && !recordsTimer) {
          recordsTimer = setTimeout(() => {
            recordsTimer = null
            set((state) => ({ studyRecordsRevision: state.studyRecordsRevision + 1 }))
          }, 500)
        }
      }
    }
  })
}

export const useStore = createAppStore(() => window.api)

/** A failed request as the user should read it, without Electron's remote-method wrapper. */
export function ipcMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}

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
    case 'knowledge-proposals-changed': return snap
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
    case 'project-upsert':
    case 'project-deleted':
    case 'project-assets-changed':
    case 'project-knowledge-changed':
    case 'shared-knowledge-changed':
      return snap
  }
}

function synthesizeProjectsFromCampaigns(campaigns: Campaign[]): Project[] {
  const map = new Map<string, Project>()
  for (const c of campaigns) {
    const pid = c.projectId ?? c.id
    if (!map.has(pid)) {
      map.set(pid, {
        id: pid,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        title: c.title,
        productTarget: c.productTarget,
        folderPath: ''
      })
    }
  }
  // A study carries its project's plan, so the project's can be read off its studies.
  for (const [pid, project] of map) Object.assign(project, adoptPlan(studiesOfProject(campaigns, pid)))
  return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt)
}
