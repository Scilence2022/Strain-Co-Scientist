import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { genId } from '../util/id'
import type {
  AppSettings,
  Campaign,
  CampaignSnapshot,
  CampaignStatus,
  ExperimentalResult,
  HostContext,
  LLMProvider,
  McpRegistryServerConfig,
  McpServerConfig,
  LabContext,
  Project,
  Review,
  StrainDesign,
  StrainInstance
} from '@shared/domain'
import { compareDesigns, DEFAULT_COMPUTE_BUDGET, DEFAULT_TOURNAMENT_CONFIG, evidenceGradeFor, type TournamentConfig } from '@shared/domain'
import { formatGenotypeSummary, type SaveStrainInstanceInput } from '@shared/strainLineage'
import { projectIdOf, studiesOfProject, wouldLoopStudyTree } from '@shared/studyTree'
import { STUDY_OBJECTIVES } from '@shared/studyResearch'
import { studyFocusSchema } from '@shared/validation'
import { defaultLabContext } from '@shared/workbench'
import { chatScopeForProject } from '@shared/chat'
import { hostDisplayName } from '@shared/hosts'
import { effectiveHost, engineeringScope, engineeringScopeId, formatHost, hostKey, inEngineeringScope, resultScopeLabel,
  type EngineeringDecision, type EngineeringPlan, type PlanningStage } from '@shared/engineering'
import { planFields, samePlan, type ProjectPlan } from '@shared/projectPlan'
import { latestScopeCycle } from '@shared/roadmap'
import { decideEngineeringPlan, projectBrief, suggestEngineeringOptions } from './EngineeringPlanning'
import type {
  CreateCampaignInput,
  CreateProjectInput,
  EngineEvent,
  ExpertDesignInput,
  ExpertReviewInput,
  GlobalSearchHit,
  GlobalSearchOptions,
  McpTestResult,
  McpServerStatus,
  LlmPingResult,
  ProjectFolderSummary,
  ProviderCredentials,
  ProviderModelProbe,
  ModelListResult,
  OverviewGenResult,
  RebuildSearchIndexResult,
  RecordResultInput,
  SimulationSidecarTestResult,
  CompactStorageResult,
  StudyParameters,
  StudyRecords,
  SystemStatus,
  UpdateProjectInput
} from '@shared/ipc'
import { computeCalibration } from './learn/Calibration'
import { getProvider, getProviderProfile, resolveBaseUrl } from '@shared/providers'
import { Store } from '../memory/Store'
import { ProjectAssets } from '../assets/ProjectAssets'
import { createLLMClient, listModels, type LLMClient } from '../llm'
import { McpConnection, McpManager } from '../mcp/McpManager'
import { DeepResearchClient } from '../mcp/DeepResearchClient'
import { CodexomicsClient } from '../mcp/CodexomicsClient'
import { StrainMcpServer } from '../mcp/StrainMcpServer'
import { EngineContext } from './context'
import { Supervisor } from './Supervisor'
import { MetaReviewAgent, isEmptyOverview } from './agents/MetaReviewAgent'
import { decideMatch, INITIAL_ELO, updateElo, weightedTotal } from './tournament/Elo'
import { LiteratureLibrary } from '../reference/LiteratureLibrary'
import { LiteratureFullText } from '../reference/LiteratureFullText'
import { verifyCitationsForDesign } from '../reference/citationVerifier'
import { verifyDesignWithFallback } from '../simulation/MetabolicVerifier'
import { installGemSidecar, testGemSidecar } from '../simulation/GemSidecar'
import { KnowledgeEntries } from '../knowledge/KnowledgeEntries'
import { KnowledgeRetrieval } from '../knowledge/KnowledgeRetrieval'
import { KnowledgeProposals } from '../knowledge/KnowledgeProposals'
import { ChatService } from '../chat/ChatService'
import { importProjectArchive, serializeProjectArchive } from '../memory/ProjectArchive'
import { restoreProjectBackup, serializeProjectBackup } from '../memory/ProjectBackup'
import { listShareableProjectFiles, serializeProjectShare } from '../memory/ProjectShare'
import { previewProjectShareImport, importProjectShare } from '../memory/ProjectShareImport'
import type { ProjectShareOptions } from '@shared/projectShare'
import { literatureResearch, type LiteratureResearchStatus } from '@shared/literature'
import { activeResearchRound, scopeCyclesCompleted } from '@shared/researchRounds'
import { scopedMetaReviews } from '@shared/roadmap'
import type { ResearchRound } from '@shared/domain'

export const MAX_CONTINUATION_CYCLES = 20

export interface ContinueResearchInput {
  additionalCycles: number
  focus?: string
  source?: ResearchRound['source']
}

export interface ContinueResearchResult {
  ok: boolean
  started: boolean
  roundId: string
  fromCycle: number
  toCycle: number
  message: string
}

export interface StartNewStudyInput extends Partial<Pick<Campaign, 'objective' | 'researchType' | 'researchTarget'>> {
  /**
   * Optional existing study to inherit constraints, labContext and project
   * from. The new study is filed under it in the project tree. The host and
   * pathway come from the project either way.
   */
  sourceCampaignId?: string
  /** Optional owning project ID (defaults to sourceCampaign's projectId when present). */
  projectId?: string
  title: string
  goal: string
  productTarget?: string
  /**
   * The host for the study's project, when that project has none yet: every
   * study of a project shares its host, so one that differs from the host the
   * project already uses is refused.
   */
  host?: HostContext
  maxCycles?: number
  targetDesigns?: number
  initialGeneration?: number
  /** When true (default), embed a concise synthesis of prior study/project findings into the new study's goal. */
  includeProjectSummary?: boolean
  /** Start the supervisor immediately after creating the study (default true). */
  startNow?: boolean
}

/** Digest of a study's roadmap and best designs, carried into a follow-up study's goal. */
export function followUpDigest(snapshot: CampaignSnapshot): string {
  const c = snapshot.campaign
  const lines: string[] = []
  const meta = scopedMetaReviews(snapshot.metaReviews, engineeringScopeId(c)).at(-1) ?? snapshot.metaReviews.at(-1)
  if (meta?.overview.summary) lines.push(`Prior roadmap (cycle ${meta.cycle}): ${meta.overview.summary.slice(0, 1200)}`)
  if (meta?.overview.openGaps?.length) lines.push(`Open gaps: ${meta.overview.openGaps.slice(0, 6).join('; ')}`)
  const top = snapshot.designs
    .filter((d) => inEngineeringScope(c, d) && (d.status === 'active' || d.status === 'flagged'))
    .sort(compareDesigns)
    .slice(0, 5)
  if (top.length) {
    lines.push(`Best prior designs: ${top.map((d) => `"${d.title}" (Elo ${d.elo}, ${d.evidence ?? 'predicted-only'})`).join('; ')}`)
  }
  const recorded = snapshot.results.filter((r) => r.status === 'recorded')
  if (recorded.length) {
    lines.push(`Wet-lab results: ${recorded.slice(-5).map((r) => `${snapshot.designs.find((d) => d.id === r.designId)?.title ?? r.designId}: ${r.outcome}`).join('; ')}`)
  }
  return lines.join('\n')
}

/**
 * Top-level engine. Owns the context-memory store, settings, the MCP manager,
 * and the live LLM client, and manages the lifecycle of every campaign's
 * Supervisor. The single entry point the IPC layer talks to.
 */
export class Engine {
  readonly literature: LiteratureLibrary
  readonly fullText: LiteratureFullText
  readonly knowledge: KnowledgeEntries
  readonly knowledgeProposals: KnowledgeProposals
  /** Project-level strain and plasmid registries. */
  readonly assets: ProjectAssets
  readonly chat: ChatService
  private knowledgeRetrieval: KnowledgeRetrieval
  private store: Store
  private mcp: McpManager
  private mcpExposure: StrainMcpServer
  private llm: LLMClient
  private ctx: EngineContext
  private running = new Map<string, { supervisor: Supervisor; done: Promise<void> }>()
  private planning = new Map<string, AbortController>()
  private planWrites = new Map<string, Promise<unknown>>()
  private closing = false
  private deleting = new Set<string>()
  private lifecycleVersions = new Map<string, number>()

