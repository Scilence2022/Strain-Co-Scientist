import { z } from 'zod'
import {
  CRITERIA_KEYS,
  INTERVENTION_LABELS,
  RESULT_OUTCOME_LABELS,
  type Campaign,
  type LabContext,
  type Review,
  type StrainDesign
} from '@shared/domain'
import {
  CHAT_ACTION_KINDS,
  type ChatActionKind,
  type ChatActionProposal,
  type ChatCitationCheck
} from '@shared/chat'
import { knowledgeEntryInputSchema, type KnowledgeEntryInput } from '@shared/knowledge'
import type { LiteratureRecord } from '@shared/literature'
import type { ExpertDesignInput, ExpertReviewInput, RecordResultInput } from '@shared/ipc'
import { labContextSchema } from '@shared/validation'
import { parseJsonLoose } from '../llm'
import { verifyCitation, type CitationVerifierDeps } from '../reference/citationVerifier'
import type { Store } from '../memory/Store'
import { genId } from '../util/id'

const ACTION_FENCE_RE = /```action-proposal\s*([\s\S]*?)```/gi
const DOI_GLOBAL_RE = /\b10\.\d{4,9}\/[^\s,;)>\]"'`]+/gi
const MAX_PROPOSALS_PER_MESSAGE = 4
const MAX_CITATIONS_TO_CHECK = 4

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/, 'Invalid identifier')
const requiredText = z.string().trim().min(1).max(20_000)

const refineGoalPayloadSchema = z.object({
  campaignId: idSchema.optional(),
  addendum: requiredText
})

const flagDesignPayloadSchema = z.object({
  campaignId: idSchema.optional(),
  designId: idSchema,
  flagged: z.boolean()
})

const scoresSchema = z.object(
  Object.fromEntries(CRITERIA_KEYS.map((key) => [key, z.number().finite().min(0).max(10).optional()]))
)

const submitExpertReviewPayloadSchema = z.object({
  campaignId: idSchema.optional(),
  designId: idSchema,
  verdict: z.enum(['pass', 'revise', 'reject']),
  narrative: requiredText,
  scores: scoresSchema.optional().default({}),
  author: z.string().trim().max(200).optional()
})

const interventionSchema = z.object({
  type: z.enum(Object.keys(INTERVENTION_LABELS) as [string, ...string[]]),
  targets: z.array(z.string().max(500)).max(50),
  details: z.string().max(4000)
})

const submitExpertDesignPayloadSchema = z.object({
  campaignId: idSchema.optional(),
  title: requiredText,
  summary: requiredText,
  chassis: z.string().max(400).optional(),
  mechanism: z.string().max(8000).optional().default(''),
  predictedEffect: z.string().max(4000).optional().default(''),
  interventions: z.array(interventionSchema).max(50).optional().default([])
})

const recordResultPayloadSchema = z.object({
  campaignId: idSchema.optional(),
  designId: idSchema,
  outcome: z.enum(Object.keys(RESULT_OUTCOME_LABELS) as [string, ...string[]]),
  metric: z.enum(['titer', 'rate', 'yield', 'tolerance', 'other']).optional(),
  measuredValue: z.number().finite().optional(),
  baselineValue: z.number().finite().optional(),
  unit: z.string().max(100).optional(),
  replicates: z.number().int().min(1).max(1_000_000).optional(),
  observations: requiredText,
  author: z.string().max(200).optional()
})

const saveKnowledgePayloadSchema = z.object({
  campaignId: idSchema.optional(),
  entry: knowledgeEntryInputSchema
})

const updateLabContextPayloadSchema = z.object({
  campaignId: idSchema.optional(),
  labContext: labContextSchema
})

const proposalBlockSchema = z.object({
  kind: z.enum(CHAT_ACTION_KINDS),
  summary: z.string().trim().min(1).max(400),
  payload: z.record(z.unknown())
})

