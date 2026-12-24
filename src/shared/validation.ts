import { z } from 'zod'
import {
  CRITERIA_KEYS, OBJECTIVE_LABELS, INTERVENTION_LABELS, RESULT_OUTCOME_LABELS, AGENT_LABELS,
  MAX_WORKER_CONCURRENCY, QUANT_METRICS, RESEARCH_STEPS, RESEARCH_TYPE_LABELS,
  type EngineeringObjective, type ResearchType
} from './domain'
import { STUDY_OBJECTIVES } from './studyResearch'
import type { IpcApiChannel } from './ipc'
import { TeamConnectSchema, TeamClientRole, ProjectClientRole } from './teamWorkspaceClient'
import { GEM_MODEL_HOSTS } from './gemModels'
import { MAX_COMPLETION_TIMEOUT_SECONDS, MIN_COMPLETION_TIMEOUT_SECONDS, PROVIDER_IDS } from './providers'
import { citationReviewInputSchema } from './citationReview'
import { knowledgeEntryInputSchema, knowledgeEntryStatuses, knowledgeEntryTiers } from './knowledge'
import { plasmidInputSchema, projectStrainInputSchema } from './projectAssets'
import {
  MAX_LITERATURE_COLLECTION_LIMIT, literatureCandidateSchema, literatureEditSchema,
  literatureQuerySchema, literatureResearchStatusSchema
} from './literature'
import { COFACTORS, MAX_PATHWAY_REACTIONS, METABOLIC_TARGET_CATEGORIES, PATHWAY_EVIDENCE, YIELD_KINDS } from './engineering'
import {
  chatConversationIdSchema,
  chatListScopeIdSchema,
  chatScopeIdSchema,
  continueChatAfterActionInputSchema,
  listChatConversationsOptionsSchema,
  sendChatMessageInputSchema,
  updateChatConversationInputSchema
} from './chat'

const text = z.string().max(100_000)
const required = text.trim().min(1)
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/, 'Invalid identifier')
const finite = z.number().finite()
const integer = (min: number, max: number) => finite.int().min(min).max(max)
const strings = z.array(text).max(10_000)
const provider = z.enum(PROVIDER_IDS as [string, ...string[]])
const profileId = z.string().uuid()
const model = z.object({ provider, profileId: profileId.optional(), model: required })
const agentRole = z.enum(Object.keys(AGENT_LABELS) as [string, ...string[]])
const researchStep = z.enum(RESEARCH_STEPS)
export const stepConcurrencySchema = z.partialRecord(researchStep, integer(1, MAX_WORKER_CONCURRENCY))
const stepWorkerSchema = z.object({ id: z.string().uuid(), model, weight: finite.positive().max(1000).optional() })
export const stepWorkersSchema = z.partialRecord(researchStep, z.array(stepWorkerSchema).max(64))
export const modelPresetsSchema = z.partialRecord(agentRole, z.array(model).max(10_000))
const scores = z.object(Object.fromEntries(CRITERIA_KEYS.map((key) => [key, finite.min(0).max(10).optional()])))
const weights = z.object(Object.fromEntries(CRITERIA_KEYS.map((key) => [key, finite.min(0).max(10)])))
  .refine((value) => Object.values(value).some((weight) => weight > 0), 'At least one criterion weight must be positive')

export const tournamentConfigSchema = z.object({
  weights,
  topDebates: integer(0, 8),
  singleTurnMatches: integer(0, 12),
  maxPairsPerCycle: integer(1, 20),
  randomizeOrder: z.boolean(),
  tieHandling: z.enum(['higher-elo', 'draw']),
  kFactor: finite.min(8).max(64),
  debateStyle: z.enum(['single-call', 'multi-agent']).optional()
})