  constructor(
    private emit: (event: EngineEvent) => void,
    storeRootOverride?: string
  ) {
    this.store = new Store(storeRootOverride)
    this.fullText = new LiteratureFullText(this.store)
    this.literature = new LiteratureLibrary(this.store, (id) => {
      void this.fullText.index(id).catch((error) => console.error('Could not index literature full text', error))
    }, (projectId) => this.emit({ kind: 'project-knowledge-changed', projectId }))
    this.knowledge = new KnowledgeEntries(this.store, (projectId) => {
      this.emit(projectId === null
        ? { kind: 'shared-knowledge-changed' }
        : { kind: 'project-knowledge-changed', projectId })
    })
    this.knowledgeProposals = new KnowledgeProposals(this.store, this.knowledge)
    this.knowledgeRetrieval = new KnowledgeRetrieval(this.store, this.knowledge, this.fullText, this.literature)
    this.assets = new ProjectAssets(this.store, (projectId) => this.emit({ kind: 'project-assets-changed', projectId }))
    const settings = this.store.getSettings()
    this.mcp = new McpManager(settings.mcp.deepResearch, settings.mcp.codexomics, settings.mcp.servers ?? [])
    this.llm = createLLMClient(settings)
    this.ctx = this.buildContext(settings)
    this.chat = new ChatService({
      store: this.store,
      getLlm: () => this.llm,
      getSettings: () => this.store.getSettings(),
      emit: this.emit,
      literature: this.literature,
      fullText: this.fullText,
      knowledge: this.knowledge,
      knowledgeRetrieval: this.knowledgeRetrieval,
      knowledgeProposals: this.knowledgeProposals,
      assets: this.assets,
      mcp: this.mcp,
      executors: {
        updateEngineeringPlan: (campaignId, decision) => this.updateEngineeringPlan(campaignId, decision),
        refineGoal: (campaignId, addendum) => this.refineGoal(campaignId, addendum),
        flagDesign: (campaignId, designId, flagged) => this.flagDesign(campaignId, designId, flagged),
        submitExpertReview: (input) => this.submitExpertReview(input),
        submitExpertDesign: (input) => this.submitExpertDesign(input),
        recordExperimentalResult: (input) => this.recordExperimentalResult(input),
        saveKnowledgeEntry: (projectId, entry) => this.knowledge.save(projectId, entry),
        saveSharedKnowledgeEntry: (entry) => this.knowledge.saveShared(entry),
        updateLabContext: (campaignId, context) => this.updateLabContext(campaignId, context),
        runDesignSimulation: (campaignId, designId) => this.runDesignSimulation(campaignId, designId),
        saveStrainInstance: (input) => this.saveStrainInstance(input),
        registerProjectStrain: (projectId, input) => this.assets.saveStrain(projectId, input),
        registerProjectPlasmid: (projectId, input) => this.assets.savePlasmid(projectId, input),
        regenerateOverview: (campaignId) => this.regenerateOverview(campaignId),
        continueResearch: (campaignId, input) => this.continueResearch(campaignId, input),
        startNewStudy: (input) => this.startNewStudy(input)
      }
    })
    this.mcpExposure = new StrainMcpServer(this)
    void this.mcpExposure.configure(settings.mcpServer)
      .catch((error) => console.error('Could not start the StrainForge AI MCP server', error))
    // Hydrate SQLite FTS5 index with shared knowledge entries asynchronously on startup.
    void this.knowledge.listShared()
      .then((shared) => { if (shared.length) this.store.syncKnowledgeIndex('shared', '__shared__', shared) })
      .catch(() => {})
  }

  private buildContext(settings: AppSettings): EngineContext {
    return new EngineContext(
      this.store,
      this.llm,
      new DeepResearchClient(this.mcp.deepResearch),
      new CodexomicsClient(this.mcp.codexomics),
      settings,
      this.emit,
      undefined,
      this.knowledgeRetrieval,
      this.knowledgeProposals,
      this.mcp,
      async (campaignId, design, signal) => {
        const libraryRecords = await this.literature.list(campaignId).catch(() => [])
        return verifyCitationsForDesign(design, { libraryRecords, signal })
      },
      (campaign, design, signal) =>
        verifyDesignWithFallback(campaign, design, settings.simulation, signal, {
          dataDirectory: this.store.dataDirectory
        })
    )
  }

  // -- Settings -------------------------------------------------------------

  getSettings(): AppSettings {
    return this.store.getSettings()
  }

  get dataDirectory(): string {
    return this.store.dataDirectory
  }

  async getSystemStatus(): Promise<SystemStatus> {
    const stats = await this.store.getStorageStats()
    return {
      storageBackend: this.store.sqliteEnabled ? 'sqlite' : 'json-fallback',
      sqliteEnabled: this.store.sqliteEnabled,
      nodeVersion: process.versions.node,
      ...(process.versions.electron ? { electronVersion: process.versions.electron } : {}),
      credentialEncryptionAvailable: this.store.credentialEncryptionAvailable,
      dataDirectory: this.store.dataDirectory,
      projectsRoot: this.store.projectsRoot,
      projectCount: stats.projectCount,
      campaignCount: stats.campaignCount,
      ftsIndexedRows: stats.ftsIndexedRows,
      diskUsage: stats.diskUsage
    }
  }

  async rebuildSearchIndex(): Promise<RebuildSearchIndexResult> {
    return this.store.rebuildSearchIndex()
  }

  async compactStorage(): Promise<CompactStorageResult> {
    return this.store.compactDatabase()
  }

  private sidecarInstallInFlight: Promise<SimulationSidecarTestResult> | null = null

  async testSimulationSidecar(draft?: AppSettings['simulation']): Promise<SimulationSidecarTestResult> {
    return testGemSidecar(draft ?? this.getSettings().simulation, {
      dataDirectory: this.store.dataDirectory
    })
  }

  async installSimulationSidecar(draft?: AppSettings['simulation']): Promise<SimulationSidecarTestResult> {
    if (this.sidecarInstallInFlight) return this.sidecarInstallInFlight
    const task = installGemSidecar(draft ?? this.getSettings().simulation, {
      dataDirectory: this.store.dataDirectory
    }).finally(() => {
      if (this.sidecarInstallInFlight === task) this.sidecarInstallInFlight = null
    })
    this.sidecarInstallInFlight = task
    return task
  }

  getMcpServerStatus(): McpServerStatus {
    return this.mcpExposure.getStatus()
  }

  async saveSettings(settings: AppSettings): Promise<AppSettings> {
    const next = structuredClone(settings)
    if (next.mcpServer.enabled && !next.mcpServer.accessToken && !this.store.hasLockedMcpExposureToken) {
      next.mcpServer.accessToken = randomBytes(32).toString('base64url')
    }
    const saved = await this.store.saveSettings(next)
    this.mcp.update(saved.mcp.deepResearch, saved.mcp.codexomics, saved.mcp.servers ?? [])
    this.llm = createLLMClient(saved)
    this.ctx = this.buildContext(saved)
    await this.mcpExposure.configure(saved.mcpServer)
    return saved
  }

  async testMcp(server: 'deepResearch' | 'codexomics', draft?: McpServerConfig): Promise<McpTestResult> {
    const saved = this.mcp[server]
    const connection = draft ? new McpConnection(saved.label, draft) : saved
    try {
      return { server, ...await connection.test() }
    } finally {
      if (draft) await connection.close()
    }
  }

  async testRegistryMcp(server: McpRegistryServerConfig) {
    return this.mcp.testRegistryServer(server)
  }

  searchGlobalKnowledge(query: string, opts?: GlobalSearchOptions): GlobalSearchHit[] {
    return this.store.searchGlobal(query, opts)
  }

  listStudyRecords(projectId: string): StudyRecords[] {
    return this.store.listStudyRecords(projectId)
  }

  async exportProjectArchive(campaignId: string): Promise<{ filename: string; contents: string }> {
    return serializeProjectArchive(this.store, this.knowledge, this.literature, campaignId)
  }

  exportProjectBackup(projectId: string) {
    return serializeProjectBackup(this.store, projectId)
  }

  async restoreProjectBackup(raw: string, parent: string): Promise<Project> {
    const project = await restoreProjectBackup(this.store, raw, parent)
    this.emit({ kind: 'project-upsert', project })
    for (const campaign of this.store.listCampaigns().filter((study) => study.projectId === project.id)) {
      this.emit({ kind: 'campaign-upsert', campaignId: campaign.id, campaign })
    }
    return project
  }