export interface ChatActionExecutors {
  refineGoal: (campaignId: string, addendum: string) => Campaign
  flagDesign: (designId: string, flagged: boolean) => StrainDesign
  submitExpertReview: (input: ExpertReviewInput) => Review
  submitExpertDesign: (input: ExpertDesignInput) => StrainDesign
  recordExperimentalResult: (input: RecordResultInput) => Promise<unknown>
  saveKnowledgeEntry: (campaignId: string, entry: KnowledgeEntryInput) => Promise<unknown>
  updateLabContext: (campaignId: string, context: LabContext) => Promise<Campaign>
}

function validateProposalPayload(
  kind: ChatActionKind,
  rawPayload: Record<string, unknown>,
  activeCampaignId: string | null,
  store: Store
): Record<string, unknown> | null {
  const resolveCampaignId = (given?: string): string | null => {
    const cid = given ?? activeCampaignId
    if (!cid) return null
    if (activeCampaignId && cid !== activeCampaignId) return null
    return store.getCampaign(cid) ? cid : null
  }

  switch (kind) {
    case 'refine-goal': {
      const parsed = refineGoalPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid) return null
      return { campaignId: cid, addendum: parsed.data.addendum }
    }
    case 'flag-design': {
      const parsed = flagDesignPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid || !store.getDesign(cid, parsed.data.designId)) return null
      return { campaignId: cid, designId: parsed.data.designId, flagged: parsed.data.flagged }
    }
    case 'submit-expert-review': {
      const parsed = submitExpertReviewPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid || !store.getDesign(cid, parsed.data.designId)) return null
      return {
        campaignId: cid,
        designId: parsed.data.designId,
        verdict: parsed.data.verdict,
        narrative: parsed.data.narrative,
        scores: parsed.data.scores,
        author: parsed.data.author?.trim() || 'Scientist (via AI Assistant)'
      }
    }
    case 'submit-expert-design': {
      const parsed = submitExpertDesignPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid) return null
      return {
        campaignId: cid,
        title: parsed.data.title,
        summary: parsed.data.summary,
        chassis: parsed.data.chassis ?? '',
        mechanism: parsed.data.mechanism,
        predictedEffect: parsed.data.predictedEffect,
        interventions: parsed.data.interventions
      }
    }
    case 'record-result': {
      const parsed = recordResultPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid || !store.getDesign(cid, parsed.data.designId)) return null
      return {
        ...parsed.data,
        campaignId: cid,
        author: parsed.data.author?.trim() || 'Scientist (via AI Assistant)'
      }
    }
    case 'save-knowledge-entry': {
      const parsed = saveKnowledgePayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid) return null
      return { campaignId: cid, entry: parsed.data.entry }
    }
    case 'update-lab-context': {
      const parsed = updateLabContextPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid) return null
      return { campaignId: cid, labContext: parsed.data.labContext }
    }
  }
}

/**
 * Extract and validate fenced ```` ```action-proposal ```` blocks from assistant prose.
 * Strips valid/invalid proposal fences cleanly so raw JSON blocks never clutter chat bubbles.
 */
export function extractActionProposals(
  rawText: string,
  activeCampaignId: string | null,
  store: Store
): { displayContent: string; proposals: ChatActionProposal[] } {
  const proposals: ChatActionProposal[] = []
  const stripped = rawText.replace(ACTION_FENCE_RE, (_match, body: string) => {
    if (proposals.length >= MAX_PROPOSALS_PER_MESSAGE) return ''
    const raw = parseJsonLoose<unknown>(body)
    const parsed = proposalBlockSchema.safeParse(raw)
    if (!parsed.success) return ''
    const validPayload = validateProposalPayload(
      parsed.data.kind,
      parsed.data.payload,
      activeCampaignId,
      store
    )
    if (!validPayload) return ''
    proposals.push({
      id: genId(10),
      kind: parsed.data.kind,
      summary: parsed.data.summary,
      payload: validPayload,
      status: 'pending'
    })
    return ''
  })

  return {
    displayContent: stripped.replace(/\n{3,}/g, '\n\n').trim(),
    proposals
  }
}

