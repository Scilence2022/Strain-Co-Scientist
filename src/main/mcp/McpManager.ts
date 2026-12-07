import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { AgentRole, McpRegistryServerConfig, McpServerConfig } from '@shared/domain'

export interface DiscoveredMcpTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export interface AgentMcpTool extends DiscoveredMcpTool {
  serverId: string
  serverName: string
}

const DEFAULT_ALLOWED_AGENTS: readonly AgentRole[] = ['generation', 'reflection', 'evolution']

type AnyMcpConfig =
  | (McpServerConfig & { transport?: 'streamable-http' })
  | McpRegistryServerConfig

function isStdio(config: AnyMcpConfig): config is McpRegistryServerConfig & { transport: 'stdio' } {
  return config.transport === 'stdio'
}

function configSignature(config: AnyMcpConfig): string {
  if (isStdio(config)) {
    return JSON.stringify([config.enabled, 'stdio', config.command ?? '', config.args ?? [], config.env ?? {}])
  }
  return JSON.stringify([config.enabled, 'streamable-http', config.url ?? '', config.accessToken ?? ''])
}

/**
 * A thin, resilient wrapper around one MCP server supporting both
 * `streamable-http` and local `stdio` transports. Connections are lazy and
 * self-healing: a failed call drops the client so the next call reconnects.
 */
export class McpConnection {
  private client: Client | null = null
  private connecting: Promise<Client> | null = null
  private toolCatalog: DiscoveredMcpTool[] = []
  private revision = 0

  constructor(
    public readonly label: string,
    private config: AnyMcpConfig
  ) {}

  updateConfig(config: AnyMcpConfig): void {
    const changed = configSignature(config) !== configSignature(this.config)
    this.config = config
    if (changed) this.reset()
  }

  get enabled(): boolean {
    if (!this.config.enabled) return false
    return isStdio(this.config) ? !!this.config.command?.trim() : !!this.config.url?.trim()
  }

  private reset(): Promise<void> {
    this.revision++
    const closing = this.client?.close().catch(() => {}) ?? Promise.resolve()
    this.client = null
    this.connecting = null
    this.toolCatalog = []
    return closing
  }

  private async getClient(): Promise<Client> {
    if (this.client) return this.client
    if (this.connecting) return this.connecting
    const revision = this.revision
    const pending = this.openClient(revision).then(async (client) => {
      if (revision !== this.revision) {
        await client.close().catch(() => {})
        throw new Error(`${this.label} configuration changed while connecting`)
      }
      this.client = client
      return client
    })
    this.connecting = pending
    try {
      const client = await pending
      return client
    } finally {
      if (this.connecting === pending) this.connecting = null
    }
  }

  private async openClient(revision: number): Promise<Client> {
    const transport = isStdio(this.config)
      ? new StdioClientTransport({
          command: this.config.command!.trim(),
          args: this.config.args ?? [],
          ...(this.config.env ? { env: { ...safeProcessEnv(), ...this.config.env } } : {})
        })
      : (() => {
          const headers: Record<string, string> = {}
          if (this.config.accessToken) {
            headers['Authorization'] = `Bearer ${this.config.accessToken}`
          }
          return new StreamableHTTPClientTransport(new URL(this.config.url!), {
            requestInit: { headers },
            fetch: (url, init) => fetch(url, {
              ...init,
              signal: init?.signal
                ? AbortSignal.any([init.signal, AbortSignal.timeout(30_000)])
                : AbortSignal.timeout(30_000)
            })
          })
        })()

    const client = new Client({ name: 'strain-co-scientist', version: '0.1.0' })
    try {
      await client.connect(transport)
      const tools = await client.listTools()
      if (revision === this.revision) {
        this.toolCatalog = tools.tools.map((t) => ({
          name: t.name,
          description: t.description ?? undefined,
          inputSchema: (t as { inputSchema?: Record<string, unknown> }).inputSchema
        }))
      }
      return client
    } catch (err) {
      await client.close().catch(() => {})
      throw err
    }
  }