  listShareableProjectFiles(projectId: string) {
    return listShareableProjectFiles(this.store, projectId)
  }

  exportProjectShare(projectId: string, options: ProjectShareOptions) {
    return serializeProjectShare(this.store, projectId, options)
  }

  previewProjectShareImport(raw: string) {
    return previewProjectShareImport(this.store, raw)
  }

  async restoreProjectShare(raw: string, parent: string, options: { allowDuplicate?: boolean }): Promise<Project> {
    const project = await importProjectShare(this.store, raw, parent, options)
    this.emit({ kind: 'project-upsert', project })
    for (const campaign of this.store.listCampaigns().filter((study) => study.projectId === project.id)) {
      this.emit({ kind: 'campaign-upsert', campaignId: campaign.id, campaign })
    }
    return project
  }

  async importProjectArchive(rawJson: string): Promise<{ campaign: Campaign; knowledgeEntries: number; literatureRecords: number }> {
    const imported = await importProjectArchive(this.store, this.knowledge, this.literature, rawJson)
    const owningProject = imported.campaign.projectId ? this.store.getProject(imported.campaign.projectId) : undefined
    if (owningProject) this.emit({ kind: 'project-upsert', project: owningProject })
    this.emit({ kind: 'campaign-upsert', campaignId: imported.campaign.id, campaign: imported.campaign })
    this.ctx.log(imported.campaign.id, 'system', 'info', 'Project imported from archive')
    return imported
  }

  async runDesignSimulation(campaignId: string, designId: string) {
    const campaign = this.store.getCampaign(campaignId)
    if (!campaign) throw new Error('campaign not found')
    const design = this.store.getDesign(campaignId, designId)
    if (!design) throw new Error('design not found')
    const sim = await verifyDesignWithFallback(campaign, design, this.store.getSettings().simulation)
    design.simulation = sim
    this.ctx.upsertDesign(design)
    this.ctx.log(campaignId, 'reflection', sim.verdict === 'infeasible' ? 'warning' : 'info',
      `Simulation (${sim.backend}) for "${design.title}" → ${sim.verdict}`,
      { designId, backend: sim.backend, verdict: sim.verdict })
    await this.store.flush([campaignId])
    return sim
  }

  async pingLlm(draft?: ProviderModelProbe): Promise<LlmPingResult> {
    const settings = this.store.getSettings()
    if (draft) {
      const { provider, model, apiKey, baseUrl, timeoutSeconds } = draft
      settings.llm.providers[provider] = { enabled: true, apiKey, baseUrl, timeoutSeconds }
      settings.llm.tiers.fastTier = { provider, model }
    }
    const ref = settings.llm.tiers.fastTier
    const key = getProviderProfile(settings.llm.providers[ref.provider], ref.profileId)?.apiKey.trim()
    try {
      const reply = await createLLMClient(settings).ping()
      const message = key ? reply.replaceAll(key, '[redacted]') : reply
      return { ok: true, message: message.slice(0, 300) || 'ready', model: ref.model }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      return { ok: false, message: (key ? error.replaceAll(key, '[redacted]') : error).slice(0, 400) }
    }
  }

  async listProviderModels(provider: LLMProvider, draft?: ProviderCredentials): Promise<ModelListResult> {
    const account = draft ?? this.store.getSettings().llm.providers[provider]
    const definition = getProvider(provider)
    const baseUrl = definition ? resolveBaseUrl(definition, account?.baseUrl) : account?.baseUrl ?? ''
    return listModels(provider, account?.apiKey.trim() ?? '', baseUrl)
  }

  // -- Project CRUD & folder operations -------------------------------------

  listProjects(): Project[] {
    return this.store.listProjects()
  }

  projectDirectory(projectId: string): string {
    return this.store.projectDirectory(projectId)
  }

  async createProject(input: CreateProjectInput): Promise<Project> {
    const project = await this.store.createProject(input)
    this.emit({ kind: 'project-upsert', project })
    return project
  }

  async updateProject(projectId: string, patch: UpdateProjectInput): Promise<Project> {
    const project = await this.store.updateProject(projectId, patch)
    this.emit({ kind: 'project-upsert', project })
    return project
  }

  async deleteProject(projectId: string, deleteFiles = false): Promise<void> {
    const studies = this.store.listCampaigns().filter((c) => (c.projectId ?? c.id) === projectId)
    const chatScopes = [chatScopeForProject(projectId), ...studies.map((study) => study.id)]
    for (const study of studies) {
      this.deleting.add(study.id)
    }
    for (const scopeId of chatScopes) this.chat.cancelStream(scopeId)
    // Planning requests are made per project, the plan being the project's.
    this.planning.get(projectId)?.abort()
    this.fullText.forget(projectId)
    try {
      for (const study of studies) {
        await this.pauseCampaign(study.id)
      }
      await this.store.deleteProject(projectId, deleteFiles)
      for (const scopeId of chatScopes) {
        this.chat.cancelStream(scopeId, undefined, true)
        this.chat.emitCleared(scopeId)
      }
      this.emit({ kind: 'project-deleted', projectId })
    } finally {
      for (const study of studies) {
        this.deleting.delete(study.id)
      }
    }
  }

  async attachProjectFolder(folderPath: string): Promise<{ project: Project; studiesLoaded: number }> {
    const attached = await this.store.attachProjectFolder(folderPath)
    this.emit({ kind: 'project-upsert', project: attached.project })
    return attached
  }

  getProjectFolderSummary(projectId: string): Promise<ProjectFolderSummary> {
    return this.store.getProjectFolderSummary(projectId)
  }

  // -- Campaign (Study) CRUD ------------------------------------------------

  listCampaigns(): Campaign[] {
    return this.store.listCampaigns()
  }

  getSnapshot(campaignId: string): CampaignSnapshot | null {
    return this.store.getSnapshot(campaignId)
  }

  createCampaign(input: CreateCampaignInput): Campaign {
    const { inheritParentContext = true, ...fields } = input
    const parent = this.requireParentStudy(fields.parentStudyId, fields.projectId)
    const now = Date.now()
    // A study does not choose a host or pathway of its own: it shares the plan
    // of its project, which the Store copies into the study when it is stored.
    const owning = this.store.getProject(fields.projectId ?? (parent ? projectIdOf(parent) : ''))
    const fallbackHost = owning ? effectiveHost(owning) : undefined
    const campaign: Campaign = {
      ...fields,
      id: genId(12),
      // A study created under a parent joins that parent's project.
      ...(parent && !fields.projectId ? { projectId: projectIdOf(parent) } : {}),
      createdAt: now,
      updatedAt: now,
      status: 'draft',
      host: { preset: 'agnostic' },
      tournamentConfig: fields.tournamentConfig ?? DEFAULT_TOURNAMENT_CONFIG
    }
    if (!campaign.title.trim()) {
      campaign.title = `${campaign.productTarget} — ${hostDisplayName(fallbackHost?.preset ?? 'agnostic', fallbackHost?.customName)}`
    }
    if (parent && inheritParentContext) {
      // Start where the parent left off: the parent's roadmap, best designs and
      // results cited in the goal. Its host and pathway are the project's plan,
      // which the study takes over with the rest of the project.
      const parentSnapshot = this.store.getSnapshot(parent.id)
      const digest = parentSnapshot ? followUpDigest(parentSnapshot) : ''
      if (digest) {
        campaign.goal = `${campaign.goal}\n\n[Findings from the parent study "${parent.title}" (${parent.id})]\n${digest}`
      }
    }
    this.store.upsertCampaign(campaign)
    const owningProject = campaign.projectId ? this.store.getProject(campaign.projectId) : undefined
    if (owningProject) this.emit({ kind: 'project-upsert', project: owningProject })
    this.emit({ kind: 'campaign-upsert', campaignId: campaign.id, campaign })
    this.ctx.log(campaign.id, 'system', 'info', 'Campaign created')
    if (parent) {
      this.ctx.log(campaign.id, 'system', 'info', `Study created as a sub-study of "${parent.title}"`)
    }
    return campaign
  }

