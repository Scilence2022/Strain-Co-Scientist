import { z } from 'zod'
import type { UiLocale } from './domain'

/** Scope ID used when no research campaign is selected in the UI. */
export const CHAT_WORKSPACE_SCOPE = '__workspace__'

export const CHAT_VIEW_KEYS = [
  'dashboard',
  'monitor',
  'campaigns',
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
  'settings'
] as const

export type ChatViewKey = (typeof CHAT_VIEW_KEYS)[number]

export interface ChatViewContext {
  view: ChatViewKey
  campaignId: string | null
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
  canonicalTitle?: string
  year?: number
  venue?: string
  note?: string
}

export const CHAT_ACTION_KINDS = [
  'refine-goal',
  'flag-design',
  'submit-expert-review',
  'submit-expert-design',
  'record-result',
  'save-knowledge-entry',
  'update-lab-context'
] as const

export type ChatActionKind = (typeof CHAT_ACTION_KINDS)[number]

export interface ChatActionProposal {
  id: string
  kind: ChatActionKind
  summary: string
  payload: Record<string, unknown>
  status: 'pending' | 'applied' | 'dismissed' | 'failed'
  executedAt?: number
  resultSummary?: string
  error?: string
}

export type ChatMessageStatus = 'streaming' | 'complete' | 'cancelled' | 'error'

export type ChatStreamPhase = 'idle' | 'planning' | 'tool-call' | 'streaming' | 'verifying-citations'

export interface ChatMessage {
  id: string
  scopeId: string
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
  locale?: UiLocale
  useTools?: boolean
}

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/, 'Invalid identifier')
const optionalNullableId = idSchema.nullable().optional()

export const chatScopeIdSchema = z.union([z.literal(CHAT_WORKSPACE_SCOPE), idSchema])

export const chatViewContextSchema = z.object({
  view: z.enum(CHAT_VIEW_KEYS),
  campaignId: idSchema.nullable(),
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
  locale: z.enum(['en', 'zh-CN']).optional(),
  useTools: z.boolean().optional()
})

export function chatScopeForCampaign(campaignId: string | null | undefined): string {
  return campaignId && campaignId.trim() ? campaignId : CHAT_WORKSPACE_SCOPE
}
