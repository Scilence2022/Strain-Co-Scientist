import type { McpRegistryServerConfig } from '@shared/domain'
import { mcpRegistryServerSchema } from '@shared/validation'

export const MAX_CUSTOM_MCP_SERVERS = 32

export function createNewMcpServer(existing: McpRegistryServerConfig[], defaultNamePrefix: string): McpRegistryServerConfig {
  const existingIds = new Set(existing.map((s) => s.id))
  let index = existing.length + 1
  let id = `mcp_${Date.now().toString(36)}_${index}`
  while (existingIds.has(id)) {
    index++
    id = `mcp_${Date.now().toString(36)}_${index}`
  }
  return {
    id,
    name: `${defaultNamePrefix} ${existing.length + 1}`,
    enabled: true,
    transport: 'streamable-http',
    url: ''
  }
}

export function formatArgsText(args?: string[]): string {
  return (args ?? []).join('\n')
}

export function parseArgsText(text: string): string[] | undefined {
  const list = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return list.length ? list : undefined
}

export function formatEnvText(env?: Record<string, string>): string {
  if (!env) return ''
  return Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
}

export function parseEnvText(text: string): Record<string, string> | undefined {
  const entries: [string, string][] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()
    if (key) entries.push([key, value])
  }
  return entries.length ? Object.fromEntries(entries) : undefined
}

export function formatAllowedToolsText(tools?: string[]): string {
  return (tools ?? []).join(', ')
}

export function parseAllowedToolsText(text: string): string[] | undefined {
  const list = [...new Set(text.split(/[\n,;]+/).map((item) => item.trim()).filter(Boolean))]
  return list.length ? list : undefined
}

export function cleanMcpServerDraft(server: McpRegistryServerConfig): McpRegistryServerConfig {
  const base: McpRegistryServerConfig = {
    id: server.id.trim(),
    name: server.name.trim(),
    enabled: server.enabled,
    transport: server.transport
  }
  if (server.transport === 'streamable-http') {
    base.url = server.url?.trim() ?? ''
    if (server.accessToken?.trim()) base.accessToken = server.accessToken.trim()
  } else {
    base.command = server.command?.trim() ?? ''
    const args = (server.args ?? []).map((a) => a.trim()).filter(Boolean)
    if (args.length) base.args = args
    if (server.env && Object.keys(server.env).length) base.env = server.env
  }
  if (server.allowedAgents?.length) base.allowedAgents = [...new Set(server.allowedAgents)]
  const tools = (server.allowedTools ?? []).map((t) => t.trim()).filter(Boolean)
  if (tools.length) base.allowedTools = [...new Set(tools)]
  return base
}

export function validateMcpServersDraft(servers?: McpRegistryServerConfig[]): { index: number; message: string } | null {
  if (!servers?.length) return null
  for (let i = 0; i < servers.length; i++) {
    const parsed = mcpRegistryServerSchema.safeParse(cleanMcpServerDraft(servers[i]))
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return { index: i, message: issue?.message ?? 'Invalid MCP server configuration' }
    }
  }
  return null
}
