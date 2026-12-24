import type { TeamDiscussionEntry } from './teamReview'
import type { EngineeringDecision, MetabolicTargetDraft, PlanningStage } from './engineering'
import type { MetabolicReference, MetabolicSearchHit } from './metabolicReference'
import type { CitationReviewInput, CitationReviewResult } from './citationReview'
import type { ProjectShareFileCandidate, ProjectShareOptions } from './projectShare'
import type { TeamClientConnection, TeamClientDraft, TeamClientMember, TeamClientProject, TeamClientResult,
  TeamClientRevision, TeamClientTeam, ProjectClientMember, TeamImportResult } from './teamWorkspaceClient'
import type { DownloadableGemHost } from './gemModels'
import type { KnowledgeExcerpt } from './knowledgeText'
import type { KnowledgeEntry, KnowledgeEntryInput, KnowledgeEntryStatus, KnowledgeEntryTier, KnowledgeProposal } from './knowledge'
import type {
  LiteratureCandidate, LiteratureCollection, LiteratureEdit, LiteratureFullTextResult, LiteratureImportResult,
  LiteraturePreview, LiteratureRecord, LiteratureResearchStatus
} from './literature'
/**
 * IPC contract shared between the Electron main process and the renderer.
 *
 * The renderer never touches Node APIs directly; it calls these channels via
 * the typed `window.api` bridge exposed in the preload script.
 */
import type {
  AppSettings,
  LabContext,
  Project,
  Campaign,
  CampaignSnapshot,
  Review,
  StrainDesign,
  ActivityEvent,
  SystemStatistics,
  TaskRecord,
  MetaReview,
  Match,
  TournamentConfig,
  LLMProvider,
  McpRegistryServerConfig,
  McpServerConfig,
  ModelRef,
  ProviderAccountConfig,
  ExperimentalResult,
  CalibrationProfile,
  ResultOutcome,
  QuantPrediction,
  SimulationEvidence,
  StrainInstance,
  UsageTotals
} from './domain'
import type { SaveStrainInstanceInput } from './strainLineage'
import type {
  Plasmid,
  PlasmidInput,
  ProjectStrain,
  ProjectStrainInput
} from './projectAssets'
import type {
  ChatConversation,
  ChatMessage,
  ChatStreamPhase,
  ChatToolTrace,
  ContinueChatAfterActionInput,
  ListChatConversationsOptions,
  SendChatMessageInput,
  UpdateChatConversationInput
} from './chat'
export type { SaveStrainInstanceInput }

/** Payload to create a top-level project with its own folder. */
export interface CreateProjectInput {
  title: string
  productTarget: string
  description?: string
  /** Optional parent directory or explicit target folder path. */
  folderPath?: string
}

/** Payload to update editable metadata on an existing project. */
export interface UpdateProjectInput {
  title?: string
  productTarget?: string
  description?: string
}

export interface ProjectFolderSubdirSummary {
  name: string
  fileCount: number
  totalBytes: number
}

export interface ProjectFolderSummary {
  projectId: string
  folderPath: string
  exists: boolean
  subfolders: ProjectFolderSubdirSummary[]
}

export interface AttachProjectFolderResult {
  ok: boolean
  cancelled?: boolean
  project?: Project
  studiesLoaded?: number
  message?: string
}

export type StudyParameters = Pick<
  Campaign,
  'title' | 'productTarget' | 'objective' | 'researchType' | 'researchTarget' | 'goal' | 'labContext' |
  'constraints' | 'preferences' | 'tournamentConfig' | 'computeBudget'
>

/**
 * Payload to create a study/campaign (id/timestamps assigned by main). When
 * `parentStudyId` is set the study is created as a sub-study of that study.
 * A study does not bring a host or pathway: it shares the plan of its project.
 */
export type CreateCampaignInput = StudyParameters & Pick<Campaign, 'projectId' | 'parentStudyId' | 'researchRounds'> & {
  /**
   * For a sub-study (default true): cite the parent's roadmap, best designs and
   * results in the research goal, so agents build on the parent instead of
   * starting blind.
   */
  inheritParentContext?: boolean
}

/** A manually-authored design contributed by the scientist (expert-in-the-loop). */
export type ExpertDesignInput = Pick<
  StrainDesign,
  | 'title'
  | 'summary'
  | 'chassis'
  | 'interventions'
  | 'mechanism'
  | 'predictedEffect'
> & { campaignId: string; metabolicTargets?: MetabolicTargetDraft[] }