const httpUrl = z.string().max(4096).refine((value) => {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password }
  catch { return false }
}, 'Expected an HTTP or HTTPS URL without embedded credentials')
const optionalUrl = z.union([httpUrl, z.literal('')]).optional()
export const providerCredentialsSchema = z.object({ apiKey: text.trim(), baseUrl: optionalUrl })
export const completionTimeoutSchema = integer(MIN_COMPLETION_TIMEOUT_SECONDS, MAX_COMPLETION_TIMEOUT_SECONDS)
const providerProfile = z.object({
  apiKey: text, baseUrl: optionalUrl, timeoutSeconds: completionTimeoutSchema.optional(),
  fetchedModels: strings.optional(), selectedModels: strings.optional()
})
const namedProviderProfile = providerProfile.extend({ name: z.string().max(80) })
export const providerProfilesSchema = z.record(profileId, namedProviderProfile)
const providerModelProbe = model.merge(providerCredentialsSchema).extend({ timeoutSeconds: completionTimeoutSchema.optional() })
const mcpServer = z.enum(['deepResearch', 'codexomics'])
const server = z.object({ enabled: z.boolean(), url: z.union([httpUrl, z.literal('')]), accessToken: text.optional() })
  .refine((value) => !value.enabled || !!value.url, 'An enabled server needs a URL')

export const mcpRegistryServerSchema = z.object({
  id,
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
  transport: z.enum(['streamable-http', 'stdio']),
  url: optionalUrl,
  accessToken: text.optional(),
  command: z.string().trim().max(500).optional(),
  args: z.array(z.string().max(1000)).max(64).optional(),
  env: z.record(z.string().max(128), z.string().max(4000)).optional(),
  allowedAgents: z.array(agentRole).max(10).optional(),
  allowedTools: z.array(z.string().trim().min(1).max(200)).max(200).optional()
}).refine(
  (value) => !value.enabled || (value.transport === 'streamable-http' ? !!value.url : !!value.command),
  'An enabled MCP server requires a URL (HTTP) or command (stdio)'
)

export const assistantSettingsSchema = z.object({
  model: model.optional(),
  modelPresets: z.array(model).max(20).optional(),
  toolPlannerMode: z.enum(['fast-tier', 'same-as-chat', 'custom']),
  toolPlannerModel: model.optional(),
  effort: z.enum(['low', 'medium', 'high', 'max']),
  think: z.boolean(),
  maxTokens: integer(0, 1_000_000),
  enableTools: z.boolean(),
  maxToolSteps: integer(1, 5),
  disabledTools: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  allowMcpTools: z.boolean(),
  autoVerifyCitations: z.boolean(),
  enableActionProposals: z.boolean(),
  maxHistoryMessages: integer(4, 40),
  responseStyle: z.enum(['balanced', 'concise', 'deep-scientific']),
  customInstructions: z.string().max(4_000)
})

export const simulationSettingsSchema = z.object({
  enabled: z.boolean(),
  pythonCommand: z.string().trim().max(300).optional(),
  sidecarScriptPath: z.string().trim().max(500).optional(),
  modelPaths: z.record(z.string().max(40), z.string().max(1000)).optional()
})

export const mcpExposureSettingsSchema = z.object({
  enabled: z.boolean(),
  port: integer(1024, 65_535),
  accessToken: z.string().trim().min(16).max(500).optional(),
  allowWrite: z.boolean()
})

const uiTheme = z.enum(['dark', 'light', 'nord', 'midnight', 'sepia'])

export const settingsSchema = z.object({
  llm: z.object({
    provider,
    providers: z.partialRecord(provider, providerProfile.extend({ enabled: z.boolean(), profiles: providerProfilesSchema.optional() })),
    tiers: z.object({ highTier: model, fastTier: model }),
    overrides: z.partialRecord(agentRole, model),
    chatModel: model.optional(),
    modelPresets: modelPresetsSchema.optional(),
    temperature: finite.min(0).max(2),
    maxTokens: integer(0, 1_000_000)
  }),
  assistant: assistantSettingsSchema.optional(),
  mcp: z.object({
    deepResearch: server,
    codexomics: server,
    servers: z.array(mcpRegistryServerSchema).max(32).optional()
  }),
  mcpServer: mcpExposureSettingsSchema,
  run: z.object({
    concurrency: integer(1, MAX_WORKER_CONCURRENCY),
    stepConcurrency: stepConcurrencySchema.optional(),
    stepWorkers: stepWorkersSchema.optional()
  }).refine(
    (run) => Object.values(run.stepConcurrency ?? {}).every((count) => count === undefined || count <= run.concurrency),
    { path: ['stepConcurrency'], message: 'Step concurrency cannot exceed the global worker concurrency limit' }
  ),
  safety: z.object({ enforceBiosafety: z.boolean() }),
  simulation: simulationSettingsSchema.optional(),
  storage: z.object({ workspaceRoot: z.string().trim().max(1000).optional() }).optional(),
  ui: z.object({ theme: uiTheme, locale: z.enum(['en', 'zh-CN']).optional() })
})

