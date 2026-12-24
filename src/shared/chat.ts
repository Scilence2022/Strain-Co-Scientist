import { z } from 'zod'
import type { AssistantEffort, ModelRef, UiLocale } from './domain'

/** Scope ID used when neither a study nor a project is selected. */
export const CHAT_WORKSPACE_SCOPE = '__workspace__'

/** Virtual scope ID used to list historical conversations across all campaigns and workspace. */
export const CHAT_ALL_SCOPES = '__all__'
const CHAT_PROJECT_PREFIX = 'project.'

export const CHAT_TOOL_CATEGORIES = ['designs', 'literature', 'molecular', 'workspace'] as const
export type ChatToolCategory = (typeof CHAT_TOOL_CATEGORIES)[number]

export interface ChatBuiltinToolMeta {
  name: string
  category: ChatToolCategory
  argSpec: string
  description: string
}

export const CHAT_BUILTIN_TOOLS = [
  {
    name: 'list_designs',
    category: 'designs',
    argSpec: '{ "filter": "active|flagged|rejected|all", "limit": 12 }',
    description: 'List candidate designs in the active campaign sorted by evidence and Elo.'
  },
  {
    name: 'get_design_details',
    category: 'designs',
    argSpec: '{ "designId": "id" }',
    description: 'Read full mechanism, interventions, metabolic targets, simulation, reviews, results, and citations for one design.'
  },
  {
    name: 'compare_designs',
    category: 'designs',
    argSpec: '{ "designAId": "idA", "designBId": "idB" }',
    description: 'Compare two designs side-by-side (Elo, evidence, interventions, simulation, match history).'
  },
  {
    name: 'analyze_pareto_and_batch',
    category: 'designs',
    argSpec: '{ "batchSize": 4 }',
    description: 'Compute multi-objective Pareto frontier (effectiveness, plausibility, host compatibility, testability) and recommend an orthogonal wet-lab validation batch.'
  },
  {
    name: 'get_tournament_and_lineage',
    category: 'designs',
    argSpec: '{ "designId": "optionalId" }',
    description: 'Inspect recent tournament head-to-head debates/matches and constructed strain genotype lineage.'
  },
  {
    name: 'search_knowledge',
    category: 'literature',
    argSpec: '{ "query": "terms", "limit": 8 }',
    description: 'Search project, shared chassis/lab knowledge entries, and cross-project SQLite FTS5 index.'
  },
  {
    name: 'search_literature',
    category: 'literature',
    argSpec: '{ "query": "terms" }',
    description: 'Search the project literature library and full-text PDF/XML/TXT passages.'
  },
  {
    name: 'search_external_literature',
    category: 'literature',
    argSpec: '{ "query": "terms", "limit": 6 }',
    description: 'Search open-access PubMed Central and Crossref publications for external citations and precedents.'
  },
  {
    name: 'get_engineering_plan',
    category: 'molecular',
    argSpec: '{}',
    description: 'Read host selection options, synthesis pathway candidates, reaction stoichiometry, and pathway literature status.'
  },
  {
    name: 'lookup_metabolic_reference',
    category: 'molecular',
    argSpec: '{ "query": "KEGG id or reaction/pathway query" }',
    description: 'Search KEGG pathways/reactions/compounds or fetch a reference pathway/enzyme.'
  },
  {
    name: 'generate_doe_plan',
    category: 'molecular',
    argSpec: '{ "designId": "id", "kind": "single-factor|plackett-burman|promoter-rbs-grid" }',
    description: 'Generate a deterministic Design-of-Experiments (DoE) matrix (single-factor deconvolution, Plackett-Burman screen, or promoter/RBS grid) for a candidate design.'
  },
  {
    name: 'inspect_build_pack',
    category: 'molecular',
    argSpec: '{ "designId": "id", "fasta": "optional FASTA" }',
    description: 'Compile host-specific molecular editing rules, homology arm requirements, promoter/marker conventions, and sgRNA/primer specs when FASTA is supplied.'
  },
  {
    name: 'summarize_project_research',
    category: 'workspace',
    argSpec: '{ "projectId": "optionalId" }',
    description: 'Synthesize all studies in the current (or specified) project: goals, cycle/round progress, top designs, wet-lab results, DBTL roadmaps, open gaps, knowledge entries, literature count, and recent activity logs.'
  },
  {
    name: 'list_campaigns',
    category: 'workspace',
    argSpec: '{}',
    description: 'List all research projects/campaigns in the workspace with status, host, product target, and design/result counts.'
  },
  {
    name: 'get_experiments_and_calibration',
    category: 'workspace',
    argSpec: '{ "designId": "optionalId", "campaignId": "optionalStudyId" }',
    description: 'Read wet-lab results, constructed strain lineage nodes, and prediction calibration metrics.'
  },
  {
    name: 'get_roadmap_and_critiques',
    category: 'workspace',
    argSpec: '{ "cycle": "optionalNumber", "campaignId": "optionalStudyId" }',
    description: 'Read synthesized DBTL roadmap areas, open gaps, recurring critique patterns, and agent feedback.'
  }
] as const satisfies readonly ChatBuiltinToolMeta[]