export type ExpertReviewInput = {
  designId: string
  campaignId: string
  verdict: Review['verdict']
  narrative: string
  scores: Review['scores']
  author: string
}

/** A wet-lab result the scientist records against a design (id/timestamp/status assigned by main). */
export interface RecordResultInput {
  campaignId: string
  designId: string
  outcome: ResultOutcome
  targetId?: string
  metric?: QuantPrediction['metric']
  measuredValue?: number
  baselineValue?: number
  unit?: string
  replicates?: number
  observations: string
  /** Defaults to "Scientist" when omitted. */
  author?: string
  strainId?: string
  runLabel?: string
  strainLabel?: string
  controlStrain?: string
  assay?: string
  samplingPoint?: string
  conditions?: string
}

export interface McpTool {
  name: string
  description?: string
}

/** Result of testing an MCP connection. */
export interface McpTestResult {
  ok: boolean
  server: 'deepResearch' | 'codexomics'
  message: string
  toolCount?: number
  tools?: McpTool[]
}

/** Credentials for a read-only provider request against the Settings draft. */
export type ProviderCredentials = Pick<ProviderAccountConfig, 'apiKey' | 'baseUrl'>

export type ProviderModelProbe = ModelRef & ProviderCredentials & Pick<ProviderAccountConfig, 'timeoutSeconds'>

/** Result of pinging the configured LLM provider. */
export interface LlmPingResult {
  ok: boolean
  message: string
  model?: string
}

/** Result of refreshing a provider's available model list. */
export interface ModelListResult {
  ok: boolean
  /** Discovered model ids (sorted). Empty on failure. */
  models: string[]
  /** Human-readable status / error message. */
  message: string
}

/** Result of a manual research-overview (re)generation. */
export interface OverviewGenResult {
  ok: boolean
  message: string
  /** Newly persisted meta-review when generation succeeded. */
  metaReview?: MetaReview
}

/** Request to write text content to a user-chosen file (native save dialog). */
export interface ExportFileInput {
  /** Suggested file name (with extension) shown in the save dialog. */
  defaultName: string
  /** File contents to write. */
  contents: string
  /** Filters for the save dialog, e.g. Markdown / plain text. */
  filters?: { name: string; extensions: string[] }[]
}

/** Result of an export-file request. */
export interface ExportFileResult {
  ok: boolean
  /** Absolute path written, when ok. Absent if the user cancelled. */
  path?: string
  /** False with no path means the user cancelled the dialog. */
  cancelled?: boolean
  message?: string
}

export interface GlobalSearchHit {
  recordId: string
  /** Literature and knowledge are owned by a project, the other kinds by one of its studies. */
  kind: 'design' | 'review' | 'result' | 'roadmap' | 'knowledge' | 'literature'
  owner: { kind: 'study' | 'project'; id: string } | { kind: 'shared' }
  /** The indexed owner ID, retained for existing MCP callers. */
  campaignId: string
  campaignTitle: string
  title: string
  /** The passage that matched, with the matched words in `[...]`; the title when only it matched. */
  snippet: string
  /** Structured highlights preserve literal brackets in the source. */
  snippetParts?: KnowledgeExcerpt['parts']
  /** Timestamp used when browsing the latest records. */
  date?: number
  score: number
  knowledgeStatus?: KnowledgeEntryStatus
  knowledgeTier?: KnowledgeEntryTier
}

export type GlobalSearchOptions = {
  campaignId?: string
  kind?: GlobalSearchHit['kind']
  knowledgeStatus?: KnowledgeEntryStatus
  knowledgeTier?: KnowledgeEntryTier
  limit?: number
  offset?: number
}

/**
 * What the knowledge base searches in a study: its designs, reviews, results
 * and roadmaps. Matches, tasks, events and telemetry stay out of the payload.
 */
export type StudyRecords = Pick<CampaignSnapshot, 'campaign' | 'designs' | 'reviews' | 'results' | 'metaReviews'>

export interface ProjectBackupPreview {
  title: string
  exportedAt: number
  fileCount: number
  totalBytes: number
  studyCount: number
  attachmentCount: number
  conversationCount: number
  messageCount: number
  knowledgeCount: number
  literatureCount: number
}

export interface ProjectArchiveImportResult {
  ok: boolean
  cancelled?: boolean
  campaign?: Campaign
  knowledgeEntries?: number
  literatureRecords?: number
  message?: string
}

