import { z } from 'zod'
import {
  CRITERIA_KEYS,
  INTERVENTION_LABELS,
  QUANT_METRICS,
  RESULT_OUTCOME_LABELS,
  type Campaign,
  type HostContext,
  type LabContext,
  type Project,
  type Review,
  type SimulationEvidence,
  type StrainDesign,
  type StrainInstance
} from '@shared/domain'
import { HOST_PRESETS } from '@shared/hosts'
import { projectIdOf } from '@shared/studyTree'
import {
  CHAT_ACTION_KINDS,
  type ChatActionKind,
  type ChatActionProposal,
  type ChatCitationCheck
} from '@shared/chat'
import { knowledgeEntryInputSchema, type KnowledgeEntryInput } from '@shared/knowledge'
import {
  plasmidInputSchema, projectStrainInputSchema,
  type Plasmid, type PlasmidInput, type ProjectStrain, type ProjectStrainInput
} from '@shared/projectAssets'
import type { LiteratureRecord } from '@shared/literature'
import type { ExpertDesignInput, ExpertReviewInput, RecordResultInput, SaveStrainInstanceInput } from '@shared/ipc'
import {
  availablePathways,
  effectiveHost,
  formatHost,
  type EngineeringDecision,
  type HostOption,
  type PathwayDraft,
  type PathwayReaction,
  type PlanSource
} from '@shared/engineering'
import { hostOptionSchema, labContextSchema, pathwayDraftSchema, pathwayReactionsSchema, studyFocusShape } from '@shared/validation'
import { parseJsonLoose } from '../llm'
import { verifyCitation, type CitationVerifierDeps } from '../reference/citationVerifier'
import type { Store } from '../memory/Store'
import type { ContinueResearchInput, ContinueResearchResult, StartNewStudyInput } from '../engine/Engine'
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
  metric: z.enum(QUANT_METRICS).optional(),
  measuredValue: z.number().finite().optional(),
  baselineValue: z.number().finite().optional(),
  unit: z.string().max(100).optional(),
  replicates: z.number().int().min(1).max(1_000_000).optional(),
  observations: requiredText,
  author: z.string().max(200).optional()
})

const saveKnowledgePayloadSchema = z.object({
  campaignId: idSchema.optional(),
  projectId: idSchema.optional(),
  entry: knowledgeEntryInputSchema
}).superRefine(({ entry }, ctx) => {
  if (entry.tier === 'chassis' && !entry.host) {
    ctx.addIssue({ code: 'custom', path: ['entry', 'host'], message: 'Chassis knowledge requires a host' })
  }
  if ((entry.tier === 'chassis' || entry.tier === 'lab') && (entry.pathwayId || entry.sources.length)) {
    ctx.addIssue({ code: 'custom', path: ['entry'], message: 'Shared knowledge requires project-independent sources and scope' })
  }
})

const registerProjectStrainPayloadSchema = projectStrainInputSchema.extend({
  projectId: idSchema.optional(),
  plasmidIds: projectStrainInputSchema.shape.plasmidIds.default([])
})
const registerProjectPlasmidPayloadSchema = plasmidInputSchema.extend({ projectId: idSchema.optional() })

const updateLabContextPayloadSchema = z.object({
  campaignId: idSchema.optional(),
  labContext: labContextSchema
})

const runSimulationPayloadSchema = z.object({
  campaignId: idSchema.optional(),
  designId: idSchema
})

const saveStrainInstancePayloadSchema = z.object({
  campaignId: idSchema.optional(),
  label: requiredText,
  designId: idSchema.optional(),
  parentStrainId: idSchema.optional(),
  appliedEdits: z.array(interventionSchema).max(50).optional().default([]),
  genotypeSummary: z.string().max(1000).optional(),
  notes: z.string().max(4000).optional()
})

const regenerateOverviewPayloadSchema = z.object({
  campaignId: idSchema.optional()
})