export async function executeChatActionProposal(
  proposal: ChatActionProposal,
  executors: ChatActionExecutors
): Promise<string> {
  const p = proposal.payload
  switch (proposal.kind) {
    case 'refine-goal': {
      const parsed = refineGoalPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      executors.refineGoal(parsed.campaignId, parsed.addendum)
      return 'Refined project research goal.'
    }
    case 'flag-design': {
      const parsed = flagDesignPayloadSchema.parse(p)
      const updated = executors.flagDesign(parsed.designId, parsed.flagged)
      return parsed.flagged
        ? `Shortlisted "${updated.title}" for wet-lab.`
        : `Removed "${updated.title}" from shortlist.`
    }
    case 'submit-expert-review': {
      const parsed = submitExpertReviewPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      executors.submitExpertReview({
        campaignId: parsed.campaignId,
        designId: parsed.designId,
        verdict: parsed.verdict,
        narrative: parsed.narrative,
        scores: parsed.scores as Review['scores'],
        author: parsed.author ?? 'Scientist (via AI Assistant)'
      })
      return `Submitted ${parsed.verdict} review.`
    }
    case 'submit-expert-design': {
      const parsed = submitExpertDesignPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      const created = executors.submitExpertDesign({
        campaignId: parsed.campaignId,
        title: parsed.title,
        summary: parsed.summary,
        chassis: parsed.chassis ?? '',
        mechanism: parsed.mechanism,
        predictedEffect: parsed.predictedEffect,
        interventions: parsed.interventions as ExpertDesignInput['interventions']
      })
      return `Created candidate design "${created.title}".`
    }
    case 'record-result': {
      const parsed = recordResultPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      await executors.recordExperimentalResult(parsed as RecordResultInput)
      return `Recorded experimental result (${parsed.outcome}).`
    }
    case 'save-knowledge-entry': {
      const parsed = saveKnowledgePayloadSchema.extend({ campaignId: idSchema }).parse(p)
      await executors.saveKnowledgeEntry(parsed.campaignId, parsed.entry)
      return `Saved knowledge entry (${parsed.entry.kind}).`
    }
    case 'update-lab-context': {
      const parsed = updateLabContextPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      await executors.updateLabContext(parsed.campaignId, parsed.labContext)
      return 'Updated laboratory reference conditions.'
    }
  }
}

/**
 * Detect explicit DOIs in assistant text and verify them against the project's
 * literature library, Crossref, and Europe PMC. Never throws.
 */
export async function verifyChatCitations(
  text: string,
  libraryRecords: LiteratureRecord[],
  signal?: AbortSignal,
  depsOverride?: Partial<CitationVerifierDeps>
): Promise<ChatCitationCheck[]> {
  const seen = new Set<string>()
  const dois: string[] = []
  for (const match of text.matchAll(DOI_GLOBAL_RE)) {
    const clean = match[0].replace(/[.)\]]+$/, '').toLowerCase()
    if (!seen.has(clean)) {
      seen.add(clean)
      dois.push(clean)
      if (dois.length >= MAX_CITATIONS_TO_CHECK) break
    }
  }
  if (!dois.length) return []

  const checks = await Promise.all(
    dois.map(async (doi): Promise<ChatCitationCheck> => {
      try {
        const res = await verifyCitation(
          { title: doi, url: `https://doi.org/${doi}` },
          { libraryRecords, signal, ...depsOverride }
        )
        return {
          title: res.canonicalTitle ?? doi,
          doi: res.resolvedDoi ?? doi,
          url: `https://doi.org/${res.resolvedDoi ?? doi}`,
          status: res.status === 'verified' ? 'verified' : 'unverified',
          source: res.source,
          canonicalTitle: res.canonicalTitle,
          year: res.year,
          venue: res.venue,
          note: res.note
        }
      } catch {
        return {
          title: doi,
          doi,
          url: `https://doi.org/${doi}`,
          status: 'unverified',
          note: 'Citation verification failed'
        }
      }
    })
  )
  return checks
}