export interface SystemStatus {
  storageBackend: 'sqlite' | 'json-fallback'
  sqliteEnabled: boolean
  nodeVersion: string
  electronVersion?: string
  credentialEncryptionAvailable: boolean
  dataDirectory: string
  projectsRoot?: string
  projectCount?: number
  campaignCount: number
  ftsIndexedRows: number
  diskUsage: {
    sqliteBytes: number
    campaignsBytes: number
    totalBytes: number
  }
}

export interface McpServerStatus {
  enabled: boolean
  running: boolean
  allowWrite: boolean
  url?: string
  toolCount: number
  error?: string
}

export interface RebuildSearchIndexResult {
  ok: boolean
  campaignsIndexed: number
  knowledgeEntriesIndexed: number
  totalIndexedRows: number
  message: string
}

export interface CompactStorageResult {
  ok: boolean
  beforeBytes: number
  afterBytes: number
  message: string
}

export interface SimulationSidecarTestResult {
  ok: boolean
  message: string
  pythonCommand: string
  pythonExecutable?: string
  pythonVersion?: string
  scriptPath?: string
  cobraVersion?: string
  missingCobra?: boolean
  suggestedCommand?: string
  autoDetected?: boolean
  checkedModels?: Record<string, { path: string; ok: boolean; detail: string }>
}

export type GemModelDownloadResult = { ok: true; path: string } | { ok: false; message: string }

/** Invoke channels: renderer → main, request/response. */
export interface IpcApi {
  // Settings
  getSettings(): Promise<AppSettings>
  saveSettings(settings: AppSettings): Promise<AppSettings>
  setNativeTheme(theme: AppSettings['ui']['theme']): Promise<void>
  getSystemStatus(): Promise<SystemStatus>
  getMcpServerStatus(): Promise<McpServerStatus>
  openDataDirectory(): Promise<void>
  rebuildSearchIndex(): Promise<RebuildSearchIndexResult>
  compactStorage(): Promise<CompactStorageResult>
  testSimulationSidecar(draft?: AppSettings['simulation']): Promise<SimulationSidecarTestResult>
  installSimulationSidecar(draft?: AppSettings['simulation']): Promise<SimulationSidecarTestResult>
  downloadSimulationModel(host: DownloadableGemHost): Promise<GemModelDownloadResult>
  pickSimulationModelFile(): Promise<string | null>
  pickSimulationPythonFile(): Promise<string | null>
  testMcp(server: 'deepResearch' | 'codexomics', draft?: McpServerConfig): Promise<McpTestResult>
  testRegistryMcp(server: McpRegistryServerConfig): Promise<Omit<McpTestResult, 'server'> & { serverId: string }>
  pingLlm(draft?: ProviderModelProbe): Promise<LlmPingResult>
  /** Discover models for the supplied credentials, falling back to saved credentials. */
  listProviderModels(provider: LLMProvider, draft?: ProviderCredentials): Promise<ModelListResult>
  runCitationReview(input: CitationReviewInput): Promise<CitationReviewResult>

  // Project literature
  /**
   * Record literature research progress for the project's selected pathway. It
   * is done once per pathway: every study of the project shares it. Accepts a
   * Project ID or a Study/Campaign ID of the project.
   */
  setLiteratureResearchStatus(projectId: string, pathwayId: string, status: LiteratureResearchStatus): Promise<void>
  listLiterature(projectId: string): Promise<LiteratureRecord[]>
  searchLiterature(projectId: string, query: string): Promise<LiteratureCandidate[]>
  collectLiterature(projectId: string, query: string, limit?: number): Promise<LiteratureCollection>
  addLiteratureCandidate(projectId: string, candidate: LiteratureCandidate): Promise<LiteratureCollection>
  saveLiterature(projectId: string, input: LiteratureEdit, recordId: string | null): Promise<LiteratureRecord[]>
  /** Import local documents, extract their text, and return only after the knowledge index is current. */
  importLiterature(projectId: string, recordId: string | null): Promise<LiteratureImportResult | null>
  removeLiterature(projectId: string, recordId: string): Promise<LiteratureRecord[]>
  openLiteratureFile(projectId: string, recordId: string, fileId: string): Promise<void>
  previewLiteratureFile(projectId: string, recordId: string, fileId: string): Promise<LiteraturePreview>
  /** Passages of the project's attached full texts matching the query; indexes attachments first. */
  searchLiteratureFullText(projectId: string, query: string): Promise<LiteratureFullTextResult>