export const labContextSchema = z.object({
  metric: z.enum(QUANT_METRICS),
  baselineValue: finite.optional(), targetValue: finite.optional(), unit: text.optional(),
  baselineStrain: text.optional(), referenceSample: text.optional(), carbonSource: text.optional(), cultureMode: text.optional(),
  medium: text.optional(), conditions: text.optional(), assay: text.optional(), bottlenecks: text.optional()
})

const hostShape = {
  customName: text.optional(), strainBackground: text.optional(), notes: text.optional()
}
const namedHost = (host: { preset: string; customName?: string }) =>
  host.preset !== 'custom' || !!host.customName?.trim()
const hostPresets = ['ecoli', 'scerevisiae', 'cglutamicum', 'bsubtilis', 'pputida', 'ppastoris', 'custom'] as const
const confirmedHostSchema = z.object({ ...hostShape, preset: z.enum(hostPresets) })
  .refine(namedHost, 'Custom hosts require a name')
const citationSchema = z.object({ title: required, url: httpUrl.optional(), note: text.optional() })
const citations = z.array(citationSchema).max(12).optional()

export const hostOptionSchema = z.object({
  host: confirmedHostSchema, rationale: required, limitations: required, citations
})

export const pathwayDraftSchema = z.object({
  title: required, summary: required, evidence: z.enum(PATHWAY_EVIDENCE), limitations: required, citations,
  timeToValidation: z.object({ days: finite.positive(), basis: required }).optional(),
  yield: z.object({ value: finite.nonnegative(), unit: required, basis: required, kind: z.enum(YIELD_KINDS) }).optional(),
  steps: z.object({ count: integer(1, 1000), basis: required }).optional()
}).refine((pathway) =>
  !pathway.evidence.startsWith('reported-') || !!pathway.citations?.length,
  { path: ['citations'], message: 'Provide a reference for a reported pathway' }
)

const reactionLabel = z.string().trim().min(1).max(160)
const reactionSide = z.array(reactionLabel).min(1).max(12).transform((names) => [...new Set(names)])
const ecLabel = z.string().trim().min(1).max(32)
export const pathwayReactionsSchema = z.array(z.object({
  name: reactionLabel,
  reactants: reactionSide,
  products: reactionSide,
  reversible: z.boolean(),
  reactionId: z.string().trim().min(1).max(40).optional(),
  ecNumbers: z.array(ecLabel).max(16).optional(),
  equation: z.string().trim().min(1).max(500).optional(),
  definition: z.string().trim().min(1).max(1000).optional(),
  sourcePathwayId: z.string().trim().min(1).max(40).optional(),
  notes: z.string().trim().min(1).max(500).optional()
})).max(MAX_PATHWAY_REACTIONS)

export const metabolicTargetSchema = z.object({
  name: required, category: z.enum(METABOLIC_TARGET_CATEGORIES),
  cofactors: z.array(z.enum(COFACTORS)).max(COFACTORS.length).optional(),
  hypothesis: required, readout: required, limitation: required
})
const metabolicTargets = z.array(metabolicTargetSchema).max(12)

const engineeringDecisionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('set-host'), host: confirmedHostSchema }),
  z.object({ action: z.literal('select-host'), optionId: id }),
  z.object({
    action: z.literal('add-host-option'),
    option: hostOptionSchema.extend({ source: z.enum(['model', 'scientist']) }),
    select: z.boolean().optional()
  }),
  z.object({
    action: z.literal('add-pathway'),
    pathway: pathwayDraftSchema,
    reactions: pathwayReactionsSchema.optional(),
    select: z.boolean().optional()
  }),
  z.object({
    action: z.literal('add-pathway-option'),
    pathway: pathwayDraftSchema,
    source: z.enum(['model', 'scientist']).optional(),
    reactions: pathwayReactionsSchema.optional(),
    select: z.boolean().optional()
  }),
  z.object({
    action: z.literal('update-pathway'),
    optionId: id,
    pathway: pathwayDraftSchema,
    reactions: pathwayReactionsSchema.optional(),
    select: z.boolean().optional()
  }),
  z.object({ action: z.literal('set-pathway-reactions'), optionId: id, reactions: pathwayReactionsSchema }),
  z.object({ action: z.literal('select-pathway'), optionId: id }),
  z.object({ action: z.literal('clear-pathway') })
])

export const projectInputSchema = z.object({
  title: required,
  productTarget: required,
  description: text.optional(),
  folderPath: z.string().trim().max(1000).optional()
})

export const projectUpdateSchema = z.object({
  title: required.optional(),
  productTarget: required.optional(),
  description: text.optional()
})

const computeBudgetShape = {
  initialGeneration: integer(1, 20),
  targetDesigns: integer(1, 120)
}
const validBudget = (budget: { initialGeneration: number; targetDesigns: number }) =>
  budget.initialGeneration <= budget.targetDesigns

export const studyFocusShape = {
  objective: z.enum(Object.keys(OBJECTIVE_LABELS) as EngineeringObjective[]),
  researchType: z.enum(Object.keys(RESEARCH_TYPE_LABELS) as ResearchType[]).optional(),
  researchTarget: required.max(1000).optional()
}

export const studyFocusSchema = z.object(studyFocusShape)
  .refine(({ researchType, objective }) => STUDY_OBJECTIVES[researchType ?? 'strain'].includes(objective), {
    path: ['objective'], message: 'The objective must match the research type'
  })
  .refine(({ researchType = 'strain', researchTarget }) => researchType === 'strain' || researchTarget !== undefined, {
    path: ['researchTarget'], message: 'Enter the study target for this research type'
  })

export const studyParametersSchema = studyFocusSchema.safeExtend({
  // No host: a study shares the engineering plan of its project.
  title: text.trim(), productTarget: required, goal: required,
  constraints: z.object({ availableTools: strings, forbiddenInterventions: strings, biosafety: z.enum(['BSL-1', 'BSL-2', 'unspecified']), regulatoryNotes: text.optional(), onlyNovel: z.boolean() }),
  preferences: text,
  labContext: labContextSchema.optional(),
  tournamentConfig: tournamentConfigSchema,
  computeBudget: z.object({
    ...computeBudgetShape,
    // Continuing a study can grow its cumulative budget past the creation limits.
    maxCycles: integer(1, Number.MAX_SAFE_INTEGER),
    maxTotalTokens: integer(1_000, Number.MAX_SAFE_INTEGER).optional()
  })
    .refine(validBudget, 'Initial generation cannot exceed target designs')
})

export const campaignInputSchema = studyParametersSchema.safeExtend({
  computeBudget: z.object({
    ...computeBudgetShape,
    maxCycles: integer(1, 120),
    maxTotalTokens: integer(1_000, 100_000_000).optional()
  }).refine(validBudget, 'Initial generation cannot exceed target designs'),
  projectId: id.optional(),
  /** The study this one builds on; the engine requires it to be in the same project. */
  parentStudyId: id.optional(),
  inheritParentContext: z.boolean().optional()
})

const interventionSchema = z.object({
  type: z.enum(Object.keys(INTERVENTION_LABELS) as [string, ...string[]]),
  targets: strings,
  details: text
})

const strainInstanceInputSchema = z.object({
  campaignId: id,
  id: id.optional(),
  label: required,
  parentStrainId: id.optional(),
  designId: id.optional(),
  appliedEdits: z.array(interventionSchema).max(200),
  genotypeSummary: text.optional(),
  notes: text.optional()
})