  /** Connect (if needed) and report the available tools. */
  async test(): Promise<{ ok: boolean; message: string; toolCount?: number; tools?: { name: string; description?: string }[] }> {
    if (!this.enabled) {
      return { ok: false, message: 'Server is disabled in Settings.' }
    }
    try {
      const client = await this.getClient()
      const res = await client.listTools()
      this.toolCatalog = res.tools.map((t) => ({
        name: t.name,
        description: t.description ?? undefined,
        inputSchema: (t as { inputSchema?: Record<string, unknown> }).inputSchema
      }))
      const endpoint = isStdio(this.config) ? this.config.command : this.config.url
      return {
        ok: true,
        message: `Connected to ${endpoint}`,
        toolCount: res.tools.length,
        tools: res.tools.map((t) => ({ name: t.name, description: t.description ?? undefined }))
      }
    } catch (err) {
      this.reset()
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  hasTool(name: string): boolean {
    return this.toolCatalog.some((t) => t.name === name)
  }

  async availableTools(): Promise<string[]> {
    if (!this.enabled) return []
    await this.getClient()
    return this.toolCatalog.map((t) => t.name)
  }

  async discoveredTools(): Promise<DiscoveredMcpTool[]> {
    if (!this.enabled) return []
    await this.getClient()
    return this.toolCatalog.map((t) => ({ ...t }))
  }

  async close(): Promise<void> {
    const pending = this.connecting
    await this.reset()
    await pending?.then((opened) => opened.close()).catch(() => {})
  }

  /** Call a tool and return the concatenated text content. */
  async callText(name: string, args: Record<string, unknown>): Promise<string> {
    if (!this.enabled) throw new Error(`${this.label} is disabled`)
    const client = await this.getClient()
    try {
      const res: any = await client.callTool({ name, arguments: args })
      if (res?.isError) {
        throw new Error(textOf(res) || 'tool reported an error')
      }
      return textOf(res)
    } catch (err) {
      // Drop the client so the next call reconnects.
      this.reset()
      throw err
    }
  }
}

function safeProcessEnv(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

function textOf(res: any): string {
  if (!res?.content) return ''
  return res.content
    .filter((c: any) => c?.type === 'text')
    .map((c: any) => c.text)
    .join('\n')
}

interface RegistryEntry {
  config: McpRegistryServerConfig
  connection: McpConnection
}

/**
 * Owns both built-in MCP connections (`deepResearch`, `codexomics`) and the
 * extensible generic MCP Server Registry (stdio + streamable-http) with
 * per-agent and per-tool allowlists.
 */
export class McpManager {
  readonly deepResearch: McpConnection
  readonly codexomics: McpConnection
  private registry = new Map<string, RegistryEntry>()

  constructor(
    deepResearchCfg: McpServerConfig,
    codexomicsCfg: McpServerConfig,
    registryServers: McpRegistryServerConfig[] = []
  ) {
    this.deepResearch = new McpConnection('Deep Research', deepResearchCfg)
    this.codexomics = new McpConnection('CodeXomics', codexomicsCfg)
    this.reconcileRegistry(registryServers)
  }

  update(
    deepResearchCfg: McpServerConfig,
    codexomicsCfg: McpServerConfig,
    registryServers: McpRegistryServerConfig[] = []
  ): void {
    this.deepResearch.updateConfig(deepResearchCfg)
    this.codexomics.updateConfig(codexomicsCfg)
    this.reconcileRegistry(registryServers)
  }

  private reconcileRegistry(servers: McpRegistryServerConfig[]): void {
    const keep = new Set<string>()
    for (const server of servers) {
      keep.add(server.id)
      const existing = this.registry.get(server.id)
      if (existing) {
        existing.config = server
        existing.connection.updateConfig(server)
      } else {
        this.registry.set(server.id, {
          config: server,
          connection: new McpConnection(server.name, server)
        })
      }
    }
    for (const [id, entry] of this.registry) {
      if (!keep.has(id)) {
        void entry.connection.close()
        this.registry.delete(id)
      }
    }
  }

  listRegistryServers(): McpRegistryServerConfig[] {
    return [...this.registry.values()].map(({ config }) => structuredClone(config))
  }

  private isAgentAllowed(config: McpRegistryServerConfig, role: AgentRole): boolean {
    const allowed = config.allowedAgents?.length ? config.allowedAgents : DEFAULT_ALLOWED_AGENTS
    return allowed.includes(role)
  }

  private isToolAllowed(config: McpRegistryServerConfig, toolName: string): boolean {
    if (!config.allowedTools?.length) return true
    return config.allowedTools.includes(toolName)
  }

  /** Discover all registry tools permitted for `role`. Never throws on a single offline server. */
  async toolsForAgent(role: AgentRole): Promise<AgentMcpTool[]> {
    const entries = [...this.registry.values()].filter(
      ({ config, connection }) => connection.enabled && this.isAgentAllowed(config, role)
    )
    if (!entries.length) return []
    const batches = await Promise.all(entries.map(async ({ config, connection }) => {
      try {
        const tools = await connection.discoveredTools()
        return tools
          .filter((tool) => this.isToolAllowed(config, tool.name))
          .map((tool): AgentMcpTool => ({
            ...tool,
            serverId: config.id,
            serverName: config.name
          }))
      } catch {
        return []
      }
    }))
    return batches.flat()
  }

  /** Discover all registry + built-in MCP tools available to the global Research Assistant. Never throws on a single offline server. */
  async toolsForAssistant(): Promise<AgentMcpTool[]> {
    const sources: Array<{
      serverId: string
      serverName: string
      connection: McpConnection
      allowedTools?: string[]
    }> = []

    if (this.deepResearch.enabled) {
      sources.push({ serverId: 'deepResearch', serverName: 'Deep Research', connection: this.deepResearch })
    }
    if (this.codexomics.enabled) {
      sources.push({ serverId: 'codexomics', serverName: 'CodeXomics', connection: this.codexomics })
    }
    for (const { config, connection } of this.registry.values()) {
      if (connection.enabled) {
        sources.push({
          serverId: config.id,
          serverName: config.name,
          connection,
          allowedTools: config.allowedTools
        })
      }
    }
    if (!sources.length) return []

    const batches = await Promise.all(
      sources.map(async ({ serverId, serverName, connection, allowedTools }) => {
        try {
          const tools = await connection.discoveredTools()
          return tools
            .filter((tool) => !allowedTools?.length || allowedTools.includes(tool.name))
            .map((tool): AgentMcpTool => ({
              ...tool,
              serverId,
              serverName
            }))
        } catch {
          return []
        }
      })
    )
    return batches.flat()
  }

  /** Invoke a built-in or registry MCP tool on behalf of the global Research Assistant. */
  async callAssistantTool(serverId: string, toolName: string, args: Record<string, unknown>): Promise<string> {
    if (serverId === 'deepResearch') {
      if (!this.deepResearch.enabled) throw new Error('MCP server "Deep Research" is not enabled')
      return this.deepResearch.callText(toolName, args)
    }
    if (serverId === 'codexomics') {
      if (!this.codexomics.enabled) throw new Error('MCP server "CodeXomics" is not enabled')
      return this.codexomics.callText(toolName, args)
    }
    const entry = this.registry.get(serverId)
    if (!entry || !entry.connection.enabled) {
      throw new Error(`MCP server "${serverId}" is not available`)
    }
    if (!this.isToolAllowed(entry.config, toolName)) {
      throw new Error(`Tool "${toolName}" is not allowlisted on MCP server "${entry.config.name}"`)
    }
    return entry.connection.callText(toolName, args)
  }

  /** Invoke a registry tool on behalf of `role`, strictly enforcing agent & tool allowlists. */
  async callAgentTool(
    role: AgentRole,
    serverId: string,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<string> {
    const entry = this.registry.get(serverId)
    if (!entry || !entry.connection.enabled) {
      throw new Error(`MCP server "${serverId}" is not available`)
    }
    if (!this.isAgentAllowed(entry.config, role)) {
      throw new Error(`Agent "${role}" is not permitted to use MCP server "${entry.config.name}"`)
    }
    if (!this.isToolAllowed(entry.config, toolName)) {
      throw new Error(`Tool "${toolName}" is not allowlisted on MCP server "${entry.config.name}"`)
    }
    return entry.connection.callText(toolName, args)
  }

  async testRegistryServer(config: McpRegistryServerConfig) {
    const connection = new McpConnection(config.name, config)
    try {
      return { serverId: config.id, ...(await connection.test()) }
    } finally {
      await connection.close()
    }
  }

  async close(): Promise<void> {
    await Promise.all([
      this.deepResearch.close(),
      this.codexomics.close(),
      ...[...this.registry.values()].map(({ connection }) => connection.close())
    ])
  }
}
