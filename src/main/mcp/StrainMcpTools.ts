import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { Campaign, CampaignSnapshot, ExperimentalResult, HostContext, Project, SimulationEvidence, StrainDesign } from '@shared/domain'
import { QUANT_METRICS } from '@shared/domain'
import type { GlobalSearchHit, RecordResultInput } from '@shared/ipc'
import type { LiteratureRecord } from '@shared/literature'
import { effectiveHost, selectedPathway } from '@shared/engineering'
import { studyFocusShape } from '@shared/validation'
import type { ContinueResearchInput, ContinueResearchResult, StartNewStudyInput } from '../engine/Engine'

export interface StrainMcpAdapter {
  listProjects(): Project[]
  listCampaigns(): Campaign[]
  getSnapshot(campaignId: string): CampaignSnapshot | null
  searchGlobalKnowledge(query: string, opts?: { campaignId?: string; limit?: number }): GlobalSearchHit[]
  literature: { list(projectId: string): Promise<LiteratureRecord[]> }
  startNewStudy(input: StartNewStudyInput): Promise<Campaign>
  startCampaign(campaignId: string): Promise<void>
  pauseCampaign(campaignId: string): Promise<void>
  resumeCampaign(campaignId: string): Promise<void>
  stopCampaign(campaignId: string): Promise<void>
  continueResearch(campaignId: string, input: ContinueResearchInput): Promise<ContinueResearchResult>
  recordExperimentalResult(input: RecordResultInput): Promise<ExperimentalResult>
  runDesignSimulation(campaignId: string, designId: string): Promise<SimulationEvidence>
}

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/, 'Invalid identifier')
const hostPreset = z.enum(['agnostic', 'ecoli', 'scerevisiae', 'cglutamicum', 'bsubtilis', 'pputida', 'ppastoris', 'custom'])
const outcome = z.enum(['confirmed', 'partial', 'refuted', 'inconclusive', 'build-failed'])
const metric = z.enum(QUANT_METRICS)

function jsonResult(value: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
    structuredContent: value
  }
}

function snapshotOrThrow(engine: StrainMcpAdapter, campaignId: string): CampaignSnapshot {
  const snapshot = engine.getSnapshot(campaignId)
  if (!snapshot) throw new Error(`Study not found: ${campaignId}`)
  return snapshot
}

function designSummary(design: StrainDesign): Record<string, unknown> {
  return {
    id: design.id,
    title: design.title,
    summary: design.summary,
    chassis: design.chassis,
    status: design.status,
    evidence: design.evidence ?? 'predicted-only',
    elo: design.elo,
    interventions: design.interventions,
    mechanism: design.mechanism,
    predictedEffect: design.predictedEffect,
    metabolicTargets: design.metabolicTargets ?? [],
    citations: design.citations
  }
}

function studyResult(snapshot: CampaignSnapshot, detail: 'summary' | 'full'): Record<string, unknown> {
  if (detail === 'full') return { study: snapshot }
  return {
    campaign: snapshot.campaign,
    counts: {
      designs: snapshot.designs.length,
      reviews: snapshot.reviews.length,
      results: snapshot.results.length,
      roadmaps: snapshot.metaReviews.length
    },
    designs: snapshot.designs.map(designSummary),
    latestRoadmap: snapshot.metaReviews.at(-1) ?? null,
    recentResults: snapshot.results.slice(-20)
  }
}