  async updateStudyParameters(id: string, parameters: StudyParameters): Promise<Campaign> {
    const campaign = this.store.getCampaign(id)
    if (!campaign || this.deleting.has(id)) throw new Error('Study not found')
    if (this.running.has(id) || campaign.status === 'running') {
      throw new Error('Pause research and wait for it to finish pausing before editing its parameters')
    }
    const { title, productTarget, objective, researchType, researchTarget, goal, labContext, constraints, preferences,
      tournamentConfig, computeBudget } = parameters
    const tournamentChanged = !isDeepStrictEqual(campaign.tournamentConfig, tournamentConfig)
    const researchBrief = { productTarget, objective, researchType, researchTarget, goal, labContext, constraints, preferences }
    const briefChanged = (Object.keys(researchBrief) as (keyof typeof researchBrief)[]).some(
      (key) => !isDeepStrictEqual(campaign[key], researchBrief[key])
    )
    Object.assign(campaign, structuredClone({ ...researchBrief, title, tournamentConfig, computeBudget }), {
      ...(briefChanged ? { researchPlan: undefined } : {}),
      updatedAt: Date.now()
    })
    this.store.upsertCampaign(campaign)
    if (tournamentChanged) this.replayElo(id, tournamentConfig)
    this.ctx.log(id, 'expert', 'info', 'Scientist updated the study parameters')
    // Publish the same state the engine is using even if a pending write must be retried.
    const project = this.store.getProject(projectIdOf(campaign))
    if (project) this.emit({ kind: 'project-upsert', project })
    this.emit({ kind: 'campaign-upsert', campaignId: id, campaign })
    await this.store.flush([id])
    return campaign
  }

  async deleteCampaign(id: string): Promise<void> {
    this.deleting.add(id)
    // The project's plan is drawn up against its studies, so a suggestion in flight is out of date.
    const existing = this.store.getCampaign(id)
    this.planning.get(existing ? projectIdOf(existing) : id)?.abort()
    this.chat.cancelStream(id)
    try {
      await this.pauseCampaign(id)
      const { grafted } = await this.store.deleteCampaign(id, { keepProject: true })
      this.chat.cancelStream(id, undefined, true)
      this.chat.emitCleared(id)
      for (const child of grafted) this.emit({ kind: 'campaign-upsert', campaignId: child.id, campaign: child })
    } finally {
      this.deleting.delete(id)
    }
  }

  /** Move a study in its project's tree: under `parentStudyId`, or to the top level when null. */
  async updateStudyParent(id: string, parentStudyId: string | null): Promise<Campaign> {
    const campaign = this.store.getCampaign(id)
    if (!campaign) throw new Error('campaign not found')
    if (parentStudyId !== null) {
      const parent = this.requireParentStudy(parentStudyId, projectIdOf(campaign))
      if (parent && wouldLoopStudyTree(this.store.listCampaigns(), id, parent.id)) {
        throw new Error('A study cannot be moved under itself or one of its own sub-studies')
      }
    }
    const unchanged = parentStudyId !== null
      ? campaign.parentStudyId === parentStudyId
      : campaign.parentStudyId === undefined
    if (unchanged) return campaign
    if (parentStudyId === null) delete campaign.parentStudyId
    else campaign.parentStudyId = parentStudyId
    campaign.updatedAt = Date.now()
    this.store.upsertCampaign(campaign)
    this.ctx.log(
      id,
      'expert',
      'info',
      parentStudyId === null
        ? 'Scientist moved this study to the top of the project tree'
        : `Scientist moved this study under "${this.store.getCampaign(parentStudyId)?.title ?? parentStudyId}"`
    )
    await this.store.flush([id])
    this.emit({ kind: 'campaign-upsert', campaignId: id, campaign })
    return campaign
  }

  /** The study a new or moved study hangs under: it must exist and be in the same project. */
  private requireParentStudy(parentStudyId: string | undefined, projectId: string | undefined): Campaign | undefined {
    if (!parentStudyId) return undefined
    const parent = this.store.getCampaign(parentStudyId)
    if (!parent) throw new Error('Parent study not found')
    if (projectId && projectIdOf(parent) !== projectId) {
      throw new Error('A study and the study it builds on must be in the same project')
    }
    return parent
  }

  // -- Engineering plan (one per project, shared by every study in it) -------

  /** The project a planning request addresses, given its id or the id of one of its studies. */
  private projectOf(id: string): Project {
    const projectId = this.store.resolveProjectId(id)
    const project = this.store.getProject(projectId)
    if (!project || this.closing || this.projectBusy(projectId)) throw new Error('Project is unavailable')
    return project
  }

  /** Whether a study of the project is being deleted right now. */
  private projectBusy(projectId: string): boolean {
    for (const studyId of this.deleting) {
      const study = this.store.getCampaign(studyId)
      if (study && projectIdOf(study) === projectId) return true
    }
    return false
  }

  /** The studies of the project whose run is still live, and so still reading the plan. */
  private runningStudies(project: Project): Campaign[] {
    return [...this.running.keys()]
      .map((id) => this.store.getCampaign(id))
      .filter((study): study is Campaign => study !== undefined && projectIdOf(study) === project.id)
  }

  /** The project a change to its plan addresses: no study of it may be running. */
  private projectForPlanning(id: string): Project {
    const project = this.projectOf(id)
    const running = this.runningStudies(project)
    if (running.length) {
      throw new Error(`Pause research and wait for it to finish pausing before editing the plan its project shares (${running.map((study) => `"${study.title}"`).join(', ')})`)
    }
    return project
  }

  /**
   * Make `plan` the project's plan: the Store copies it into every study of the
   * project, each study drops what it derived from the previous selection, and
   * the project and its studies are announced.
   */
  private async shareProjectPlan(
    projectId: string,
    update: (current: Project) => ProjectPlan,
    note?: string
  ): Promise<{ project: Project; studies: Campaign[] }> {
    const write = this.store.saveProjectPlan(projectId, update, (study, previous, next) => {
      // The host or pathway changed, so a goal parsed against the old one no longer applies.
      if (previous.engineering?.selectedHostId !== next.engineering?.selectedHostId ||
          previous.engineering?.selectedPathwayId !== next.engineering?.selectedPathwayId) study.researchPlan = undefined
    })
    this.planWrites.set(projectId, write)
    const saved = await write.finally(() => {
      if (this.planWrites.get(projectId) === write) this.planWrites.delete(projectId)
    })
    this.emit({ kind: 'project-upsert', project: saved.project })
    for (const study of saved.studies) {
      this.emit({ kind: 'campaign-upsert', campaignId: study.id, campaign: study })
      if (note) this.ctx.log(study.id, 'expert', 'info', note)
    }
    await this.store.flush(saved.studies.map((study) => study.id))
    return saved
  }

  async suggestEngineeringOptions(id: string, stage: PlanningStage): Promise<Project> {
    const project = this.projectForPlanning(id)
    if (this.planning.has(project.id)) throw new Error('Planning suggestions are already in progress')
    const controller = new AbortController()
    this.planning.set(project.id, controller)
    const brief = projectBrief(project, studiesOfProject(this.store.listCampaigns(), project.id))
    const before = planFields(project)
    try {
      const plan = await suggestEngineeringOptions(this.ctx.forRun(controller.signal), project, stage, brief)
      return (await this.shareProjectPlan(project.id, (current) => {
        controller.signal.throwIfAborted()
        this.projectForPlanning(current.id)
        if (!samePlan(current, before) ||
            projectBrief(current, studiesOfProject(this.store.listCampaigns(), current.id)) !== brief) {
          throw new Error('The brief or selection changed. Generate suggestions again for the current context.')
        }
        return { ...planFields(current), engineering: plan }
      })).project
    } finally {
      this.planning.delete(project.id)
    }
  }

  /** `id` is a project id, or the id of one of its studies. */
  async updateEngineeringPlan(id: string, decision: EngineeringDecision): Promise<Project> {
    const project = this.projectForPlanning(id)
    return (await this.shareProjectPlan(
      project.id,
      (current) => {
        this.projectForPlanning(current.id)
        return { ...planFields(current), engineering: decideEngineeringPlan(current, decision, () => genId(12)) }
      },
      "Scientist updated the engineering plan shared by the project's studies"
    )).project
  }