  // Knowledge entries (project + shared chassis/lab tiers)
  listKnowledgeEntries(projectId: string): Promise<KnowledgeEntry[]>
  /** Create an entry, or replace the one with `entryId`; returns the updated list. */
  saveKnowledgeEntry(projectId: string, input: KnowledgeEntryInput, entryId: string | null): Promise<KnowledgeEntry[]>
  removeKnowledgeEntry(projectId: string, entryId: string): Promise<KnowledgeEntry[]>
  listSharedKnowledgeEntries(): Promise<KnowledgeEntry[]>
  saveSharedKnowledgeEntry(input: KnowledgeEntryInput, entryId: string | null): Promise<KnowledgeEntry[]>
  removeSharedKnowledgeEntry(entryId: string): Promise<KnowledgeEntry[]>
  promoteKnowledgeEntry(projectId: string, entryId: string, tier: 'chassis' | 'lab'): Promise<KnowledgeEntry[]>
  /** Cross-project SQLite FTS5 search (falls back to in-memory scan if SQLite is unavailable). */
  searchGlobalKnowledge(query: string, opts?: GlobalSearchOptions): Promise<GlobalSearchHit[]>
  /** Entries proposed by calibration reviews, awaiting confirmation. */
  listKnowledgeProposals(projectId: string): Promise<KnowledgeProposal[]>
  acceptKnowledgeProposal(projectId: string, proposalId: string, input: KnowledgeEntryInput): Promise<{
    entries: KnowledgeEntry[]; proposals: KnowledgeProposal[]
  }>
  removeKnowledgeProposal(projectId: string, proposalId: string): Promise<KnowledgeProposal[]>

  // Portable project archives (.scs)
  exportProjectArchive(campaignId: string): Promise<ExportFileResult>
  importProjectArchive(rawJson?: string): Promise<ProjectArchiveImportResult>
  exportProjectBackup(projectId: string): Promise<ExportFileResult>
  restoreProjectBackup(): Promise<AttachProjectFolderResult>

  // Offline, selectively shared project packages (.sfproj). All external file
  // paths, confirmed manifests, and destination choices stay in the main process.
  listShareableProjectFiles(projectId: string): Promise<ProjectShareFileCandidate[]>
  exportProjectShare(projectId: string, options: ProjectShareOptions): Promise<ExportFileResult>
  importProjectShare(): Promise<AttachProjectFolderResult>

  // Explicit team workspace, local development service only. No general fetch
  // or raw package channel; credentials are only the transient connect input.
  teamStatus(): Promise<TeamClientConnection | null>
  teamConnect(input: { url: string; token: string }): Promise<TeamClientResult<TeamClientConnection>>
  teamDisconnect(): Promise<TeamClientResult>
  teamListTeams(): Promise<TeamClientResult<TeamClientTeam[]>>
  teamListProjects(teamId: string): Promise<TeamClientResult<TeamClientProject[]>>
  teamListTeamMembers(teamId: string): Promise<TeamClientResult<TeamClientMember[]>>
  teamListProjectMembers(teamId: string, projectId: string): Promise<TeamClientResult<ProjectClientMember[]>>
  teamCreateTeam(name: string): Promise<TeamClientResult<TeamClientTeam>>
  teamCreateProject(teamId: string, name: string): Promise<TeamClientResult<TeamClientProject>>
  teamSetMember(teamId: string, projectId: string | null, userId: string, role: string | null): Promise<TeamClientResult<boolean>>
  teamListDrafts(teamId: string, projectId: string): Promise<TeamClientResult<TeamClientDraft[]>>
  teamListRevisions(teamId: string, projectId: string): Promise<TeamClientResult<TeamClientRevision[]>>
  teamUploadDraft(localProjectId: string, teamId: string, projectId: string, baseRevision: string | null, options: ProjectShareOptions): Promise<TeamClientResult<TeamClientDraft>>
  teamDiscussion(teamId:string,projectId:string,type:'draft'|'revision',targetId:string): Promise<TeamClientResult<TeamDiscussionEntry[]>>
  teamAppendDiscussion(teamId:string,projectId:string,type:'draft'|'revision',targetId:string,input:{operationId:string;text:string;decision:'approve'|'request-changes'|'note'|null;baseRevision:string|null}): Promise<TeamClientResult<TeamDiscussionEntry>>
  teamPublishDraft(teamId: string, projectId: string, draftId: string): Promise<TeamClientResult<TeamClientRevision>>
  teamReconcile(teamId: string, projectId: string): Promise<TeamClientResult<'none' | 'found' | 'not-found'>>
  teamImportRevision(teamId: string, projectId: string, revisionId: string): Promise<TeamImportResult>