const continueResearchPayloadSchema = z.object({
  campaignId: idSchema.optional(),
  additionalCycles: z.coerce.number().int().min(1).max(20).default(2),
  focus: z.string().trim().max(4000).optional()
})

const studyHostSchema = z.object({
  preset: z.enum(['agnostic', 'custom', ...Object.keys(HOST_PRESETS)] as [string, ...string[]]),
  customName: z.string().trim().max(200).optional(),
  strainBackground: z.string().trim().max(400).optional(),
  notes: z.string().trim().max(1000).optional()
})

const startNewStudyPayloadSchema = z.object({
  sourceCampaignId: idSchema.optional(),
  projectId: idSchema.optional(),
  title: z.string().trim().min(1).max(240),
  goal: requiredText,
  productTarget: z.string().trim().min(1).max(200).optional(),
  /** Becomes the project's host when the project has none; one that differs from the project's host is refused. */
  host: studyHostSchema.optional(),
  ...studyFocusShape,
  objective: studyFocusShape.objective.optional(),
  maxCycles: z.coerce.number().int().min(1).max(120).optional(),
  targetDesigns: z.coerce.number().int().min(1).max(120).optional(),
  initialGeneration: z.coerce.number().int().min(1).max(20).optional(),
  includeProjectSummary: z.boolean().optional(),
  startNow: z.boolean().optional()
})

// A host or pathway recommendation changes the plan of a project, which every
// study of it shares: `projectId` names that project, `campaignId` the study the
// scientist was looking at, when there is one.
const recommendHostPayloadSchema = z.union([
  z.object({
    campaignId: idSchema.optional(),
    projectId: idSchema.optional(),
    optionId: idSchema
  }),
  hostOptionSchema.extend({
    campaignId: idSchema.optional(),
    projectId: idSchema.optional(),
    select: z.boolean().optional()
  })
])

const recommendPathwayPayloadSchema = z.union([
  z.object({
    campaignId: idSchema.optional(),
    projectId: idSchema.optional(),
    optionId: idSchema
  }),
  z.object({
    campaignId: idSchema.optional(),
    projectId: idSchema.optional(),
    pathway: pathwayDraftSchema,
    reactions: pathwayReactionsSchema.optional(),
    select: z.boolean().optional()
  })
])

const proposalBlockSchema = z.object({
  kind: z.enum(CHAT_ACTION_KINDS),
  summary: z.string().trim().min(1).max(400),
  payload: z.record(z.string(), z.unknown())
})

export interface ChatActionExecutors {
  /** Replace the plan of the project `id` (a project id or one of its study ids) names; every study of it follows. */
  updateEngineeringPlan: (id: string, decision: EngineeringDecision) => Promise<Project>
  refineGoal: (campaignId: string, addendum: string) => Campaign
  flagDesign: (campaignId: string, designId: string, flagged: boolean) => StrainDesign
  submitExpertReview: (input: ExpertReviewInput) => Review
  submitExpertDesign: (input: ExpertDesignInput) => StrainDesign
  recordExperimentalResult: (input: RecordResultInput) => Promise<unknown>
  saveKnowledgeEntry: (projectId: string, entry: KnowledgeEntryInput) => Promise<unknown>
  saveSharedKnowledgeEntry: (entry: KnowledgeEntryInput) => Promise<unknown>
  updateLabContext: (campaignId: string, context: LabContext) => Promise<Campaign>
  runDesignSimulation: (campaignId: string, designId: string) => Promise<SimulationEvidence>
  saveStrainInstance: (input: SaveStrainInstanceInput) => Promise<StrainInstance>
  registerProjectStrain: (projectId: string, input: ProjectStrainInput) => Promise<ProjectStrain[]>
  registerProjectPlasmid: (projectId: string, input: PlasmidInput) => Promise<Plasmid[]>
  regenerateOverview: (campaignId: string) => Promise<{ ok: boolean; message: string }>
  continueResearch: (campaignId: string, input: ContinueResearchInput) => Promise<ContinueResearchResult>
  startNewStudy: (input: StartNewStudyInput) => Promise<Campaign>
}