  /** `id` is a project id, or the id of one of its studies. */
  async setLiteratureResearchStatus(id: string, pathwayId: string, status: LiteratureResearchStatus): Promise<void> {
    const project = this.projectOf(id)
    await this.shareProjectPlan(project.id, (current) => {
      this.projectOf(current.id)
      const research = literatureResearch(current)
      if (!('pathway' in research) || research.pathway.id !== pathwayId) {
        throw new Error('Select the host and confirm the current pathway before recording literature research progress')
      }
      return {
        ...planFields(current),
        literatureResearchByPathway: { ...current.literatureResearchByPathway, [pathwayId]: status }
      }
    })
  }

  // -- Lifecycle ------------------------------------------------------------

  private setStatus(id: string, status: CampaignStatus): void {
    const campaign = this.store.getCampaign(id)
    if (!campaign) return
    campaign.status = status
    campaign.updatedAt = Date.now()
    this.store.upsertCampaign(campaign)
    this.emit({ kind: 'campaign-upsert', campaignId: id, campaign })
  }

  async startCampaign(id: string): Promise<void> {
    if (this.closing) throw new Error('The application is shutting down')
    if (this.deleting.has(id)) return
    const version = (this.lifecycleVersions.get(id) ?? 0) + 1
    this.lifecycleVersions.set(id, version)
    const previous = this.running.get(id)
    if (previous) {
      if (this.store.getCampaign(id)?.status === 'running') return
      // Pause/stop may still be draining their last task. Resume only after
      // that worker has left, so immediate clicks neither vanish nor overlap.
      await previous.done
    }
    const campaign = this.store.getCampaign(id)
    if (this.closing || this.deleting.has(id) || this.lifecycleVersions.get(id) !== version || !campaign || this.running.has(id)) return
    const projectId = projectIdOf(campaign)
    if (this.planWrites.has(projectId)) throw new Error('Wait for the project plan to finish saving before starting research')
    // A running study keeps reading the project's plan, so none may be in the making.
    this.planning.get(projectId)?.abort()
    this.ensureRunnableBudget(id)
    this.setStatus(id, 'running')
    const supervisor = new Supervisor(this.ctx, id)
    const done = Promise.resolve().then(() => this.launch(id, supervisor))
    this.running.set(id, { supervisor, done })
  }

  /**
   * "Research again" on a study whose cycle budget is already spent used to
   * run a single unannounced cycle and stop. Make that explicit: schedule a
   * one-cycle continuation round and say so in the Activity log.
   */
  private ensureRunnableBudget(id: string): void {
    const campaign = this.store.getCampaign(id)
    const snapshot = this.store.getSnapshot(id)
    if (!campaign || !snapshot || activeResearchRound(campaign)) return
    const completed = scopeCyclesCompleted(snapshot)
    if (completed === 0 || completed < campaign.computeBudget.maxCycles) return
    this.ctx.log(
      id,
      'supervisor',
      'info',
      `Cycle budget already used (${completed}/${campaign.computeBudget.maxCycles}); running 1 additional cycle. Ask the AI assistant to continue research for more cycles or a new focus.`
    )
    this.scheduleRound(campaign, { additionalCycles: 1, source: 'scientist' })
  }

  async resumeCampaign(id: string): Promise<void> {
    await this.startCampaign(id)
  }

  async pauseCampaign(id: string): Promise<void> {
    this.lifecycleVersions.set(id, (this.lifecycleVersions.get(id) ?? 0) + 1)
    if (!this.running.has(id)) return
    this.setStatus(id, 'paused')
    this.running.get(id)?.supervisor.cancel()
    await this.running.get(id)?.done
  }

  async stopCampaign(id: string): Promise<void> {
    this.lifecycleVersions.set(id, (this.lifecycleVersions.get(id) ?? 0) + 1)
    const sup = this.running.get(id)
    this.setStatus(id, 'stopped')
    sup?.supervisor.cancel()
    await sup?.done
  }

  private async launch(id: string, supervisor: Supervisor): Promise<void> {
    const ctx = this.ctx // capture current context for this run
    try {
      const result = await supervisor.run()
      if (this.store.getCampaign(id)?.status === 'running') {
        if (result === 'completed') this.setStatus(id, 'completed')
        else if (result === 'stopped') this.setStatus(id, 'stopped')
      }
    } catch (err) {
      if (this.store.getCampaign(id)?.status === 'running') {
        ctx.log(id, 'system', 'error', `Engine error: ${err instanceof Error ? err.message : String(err)}`)
        this.setStatus(id, 'error')
      }
    } finally {
      try {
        await this.store.flush([id])
      } catch (err) {
        ctx.log(id, 'system', 'error', `Could not save campaign: ${String(err)}`)
        this.setStatus(id, 'error')
      } finally {
        this.running.delete(id)
      }
    }
  }

  // -- Research overview ----------------------------------------------------