  // Research overview
  regenerateOverview(campaignId: string): Promise<OverviewGenResult>

  // File export (native save dialog)
  exportFile(input: ExportFileInput): Promise<ExportFileResult>

  // Projects (top-level folders owning 1..N studies, shared literature & knowledge)
  listProjects(): Promise<Project[]>
  createProject(input: CreateProjectInput): Promise<Project>
  updateProject(projectId: string, patch: UpdateProjectInput): Promise<Project>
  deleteProject(projectId: string, deleteFiles?: boolean): Promise<void>
  openProjectFolder(projectId: string): Promise<void>
  getProjectFolderSummary(projectId: string): Promise<ProjectFolderSummary>
  pickProjectDirectory(): Promise<string | null>
  attachProjectFolder(folderPath?: string): Promise<AttachProjectFolderResult>

  // Campaign (Study) lifecycle
  listCampaigns(): Promise<Campaign[]>
  createCampaign(input: CreateCampaignInput): Promise<Campaign>
  updateStudyParameters(studyId: string, parameters: StudyParameters): Promise<Campaign>
  deleteCampaign(id: string): Promise<void>
  /** Move a study in its project's tree: under `parentStudyId`, or to the top level when null. */
  updateStudyParent(studyId: string, parentStudyId: string | null): Promise<Campaign>
  getSnapshot(campaignId: string): Promise<CampaignSnapshot | null>
  /** The searchable records of every study in a project; accepts a Project ID or a Study ID. */
  listStudyRecords(projectId: string): Promise<StudyRecords[]>
  /** Update tournament scoring config and replay the Elo ladder (no LLM re-run). */
  updateTournamentConfig(campaignId: string, config: TournamentConfig): Promise<Campaign>

  /**
   * The engineering plan belongs to the project and is shared by every study in
   * it. Each method accepts a Project ID or a Study/Campaign ID of the project
   * and returns the updated project; its studies are announced separately.
   */
  suggestEngineeringOptions(id: string, stage: PlanningStage): Promise<Project>
  updateEngineeringPlan(id: string, decision: EngineeringDecision): Promise<Project>
  lookupMetabolicReference(id: string): Promise<MetabolicReference>
  searchMetabolicDatabase(query: string): Promise<MetabolicSearchHit[]>
  runDesignSimulation(campaignId: string, designId: string): Promise<SimulationEvidence>

  // Engine control
  startCampaign(campaignId: string): Promise<void>
  pauseCampaign(campaignId: string): Promise<void>
  resumeCampaign(campaignId: string): Promise<void>
  stopCampaign(campaignId: string): Promise<void>

  // Expert-in-the-loop
  updateLabContext(campaignId: string, context: LabContext): Promise<Campaign>
  refineGoal(campaignId: string, addendum: string): Promise<Campaign>
  submitExpertDesign(input: ExpertDesignInput): Promise<StrainDesign>
  submitExpertReview(input: ExpertReviewInput): Promise<Review>
  flagDesign(campaignId: string, designId: string, flagged: boolean): Promise<StrainDesign>

  // Experimental-results feedback loop (DBTL "Learn")
  /** Record a wet-lab result; re-derives the design's evidence grade + campaign calibration. */
  recordExperimentalResult(input: RecordResultInput): Promise<ExperimentalResult>
  /** Record a batch of CSV/TSV-aggregated experimental results for a campaign. */
  importExperimentalBatch(campaignId: string, inputs: RecordResultInput[]): Promise<ExperimentalResult[]>
  /** Mark a result disputed (true) or restore it to recorded (false). */
  disputeResult(campaignId: string, resultId: string, disputed: boolean): Promise<ExperimentalResult>
  /** Create or update a constructed strain lineage node (P2.3). */
  saveStrainInstance(input: SaveStrainInstanceInput): Promise<StrainInstance>
  /** Remove a strain lineage node (P2.3). */
  removeStrainInstance(campaignId: string, strainId: string): Promise<void>
  /** Re-open a terminated campaign to act on newly-arrived experimental data. */
  reopenCampaign(campaignId: string): Promise<void>

