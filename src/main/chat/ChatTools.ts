import { compareDesigns } from '@shared/domain'
import type { ChatToolTrace } from '@shared/chat'
import { inEngineeringScope } from '@shared/engineering'
import { genId } from '../util/id'
import type { Store } from '../memory/Store'
import type { KnowledgeEntries } from '../knowledge/KnowledgeEntries'
import type { KnowledgeRetrieval } from '../knowledge/KnowledgeRetrieval'
import type { LiteratureLibrary } from '../reference/LiteratureLibrary'
import type { LiteratureFullText } from '../reference/LiteratureFullText'
import type { AgentMcpTool, McpManager } from '../mcp/McpManager'
import { lookupMetabolicReference, searchMetabolicDatabase } from '../reference/metabolicReference'

const MAX_TOOL_OUTPUT_CHARS = 2_500

export interface ChatToolDeps {
  store: Store
  knowledge: KnowledgeEntries
  knowledgeRetrieval: KnowledgeRetrieval
  literature: LiteratureLibrary
  fullText: LiteratureFullText
  mcp: McpManager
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

export async function listChatToolCatalog(deps: ChatToolDeps): Promise<{
  catalogText: string
  mcpTools: AgentMcpTool[]
}> {
  const builtin = [
    '- get_design_details({ "designId": "id" }): Read full mechanism, interventions, metabolic targets, simulation, reviews, results, and citations for one design.',
    '- list_designs({ "filter": "active|flagged|rejected|all", "limit": 12 }): List candidate designs in the active campaign sorted by evidence and Elo.',
    '- compare_designs({ "designAId": "idA", "designBId": "idB" }): Compare two designs side-by-side (Elo, evidence, interventions, simulation, match history).',
    '- search_knowledge({ "query": "terms", "limit": 8 }): Search project, shared chassis/lab knowledge entries, and cross-project SQLite FTS5 index.',
    '- search_literature({ "query": "terms" }): Search the project literature library and full-text PDF/XML/TXT passages.',
    '- get_experiments_and_calibration({ "designId": "optionalId" }): Read wet-lab results, constructed strain lineage nodes, and prediction calibration metrics.',
    '- get_roadmap_and_critiques({ "cycle": 1 }): Read synthesized DBTL roadmap areas, open gaps, recurring critique patterns, and agent feedback.',
    '- lookup_metabolic_reference({ "query": "KEGG id or reaction/pathway query" }): Search KEGG pathways/reactions/compounds or fetch a reference pathway.'
  ]

  const mcpTools = await deps.mcp.toolsForAgent('reflection').catch(() => [] as AgentMcpTool[])
  if (mcpTools.length) {
    const toolList = mcpTools
      .slice(0, 20)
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
  mcpTools: AgentMcpTool[]
): Promise<ExecutedChatTool> {
  const startedAt = Date.now()
  const args = call.args && typeof call.args === 'object' ? call.args : {}
  const traceId = genId(10)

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
    observation: `[tool:${call.tool}] ${observation.slice(0, MAX_TOOL_OUTPUT_CHARS)}`
  })

  try {
    switch (call.tool) {
      case 'get_design_details': {
        if (!campaignId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const designId = String(args.designId ?? '').trim()
        if (!designId) return finish('error', 'builtin', 'Missing designId', 'Missing required designId.')
        const snap = deps.store.getSnapshot(campaignId)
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
        if (!campaignId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const snap = deps.store.getSnapshot(campaignId)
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
        const ftsHits = deps.store.searchGlobal(query, { campaignId: campaignId ?? undefined, limit })
        let ctxBlock = ''
        if (campaignId) {
          const retrieved = await deps.knowledgeRetrieval.context(campaignId, [query])
          if (retrieved?.text) ctxBlock = retrieved.text
        }
        const ftsText = ftsHits.length
          ? ftsHits.map((h) => `- [${h.kind}/${h.recordId}] (${h.campaignTitle}) ${h.title}: ${clip(h.snippet, 180)}`).join('\n')
          : ''
        const combined = [ctxBlock, ftsText].filter(Boolean).join('\n\n') || 'No matching knowledge records.'
        return finish('ok', 'builtin', `Found ${ftsHits.length} knowledge hit(s)`, combined)
      }

      case 'search_literature': {
        if (!campaignId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const query = String(args.query ?? '').trim()
        if (!query) return finish('error', 'builtin', 'Empty query', 'Provide a literature search query.')
        const [records, fullTextRes] = await Promise.all([
          deps.literature.list(campaignId).catch(() => []),
          deps.fullText.search(campaignId, query).catch(() => ({ matches: [], status: { total: 0, indexed: 0, unreadable: 0 } }))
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
        if (!campaignId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const snap = deps.store.getSnapshot(campaignId)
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
        if (!campaignId) return finish('error', 'builtin', 'No active project', 'No active project selected.')
        const snap = deps.store.getSnapshot(campaignId)
        if (!snap) return finish('error', 'builtin', 'Project not found', 'Project snapshot not found.')
        const cycle = typeof args.cycle === 'number' ? args.cycle : undefined
        const meta = cycle !== undefined
          ? snap.metaReviews.find((m) => m.cycle === cycle)
          : snap.metaReviews.at(-1)
        if (!meta) return finish('ok', 'builtin', 'No roadmap meta-review yet', 'No roadmap meta-review generated yet.')
        const lines = [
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
        if (/^(map\d{5}|R\d{5}|\d+\.\d+\.\d+\.\d+)$/i.test(query)) {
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
        const raw = await deps.mcp.callAgentTool('reflection', serverId, toolName, toolArgs)
        return finish('ok', 'mcp', `Called ${serverId}/${toolName}`, wrapUntrusted('untrusted_tool_output', raw))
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