export function createStrainMcpServer(engine: StrainMcpAdapter, allowWrite: boolean): McpServer {
  const server = new McpServer(
    { name: 'strain-co-scientist', version: '0.1.0' },
    {
      instructions: 'Access the local Strain Co-Scientist research workspace. Study IDs are campaign IDs. Read tools are always available; mutation and model-backed tools require the user to enable write access in Settings.'
    }
  )

  server.registerTool('strain_list_projects', {
    title: 'List research projects and studies',
    description: 'List local research projects, their studies, and current study status. A project chooses its host and synthesis pathway once and every study in it shares them (engineering). A sub-study carries parentStudyId, the study it builds on.',
    annotations: { readOnlyHint: true, openWorldHint: false }
  }, async () => {
    const studies = engine.listCampaigns()
    const projects = engine.listProjects().map((project) => {
      const pathway = selectedPathway(project)
      return {
        id: project.id,
        title: project.title,
        productTarget: project.productTarget,
        description: project.description,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        // The project's plan, shared by every study in it. A host of "agnostic" means none is chosen yet.
        engineering: {
          effectiveHost: effectiveHost(project),
          selectedHostOptionId: project.engineering?.selectedHostId ?? null,
          selectedPathway: pathway ? { id: pathway.id, title: pathway.title } : null
        },
        studies: studies
          .filter((study) => (study.projectId ?? study.id) === project.id)
          .map((study) => ({
            id: study.id,
            title: study.title,
            productTarget: study.productTarget,
            status: study.status,
            // Studies of a project form a tree: a sub-study names the study it builds on.
            ...(study.parentStudyId ? { parentStudyId: study.parentStudyId } : {}),
            objective: study.objective,
            researchType: study.researchType ?? 'strain',
            ...(study.researchTarget ? { researchTarget: study.researchTarget } : {}),
            host: study.host,
            updatedAt: study.updatedAt
          }))
      }
    })
    return jsonResult({ projects, studyCount: studies.length })
  })

  server.registerTool('strain_get_study', {
    title: 'Get a research study',
    description: 'Read a study by campaign ID. Summary mode includes designs, recent results, and the latest roadmap; full mode returns the complete persisted snapshot.',
    inputSchema: {
      campaignId: id.describe('Study/campaign ID from strain_list_projects'),
      detail: z.enum(['summary', 'full']).optional().describe('Defaults to summary')
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  }, async ({ campaignId, detail }) => jsonResult(studyResult(snapshotOrThrow(engine, campaignId), detail ?? 'summary')))

  server.registerTool('strain_search_workspace', {
    title: 'Search research knowledge',
    description: 'Full-text search across designs, reviews, experimental results, roadmaps, saved knowledge, and project literature. Optionally restrict results to one study.',
    inputSchema: {
      query: z.string().trim().min(1).max(300),
      campaignId: id.optional(),
      limit: z.number().int().min(1).max(100).optional().describe('Maximum hits, default 30')
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  }, async ({ query, campaignId, limit }) => {
    const hits = engine.searchGlobalKnowledge(query, { campaignId, limit })
    return jsonResult({ hits, count: hits.length })
  })

  server.registerTool('strain_list_literature', {
    title: 'List saved project literature',
    description: 'Read literature already saved in a project library. This does not send an external literature search.',
    inputSchema: {
      projectId: id.describe('Project ID; a study/campaign ID is also accepted'),
      query: z.string().trim().max(300).optional().describe('Optional case-insensitive filter over title, DOI, author, and year'),
      limit: z.number().int().min(1).max(100).optional().describe('Maximum records, default 30')
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  }, async ({ projectId, query, limit }) => {
    const records = await engine.literature.list(projectId)
    const needle = query?.toLowerCase()
    const filtered = needle
      ? records.filter((record) => [record.title, record.doi, record.firstAuthor, record.year]
          .some((value) => String(value ?? '').toLowerCase().includes(needle)))
      : records
    const bounded = limit ?? 30
    return jsonResult({ records: filtered.slice(0, bounded), total: filtered.length, returned: Math.min(filtered.length, bounded) })
  })

  server.registerResource('projects', 'strain://projects', {
    title: 'Strain Co-Scientist projects',
    description: 'Current local projects and study summaries as JSON.',
    mimeType: 'application/json'
  }, async (uri) => {
    const projects = engine.listProjects()
    const studies = engine.listCampaigns()
    return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify({ projects, studies }, null, 2) }] }
  })

  if (!allowWrite) return server

  server.registerTool('strain_create_study', {
    title: 'Create a research study',
    description: 'Create a study in the local workspace. It can build on a source study. Every study shares its project\'s host and synthesis pathway, so hostPreset only gives a project its first host; a host different from the one the project uses is refused. Research is not started unless startNow is explicitly true; starting it uses configured model providers and may incur API costs.',
    inputSchema: {
      title: z.string().trim().min(1).max(300),
      goal: z.string().trim().min(1).max(100_000),
      productTarget: z.string().trim().max(1000).optional(),
      projectId: id.optional(),
      sourceCampaignId: id.optional(),
      hostPreset: hostPreset.optional().describe('Only used when the project has no host yet'),
      hostCustomName: z.string().trim().max(300).optional(),
      ...studyFocusShape,
      objective: studyFocusShape.objective.optional(),
      maxCycles: z.number().int().min(1).max(120).optional(),
      targetDesigns: z.number().int().min(1).max(120).optional(),
      startNow: z.boolean().optional().describe('Default false')
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }, async (input) => {
    if (input.hostPreset === 'custom' && !input.hostCustomName) throw new Error('hostCustomName is required for a custom host')
    const host: HostContext | undefined = input.hostPreset
      ? { preset: input.hostPreset, ...(input.hostCustomName ? { customName: input.hostCustomName } : {}) }
      : undefined
    const study = await engine.startNewStudy({
      title: input.title,
      goal: input.goal,
      productTarget: input.productTarget,
      projectId: input.projectId,
      sourceCampaignId: input.sourceCampaignId,
      host,
      objective: input.objective,
      researchType: input.researchType,
      researchTarget: input.researchTarget,
      maxCycles: input.maxCycles,
      targetDesigns: input.targetDesigns,
      startNow: input.startNow ?? false
    })
    return jsonResult({ study })
  })

  server.registerTool('strain_control_study', {
    title: 'Control research execution',
    description: 'Start, pause, resume, or stop a study. Starting or resuming model-backed research may incur configured provider API costs.',
    inputSchema: {
      campaignId: id,
      action: z.enum(['start', 'pause', 'resume', 'stop'])
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  }, async ({ campaignId, action }) => {
    snapshotOrThrow(engine, campaignId)
    if (action === 'start') await engine.startCampaign(campaignId)
    else if (action === 'pause') await engine.pauseCampaign(campaignId)
    else if (action === 'resume') await engine.resumeCampaign(campaignId)
    else await engine.stopCampaign(campaignId)
    return jsonResult({ campaign: snapshotOrThrow(engine, campaignId).campaign, action })
  })

  server.registerTool('strain_continue_study', {
    title: 'Continue research',
    description: 'Schedule additional model-backed research cycles, optionally with a new focus. This uses configured model providers and may incur API costs.',
    inputSchema: {
      campaignId: id,
      additionalCycles: z.number().int().min(1).max(20),
      focus: z.string().trim().max(4000).optional()
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }, async ({ campaignId, additionalCycles, focus }) => {
    const continuation = await engine.continueResearch(campaignId, { additionalCycles, focus, source: 'assistant' })
    return jsonResult({ continuation })
  })

  server.registerTool('strain_record_experiment_result', {
    title: 'Record an experimental result',
    description: 'Persist a wet-lab measurement or observation against a design. Whole-design results update evidence grading and prediction calibration.',
    inputSchema: {
      campaignId: id,
      designId: id,
      targetId: id.optional(),
      outcome,
      metric: metric.optional(),
      measuredValue: z.number().finite().optional(),
      baselineValue: z.number().finite().optional(),
      unit: z.string().max(100_000).optional(),
      replicates: z.number().int().min(1).max(1_000_000).optional(),
      observations: z.string().trim().min(1).max(100_000),
      author: z.string().max(100_000).optional(),
      runLabel: z.string().max(100_000).optional(),
      strainLabel: z.string().max(100_000).optional(),
      controlStrain: z.string().max(100_000).optional(),
      assay: z.string().max(100_000).optional(),
      samplingPoint: z.string().max(100_000).optional(),
      conditions: z.string().max(100_000).optional()
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }, async (input) => jsonResult({ result: await engine.recordExperimentalResult({ ...input, author: input.author || 'MCP client' }) }))

  server.registerTool('strain_run_design_simulation', {
    title: 'Run a design simulation',
    description: 'Run the configured metabolic simulation fallback for a design and persist its simulation evidence.',
    inputSchema: { campaignId: id, designId: id },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }, async ({ campaignId, designId }) => jsonResult({ simulation: await engine.runDesignSimulation(campaignId, designId) }))

  return server
}