export type ChatBuiltinToolName = (typeof CHAT_BUILTIN_TOOLS)[number]['name']

export const CHAT_VIEW_KEYS = [
  'dashboard',
  'monitor',
  'campaigns',
  'studies',
  'literature',
  'knowledge',
  'literature-research',
  'hosts',
  'pathways',
  'designs',
  'tournament',
  'proximity',
  'overview',
  'experiments',
  'expert',
  'log',
  'settings',
  'strains-plasmids'
] as const

export type ChatViewKey = (typeof CHAT_VIEW_KEYS)[number]

export interface ChatViewContext {
  view: ChatViewKey
  campaignId: string | null
  /** The project in view. Its host and pathway are shared by its studies, so they can be discussed before any study is selected. */
  projectId?: string | null
  subView?: string
  selectedDesignId?: string | null
  selectedMatchId?: string | null
  selectedPathwayId?: string | null
  selectedHostOptionId?: string | null
  selectedLiteratureId?: string | null
  selectedKnowledgeEntryId?: string | null
  selectedMetaReviewId?: string | null
  selectedResultId?: string | null
  selectedStrainId?: string | null
  activeFilters?: Record<string, string>
  summary?: string
}

export interface ChatToolTrace {
  id: string
  tool: string
  source: 'builtin' | 'mcp'
  args: Record<string, unknown>
  summary: string
  status: 'ok' | 'error'
  durationMs?: number
}

export interface ChatCitationCheck {
  title: string
  doi?: string
  url?: string
  status: 'verified' | 'unverified'
  source?: 'library' | 'crossref' | 'europepmc'
  checkedAt?: number
  canonicalTitle?: string
  year?: number
  venue?: string
  note?: string
}

export const CHAT_ACTION_KINDS = [
  'recommend-host',
  'recommend-pathway',
  'refine-goal',
  'flag-design',
  'submit-expert-review',
  'submit-expert-design',
  'record-result',
  'save-knowledge-entry',
  'update-lab-context',
  'run-simulation',
  'save-strain-instance',
  'register-project-strain',
  'register-project-plasmid',
  'regenerate-overview',
  'continue-research',
  'start-new-study'
] as const

export type ChatActionKind = (typeof CHAT_ACTION_KINDS)[number]

export interface ChatActionProposal {
  id: string
  kind: ChatActionKind
  summary: string
  payload: Record<string, unknown>
  status: 'pending' | 'applied' | 'dismissed' | 'failed' | 'copied'
  /** Confirmation consumed before dispatch; not proof the write succeeded. */
  confirmedAt?: number
  executedAt?: number
  resultSummary?: string
  error?: string
}

export type ChatMessageStatus = 'streaming' | 'complete' | 'cancelled' | 'error'

export type ChatStreamPhase = 'idle' | 'planning' | 'tool-call' | 'streaming' | 'verifying-citations'

export interface ChatConversation {
  id: string
  scopeId: string
  /** The owning project when the conversation belongs to one. */
  projectId?: string
  title: string
  createdAt: number
  updatedAt: number
  pinned?: boolean
  archived?: boolean
  messageCount: number
  lastMessagePreview?: string
  lastModel?: string
}

export interface ListChatConversationsOptions {
  includeArchived?: boolean
  query?: string
}

export interface UpdateChatConversationInput {
  title?: string
  pinned?: boolean
  archived?: boolean
}

export interface ChatMessage {
  id: string
  scopeId: string
  conversationId?: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  status: ChatMessageStatus
  context?: ChatViewContext
  model?: string
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number }
  toolTraces?: ChatToolTrace[]
  citations?: ChatCitationCheck[]
  proposals?: ChatActionProposal[]
  error?: string
}

export interface SendChatMessageInput {
  content: string
  context: ChatViewContext
  conversationId?: string
  locale?: UiLocale
  useTools?: boolean
  effort?: AssistantEffort
  model?: ModelRef
}