const result = z.object({
  campaignId: id, designId: id, targetId: id.optional(),
  outcome: z.enum(Object.keys(RESULT_OUTCOME_LABELS) as [string, ...string[]]),
  metric: z.enum(QUANT_METRICS).optional(),
  measuredValue: finite.optional(), baselineValue: finite.optional(),
  unit: text.optional(), replicates: integer(1, 1_000_000).optional(), observations: required, author: text.optional(),
  strainId: id.optional(),
  runLabel: text.optional(), strainLabel: text.optional(), conditions: text.optional(),
  controlStrain: text.optional(), assay: text.optional(), samplingPoint: text.optional()
})

/** Validate every renderer request at the privileged-process boundary. */
const projectShareOptionsSchema = z.strictObject({
    confirmedScope: z.literal(true),
    includeChat: z.boolean(),
    includeLiteratureAttachments: z.boolean(),
    selectedFiles: z.array(z.string().min(1).max(1024).refine(
      (name) => name.split('/').every((part) => !!part && part !== '.' && part !== '..') &&
        name.normalize('NFC') === name && !/[\\:\x00-\x1f]/.test(name),
      'Expected a relative managed-file path'
    )).max(10_000)
  }).refine((opts) => new Set(opts.selectedFiles).size === opts.selectedFiles.length, 'Duplicate selected files')