export function validateProposalPayload(
  kind: ChatActionKind,
  rawPayload: Record<string, unknown>,
  activeCampaignId: string | null,
  store: Store,
  activeProjectId: string | null = null
): Record<string, unknown> | null {
  const activeStudy = activeCampaignId ? store.getCampaign(activeCampaignId) : undefined
  const viewedProjectId = activeStudy ? projectIdOf(activeStudy) : activeProjectId
  const resolveCampaignId = (given?: string): string | null => {
    const cid = given ?? activeCampaignId
    if (!cid) return null
    if (activeCampaignId && cid !== activeCampaignId) return null
    const campaign = store.getCampaign(cid)
    return campaign && (!viewedProjectId || projectIdOf(campaign) === viewedProjectId) ? cid : null
  }
  const resolveProject = (given?: string): Project | undefined =>
    viewedProjectId && (!given || given === viewedProjectId) ? store.getProject(viewedProjectId) : undefined
  /**
   * The project whose plan a host or pathway recommendation changes: the one of
   * the active study, or the project in view when no study is selected.
   */
  const planTarget = (givenCampaignId?: string, givenProjectId?: string): { projectId: string; source: PlanSource } | null => {
    const campaign = givenCampaignId && resolveCampaignId(givenCampaignId) ? store.getCampaign(givenCampaignId) : undefined
    if (givenCampaignId && !campaign) return null
    const project = campaign ? store.getProject(projectIdOf(campaign)) : resolveProject(givenProjectId)
    if (givenProjectId && project?.id !== givenProjectId) return null
    return project ? { projectId: project.id, source: project } : null
  }

  switch (kind) {
    case 'recommend-host': {
      const parsed = recommendHostPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const target = planTarget(parsed.data.campaignId, parsed.data.projectId)
      if (!target) return null
      if ('optionId' in parsed.data) {
        const optionId = parsed.data.optionId
        const exists = target.source.engineering?.hosts.some((h) => h.id === optionId)
        if (!exists) return null
        return { projectId: target.projectId, optionId }
      }
      return {
        projectId: target.projectId,
        host: parsed.data.host,
        rationale: parsed.data.rationale,
        limitations: parsed.data.limitations,
        ...(parsed.data.citations?.length ? { citations: parsed.data.citations } : {}),
        select: parsed.data.select ?? true
      }
    }
    case 'recommend-pathway': {
      const normalized = { ...rawPayload }
      if (normalized.pathway && typeof normalized.pathway === 'object') {
        const pw = { ...(normalized.pathway as Record<string, unknown>) }
        if (
          typeof pw.evidence === 'string' &&
          pw.evidence.startsWith('reported-') &&
          (!Array.isArray(pw.citations) || pw.citations.length === 0)
        ) {
          pw.evidence = 'unknown'
        }
        normalized.pathway = pw
      }
      const parsed = recommendPathwayPayloadSchema.safeParse(normalized)
      if (!parsed.success) return null
      const target = planTarget(parsed.data.campaignId, parsed.data.projectId)
      if (!target || effectiveHost(target.source).preset === 'agnostic') return null
      if ('optionId' in parsed.data) {
        const optionId = parsed.data.optionId
        const exists = availablePathways(target.source).some((p) => p.id === optionId)
        if (!exists) return null
        return { projectId: target.projectId, optionId }
      }
      return {
        projectId: target.projectId,
        pathway: parsed.data.pathway,
        ...(parsed.data.reactions?.length ? { reactions: parsed.data.reactions } : {}),
        select: parsed.data.select ?? true
      }
    }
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
      const { campaignId, projectId: requestedProjectId, entry } = parsed.data
      if (campaignId && !resolveCampaignId(campaignId)) return null
      const project = resolveProject(requestedProjectId)
      if (requestedProjectId && !project) return null
      if (entry.tier === 'chassis' || entry.tier === 'lab') {
        return { entry }
      }
      if (project) return { projectId: project.id, entry }
      return campaignId ? { campaignId, entry } : null
    }
    case 'register-project-strain':
    case 'register-project-plasmid': {
      const schema = kind === 'register-project-strain' ? registerProjectStrainPayloadSchema : registerProjectPlasmidPayloadSchema
      const parsed = schema.safeParse(rawPayload)
      if (!parsed.success) return null
      const project = resolveProject(parsed.data.projectId)
      return project ? { ...parsed.data, projectId: project.id } : null
    }
    case 'update-lab-context': {
      const parsed = updateLabContextPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid) return null
      return { campaignId: cid, labContext: parsed.data.labContext }
    }
    case 'run-simulation': {
      const parsed = runSimulationPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid || !store.getDesign(cid, parsed.data.designId)) return null
      return { campaignId: cid, designId: parsed.data.designId }
    }
    case 'save-strain-instance': {
      const parsed = saveStrainInstancePayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid) return null
      if (parsed.data.designId && !store.getDesign(cid, parsed.data.designId)) return null
      if (parsed.data.parentStrainId) {
        const snap = store.getSnapshot(cid)
        if (!snap?.strains?.some((s) => s.id === parsed.data.parentStrainId)) return null
      }
      return {
        campaignId: cid,
        label: parsed.data.label,
        ...(parsed.data.designId ? { designId: parsed.data.designId } : {}),
        ...(parsed.data.parentStrainId ? { parentStrainId: parsed.data.parentStrainId } : {}),
        appliedEdits: parsed.data.appliedEdits,
        ...(parsed.data.genotypeSummary !== undefined ? { genotypeSummary: parsed.data.genotypeSummary } : {}),
        ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes } : {})
      }
    }
    case 'regenerate-overview': {
      const parsed = regenerateOverviewPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const cid = resolveCampaignId(parsed.data.campaignId)
      if (!cid) return null
      return { campaignId: cid }
    }
    case 'continue-research': {
      const parsed = continueResearchPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const targetId = parsed.data.campaignId ?? activeCampaignId
      if (!targetId) return null
      const target = store.getCampaign(targetId)
      if (!target) return null
      if (viewedProjectId && projectIdOf(target) !== viewedProjectId) return null
      return {
        campaignId: targetId,
        additionalCycles: parsed.data.additionalCycles,
        ...(parsed.data.focus ? { focus: parsed.data.focus } : {})
      }
    }
    case 'start-new-study': {
      const parsed = startNewStudyPayloadSchema.safeParse(rawPayload)
      if (!parsed.success) return null
      const sourceCampaignId = parsed.data.sourceCampaignId ?? activeCampaignId ?? undefined
      if (sourceCampaignId && !store.getCampaign(sourceCampaignId)) return null
      const source = sourceCampaignId ? store.getCampaign(sourceCampaignId) : undefined
      const projectId =
        parsed.data.projectId ??
        (source ? projectIdOf(source) : undefined) ??
        viewedProjectId ??
        undefined
      if (parsed.data.projectId && !store.getProject(parsed.data.projectId)) return null
      if (viewedProjectId && projectId !== viewedProjectId) return null
      // A follow-up is filed under its parent in the project tree, so they share a project.
      if (source && projectId && projectIdOf(source) !== projectId) return null
      return {
        ...(sourceCampaignId ? { sourceCampaignId } : {}),
        ...(projectId ? { projectId } : {}),
        title: parsed.data.title,
        goal: parsed.data.goal,
        ...(parsed.data.productTarget ? { productTarget: parsed.data.productTarget } : {}),
        ...(parsed.data.host ? { host: parsed.data.host } : {}),
        ...(parsed.data.objective ? { objective: parsed.data.objective } : {}),
        ...(parsed.data.researchType ? { researchType: parsed.data.researchType } : {}),
        ...(parsed.data.researchTarget ? { researchTarget: parsed.data.researchTarget } : {}),
        ...(parsed.data.maxCycles !== undefined ? { maxCycles: parsed.data.maxCycles } : {}),
        ...(parsed.data.targetDesigns !== undefined ? { targetDesigns: parsed.data.targetDesigns } : {}),
        ...(parsed.data.initialGeneration !== undefined ? { initialGeneration: parsed.data.initialGeneration } : {}),
        includeProjectSummary: parsed.data.includeProjectSummary ?? true,
        startNow: parsed.data.startNow ?? true
      }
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
  store: Store,
  activeProjectId: string | null = null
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
      store,
      activeProjectId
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
    case 'recommend-host': {
      const parsed = recommendHostPayloadSchema.parse(p)
      // The plan belongs to the project: every study in it takes the recommended host.
      const targetId = parsed.projectId ?? parsed.campaignId
      if (!targetId) throw new Error('No project is selected for this host recommendation')
      if ('optionId' in parsed) {
        const updated = await executors.updateEngineeringPlan(targetId, {
          action: 'select-host',
          optionId: parsed.optionId
        })
        return `Selected host for the whole project: ${formatHost(effectiveHost(updated))}.`
      }
      const option: Omit<HostOption, 'id'> = {
        host: parsed.host,
        rationale: parsed.rationale,
        limitations: parsed.limitations,
        ...(parsed.citations?.length ? { citations: parsed.citations } : {}),
        source: 'model'
      }
      await executors.updateEngineeringPlan(targetId, {
        action: 'add-host-option',
        option,
        select: parsed.select ?? true
      })
      return parsed.select === false
        ? `Added recommended host candidate: ${formatHost(parsed.host)}.`
        : `Applied recommended host for the whole project: ${formatHost(parsed.host)}.`
    }
    case 'recommend-pathway': {
      const parsed = recommendPathwayPayloadSchema.parse(p)
      const targetId = parsed.projectId ?? parsed.campaignId
      if (!targetId) throw new Error('No project is selected for this pathway recommendation')
      if ('optionId' in parsed) {
        const updated = await executors.updateEngineeringPlan(targetId, {
          action: 'select-pathway',
          optionId: parsed.optionId
        })
        const chosen = availablePathways(updated).find((pw) => pw.id === parsed.optionId)
        return `Selected synthesis pathway for the whole project: "${chosen?.title ?? parsed.optionId}".`
      }
      await executors.updateEngineeringPlan(targetId, {
        action: 'add-pathway-option',
        pathway: parsed.pathway as PathwayDraft,
        source: 'model',
        ...(parsed.reactions?.length ? { reactions: parsed.reactions as PathwayReaction[] } : {}),
        select: parsed.select ?? true
      })
      return parsed.select === false
        ? `Added recommended synthesis pathway: "${parsed.pathway.title}".`
        : `Applied recommended synthesis pathway for the whole project: "${parsed.pathway.title}".`
    }
    case 'refine-goal': {
      const parsed = refineGoalPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      executors.refineGoal(parsed.campaignId, parsed.addendum)
      return 'Refined the study’s research goal.'
    }
    case 'flag-design': {
      const parsed = flagDesignPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      const updated = executors.flagDesign(parsed.campaignId, parsed.designId, parsed.flagged)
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
      const { projectId, campaignId, entry } = saveKnowledgePayloadSchema.parse(p)
      const tier = entry.tier ?? 'project'
      if (tier === 'project') {
        const targetId = projectId ?? campaignId
        if (!targetId) throw new Error('No project is selected for this knowledge entry')
        await executors.saveKnowledgeEntry(targetId, entry)
      } else {
        await executors.saveSharedKnowledgeEntry(entry)
      }
      return `Saved ${tier} knowledge entry (${entry.kind}).`
    }
    case 'register-project-strain': {
      const { projectId, ...input } = registerProjectStrainPayloadSchema.extend({ projectId: idSchema }).parse(p)
      await executors.registerProjectStrain(projectId, input)
      return `Registered strain "${input.name}" in the project's Strains & Plasmids list.`
    }
    case 'register-project-plasmid': {
      const { projectId, ...input } = registerProjectPlasmidPayloadSchema.extend({ projectId: idSchema }).parse(p)
      await executors.registerProjectPlasmid(projectId, input)
      return `Registered plasmid "${input.name}" in the project's Strains & Plasmids list.`
    }
    case 'update-lab-context': {
      const parsed = updateLabContextPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      await executors.updateLabContext(parsed.campaignId, parsed.labContext)
      return 'Updated laboratory reference conditions.'
    }
    case 'run-simulation': {
      const parsed = runSimulationPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      const sim = await executors.runDesignSimulation(parsed.campaignId, parsed.designId)
      return `Simulated design ${parsed.designId} (${sim.verdict}).`
    }
    case 'save-strain-instance': {
      const parsed = saveStrainInstancePayloadSchema.extend({ campaignId: idSchema }).parse(p)
      const created = await executors.saveStrainInstance({
        campaignId: parsed.campaignId,
        label: parsed.label,
        designId: parsed.designId,
        parentStrainId: parsed.parentStrainId,
        appliedEdits: parsed.appliedEdits as SaveStrainInstanceInput['appliedEdits'],
        genotypeSummary: parsed.genotypeSummary,
        notes: parsed.notes
      })
      return `Recorded strain "${created.label}" in the study's experimental lineage.`
    }
    case 'regenerate-overview': {
      const parsed = regenerateOverviewPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      const res = await executors.regenerateOverview(parsed.campaignId)
      if (!res.ok) throw new Error(res.message)
      return res.message || 'Regenerated DBTL roadmap.'
    }
    case 'continue-research': {
      const parsed = continueResearchPayloadSchema.extend({ campaignId: idSchema }).parse(p)
      const res = await executors.continueResearch(parsed.campaignId, {
        additionalCycles: parsed.additionalCycles,
        focus: parsed.focus,
        source: 'assistant'
      })
      if (!res.ok) throw new Error(res.message)
      return res.message
    }
    case 'start-new-study': {
      const parsed = startNewStudyPayloadSchema.parse(p)
      const created = await executors.startNewStudy({
        sourceCampaignId: parsed.sourceCampaignId,
        projectId: parsed.projectId,
        title: parsed.title,
        goal: parsed.goal,
        productTarget: parsed.productTarget,
        host: parsed.host as HostContext | undefined,
        objective: parsed.objective,
        researchType: parsed.researchType,
        researchTarget: parsed.researchTarget,
        maxCycles: parsed.maxCycles,
        targetDesigns: parsed.targetDesigns,
        initialGeneration: parsed.initialGeneration,
        includeProjectSummary: parsed.includeProjectSummary,
        startNow: parsed.startNow
      })
      const runningNote = created.status === 'running'
        ? 'Research is running. Open the study from the sidebar to monitor progress.'
        : `Study status: ${created.status}. Open it from the sidebar for details.`
      const treeNote = created.parentStudyId ? ' It is filed in the project tree under the study it builds on.' : ''
      return `Created study "${created.title}" (${created.id}). ${runningNote}${treeNote}`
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
          doi,
          url: `https://doi.org/${doi}`,
          status: res.status === 'verified' ? 'verified' : 'unverified',
          source: res.source,
          checkedAt: res.checkedAt,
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
          checkedAt: Date.now(),
          note: 'Bibliographic check failed'
        }
      }
    })
  )
  return checks
}