export interface ContinueChatAfterActionInput {
  scopeId: string
  messageId: string
  conversationId?: string
  context: ChatViewContext
  locale?: UiLocale
  useTools?: boolean
  effort?: AssistantEffort
  model?: ModelRef
}

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/, 'Invalid identifier')
const optionalNullableId = idSchema.nullable().optional()

export const chatScopeIdSchema = z.union([
  idSchema.refine((id) => id !== CHAT_ALL_SCOPES),
  z.string().refine((scopeId) => idSchema.safeParse(projectIdFromChatScope(scopeId)).success, 'Invalid project chat scope')
])
export const chatListScopeIdSchema = z.union([z.literal(CHAT_ALL_SCOPES), chatScopeIdSchema])
export const chatConversationIdSchema = idSchema

export const listChatConversationsOptionsSchema = z.object({
  includeArchived: z.boolean().optional(),
  query: z.string().max(300).optional()
})

export const updateChatConversationInputSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional()
  })
  .refine(
    (v) => v.title !== undefined || v.pinned !== undefined || v.archived !== undefined,
    'At least one conversation field must be updated'
  )

export const chatViewContextSchema = z.object({
  view: z.enum(CHAT_VIEW_KEYS),
  campaignId: idSchema.nullable(),
  projectId: optionalNullableId,
  subView: z.string().max(80).optional(),
  selectedDesignId: optionalNullableId,
  selectedMatchId: optionalNullableId,
  selectedPathwayId: optionalNullableId,
  selectedHostOptionId: optionalNullableId,
  selectedLiteratureId: optionalNullableId,
  selectedKnowledgeEntryId: optionalNullableId,
  selectedMetaReviewId: optionalNullableId,
  selectedResultId: optionalNullableId,
  selectedStrainId: optionalNullableId,
  activeFilters: z
    .record(z.string().max(40), z.string().max(200))
    .refine((obj) => Object.keys(obj).length <= 10, 'Too many active filters')
    .optional(),
  summary: z.string().max(300).optional()
})

export const sendChatMessageInputSchema = z.object({
  content: z.string().max(20_000).trim().min(1),
  context: chatViewContextSchema,
  conversationId: idSchema.optional(),
  locale: z.enum(['en', 'zh-CN']).optional(),
  useTools: z.boolean().optional(),
  effort: z.enum(['low', 'medium', 'high', 'max']).optional()
})

export const continueChatAfterActionInputSchema = z.object({
  scopeId: chatScopeIdSchema,
  messageId: idSchema,
  conversationId: idSchema.optional(),
  context: chatViewContextSchema,
  locale: z.enum(['en', 'zh-CN']).optional(),
  useTools: z.boolean().optional(),
  effort: z.enum(['low', 'medium', 'high', 'max']).optional()
})

export function chatScopeForProject(projectId: string): string {
  return `${CHAT_PROJECT_PREFIX}${projectId}`
}

export function projectIdFromChatScope(scopeId: string): string | undefined {
  return scopeId.startsWith(CHAT_PROJECT_PREFIX) ? scopeId.slice(CHAT_PROJECT_PREFIX.length) : undefined
}

export function chatScopeForContext(context: Pick<ChatViewContext, 'campaignId' | 'projectId'>): string {
  if (context.projectId) return chatScopeForProject(context.projectId)
  return context.campaignId ?? CHAT_WORKSPACE_SCOPE
}

export function conversationMatchesScope(conversation: ChatConversation, scopeId: string): boolean {
  if (scopeId === CHAT_ALL_SCOPES) return true
  if (scopeId === CHAT_WORKSPACE_SCOPE) {
    return conversation.scopeId === CHAT_WORKSPACE_SCOPE && !conversation.projectId
  }
  const projectId = projectIdFromChatScope(scopeId)
  return conversation.scopeId === scopeId || Boolean(projectId && conversation.projectId === projectId)
}

/** Selection scope for a thread. Existing messages are still read using the stored scopeId. */
export function threadScopeForConversation(conversation: ChatConversation): string {
  return conversation.projectId
    ? chatScopeForProject(conversation.projectId)
    : conversation.scopeId
}

export function deriveConversationTitle(content: string, maxLength = 48): string {
  const firstLine = content
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find((line) => line.length > 0)
  if (!firstLine) return ''
  const compact = firstLine.replace(/\s+/g, ' ').trim()
  if (compact.length <= maxLength) return compact
  return `${compact.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`
}