  // Project strains & plasmids (shared by every study in the project)
  /** Each method accepts a Project ID or a Study/Campaign ID of the project. */
  listProjectStrains(projectId: string): Promise<ProjectStrain[]>
  /** Create a strain, or replace the one with `strainId`; returns the updated list. */
  saveProjectStrain(projectId: string, input: ProjectStrainInput, strainId: string | null): Promise<ProjectStrain[]>
  removeProjectStrain(projectId: string, strainId: string): Promise<ProjectStrain[]>
  listPlasmids(projectId: string): Promise<Plasmid[]>
  /** Create a plasmid, or replace the one with `plasmidId`; returns the updated list. */
  savePlasmid(projectId: string, input: PlasmidInput, plasmidId: string | null): Promise<Plasmid[]>
  /** Removes the plasmid and detaches it from any strain that carried it. */
  removePlasmid(projectId: string, plasmidId: string): Promise<Plasmid[]>

  // Context-aware AI chat assistant & conversation management
  listChatConversations(scopeId: string, opts?: ListChatConversationsOptions): Promise<ChatConversation[]>
  createChatConversation(scopeId: string, title?: string): Promise<ChatConversation>
  updateChatConversation(conversationId: string, patch: UpdateChatConversationInput): Promise<ChatConversation>
  deleteChatConversation(conversationId: string): Promise<void>
  duplicateChatConversation(conversationId: string, upToMessageId?: string): Promise<ChatConversation>
  listChatMessages(scopeId: string, conversationId?: string): Promise<ChatMessage[]>
  sendChatMessage(input: SendChatMessageInput): Promise<ChatMessage>
  cancelChatStream(scopeId: string, conversationId?: string): Promise<void>
  clearChatMessages(scopeId: string, conversationId?: string): Promise<void>
  executeChatAction(scopeId: string, messageId: string, proposalId: string, conversationId?: string): Promise<ChatMessage>
  dismissChatAction(scopeId: string, messageId: string, proposalId: string, conversationId?: string): Promise<ChatMessage>
  continueChatAfterAction(input: ContinueChatAfterActionInput): Promise<ChatMessage | null>
}

export type IpcApiChannel = keyof IpcApi

/** Event channels: main → renderer, push. */
export type EngineEvent =
  | { kind: 'project-upsert'; project: Project }
  | { kind: 'project-deleted'; projectId: string }
  | { kind: 'project-assets-changed'; projectId: string }
  | { kind: 'project-knowledge-changed'; projectId: string }
  | { kind: 'shared-knowledge-changed' }
  | { kind: 'campaign-upsert'; campaignId: string; campaign: Campaign }
  | { kind: 'activity'; campaignId: string; event: ActivityEvent }
  | { kind: 'statistics'; campaignId: string; stats: SystemStatistics }
  | { kind: 'design-upsert'; campaignId: string; design: StrainDesign }
  | { kind: 'review-added'; campaignId: string; review: Review }
  | { kind: 'knowledge-proposals-changed'; campaignId: string }
  | { kind: 'match-added'; campaignId: string; match: Match }
  | { kind: 'meta-review'; campaignId: string; metaReview: MetaReview }
  | { kind: 'task-upsert'; campaignId: string; task: TaskRecord }
  | { kind: 'campaign-status'; campaignId: string; status: Campaign['status'] }
  | { kind: 'result-added'; campaignId: string; result: ExperimentalResult }
  | { kind: 'strain-upsert'; campaignId: string; strain: StrainInstance }
  | { kind: 'strain-removed'; campaignId: string; strainId: string }
  | { kind: 'calibration-updated'; campaignId: string; calibration: CalibrationProfile }
  | { kind: 'usage-updated'; campaignId: string; usage: UsageTotals }
  | { kind: 'chat-conversation-upsert'; campaignId: string; scopeId: string; conversation: ChatConversation }
  | { kind: 'chat-conversation-deleted'; campaignId: string; scopeId: string; conversationId: string }
  | { kind: 'chat-message-upsert'; campaignId: string; scopeId: string; conversationId: string; message: ChatMessage }
  | { kind: 'chat-delta'; campaignId: string; scopeId: string; conversationId: string; messageId: string; delta: string }
  | {
      kind: 'chat-status'
      campaignId: string
      scopeId: string
      conversationId: string
      messageId?: string
      phase: ChatStreamPhase
      detail?: string
      toolTraces?: ChatToolTrace[]
    }
  | { kind: 'chat-cleared'; campaignId: string; scopeId: string; conversationId?: string }

export const ENGINE_EVENT_CHANNEL = 'engine:event'

/** The bridge surface exposed on `window`. */
export interface PreloadBridge extends IpcApi {
  onEngineEvent(handler: (event: EngineEvent) => void): () => void
}

declare global {
  interface Window {
    api: PreloadBridge
  }
}
