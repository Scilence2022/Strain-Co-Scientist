import { compareDesigns } from '@shared/domain'
import { CHAT_BUILTIN_TOOLS, type ChatToolTrace } from '@shared/chat'
import { availablePathways, effectiveHost, engineeringScopeId, formatHost, inEngineeringScope, selectedPathway } from '@shared/engineering'
import { projectIdOf } from '@shared/studyTree'
import { hasUsableOverview, scopedMetaReviews } from '@shared/roadmap'
import { formatResearchProgress, researchProgress } from '@shared/researchRounds'
import { computeParetoFrontier, recommendLabBatch } from '@shared/pareto'
import {
  generatePlackettBurmanMatrix,
  generatePromoterRbsGrid,
  generateSingleFactorDeconvolution,
  type DoEFactor
} from '@shared/doe'
import { designHostBuildPlan } from '@shared/buildPack'
import { genId } from '../util/id'
import type { Store } from '../memory/Store'
import type { KnowledgeEntries } from '../knowledge/KnowledgeEntries'
import type { KnowledgeRetrieval } from '../knowledge/KnowledgeRetrieval'
import type { ProjectAssets } from '../assets/ProjectAssets'
import type { LiteratureLibrary } from '../reference/LiteratureLibrary'
import type { LiteratureFullText } from '../reference/LiteratureFullText'
import type { AgentMcpTool, McpManager } from '../mcp/McpManager'
import { lookupMetabolicReference, searchMetabolicDatabase } from '../reference/metabolicReference'
import { searchLiterature as searchExternalPapers } from '../reference/literatureSearch'

const MAX_TOOL_OUTPUT_CHARS = 3_200
const MAX_PROJECT_SUMMARY_CHARS = 8_000

export interface ChatToolOptions {
  disabledTools?: readonly string[]
  allowMcpTools?: boolean
}

export interface ChatToolDeps {
  store: Store
  knowledge: KnowledgeEntries
  knowledgeRetrieval: KnowledgeRetrieval
  literature: LiteratureLibrary
  fullText: LiteratureFullText
  mcp: McpManager
  /** Project strain and plasmid registries; omitted when nothing lists them. */
  assets?: Pick<ProjectAssets, 'listStrains' | 'listPlasmids'>
  /** The project in view; its engineering plan can be read before any study is selected. */
  projectId?: string | null
}

export interface RequestedChatToolCall {
  tool: string
  args?: Record<string, unknown>
}

export interface ExecutedChatTool {
  trace: ChatToolTrace
  observation: string
}