export const ipcArguments = {
  getSettings: z.tuple([]), saveSettings: z.tuple([settingsSchema]),
  setNativeTheme: z.tuple([uiTheme]),
  getSystemStatus: z.tuple([]),
  getMcpServerStatus: z.tuple([]),
  openDataDirectory: z.tuple([]),
  rebuildSearchIndex: z.tuple([]),
  compactStorage: z.tuple([]),
  testSimulationSidecar: z.union([z.tuple([]), z.tuple([simulationSettingsSchema.optional()])]),
  installSimulationSidecar: z.union([z.tuple([]), z.tuple([simulationSettingsSchema.optional()])]),
  downloadSimulationModel: z.tuple([z.enum(GEM_MODEL_HOSTS)]),
  pickSimulationModelFile: z.tuple([]),
  pickSimulationPythonFile: z.tuple([]),
  testMcp: z.union([z.tuple([mcpServer]), z.tuple([mcpServer, server])]),
  testRegistryMcp: z.tuple([mcpRegistryServerSchema]),
  pingLlm: z.union([z.tuple([]), z.tuple([providerModelProbe])]),
  listProviderModels: z.union([z.tuple([provider]), z.tuple([provider, providerCredentialsSchema])]),
  runCitationReview: z.tuple([citationReviewInputSchema]),
  setLiteratureResearchStatus: z.tuple([id, id, literatureResearchStatusSchema]),
  listLiterature: z.tuple([id]),
  searchLiterature: z.tuple([id, literatureQuerySchema]),
  collectLiterature: z.union([
    z.tuple([id, literatureQuerySchema, integer(1, MAX_LITERATURE_COLLECTION_LIMIT).optional()]),
    z.tuple([id, literatureQuerySchema])
  ]),
  addLiteratureCandidate: z.tuple([id, literatureCandidateSchema]),
  saveLiterature: z.tuple([id, literatureEditSchema, id.nullable()]),
  importLiterature: z.tuple([id, id.nullable()]),
  removeLiterature: z.tuple([id, id]),
  openLiteratureFile: z.tuple([id, id, id]),
  previewLiteratureFile: z.tuple([id, id, id]),
  searchLiteratureFullText: z.tuple([id, z.string().trim().max(300)]),
  listKnowledgeEntries: z.tuple([id]),
  saveKnowledgeEntry: z.tuple([id, knowledgeEntryInputSchema, id.nullable()]),
  removeKnowledgeEntry: z.tuple([id, id]),
  listSharedKnowledgeEntries: z.tuple([]),
  saveSharedKnowledgeEntry: z.tuple([knowledgeEntryInputSchema, id.nullable()]),
  removeSharedKnowledgeEntry: z.tuple([id]),
  promoteKnowledgeEntry: z.tuple([id, id, z.enum(['chassis', 'lab'])]),
  searchGlobalKnowledge: z.union([
    z.tuple([z.string().trim().max(300)]),
    z.tuple([z.string().trim().max(300), z.object({
      campaignId: id.optional(),
      kind: z.enum(['design', 'review', 'result', 'roadmap', 'knowledge', 'literature']).optional(),
      knowledgeStatus: z.enum(knowledgeEntryStatuses).optional(),
      knowledgeTier: z.enum(knowledgeEntryTiers).optional(),
      offset: integer(0, Number.MAX_SAFE_INTEGER).optional(),
      limit: integer(1, 100).optional()
    }).optional()])
  ]),
  listKnowledgeProposals: z.tuple([id]),
  acceptKnowledgeProposal: z.tuple([id, id, knowledgeEntryInputSchema]),
  removeKnowledgeProposal: z.tuple([id, id]),
  exportProjectArchive: z.tuple([id]),
  exportProjectBackup: z.tuple([id]),
  restoreProjectBackup: z.tuple([]),
  listShareableProjectFiles: z.tuple([id]),
  exportProjectShare: z.tuple([id, projectShareOptionsSchema]),
  importProjectShare: z.tuple([]),
  teamStatus: z.tuple([]),
  teamConnect: z.tuple([TeamConnectSchema]),
  teamDisconnect: z.tuple([]),
  teamListTeams: z.tuple([]),
  teamListProjects: z.tuple([id]),
  teamListTeamMembers: z.tuple([id]),
  teamListProjectMembers: z.tuple([id, id]),
  teamCreateTeam: z.tuple([z.string().trim().min(1).max(120)]),
  teamCreateProject: z.tuple([id, z.string().trim().min(1).max(120)]),
  teamSetMember: z.union([z.tuple([id, z.null(), id, TeamClientRole.nullable()]), z.tuple([id, id, id, ProjectClientRole.nullable()])]),
  teamListDrafts: z.tuple([id, id]),
  teamListRevisions: z.tuple([id, id]),
  teamUploadDraft: z.tuple([id, id, id, id.nullable(), projectShareOptionsSchema]),
  teamDiscussion: z.tuple([id,id,z.enum(['draft','revision']),id]),
  teamAppendDiscussion: z.tuple([id,id,z.enum(['draft','revision']),id,z.strictObject({operationId:id,text:z.string().trim().min(1).max(2000).refine(value=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)),decision:z.enum(['approve','request-changes','note']).nullable(),baseRevision:id.nullable()})]),
  teamPublishDraft: z.tuple([id, id, id]),
  teamReconcile: z.tuple([id, id]),
  teamImportRevision: z.tuple([id, id, id]),
  importProjectArchive: z.union([z.tuple([]), z.tuple([z.string().max(50_000_000).optional()])]),
  listProjects: z.tuple([]),
  createProject: z.tuple([projectInputSchema]),
  updateProject: z.tuple([id, projectUpdateSchema]),
  deleteProject: z.union([z.tuple([id]), z.tuple([id, z.boolean().optional()])]),
  openProjectFolder: z.tuple([id]),
  getProjectFolderSummary: z.tuple([id]),
  pickProjectDirectory: z.tuple([]),
  attachProjectFolder: z.union([z.tuple([]), z.tuple([z.string().trim().max(1000).optional()])]),
  listCampaigns: z.tuple([]), createCampaign: z.tuple([campaignInputSchema]), deleteCampaign: z.tuple([id]), getSnapshot: z.tuple([id]),
  listStudyRecords: z.tuple([id]),
  updateStudyParameters: z.tuple([id, studyParametersSchema]),
  updateStudyParent: z.tuple([id, id.nullable()]),
  updateTournamentConfig: z.tuple([id, tournamentConfigSchema]),
  suggestEngineeringOptions: z.tuple([id, z.enum(['hosts', 'pathways'])]),
  updateEngineeringPlan: z.tuple([id, engineeringDecisionSchema]),
  lookupMetabolicReference: z.tuple([z.string().trim().min(1).max(64)]),
  searchMetabolicDatabase: z.tuple([z.string().trim().min(1).max(160)]),
  runDesignSimulation: z.tuple([id, id]),
  startCampaign: z.tuple([id]), pauseCampaign: z.tuple([id]), resumeCampaign: z.tuple([id]), stopCampaign: z.tuple([id]), reopenCampaign: z.tuple([id]),
  updateLabContext: z.tuple([id, labContextSchema]),
  regenerateOverview: z.tuple([id]), refineGoal: z.tuple([id, required]), flagDesign: z.tuple([id, id, z.boolean()]),
  submitExpertDesign: z.tuple([z.object({ campaignId: id, title: required, summary: required, chassis: text, mechanism: text, predictedEffect: text, metabolicTargets: metabolicTargets.optional(),
    interventions: z.array(z.object({ type: z.enum(Object.keys(INTERVENTION_LABELS) as [string, ...string[]]), targets: strings, details: text })).max(1000) })]),
  submitExpertReview: z.tuple([z.object({ campaignId: id, designId: id, verdict: z.enum(['pass', 'revise', 'reject']), narrative: required, scores, author: text })]),
  recordExperimentalResult: z.tuple([result]),
  importExperimentalBatch: z.tuple([id, z.array(result).max(500)]),
  disputeResult: z.tuple([id, id, z.boolean()]),
  saveStrainInstance: z.tuple([strainInstanceInputSchema]),
  removeStrainInstance: z.tuple([id, id]),
  listProjectStrains: z.tuple([id]),
  saveProjectStrain: z.tuple([id, projectStrainInputSchema, id.nullable()]),
  removeProjectStrain: z.tuple([id, id]),
  listPlasmids: z.tuple([id]),
  savePlasmid: z.tuple([id, plasmidInputSchema, id.nullable()]),
  removePlasmid: z.tuple([id, id]),
  exportFile: z.tuple([z.object({ defaultName: required, contents: z.string().max(50_000_000), filters: z.array(z.object({ name: required, extensions: z.array(required).min(1) })).optional() })]),
  listChatConversations: z.union([
    z.tuple([chatListScopeIdSchema]),
    z.tuple([chatListScopeIdSchema, listChatConversationsOptionsSchema.optional()])
  ]),
  createChatConversation: z.union([
    z.tuple([chatScopeIdSchema]),
    z.tuple([chatScopeIdSchema, z.string().trim().max(160).optional()])
  ]),
  updateChatConversation: z.tuple([chatConversationIdSchema, updateChatConversationInputSchema]),
  deleteChatConversation: z.tuple([chatConversationIdSchema]),
  duplicateChatConversation: z.union([
    z.tuple([chatConversationIdSchema]),
    z.tuple([chatConversationIdSchema, id.optional()])
  ]),
  listChatMessages: z.union([
    z.tuple([chatScopeIdSchema]),
    z.tuple([chatScopeIdSchema, chatConversationIdSchema.optional()])
  ]),
  sendChatMessage: z.tuple([sendChatMessageInputSchema.extend({ model: model.optional() })]),
  cancelChatStream: z.union([
    z.tuple([chatScopeIdSchema]),
    z.tuple([chatScopeIdSchema, chatConversationIdSchema.optional()])
  ]),
  clearChatMessages: z.union([
    z.tuple([chatScopeIdSchema]),
    z.tuple([chatScopeIdSchema, chatConversationIdSchema.optional()])
  ]),
  executeChatAction: z.union([
    z.tuple([chatScopeIdSchema, id, id]),
    z.tuple([chatScopeIdSchema, id, id, chatConversationIdSchema.optional()])
  ]),
  dismissChatAction: z.union([
    z.tuple([chatScopeIdSchema, id, id]),
    z.tuple([chatScopeIdSchema, id, id, chatConversationIdSchema.optional()])
  ]),
  continueChatAfterAction: z.tuple([continueChatAfterActionInputSchema.extend({ model: model.optional() })])
} satisfies Record<IpcApiChannel, z.ZodType<unknown[]>>