  /**
   * Manually (re)synthesise the research overview for a campaign. Used when the
   * automatic end-of-run meta-review didn't produce usable content (e.g. an LLM
   * parse failure). Only persists a result that actually contains an overview,
   * so a failed retry never overwrites a good one with a blank card.
   */
  async regenerateOverview(id: string): Promise<OverviewGenResult> {
    const campaign = this.store.getCampaign(id)
    if (!campaign) return { ok: false, message: 'Campaign not found' }
    const snapshot = this.store.getSnapshot(id)
    if (!snapshot) return { ok: false, message: 'Campaign not found' }
    const designs = snapshot.designs.filter((d) => d.status !== 'rejected' && inEngineeringScope(campaign, d))
    if (designs.length === 0) {
      return { ok: false, message: 'No designs to synthesise an overview from yet.' }
    }
    const scopeId = engineeringScopeId(campaign)
    const cycle = latestScopeCycle(snapshot, scopeId)
    try {
      const agent = new MetaReviewAgent(this.ctx.forRun(undefined, id))
      let meta = await agent.generate(structuredClone(campaign), cycle)
      if (isEmptyOverview(meta)) {
        this.ctx.log(id, 'meta-review', 'warning', 'Manual overview generation returned no usable content; retrying once')
        meta = await agent.generate(structuredClone(campaign), cycle)
      }
      if (isEmptyOverview(meta)) {
        this.ctx.log(id, 'meta-review', 'warning', 'Manual overview generation returned no usable content')
        await this.store.flush([id])
        return {
          ok: false,
          message:
            "The model's response couldn't be parsed into a roadmap — it was likely truncated or malformed. Try again; see the Activity log for the stop reason."
        }
      }
      this.ctx.addMetaReview(meta)
      this.ctx.log(
        id,
        'meta-review',
        'success',
        `Research overview generated on request (cycle ${meta.cycle}): ${meta.overview.areas.length} roadmap areas`
      )
      await this.store.flush([id])
      return {
        ok: true,
        message: `Generated cycle ${meta.cycle} overview (${meta.overview.areas.length} roadmap areas).`,
        metaReview: meta
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.ctx.log(id, 'meta-review', 'error', `Manual overview generation failed: ${message}`)
      await this.store.flush([id]).catch(() => {})
      return { ok: false, message }
    }
  }

  // -- Tournament configuration ---------------------------------------------

  /**
   * Update a campaign's tournament scoring config and replay the Elo ladder
   * under the new weights. Because every match persists per-criterion judge
   * sub-scores, re-ranking is a deterministic recomputation — no LLM matches
   * are re-run. Designs that lack stored sub-scores (legacy matches) keep their
   * recorded winner.
   */
  async updateTournamentConfig(id: string, config: TournamentConfig): Promise<Campaign> {
    const campaign = this.store.getCampaign(id)
    if (!campaign) throw new Error('campaign not found')
    campaign.tournamentConfig = config
    campaign.updatedAt = Date.now()
    this.store.upsertCampaign(campaign)
    this.replayElo(id, config)
    this.ctx.log(
      id,
      'ranking',
      'info',
      'Tournament weights updated — Elo ladder replayed from stored match scores'
    )
    this.emit({ kind: 'campaign-upsert', campaignId: id, campaign })
    await this.store.flush([id])
    return campaign
  }

  /** Recompute every design's Elo from the stored matches under `config`. */
  private replayElo(id: string, config: TournamentConfig): void {
    const designs = this.store.getDesigns(id)
    const matches = [...this.store.getMatches(id)].sort((a, b) => a.createdAt - b.createdAt)
    const byId = new Map(designs.map((d) => [d.id, d]))

    for (const d of designs) {
      d.elo = INITIAL_ELO
      d.wins = 0
      d.losses = 0
      d.eloHistory = [{ cycle: 0, at: d.createdAt, elo: INITIAL_ELO }]
    }

    for (const m of matches) {
      const a = byId.get(m.designAId)
      const b = byId.get(m.designBId)
      if (!a || !b) continue // a participant was deleted; skip

      let scoreA: number
      if (m.scoresA && m.scoresB) {
        const tA = weightedTotal(m.scoresA, config.weights)
        const tB = weightedTotal(m.scoresB, config.weights)
        m.weightedTotalA = Math.round(tA * 10) / 10
        m.weightedTotalB = Math.round(tB * 10) / 10
        scoreA = decideMatch(tA, tB, a.elo, b.elo, config.tieHandling)
      } else {
        // Legacy match without sub-scores: preserve the recorded outcome.
        scoreA = m.winnerId === null ? 0.5 : m.winnerId === a.id ? 1 : 0
      }

      const { newA, newB, delta } = updateElo(a.elo, b.elo, scoreA, config.kFactor)
      a.elo = newA
      b.elo = newB
      a.eloHistory.push({ cycle: m.cycle, at: m.createdAt, elo: newA })
      b.eloHistory.push({ cycle: m.cycle, at: m.createdAt, elo: newB })
      if (scoreA === 1) {
        a.wins += 1
        b.losses += 1
      } else if (scoreA === 0) {
        b.wins += 1
        a.losses += 1
      }
      m.winnerId = scoreA === 0.5 ? null : scoreA === 1 ? a.id : b.id
      m.eloDelta = delta
      this.emit({ kind: 'match-added', campaignId: id, match: m })
    }

    // Persist + push live updates (design-upsert dedupes; matches refresh via snapshot).
    for (const d of designs) {
      this.store.upsertDesign(d)
      this.emit({ kind: 'design-upsert', campaignId: id, design: d })
    }
  }

  // -- Expert-in-the-loop ---------------------------------------------------

  async updateLabContext(id: string, context: LabContext): Promise<Campaign> {
    const campaign = this.store.getCampaign(id)
    if (!campaign) throw new Error('campaign not found')
    if (campaign.status === 'running') throw new Error('Pause research before changing the experimental reference')
    campaign.labContext = structuredClone(context)
    campaign.researchPlan = undefined
    campaign.updatedAt = Date.now()
    this.store.upsertCampaign(campaign)
    await this.store.flush([id])
    this.emit({ kind: 'campaign-upsert', campaignId: id, campaign })
    this.ctx.log(id, 'expert', 'info', 'Scientist updated the experimental reference for future research')
    return campaign
  }

  refineGoal(id: string, addendum: string): Campaign {
    const campaign = this.store.getCampaign(id)
    if (!campaign) throw new Error('campaign not found')
    campaign.goal = `${campaign.goal}\n\n[Refinement ${new Date().toISOString()}]\n${addendum}`
    campaign.researchPlan = undefined // re-parse on next run
    campaign.updatedAt = Date.now()
    this.store.upsertCampaign(campaign)
    this.ctx.log(id, 'expert', 'info', 'Scientist refined the research goal')
    this.emit({ kind: 'campaign-upsert', campaignId: id, campaign })
    return campaign
  }

  submitExpertDesign(input: ExpertDesignInput): StrainDesign {
    const campaign = this.store.getCampaign(input.campaignId)
    if (!campaign) throw new Error('campaign not found')
    const now = Date.now()
    const scope = engineeringScope(campaign)
    const host = formatHost(effectiveHost(campaign))
    if (scope && input.chassis.trim() && input.chassis.trim() !== host) {
      throw new Error('Use the selected host for a design within this engineering plan')
    }
    const design: StrainDesign = {
      id: genId(12),
      campaignId: input.campaignId,
      createdAt: now,
      updatedAt: now,
      title: input.title,
      summary: input.summary,
      chassis: scope ? host : input.chassis || host,
      engineeringScope: scope,
      metabolicTargets: input.metabolicTargets?.map((target) => ({ ...target, id: genId(12) })),
      interventions: input.interventions,
      mechanism: input.mechanism,
      predictedEffect: input.predictedEffect,
      experimentalPlan: [],
      constructSuggestions: [],
      risks: [],
      citations: [],
      novelty: 5,
      origin: 'expert',
      status: 'active', // expert designs enter the tournament directly
      lineage: { parentIds: [] },
      elo: INITIAL_ELO,
      eloHistory: [{ cycle: 0, at: now, elo: INITIAL_ELO }],
      wins: 0,
      losses: 0,
      reviewCount: 0
    }
    this.ctx.upsertDesign(design)
    this.ctx.log(input.campaignId, 'expert', 'success', `Scientist contributed a design: "${design.title}"`)
    return design
  }

  submitExpertReview(input: ExpertReviewInput): Review {
    const design = this.store.getDesign(input.campaignId, input.designId)
    if (!design) throw new Error('design not found')
    const review: Review = {
      id: genId(12),
      designId: input.designId,
      campaignId: input.campaignId,
      type: 'expert',
      createdAt: Date.now(),
      scores: input.scores,
      verdict: input.verdict,
      narrative: input.narrative,
      evidence: [],
      author: input.author || 'Scientist'
    }
    this.ctx.addReview(review)
    design.reviewCount += 1
    if (design.status === 'draft' && input.verdict !== 'reject') design.status = 'active'
    if (input.verdict === 'reject') design.status = 'rejected'
    this.ctx.upsertDesign(design)
    this.ctx.log(input.campaignId, 'expert', 'info', `Scientist reviewed "${design.title}" → ${input.verdict}`)
    return review
  }

  flagDesign(campaignId: string, designId: string, flagged: boolean): StrainDesign {
    const design = this.store.getDesign(campaignId, designId)
    if (!design) throw new Error('design not found')
    if (design.status !== 'active' && design.status !== 'flagged') throw new Error('Only reviewed, active designs can be flagged')
    design.status = flagged ? 'flagged' : 'active'
    this.ctx.upsertDesign(design)
    this.ctx.log(design.campaignId, 'expert', 'info', `${flagged ? 'Flagged' : 'Unflagged'} "${design.title}" for wet-lab`)
    return design
  }

  // -- Experimental-results feedback loop (DBTL "Learn") --------------------

  /**
   * Record a wet-lab result against a design. This is the ground-truth signal
   * that closes the DBTL loop: it re-derives the design's authoritative evidence
   * grade (so it re-ranks against purely-predicted designs) and recomputes the
   * campaign's prediction calibration. If the campaign has already terminated,
   * the result is still recorded and the scientist is prompted to re-open.
   */
  async recordExperimentalResult(input: RecordResultInput): Promise<ExperimentalResult> {
    const campaign = this.store.getCampaign(input.campaignId)
    if (!campaign) throw new Error('campaign not found')
    const design = this.store.getDesign(input.campaignId, input.designId)
    if (!design) throw new Error('design not found')

    if (input.targetId !== undefined && !design.metabolicTargets?.some((target) => target.id === input.targetId)) {
      throw new Error('Metabolic target does not belong to this design')
    }
    const result: ExperimentalResult = {
      id: genId(12),
      campaignId: input.campaignId,
      designId: input.designId,
      createdAt: Date.now(),
      outcome: input.outcome,
      targetId: input.targetId,
      metric: input.metric,
      measuredValue: input.measuredValue,
      baselineValue: input.baselineValue,
      unit: input.unit,
      replicates: input.replicates,
      observations: input.observations,
      author: input.author?.trim() || 'Scientist',
      strainId: input.strainId,
      runLabel: input.runLabel,
      strainLabel: input.strainLabel,
      controlStrain: input.controlStrain,
      assay: input.assay,
      samplingPoint: input.samplingPoint,
      conditions: input.conditions,
      status: 'recorded'
    }
    this.ctx.addResult(result)
    if (!result.targetId) {
      this.refreshEvidence(input.campaignId, input.designId)
      this.recomputeCalibration(input.campaignId)
    }
    this.ctx.log(
      input.campaignId,
      'expert',
      result.outcome === 'refuted' || result.outcome === 'build-failed' ? 'warning' : 'success',
      `Experimental result for "${design.title}" (${resultScopeLabel(result, design)}): ${result.outcome}`,
      { designId: design.id, resultId: result.id, outcome: result.outcome }
    )
    if (campaign.status === 'completed' || campaign.status === 'stopped' || campaign.status === 'error') {
      this.ctx.log(
        input.campaignId,
        'system',
        'info',
        'New experimental data recorded on a terminated campaign — re-open it to let the agents act on the results.'
      )
    }
    await this.store.flush([input.campaignId])
    return result
  }

  /** Record multiple aggregated wet-lab results from a batch CSV/TSV import. */
  async importExperimentalBatch(campaignId: string, inputs: RecordResultInput[]): Promise<ExperimentalResult[]> {
    const campaign = this.store.getCampaign(campaignId)
    if (!campaign) throw new Error('campaign not found')
    const saved = inputs.map((input): ExperimentalResult => {
      if (input.campaignId !== campaignId) {
        throw new Error('Batch result campaignId mismatch')
      }
      const design = this.store.getDesign(campaignId, input.designId)
      if (!design) {
        throw new Error(`Design not found: ${input.designId}`)
      }
      if (input.targetId !== undefined && !design.metabolicTargets?.some((target) => target.id === input.targetId)) {
        throw new Error('Metabolic target does not belong to this design')
      }
      return {
        id: genId(12),
        campaignId,
        designId: input.designId,
        createdAt: Date.now(),
        outcome: input.outcome,
        targetId: input.targetId,
        metric: input.metric,
        measuredValue: input.measuredValue,
        baselineValue: input.baselineValue,
        unit: input.unit,
        replicates: input.replicates,
        observations: input.observations,
        author: input.author?.trim() || 'Batch CSV import',
        strainId: input.strainId,
        runLabel: input.runLabel,
        strainLabel: input.strainLabel,
        controlStrain: input.controlStrain,
        assay: input.assay,
        samplingPoint: input.samplingPoint,
        conditions: input.conditions,
        status: 'recorded'
      }
    })
    if (!saved.length) return saved

    await this.store.persistResultBatch(campaignId, saved)
    for (const result of saved) this.emit({ kind: 'result-added', campaignId, result })
    const touchedDesigns = new Set(saved.filter((result) => !result.targetId).map((result) => result.designId))
    for (const designId of touchedDesigns) {
      this.refreshEvidence(campaignId, designId)
    }
    if (touchedDesigns.size > 0) {
      this.recomputeCalibration(campaignId)
    }
    this.ctx.log(campaignId, 'expert', 'success', `Imported ${saved.length} batch experimental result(s) via CSV/TSV parser.`)
    await this.store.flush([campaignId]).catch((error) => {
      this.ctx.log(campaignId, 'system', 'warning', `Results saved. Could not save the updated study summary: ${String(error)}`)
    })
    return saved
  }

  /** Create or update a constructed strain lineage node for genotype/epistasis tracking. */
  async saveStrainInstance(input: SaveStrainInstanceInput): Promise<StrainInstance> {
    const campaign = this.store.getCampaign(input.campaignId)
    if (!campaign) throw new Error('campaign not found')
    if (input.designId && !this.store.getDesign(input.campaignId, input.designId)) {
      throw new Error('Linked design not found')
    }
    if (input.parentStrainId && input.parentStrainId === input.id) {
      throw new Error('Strain cannot be its own parent')
    }
    const existing = input.id
      ? this.store.getStrains(input.campaignId).find((s) => s.id === input.id)
      : undefined
    const strain: StrainInstance = {
      id: existing?.id ?? input.id ?? genId(12),
      campaignId: input.campaignId,
      label: input.label.trim(),
      parentStrainId: input.parentStrainId || undefined,
      designId: input.designId || undefined,
      appliedEdits: input.appliedEdits,
      genotypeSummary: input.genotypeSummary?.trim() || formatGenotypeSummary(input.appliedEdits),
      notes: input.notes?.trim() || undefined,
      createdAt: existing?.createdAt ?? Date.now()
    }
    this.ctx.upsertStrain(strain)
    await this.store.flush([input.campaignId])
    return strain
  }

  /** Remove a strain lineage node. */
  async removeStrainInstance(campaignId: string, strainId: string): Promise<void> {
    const campaign = this.store.getCampaign(campaignId)
    if (!campaign) throw new Error('campaign not found')
    this.ctx.removeStrain(campaignId, strainId)
    await this.store.flush([campaignId])
  }

  /** Mark a result disputed (drops it from the authoritative grade) or restore it. */
  async disputeResult(campaignId: string, resultId: string, disputed: boolean): Promise<ExperimentalResult> {
    const result = this.store.getResult(campaignId, resultId)
    if (!result) throw new Error('result not found')
    result.status = disputed ? 'disputed' : 'recorded'
    result.updatedAt = Date.now()
    this.ctx.updateResult(result)
    if (!result.targetId) {
      this.refreshEvidence(campaignId, result.designId)
      this.recomputeCalibration(campaignId)
    }
    this.ctx.log(
      campaignId,
      'expert',
      'info',
      `${disputed ? 'Disputed' : 'Restored'} an experimental result`,
      { designId: result.designId, resultId }
    )
    await this.store.flush([campaignId])
    return result
  }

  /** Re-open a terminated campaign so the Supervisor runs a results-informed cycle. */
  async reopenCampaign(id: string): Promise<void> {
    const campaign = this.store.getCampaign(id)
    if (!campaign || campaign.status === 'running') return
    this.ctx.log(id, 'supervisor', 'info', 'Campaign re-opened to act on new experimental data')
    await this.startCampaign(id)
  }

  /**
   * Continue an existing study for exactly `additionalCycles` more supervisor
   * cycles, optionally steering it with a focus directive. Works for completed,
   * stopped, paused, errored, draft and running studies: the cycle budget is
   * re-based on the cycles already completed so a study that exhausted its
   * budget really runs again (instead of terminating immediately).
   */
  async continueResearch(id: string, input: ContinueResearchInput): Promise<ContinueResearchResult> {
    if (this.closing) throw new Error('The application is shutting down')
    if (this.deleting.has(id)) throw new Error('Project is unavailable')
    const campaign = this.store.getCampaign(id)
    if (!campaign) throw new Error('campaign not found')
    const wasRunning = campaign.status === 'running' && this.running.has(id)
    const { round, from, to } = this.scheduleRound(campaign, input)
    await this.store.flush([id])

    if (!wasRunning) {
      await this.startCampaign(id)
    }
    const started = this.store.getCampaign(id)?.status === 'running'
    const n = round.requestedCycles
    return {
      ok: started,
      roundId: round.id,
      fromCycle: from,
      toCycle: to,
      started,
      message: started
        ? `${wasRunning ? 'Extended the running study with' : 'Started'} a continuation round of ${n} cycle(s) (cycles ${from}–${to}). Progress is visible in Research Monitor and the Activity log.`
        : `Scheduled ${n} cycle(s) but research did not start; check the Activity log and provider settings.`
    }
  }

  /** Append a continuation round and re-base the cycle budget on the cycles already completed. */
  private scheduleRound(
    campaign: Campaign,
    input: ContinueResearchInput
  ): { round: ResearchRound; from: number; to: number } {
    const id = campaign.id
    const additional = Math.max(1, Math.min(MAX_CONTINUATION_CYCLES, Math.floor(input.additionalCycles) || 1))
    const snapshot = this.store.getSnapshot(id)
    const completed = snapshot ? scopeCyclesCompleted(snapshot) : 0
    const focus = input.focus?.trim() ? input.focus.trim().slice(0, 4000) : undefined

    // Close any unfinished round: the new request supersedes it.
    const previous = campaign.researchRounds?.at(-1)
    if (previous && previous.completedAt === undefined) previous.completedAt = Date.now()

    const round: ResearchRound = {
      id: genId(10),
      createdAt: Date.now(),
      fromScopeCycle: completed,
      requestedCycles: additional,
      source: input.source ?? 'assistant',
      engineeringScopeId: engineeringScopeId(campaign),
      ...(focus ? { focus } : {})
    }
    const previousMax = campaign.computeBudget.maxCycles
    campaign.researchRounds = [...(campaign.researchRounds ?? []), round].slice(-50)
    campaign.computeBudget = { ...campaign.computeBudget, maxCycles: completed + additional }
    const cap = campaign.computeBudget.maxTotalTokens
    if (cap && cap > 0) {
      const usage = this.store.getUsage(id)
      const used = usage.budgetTokens ?? (usage.inputTokens + usage.outputTokens)
      if (used >= cap) {
        // The token cap would stop the round before its first cycle; grow it
        // proportionally so the approved continuation can actually run.
        const perCycle = completed > 0 ? Math.ceil(used / completed) : 100_000
        campaign.computeBudget.maxTotalTokens = used + perCycle * additional
      }
    }
    campaign.updatedAt = Date.now()
    this.store.upsertCampaign(campaign)
    this.emit({ kind: 'campaign-upsert', campaignId: id, campaign })
    const from = completed + 1
    const to = completed + additional
    const who = round.source === 'assistant' ? 'AI assistant' : 'Scientist'
    this.ctx.log(
      id,
      'supervisor',
      'info',
      `${who} scheduled a continuation round: ${additional} cycle(s) (cycles ${from}–${to}; cycle budget ${previousMax} → ${to})${focus ? ` — focus: ${focus.slice(0, 160)}` : ''}`,
      { roundId: round.id, additionalCycles: additional }
    )
    return { round, from, to }
  }

  /**
   * Create and optionally launch a new study in the current project (or
   * standalone). The new study is filed in the project tree under the study it
   * builds on (`sourceCampaignId`) and, like every study, shares its project's
   * host and pathway. When `includeProjectSummary !== false`, it embeds a
   * structured digest of prior project/study findings — the parent's first —
   * into the new study's goal so agents build on completed work rather than
   * starting blind.
   */
  async startNewStudy(input: StartNewStudyInput): Promise<Campaign> {
    if (this.closing) throw new Error('The application is shutting down')
    const source = input.sourceCampaignId ? this.store.getCampaign(input.sourceCampaignId) : undefined
    if (input.sourceCampaignId && !source) throw new Error('Source study not found')
    const projectId = input.projectId ?? source?.projectId
    const project = projectId ? this.store.getProject(projectId) : undefined
    if (input.projectId && !project) throw new Error('Project not found')
    if (source && projectId && projectIdOf(source) !== projectId) {
      throw new Error('A study and the study it builds on must be in the same project')
    }
    const sourceType = source?.researchType ?? 'strain'
    const researchType = input.researchType ?? sourceType
    const sameType = sourceType === researchType
    const researchTarget = input.researchTarget ?? (sameType ? source?.researchTarget : undefined)
    const objective = input.objective ?? (sameType ? source?.objective : undefined) ?? STUDY_OBJECTIVES[researchType][0]
    const focus = studyFocusSchema.parse({ researchType, researchTarget, objective })
    // Every study shares its project's host: the one asked for here can only be
    // the host the project already uses, or the first host the project gets.
    const requestedHost = input.host ? structuredClone(input.host) : undefined
    if (requestedHost && project) {
      const current = effectiveHost(project)
      if (current.preset !== 'agnostic' && hostKey(current) !== hostKey(requestedHost)) {
        throw new Error(`This project already uses ${formatHost(current)}. Every study shares the project's host and pathway; change them in the project's host selection instead.`)
      }
      // Giving the project its first host changes the plan its studies read.
      if (current.preset === 'agnostic') this.projectForPlanning(project.id)
    }

    const digestParts: string[] = []
    if (input.includeProjectSummary !== false) {
      const priorStudies = projectId
        ? this.store.listCampaigns().filter((c) => projectIdOf(c) === projectId)
        : source
          ? [source]
          : []
      // The study this one builds on leads, ahead of the project's other studies.
      const ordered = source ? [source, ...priorStudies.filter((c) => c.id !== source.id)] : priorStudies
      for (const prior of ordered.slice(0, 6)) {
        const snap = this.store.getSnapshot(prior.id)
        if (!snap) continue
        const d = followUpDigest(snap)
        if (d) digestParts.push(`[${prior.id === source?.id ? 'Parent' : 'Prior'} study "${prior.title}" (${prior.id})]\n${d}`)
      }
    }
    const goal = [input.goal.trim(), ...digestParts].filter(Boolean).join('\n\n')

    const baseBudget = source ? { ...source.computeBudget } : { ...DEFAULT_COMPUTE_BUDGET }
    if (input.maxCycles) baseBudget.maxCycles = Math.max(1, Math.min(120, Math.floor(input.maxCycles)))
    if (input.targetDesigns) baseBudget.targetDesigns = Math.max(1, Math.min(120, Math.floor(input.targetDesigns)))
    if (input.initialGeneration) baseBudget.initialGeneration = Math.max(1, Math.min(20, Math.floor(input.initialGeneration)))
    if (baseBudget.initialGeneration > baseBudget.targetDesigns) baseBudget.initialGeneration = baseBudget.targetDesigns
    if (baseBudget.maxTotalTokens !== undefined) delete baseBudget.maxTotalTokens

    const productTarget = input.productTarget?.trim() || source?.productTarget || project?.productTarget || input.title.trim()
    const sameBrief = sameType && focus.researchTarget === source?.researchTarget &&
      objective === source?.objective && productTarget === source.productTarget

    const created = this.createCampaign({
      ...(projectId ? { projectId } : {}),
      ...(source ? { parentStudyId: source.id } : {}),
      // This path carries over the parent's context itself, above.
      inheritParentContext: false,
      title: input.title.trim(),
      productTarget,
      goal,
      ...focus,
      constraints: source
        ? structuredClone(source.constraints)
        : { availableTools: [], forbiddenInterventions: [], biosafety: 'BSL-1', onlyNovel: false },
      preferences: source?.preferences ?? '',
      labContext: sameBrief && source.labContext ? structuredClone(source.labContext) : defaultLabContext(objective),
      tournamentConfig: source ? structuredClone(source.tournamentConfig) : structuredClone(DEFAULT_TOURNAMENT_CONFIG),
      computeBudget: baseBudget
    })
    // The project exists from the first study on, so its first host can be set.
    if (requestedHost) {
      await this.updateEngineeringPlan(projectIdOf(created), { action: 'set-host', host: requestedHost })
    }

    if (source) {
      this.ctx.log(source.id, 'supervisor', 'info', `AI assistant created a follow-up study: "${created.title}" (${created.id})`)
    } else {
      this.ctx.log(created.id, 'supervisor', 'info', `AI assistant created new study: "${created.title}"`)
    }
    await this.store.flush([created.id, ...(source ? [source.id] : [])])
    if (input.startNow !== false) await this.startCampaign(created.id)
    return this.store.getCampaign(created.id) ?? created
  }

  /** Re-derive and cache a design's evidence grade from its results. */
  private refreshEvidence(campaignId: string, designId: string): void {
    const design = this.store.getDesign(campaignId, designId)
    if (!design) return
    design.evidence = evidenceGradeFor(this.store.getResultsForDesign(campaignId, designId))
    this.ctx.upsertDesign(design)
  }

  /** Recompute the campaign's prediction-calibration profile from current data. */
  private recomputeCalibration(campaignId: string): void {
    const designs = this.store.getDesigns(campaignId)
    const results = this.store.getResults(campaignId)
    const stats = this.store.getSnapshot(campaignId)?.statistics ?? []
    const cycle = stats.length ? stats[stats.length - 1].cycle : 0
    const at = Date.now()
    const profile = computeCalibration(campaignId, cycle, at, designs, results) ?? {
      campaignId, cycle, at, nPairs: 0, signedBias: null, meanAbsError: null, spearman: null, comparisonVersion: 1, excluded: {}, biasByInterventionType: {}
    }
    this.ctx.addCalibration(profile)
  }

  async shutdown(): Promise<void> {
    this.closing = true
    try {
      await this.chat.shutdown()
      for (const controller of this.planning.values()) controller.abort()
      const runs = [...this.running.entries()]
      for (const [id, run] of runs) {
        if (this.store.getCampaign(id)?.status === 'running') this.setStatus(id, 'paused')
        run.supervisor.cancel()
      }
      await Promise.all(runs.map(([, run]) => run.done))
      await Promise.allSettled([...this.planWrites.values()])
      // A failed save leaves the window open. Keep services available for retry.
      await this.store.flush()
      await this.mcp.close()
      await this.mcpExposure.close()
      await this.store.close()
    } catch (error) {
      this.closing = false
      if (this.store.getSettings().mcpServer.enabled && !this.mcpExposure.getStatus().running) {
        await this.mcpExposure.configure(this.store.getSettings().mcpServer)
      }
      throw error
    }
  }
}
