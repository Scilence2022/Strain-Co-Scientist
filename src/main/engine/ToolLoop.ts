import type { AgentRole } from '@shared/domain'
import type { EngineContext } from './context'
import { parseJsonLoose } from '../llm'
import { SYSTEM_PREAMBLE } from './prompts'

const MAX_TOOL_STEPS = 2
const MAX_CALLS_PER_STEP = 4
const MAX_TOOL_OUTPUT_CHARS = 2000

interface RequestedToolCall {
  serverId: string
  tool: string
  arguments?: Record<string, unknown>
}

interface ToolPlanResponse {
  done?: boolean
  toolCalls?: RequestedToolCall[]
}

/**
 * Controlled ReAct / Tool-Use grounding loop for agents when generic MCP
 * Registry servers are configured and permitted for `agent`.
 *
 * Zero overhead when no registry tools are enabled: returns `undefined`
 * immediately without issuing any extra LLM call.
 */
export async function gatherToolEvidence(
  ctx: EngineContext,
  campaignId: string,
  agent: AgentRole,
  taskSummary: string,
  maxSteps = MAX_TOOL_STEPS
): Promise<string | undefined> {
  if (!ctx.mcp) return undefined
  const tools = await ctx.mcp.toolsForAgent(agent)
  if (!tools.length) return undefined

  const catalogText = tools
    .slice(0, 40)
    .map((t) => `- serverId="${t.serverId}" (${t.serverName}) tool="${t.name}": ${t.description ?? 'No description'}`)
    .join('\n')

  const observations: string[] = []
  for (let step = 0; step < maxSteps; step++) {
    ctx.signal?.throwIfAborted()
    const prompt = `TASK CONTEXT:
${taskSummary}

AVAILABLE EXTERNAL MCP TOOLS:
${catalogText}
${observations.length ? `\nTOOL OBSERVATIONS SO FAR:\n${observations.join('\n')}\n` : ''}
Decide whether calling one or more tools above would provide factual evidence (e.g. sequence, pathway, kinetics, ELN/assay lookup) needed for this task.
Return STRICT JSON:
{
  "done": <true if no further tool calls are needed, else false>,
  "toolCalls": [
    { "serverId": "exact serverId", "tool": "exact tool name", "arguments": { ... } }
  ]
}`

    let parsed: ToolPlanResponse | null = null
    try {
      const res = await ctx.llm.complete({
        agent,
        system: SYSTEM_PREAMBLE,
        prompt,
        effort: 'low',
        maxTokens: 1200
      })
      parsed = parseJsonLoose<ToolPlanResponse>(res.text)
    } catch (err) {
      ctx.signal?.throwIfAborted()
      ctx.log(campaignId, agent, 'warning', `Tool planning skipped: ${err instanceof Error ? err.message : String(err)}`)
      break
    }

    const calls = Array.isArray(parsed?.toolCalls)
      ? parsed.toolCalls
          .filter((c): c is RequestedToolCall =>
            !!c && typeof c.serverId === 'string' && typeof c.tool === 'string')
          .slice(0, MAX_CALLS_PER_STEP)
      : []

    if (!calls.length) break

    const results = await Promise.all(calls.map(async (call) => {
      const args = call.arguments && typeof call.arguments === 'object' ? call.arguments : {}
      try {
        const text = await ctx.mcp!.callAgentTool(agent, call.serverId, call.tool, args)
        ctx.log(campaignId, agent, 'info', `Tool call ${call.serverId}/${call.tool} succeeded`, {
          serverId: call.serverId, tool: call.tool
        })
        return `[${call.serverId}/${call.tool}] ${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}`
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        ctx.log(campaignId, agent, 'warning', `Tool call ${call.serverId}/${call.tool} failed: ${message}`, {
          serverId: call.serverId, tool: call.tool
        })
        return `[${call.serverId}/${call.tool}] ERROR: ${message}`
      }
    }))

    observations.push(...results)
    if (parsed?.done) break
  }

  return observations.length ? observations.join('\n') : undefined
}