function clip(text: string | undefined, max = 500): string {
  if (!text) return ''
  const trimmed = text.trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`
}

function wrapUntrusted(tag: 'untrusted_literature' | 'untrusted_tool_output', text: string): string {
  const escaped = text.replace(new RegExp(`</${tag}>`, 'gi'), `</${tag}_escaped>`)
  return `<${tag}>\n${escaped}\n</${tag}>`
}

export async function listChatToolCatalog(
  deps: ChatToolDeps,
  options?: ChatToolOptions
): Promise<{
  catalogText: string
  mcpTools: AgentMcpTool[]
}> {
  const disabled = new Set(options?.disabledTools ?? [])
  const builtin = CHAT_BUILTIN_TOOLS
    .filter((tool) => !disabled.has(tool.name))
    .map((tool) => `- ${tool.name}(${tool.argSpec}): ${tool.description}`)

  const mcpTools =
    options?.allowMcpTools === false
      ? []
      : await deps.mcp.toolsForAssistant().catch(() => [] as AgentMcpTool[])

  if (mcpTools.length) {
    const toolList = mcpTools
      .slice(0, 24)
      .map((t) => `serverId="${t.serverId}" tool="${t.name}" (${t.serverName}): ${clip(t.description ?? 'MCP tool', 100)}`)
      .join('; ')
    builtin.push(
      `- call_mcp_tool({ "serverId": "exactServerId", "tool": "exactToolName", "arguments": {} }): Call an enabled external MCP tool [${toolList}].`
    )
  }

  return { catalogText: builtin.join('\n'), mcpTools }
}

export async function executeChatTool(
  call: RequestedChatToolCall,
  campaignId: string | null,
  deps: ChatToolDeps,
  mcpTools: AgentMcpTool[],
  options?: ChatToolOptions
): Promise<ExecutedChatTool> {
  const startedAt = Date.now()
  const args = call.args && typeof call.args === 'object' ? call.args : {}
  const traceId = genId(10)

  const maxOutputChars = call.tool === 'summarize_project_research' ? MAX_PROJECT_SUMMARY_CHARS : MAX_TOOL_OUTPUT_CHARS
  const resolveTargetCampaignId = (): string | null => {
    const requested = typeof args.campaignId === 'string' && args.campaignId.trim() ? args.campaignId.trim() : null
    if (!requested) return campaignId
    return deps.store.getCampaign(requested) ? requested : null
  }

  const finish = (
    status: 'ok' | 'error',
    source: 'builtin' | 'mcp',
    summary: string,
    observation: string
  ): ExecutedChatTool => ({
    trace: {
      id: traceId,
      tool: call.tool,
      source,
      args,
      summary,
      status,
      durationMs: Date.now() - startedAt
    },
    observation: `[tool:${call.tool}] ${observation.slice(0, maxOutputChars)}`
  })

  if (call.tool !== 'call_mcp_tool' && options?.disabledTools?.includes(call.tool)) {
    return finish('error', 'builtin', `Tool ${call.tool} disabled`, `Tool "${call.tool}" is disabled in Assistant Settings.`)
  }
  if (call.tool === 'call_mcp_tool' && options?.allowMcpTools === false) {
    return finish('error', 'mcp', 'MCP tools disabled', 'External MCP tools are disabled in Assistant Settings.')
  }

  try {
    switch (call.tool) {
      case 'get_design_details': {
        const targetCid = resolveTargetCampaignId()
        if (!targetCid) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const designId = String(args.designId ?? '').trim()
        if (!designId) return finish('error', 'builtin', 'Missing designId', 'Missing required designId.')
        const snap = deps.store.getSnapshot(targetCid)
        const d = snap?.designs.find((item) => item.id === designId)
        if (!snap || !d) return finish('error', 'builtin', `Design ${designId} not found`, `Design "${designId}" not found.`)
        const reviews = snap.reviews.filter((r) => r.designId === d.id)
        const results = snap.results.filter((r) => r.designId === d.id)
        const text = [
          `Design "${d.title}" (${d.id}) | status=${d.status} | evidence=${d.evidence ?? 'predicted-only'} | Elo=${d.elo}`,
          `Chassis: ${d.chassis}`,
          `Summary: ${clip(d.summary, 500)}`,
          `Mechanism: ${clip(d.mechanism, 500)}`,
          `Predicted Effect: ${clip(d.predictedEffect, 300)}`,
          `Interventions: ${d.interventions.map((iv) => `${iv.type}(${iv.targets.join(',')})`).join('; ')}`,
          d.simulation
            ? `Simulation (${d.simulation.backend}, ${d.simulation.modelId}): ${d.simulation.verdict}${d.simulation.growthRatio !== undefined ? ` growthRatio=${d.simulation.growthRatio.toFixed(3)}` : ''}${d.simulation.notes[0] ? ` — ${clip(d.simulation.notes[0], 200)}` : ''}`
            : 'Simulation: none',
          `Reviews (${reviews.length}): ${reviews.slice(-3).map((r) => `[${r.type}/${r.verdict}] ${clip(r.narrative, 180)}`).join(' | ') || 'none'}`,
          `Results (${results.length}): ${results.slice(-3).map((r) => `[${r.outcome}] ${clip(r.observations, 160)}`).join(' | ') || 'none'}`
        ].join('\n')
        return finish('ok', 'builtin', `Loaded "${d.title}"`, text)
      }

      case 'list_designs': {
        const targetCid = resolveTargetCampaignId()
        if (!targetCid) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const snap = deps.store.getSnapshot(targetCid)
        if (!snap) return finish('error', 'builtin', 'Project not found', 'Project snapshot not found.')
        const filter = String(args.filter ?? 'active')
        const limit = Math.max(1, Math.min(25, Number(args.limit) || 12))
        const scoped = snap.designs
          .filter((d) => inEngineeringScope(snap.campaign, d))
          .filter((d) => {
            if (filter === 'all') return true
            if (filter === 'flagged') return d.status === 'flagged'
            if (filter === 'rejected') return d.status === 'rejected'
            return d.status === 'active' || d.status === 'flagged'
          })
          .sort(compareDesigns)
          .slice(0, limit)
        const text = scoped.length
          ? scoped.map((d) => `- [${d.id}] "${d.title}" | ${d.status} | ${d.evidence ?? 'predicted-only'} | Elo ${d.elo}`).join('\n')
          : 'No matching designs.'
        return finish('ok', 'builtin', `Listed ${scoped.length} design(s)`, text)
      }

      case 'compare_designs': {
        if (!campaignId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const snap = deps.store.getSnapshot(campaignId)
        const aId = String(args.designAId ?? '').trim()
        const bId = String(args.designBId ?? '').trim()
        const a = snap?.designs.find((d) => d.id === aId)
        const b = snap?.designs.find((d) => d.id === bId)
        if (!snap || !a || !b) {
          return finish('error', 'builtin', 'Design pair not found', 'One or both design IDs were not found.')
        }
        const directMatches = snap.matches.filter(
          (m) => (m.designAId === a.id && m.designBId === b.id) || (m.designAId === b.id && m.designBId === a.id)
        )
        const lines = [
          `Comparison: "${a.title}" (${a.id}) vs "${b.title}" (${b.id})`,
          `- A: status=${a.status}, evidence=${a.evidence ?? 'predicted-only'}, Elo=${a.elo} (${a.wins}W/${a.losses}L), edits=${a.interventions.map((i) => `${i.type}:${i.targets.join(',')}`).join('; ')}`,
          `- B: status=${b.status}, evidence=${b.evidence ?? 'predicted-only'}, Elo=${b.elo} (${b.wins}W/${b.losses}L), edits=${b.interventions.map((i) => `${i.type}:${i.targets.join(',')}`).join('; ')}`,
          `- A sim: ${a.simulation ? `${a.simulation.verdict} (${clip(a.simulation.notes[0] ?? a.simulation.cofactorBalance?.summary, 120) || a.simulation.backend})` : 'none'}`,
          `- B sim: ${b.simulation ? `${b.simulation.verdict} (${clip(b.simulation.notes[0] ?? b.simulation.cofactorBalance?.summary, 120) || b.simulation.backend})` : 'none'}`,
          `- Head-to-head matches (${directMatches.length}): ${directMatches.slice(-2).map((m) => `Cycle ${m.cycle}: winner=${m.winnerId ?? 'draw'} — ${clip(m.rationale, 200)}`).join(' | ') || 'none'}`
        ]
        return finish('ok', 'builtin', `Compared ${a.id} vs ${b.id}`, lines.join('\n'))
      }

      case 'search_knowledge': {
        const query = String(args.query ?? '').trim()
        if (!query) return finish('error', 'builtin', 'Empty query', 'Provide a search query.')
        const limit = Math.max(1, Math.min(20, Number(args.limit) || 8))
        const ftsHits = deps.store.searchGlobal(query, { campaignId: campaignId ?? deps.projectId ?? undefined, limit })
        let ctxBlock = ''
        if (campaignId) {
          const retrieved = await deps.knowledgeRetrieval.context(campaignId, [query])
          if (retrieved?.text) ctxBlock = retrieved.text
        }
        const ftsText = ftsHits.length
          ? ftsHits.map((h) => {
            const details = [h.campaignTitle, h.knowledgeTier, h.knowledgeStatus].filter(Boolean).join(' · ')
            return `- [${h.kind}/${h.recordId}] (${details}) ${h.title}: ${clip(h.snippet, 180)}`
          }).join('\n')
          : ''
        const combined = [ctxBlock, ftsText].filter(Boolean).join('\n\n') || 'No matching knowledge records.'
        return finish('ok', 'builtin', `Found ${ftsHits.length} knowledge hit(s)`, combined)
      }

      case 'search_literature': {
        const projectId = deps.projectId ?? campaignId
        if (!projectId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const query = String(args.query ?? '').trim()
        if (!query) return finish('error', 'builtin', 'Empty query', 'Provide a literature search query.')
        const [records, fullTextRes] = await Promise.all([
          deps.literature.list(projectId),
          deps.fullText.search(projectId, query).catch(() => ({ matches: [], status: { total: 0, indexed: 0, unreadable: 0 } }))
        ])
        const q = query.toLowerCase()
        const matchingRecords = records
          .filter((r) => `${r.title} ${r.firstAuthor ?? ''} ${r.doi ?? ''}`.toLowerCase().includes(q))
          .slice(0, 6)
        const lines: string[] = []
        if (matchingRecords.length) {
          lines.push('Matching library records:')
          for (const r of matchingRecords) {
            lines.push(`- [${r.id}] ${r.title}${r.doi ? ` (DOI:${r.doi})` : ''}`)
          }
        }
        if (fullTextRes.matches.length) {
          lines.push('Matching full-text passages:')
          for (const m of fullTextRes.matches.slice(0, 4)) {
            const title = records.find((r) => r.id === m.recordId)?.title ?? m.recordId
            for (const h of m.hits.slice(0, 2)) {
              lines.push(`- ${title} (${h.name}): ${clip(h.passage, 280)}`)
            }
          }
        }
        const body = lines.length ? wrapUntrusted('untrusted_literature', lines.join('\n')) : 'No matching literature records or full-text passages.'
        return finish(
          'ok',
          'builtin',
          `Matched ${matchingRecords.length} paper(s), ${fullTextRes.matches.length} passage group(s)`,
          body
        )
      }

      case 'get_experiments_and_calibration': {
        const targetCid = resolveTargetCampaignId()
        if (!targetCid) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const snap = deps.store.getSnapshot(targetCid)
        if (!snap) return finish('error', 'builtin', 'Project not found', 'Project snapshot not found.')
        const designId = typeof args.designId === 'string' && args.designId.trim() ? args.designId.trim() : undefined
        const results = designId ? snap.results.filter((r) => r.designId === designId) : snap.results
        const strains = designId ? (snap.strains ?? []).filter((s) => s.designId === designId) : (snap.strains ?? [])
        const cal = snap.calibration.at(-1)
        const lines = [
          `Experimental results (${results.length}):`,
          ...results.slice(-10).map((r) => `- [${r.id}] design=${r.designId} | ${r.outcome} (${r.status})${r.measuredValue !== undefined ? ` measured=${r.measuredValue}${r.unit ? ` ${resUnit(r.unit)}` : ''}` : ''}: ${clip(r.observations, 160)}`),
          `Strains (${strains.length}): ${strains.slice(0, 8).map((s) => `${s.label} [${s.genotypeSummary}]`).join('; ') || 'none'}`,
          cal
            ? `Latest Calibration (Cycle ${cal.cycle}): nPairs=${cal.nPairs}, signedBias=${cal.signedBias.toFixed(3)}, MAE=${cal.meanAbsError.toFixed(3)}, Spearman=${cal.spearman.toFixed(3)}`
            : 'Calibration: none'
        ]
        return finish('ok', 'builtin', `Loaded ${results.length} result(s), ${strains.length} strain(s)`, lines.join('\n'))
      }

      case 'get_roadmap_and_critiques': {
        const targetCid = resolveTargetCampaignId()
        if (!targetCid) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const snap = deps.store.getSnapshot(targetCid)
        if (!snap) return finish('error', 'builtin', 'Project not found', 'Project snapshot not found.')
        const scoped = scopedMetaReviews(snap.metaReviews, engineeringScopeId(snap.campaign))
        const usable = scoped.length ? scoped : snap.metaReviews.filter(hasUsableOverview)
        const cycle = typeof args.cycle === 'number' && Number.isFinite(args.cycle) ? args.cycle : undefined
        const exact = cycle !== undefined ? usable.find((m) => m.cycle === cycle) : undefined
        const meta = exact ?? usable.at(-1)
        if (!meta) return finish('ok', 'builtin', 'No roadmap meta-review yet', 'No roadmap meta-review generated yet.')
        const availableCycles = usable.map((m) => m.cycle)
        const note = cycle !== undefined && !exact
          ? `Note: no roadmap recorded specifically for cycle ${cycle}; showing latest available cycle ${meta.cycle} (available cycles: ${availableCycles.join(', ')}).`
          : ''
        const lines = [
          note,
          `Roadmap Cycle ${meta.cycle} (${meta.id}):`,
          `Summary: ${clip(meta.overview.summary, 600)}`,
          ...meta.overview.areas.slice(0, 6).map((a) => `- ${a.phaseLabel ? `${a.phaseLabel}: ` : ''}${a.title}: ${clip(a.justification, 180)}`),
          meta.overview.openGaps?.length ? `Open Gaps: ${meta.overview.openGaps.join('; ')}` : '',
          meta.critiquePatterns.length ? `Critiques: ${meta.critiquePatterns.join('; ')}` : ''
        ].filter(Boolean)
        return finish('ok', 'builtin', `Loaded cycle ${meta.cycle} roadmap`, lines.join('\n'))
      }

      case 'lookup_metabolic_reference': {
        const query = String(args.query ?? '').trim()
        if (!query) return finish('error', 'builtin', 'Empty query', 'Provide a KEGG pathway ID, reaction ID, or keyword.')
        if (/^(map\d{5}|M\d{5}|R\d{5}|C\d{5}|\d+\.\d+\.\d+\.\d+)$/i.test(query)) {
          const ref = await lookupMetabolicReference(query)
          const text = ref.kind === 'enzyme'
            ? `${ref.name} (${ref.id}, enzyme): ${clip(ref.activity, 400)}${ref.uniprotSummary ? `\nUniProt: ${clip(ref.uniprotSummary, 300)}` : ''}${ref.rheaEquations?.length ? `\nRhea: ${ref.rheaEquations.slice(0, 5).join(' | ')}` : ''}`
            : `${ref.name} (${ref.id}, ${ref.kind})\nReactions (${ref.reactions.length}): ${ref.reactions.slice(0, 10).map((r) => `${r.id}: ${r.equation}`).join(' | ')}`
          return finish('ok', 'builtin', `Looked up ${ref.id}`, wrapUntrusted('untrusted_tool_output', text))
        }
        const hits = await searchMetabolicDatabase(query)
        const text = hits.length
          ? hits.slice(0, 10).map((h) => `- [${h.kind}/${h.id}] ${h.name}${h.subtitle ? ` — ${h.subtitle}` : ''}`).join('\n')
          : 'No metabolic reference hits.'
        return finish('ok', 'builtin', `Found ${hits.length} metabolic hit(s)`, wrapUntrusted('untrusted_tool_output', text))
      }

      case 'call_mcp_tool': {
        const serverId = String(args.serverId ?? '').trim()
        const toolName = String(args.tool ?? '').trim()
        const toolArgs = args.arguments && typeof args.arguments === 'object' ? (args.arguments as Record<string, unknown>) : {}
        const permitted = mcpTools.some((t) => t.serverId === serverId && t.name === toolName)
        if (!permitted) {
          return finish('error', 'mcp', `Blocked MCP call ${serverId}/${toolName}`, `MCP tool ${serverId}/${toolName} is not permitted or not configured.`)
        }
        const raw = await deps.mcp.callAssistantTool(serverId, toolName, toolArgs)
        return finish('ok', 'mcp', `Called ${serverId}/${toolName}`, wrapUntrusted('untrusted_tool_output', raw))
      }

      case 'summarize_project_research': {
        const requestedProjectId = typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : undefined
        const activeCampaign = campaignId ? deps.store.getCampaign(campaignId) : undefined
        const resolvedProjectId = requestedProjectId ?? deps.projectId ?? (activeCampaign ? projectIdOf(activeCampaign) : undefined)
        const project = resolvedProjectId ? deps.store.getProject(resolvedProjectId) : undefined
        if (resolvedProjectId && !project) {
          return finish('error', 'builtin', 'Project not found', 'The requested project could not be found.')
        }
        const allCampaigns = deps.store.listCampaigns()
        const studies = resolvedProjectId
          ? allCampaigns.filter((c) => (c.projectId ?? c.id) === resolvedProjectId)
          : activeCampaign
            ? [activeCampaign]
            : allCampaigns
        if (!studies.length && !project) {
          return finish('ok', 'builtin', 'No studies found', 'No studies found in this project or workspace yet.')
        }

        const projectId = project?.id
        const [litRecords, projectKnowledge, sharedKnowledge, strains, plasmids] = await Promise.all([
          projectId ? deps.literature.list(projectId).catch(() => null) : [],
          projectId ? deps.knowledge.list(projectId).catch(() => null) : [],
          deps.knowledge.listShared().catch(() => []),
          projectId && deps.assets ? deps.assets.listStrains(projectId).catch(() => null) : [],
          projectId && deps.assets ? deps.assets.listPlasmids(projectId).catch(() => null) : []
        ])

        const lines: string[] = []
        if (project) {
          lines.push(`# Project: "${project.title}" (id: ${project.id}) | Product: ${project.productTarget}`)
          if (project.description?.trim()) lines.push(`Description: ${clip(project.description, 260)}`)
        } else {
          lines.push(`# Project Research Summary (${studies.length} study/studies)`)
        }
        // Only active conclusions are priors; refuted and retired entries are history.
        const activeKnowledge = projectKnowledge?.filter((entry) => entry.status === 'active') ?? []
        if (projectId) {
          const literatureSummary = litRecords ? `${litRecords.length} literature record(s)` : 'literature library unreadable'
          const knowledgeSummary = projectKnowledge
            ? `${activeKnowledge.length} active project knowledge entry/entries (${projectKnowledge.length} saved)`
            : 'project knowledge unreadable'
          lines.push(`Project Library: ${literatureSummary}, ${knowledgeSummary}.`)
        }
        lines.push(`Shared Knowledge: ${sharedKnowledge.filter((entry) => entry.status === 'active').length} active shared chassis/lab entry/entries.`)
        if (activeKnowledge.length) {
          lines.push(
            `Key Project Knowledge: ${activeKnowledge
              .slice(0, 5)
              .map((k) => `[${k.kind}] ${clip(k.statement, 120)}`)
              .join(' | ')}`
          )
        }
        if (!strains) lines.push('Project strain list unreadable.')
        else if (strains.length) {
          lines.push(
            `Project Strains (${strains.length}): ${strains
              .slice(0, 8)
              .map((s) => `[${s.id}] ${s.name}${s.genotype ? ` [${clip(s.genotype, 60)}]` : ''}`)
              .join('; ')}`
          )
        }
        if (!plasmids) lines.push('Project plasmid list unreadable.')
        else if (plasmids.length) {
          lines.push(
            `Project Plasmids (${plasmids.length}): ${plasmids
              .slice(0, 8)
              .map((p) => `[${p.id}] ${p.name}${p.selectionMarker ? ` (${clip(p.selectionMarker, 40)})` : ''}`)
              .join('; ')}`
          )
        }

        for (const study of studies.slice(0, 10)) {
          const snap = deps.store.getSnapshot(study.id)
          if (!snap) continue
          const prog = researchProgress(snap)
          const scoped = snap.designs.filter((d) => inEngineeringScope(study, d))
          const activeDesigns = scoped.filter((d) => d.status === 'active' || d.status === 'flagged').sort(compareDesigns)
          const pw = selectedPathway(study)
          const usableMetas = scopedMetaReviews(snap.metaReviews, engineeringScopeId(study))
          const meta = usableMetas.at(-1) ?? snap.metaReviews.filter(hasUsableOverview).at(-1)
          const recordedResults = snap.results.filter((r) => r.status === 'recorded')
          const recentEvents = snap.events.slice(-3)
          const activeTag = study.id === campaignId ? ' [ACTIVE]' : ''

          lines.push('')
          lines.push(`## Study [${study.id}]${activeTag} "${study.title}"`)
          lines.push(`- Progress: ${formatResearchProgress(prog)}`)
          lines.push(
            `- Scope: product=${study.productTarget} | host=${formatHost(effectiveHost(study))}${pw ? ` | pathway="${pw.title}"` : ''}`
          )
          lines.push(`- Goal: ${clip(study.goal, 280)}`)
          lines.push(
            `- Metrics: ${activeDesigns.length} active/flagged (${scoped.length} scoped, ${snap.designs.length} total), ${snap.reviews.length} reviews, ${snap.matches.length} matches, ${recordedResults.length} recorded results, ${(snap.strains ?? []).length} strains`
          )
          if (activeDesigns.length) {
            lines.push(
              `- Top Designs: ${activeDesigns
                .slice(0, 3)
                .map((d) => `[${d.id}] "${clip(d.title, 60)}" (Elo ${d.elo}, ${d.evidence ?? 'predicted-only'}${d.simulation ? `, sim:${d.simulation.verdict}` : ''})`)
                .join(' ; ')}`
            )
          }
          if (meta) {
            lines.push(`- Latest Roadmap (Cycle ${meta.cycle}): ${clip(meta.overview.summary, 320)}`)
            if (meta.overview.areas.length) {
              lines.push(
                `- Roadmap Areas: ${meta.overview.areas
                  .slice(0, 4)
                  .map((a) => `${a.phaseLabel ? `${a.phaseLabel}: ` : ''}${a.title}`)
                  .join(' | ')}`
              )
            }
            if (meta.overview.openGaps?.length) {
              lines.push(`- Open Gaps: ${meta.overview.openGaps.slice(0, 4).join('; ')}`)
            }
          } else {
            lines.push('- Latest Roadmap: none generated yet')
          }
          if (recordedResults.length) {
            lines.push(
              `- Recent Results: ${recordedResults
                .slice(-3)
                .map((r) => `${r.outcome} (${clip(r.observations, 100)})`)
                .join(' | ')}`
            )
          }
          if (recentEvents.length) {
            lines.push(
              `- Recent Activity: ${recentEvents
                .map((e) => `[${e.severity}/${e.agent}] ${clip(e.message, 100)}`)
                .join(' | ')}`
            )
          }
        }

        return finish(
          'ok',
          'builtin',
          `Summarized ${studies.length} study/studies${project ? ` in "${project.title}"` : ''}`,
          lines.join('\n')
        )
      }

      case 'list_campaigns': {
        const campaigns = deps.store.listCampaigns()
        if (!campaigns.length) {
          return finish('ok', 'builtin', '0 campaigns in workspace', 'No research projects exist in the workspace yet.')
        }
        const lines = campaigns.slice(0, 20).map((c) => {
          const snap = deps.store.getSnapshot(c.id)
          const designsCount = snap?.designs.length ?? 0
          const resultsCount = snap?.results.length ?? 0
          const prog = snap ? researchProgress(snap) : null
          const cyclesStr = prog ? ` | cycles=${prog.completedCycles}/${prog.maxCycles}` : ''
          return `- [${c.id}] "${c.title}"${c.projectId ? ` (project=${c.projectId})` : ''}${c.parentStudyId ? ` (sub-study of ${c.parentStudyId})` : ''} | status=${c.status}${cyclesStr} | product=${c.productTarget} | host=${formatHost(effectiveHost(c))} | designs=${designsCount} | results=${resultsCount}`
        })
        return finish('ok', 'builtin', `Listed ${campaigns.length} project(s)`, lines.join('\n'))
      }

      case 'get_engineering_plan': {
        // The plan belongs to the project: the active study's, or the one in view when no study is selected.
        const targetCid = resolveTargetCampaignId()
        const targetStudy = targetCid ? deps.store.getCampaign(targetCid) : undefined
        const project = (targetStudy ? deps.store.getProject(projectIdOf(targetStudy)) : undefined) ??
          (deps.projectId ? deps.store.getProject(deps.projectId) : undefined)
        if (!targetStudy && !project) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        if (!project) return finish('error', 'builtin', 'Project not found', 'Project snapshot not found.')
        const host = effectiveHost(project)
        const hostOpts = project.engineering?.hosts ?? []
        const pathways = availablePathways(project)
        const activePathway = selectedPathway(project)
        const lines: string[] = [
          `Effective Host (shared by every study of the project): ${formatHost(host)}`,
          `Host Options (${hostOpts.length}): ${hostOpts.slice(0, 6).map((h) => `[${h.id}] ${formatHost(h.host)} (${clip(h.rationale, 100)})`).join(' | ') || 'none'}`,
          `Pathway Candidates (${pathways.length}): ${pathways.slice(0, 8).map((p) => `[${p.id}] ${p.title} (${p.evidence}${p.steps ? `, ${p.steps.count} steps` : ''}${p.yield ? `, ${p.yield.value} ${p.yield.unit}` : ''})`).join(' | ') || 'none'}`
        ]
        if (activePathway) {
          lines.push(`Selected Pathway: "${activePathway.title}" (${activePathway.id}) — ${clip(activePathway.summary, 300)}`)
          if (activePathway.reactions?.length) {
            lines.push(
              `Reactions (${activePathway.reactions.length}): ${activePathway.reactions
                .slice(0, 15)
                .map((r) => `${r.name}: ${r.reactants.join('+')} ${r.reversible ? '⇄' : '→'} ${r.products.join('+')}`)
                .join(' | ')}`
            )
          }
          const litStatus = project.literatureResearchByPathway?.[activePathway.id]
          if (litStatus) lines.push(`Pathway Literature Status: ${litStatus}`)
        }
        return finish('ok', 'builtin', 'Loaded engineering plan', lines.join('\n'))
      }

      case 'analyze_pareto_and_batch': {
        if (!campaignId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const snap = deps.store.getSnapshot(campaignId)
        if (!snap) return finish('error', 'builtin', 'Project not found', 'Project snapshot not found.')
        const scoped = snap.designs.filter((d) => inEngineeringScope(snap.campaign, d))
        const batchSize = Math.max(1, Math.min(8, Number(args.batchSize) || 4))
        const pareto = computeParetoFrontier(scoped, snap.reviews, snap.matches)
        const optimal = pareto.filter((p) => p.isParetoOptimal)
        const batch = recommendLabBatch(scoped, snap.reviews, snap.matches, batchSize)
        const byId = new Map(scoped.map((d) => [d.id, d]))
        const lines: string[] = [
          `Pareto Frontier (${optimal.length} non-dominated out of ${pareto.length} active/flagged):`,
          ...optimal.slice(0, 8).map((p) => {
            const d = byId.get(p.designId)
            const s = p.scores
            return `- [${p.designId}] "${d?.title ?? p.designId}" | Eff=${s.effectiveness} Plaus=${s.plausibility} Host=${s.hostCompatibility} Test=${s.testability}`
          }),
          `Recommended Orthogonal Lab Batch (${batch.designIds.length}; ${batch.coverageSummary}):`,
          ...batch.designIds.map((id) => {
            const d = byId.get(id)
            return `- [${id}] "${d?.title ?? id}": ${batch.rationaleById[id] ?? ''}`
          })
        ]
        return finish('ok', 'builtin', `${optimal.length} Pareto optimal, ${batch.designIds.length} in batch`, lines.join('\n'))
      }

      case 'generate_doe_plan': {
        if (!campaignId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const designId = String(args.designId ?? '').trim()
        if (!designId) return finish('error', 'builtin', 'Missing designId', 'Provide a designId to generate a DoE plan.')
        const snap = deps.store.getSnapshot(campaignId)
        const d = snap?.designs.find((item) => item.id === designId)
        if (!snap || !d) return finish('error', 'builtin', `Design ${designId} not found`, `Design "${designId}" not found.`)
        const kind = String(args.kind ?? 'single-factor')
        let matrix
        if (kind === 'plackett-burman') {
          const factors: DoEFactor[] = []
          const seen = new Set<string>()
          for (const iv of d.interventions) {
            const targets = iv.targets.map((t) => t.trim()).filter(Boolean)
            for (const target of targets.length ? targets : [iv.type]) {
              const name = `${target} (${iv.type})`
              if (seen.has(name)) continue
              seen.add(name)
              factors.push({ name, low: 'WT', high: iv.type })
            }
          }
          matrix = generatePlackettBurmanMatrix(factors)
        } else if (kind === 'promoter-rbs-grid') {
          const targets = d.interventions.flatMap((iv) => iv.targets).filter(Boolean).slice(0, 3)
          matrix = generatePromoterRbsGrid(
            ['P_low', 'P_med', 'P_high'],
            ['RBS_weak', 'RBS_med', 'RBS_strong'],
            targets.join('+') || d.title.slice(0, 24)
          )
        } else {
          matrix = generateSingleFactorDeconvolution(d)
        }
        const lines = [
          `DoE Plan: ${matrix.title} (${matrix.kind})`,
          `Notes: ${matrix.notes}`,
          `Factors (${matrix.factors.length}): ${matrix.factors.map((f) => `${f.name} [${f.low}..${f.high}]`).join(', ') || 'none'}`,
          `Runs (${matrix.runs.length}):`,
          ...matrix.runs.slice(0, 14).map((r) => `- #${r.runNumber} ${r.label}: ${Object.entries(r.assignments).map(([k, v]) => `${k}=${v}`).join(', ')}`)
        ]
        return finish('ok', 'builtin', `Generated ${matrix.kind} (${matrix.runs.length} runs)`, lines.join('\n'))
      }

      case 'inspect_build_pack': {
        if (!campaignId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const designId = String(args.designId ?? '').trim()
        if (!designId) return finish('error', 'builtin', 'Missing designId', 'Provide a designId to inspect build-pack specifications.')
        const snap = deps.store.getSnapshot(campaignId)
        const d = snap?.designs.find((item) => item.id === designId)
        if (!snap || !d) return finish('error', 'builtin', `Design ${designId} not found`, `Design "${designId}" not found.`)
        const fasta = typeof args.fasta === 'string' ? args.fasta : ''
        const plan = designHostBuildPlan(snap.campaign, d, fasta)
        const lines = [
          `Build Pack for "${plan.designTitle}" (${plan.hostRule.organism})`,
          `Editing System: ${plan.hostRule.editingSystem} | PAM=${plan.hostRule.pam} | Homology Arm>=${plan.hostRule.homologyArmBp}bp`,
          `Promoters: ${plan.hostRule.promoterConventions.join(', ')} | Markers: ${plan.hostRule.selectionMarkers.join(', ')}`,
          `Targets (${plan.targets.length}):`,
          ...plan.targets.slice(0, 10).map((t) =>
            `- ${t.target} (${t.interventionType}): ${t.sequenceRequired ? `FASTA needed (${t.homologyArms.warning ?? `${t.homologyArms.requiredBp}bp`})` : `${t.guides.length} sgRNA(s), ${t.primers.length} primer(s)`}`
          )
        ]
        return finish('ok', 'builtin', `Build pack: ${plan.targets.length} target(s)`, lines.join('\n'))
      }

      case 'search_external_literature': {
        const query = String(args.query ?? '').trim()
        if (!query) return finish('error', 'builtin', 'Empty query', 'Provide an external literature search query.')
        const limit = Math.max(1, Math.min(10, Number(args.limit) || 6))
        const candidates = await searchExternalPapers(query, limit)
        const lines = candidates.slice(0, limit).map(
          (c) => `- ${c.title}${c.firstAuthor ? ` — ${c.firstAuthor}` : ''}${c.year ? ` (${c.year})` : ''}${c.doi ? ` | DOI:${c.doi}` : ''}${c.url ? ` | ${c.url}` : ''}`
        )
        const body = lines.length
          ? wrapUntrusted('untrusted_literature', `External PMC/Crossref hits (${lines.length}):\n${lines.join('\n')}`)
          : 'No external PMC/Crossref hits found.'
        return finish('ok', 'builtin', `Found ${candidates.length} external paper(s)`, body)
      }

      case 'get_tournament_and_lineage': {
        if (!campaignId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const snap = deps.store.getSnapshot(campaignId)
        if (!snap) return finish('error', 'builtin', 'Project not found', 'Project snapshot not found.')
        const designId = typeof args.designId === 'string' && args.designId.trim() ? args.designId.trim() : undefined
        const matches = designId
          ? snap.matches.filter((m) => m.designAId === designId || m.designBId === designId)
          : snap.matches
        const strains = designId
          ? (snap.strains ?? []).filter((s) => s.designId === designId)
          : (snap.strains ?? [])
        const lines = [
          `Tournament Matches (${matches.length} total, showing latest ${Math.min(6, matches.length)}):`,
          ...matches.slice(-6).map((m) => `- [${m.id}] Cycle ${m.cycle} (${m.mode}): ${m.designAId} vs ${m.designBId} -> winner=${m.winnerId ?? 'draw'} (ΔElo=${m.eloDelta}) | ${clip(m.rationale, 180)}`),
          `Strain Lineage Nodes (${strains.length}):`,
          ...strains.slice(0, 10).map((s) => `- [${s.id}] ${s.label}${s.parentStrainId ? ` <- ${s.parentStrainId}` : ''}${s.designId ? ` (design=${s.designId})` : ''}: ${s.genotypeSummary}`)
        ]
        return finish('ok', 'builtin', `Loaded ${matches.length} match(es), ${strains.length} strain(s)`, lines.join('\n'))
      }

      default:
        return finish('error', 'builtin', `Unknown tool: ${call.tool}`, `Unknown tool "${call.tool}".`)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return finish('error', call.tool === 'call_mcp_tool' ? 'mcp' : 'builtin', message, `Tool error: ${message}`)
  }
}

function resUnit(unit: string): string {
  return unit.trim()
}
