import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => false } }))
import { McpManager } from '../src/main/mcp/McpManager'
import { gatherToolEvidence } from '../src/main/engine/ToolLoop'
import type { EngineContext } from '../src/main/engine/context'
import { DEFAULT_SETTINGS, type McpRegistryServerConfig } from '../src/shared/domain'
import { mcpRegistryServerSchema } from '../src/shared/validation'
import {
  cleanMcpServerDraft,
  createNewMcpServer,
  parseAllowedToolsText,
  parseArgsText,
  parseEnvText,
  validateMcpServersDraft
} from '../src/renderer/src/views/mcpServerSettings'
import { decryptSettingsSecrets, encryptSettingsSecrets, isEncryptedSecret, type SecretCipher } from '../src/main/memory/SecretStore'

describe('generic MCP registry and controlled tool-use loop (P1.3)', () => {
  it('validates both streamable-http and stdio registry server configurations', () => {
    expect(mcpRegistryServerSchema.safeParse({
      id: 'cobra-local',
      name: 'COBRApy FBA',
      enabled: true,
      transport: 'stdio',
      command: 'python3',
      args: ['-m', 'cobra_mcp'],
      allowedAgents: ['reflection'],
      allowedTools: ['run_fba']
    }).success).toBe(true)

    expect(mcpRegistryServerSchema.safeParse({
      id: 'bad-stdio',
      name: 'Missing command',
      enabled: true,
      transport: 'stdio'
    }).success).toBe(false)

    expect(mcpRegistryServerSchema.safeParse({
      id: 'bad-http',
      name: 'Missing URL',
      enabled: true,
      transport: 'streamable-http'
    }).success).toBe(false)
  })

  it('encrypts and decrypts accessTokens on registry servers via SecretStore', () => {
    const cipher: SecretCipher = {
      available: true,
      encrypt: (p) => Buffer.from(`enc:${p}`).toString('base64'),
      decrypt: (e) => Buffer.from(e, 'base64').toString('utf8').replace(/^enc:/, '')
    }
    const settings = structuredClone(DEFAULT_SETTINGS)
    settings.mcp.servers = [{
      id: 'eln',
      name: 'Lab ELN',
      enabled: true,
      transport: 'streamable-http',
      url: 'https://eln.example.com/mcp',
      accessToken: 'registry-secret-token'
    }]
    const sealed = encryptSettingsSecrets(settings, cipher)
    expect(isEncryptedSecret(sealed.mcp.servers?.[0].accessToken)).toBe(true)
    const opened = decryptSettingsSecrets(sealed, cipher)
    expect(opened.mcp.servers?.[0].accessToken).toBe('registry-secret-token')
  })

  it('enforces per-agent and per-tool allowlists in McpManager', async () => {
    const server: McpRegistryServerConfig = {
      id: 'sim',
      name: 'FBA Server',
      enabled: true,
      transport: 'streamable-http',
      url: 'http://127.0.0.1:9999/mcp',
      allowedAgents: ['reflection'],
      allowedTools: ['run_fba']
    }
    const manager = new McpManager(
      { enabled: false, url: '' },
      { enabled: false, url: '' },
      [server]
    )
    // Stub the internal connection so no real socket is opened.
    const entry = (manager as any).registry.get('sim')
    entry.connection.discoveredTools = vi.fn().mockResolvedValue([
      { name: 'run_fba', description: 'Run FBA simulation' },
      { name: 'delete_all', description: 'Dangerous tool' }
    ])
    entry.connection.callText = vi.fn().mockResolvedValue('growth=0.82, yield=0.41')

    expect(await manager.toolsForAgent('generation')).toEqual([])
    expect((await manager.toolsForAgent('reflection')).map((t) => t.name)).toEqual(['run_fba'])

    await expect(manager.callAgentTool('generation', 'sim', 'run_fba', {})).rejects.toThrow('not permitted')
    await expect(manager.callAgentTool('reflection', 'sim', 'delete_all', {})).rejects.toThrow('not allowlisted')
    expect(await manager.callAgentTool('reflection', 'sim', 'run_fba', { knockout: 'ldhA' }))
      .toBe('growth=0.82, yield=0.41')
    await manager.close()
  })

  it('issues zero LLM calls when no registry tools exist and executes bounded ReAct calls when available', async () => {
    const complete = vi.fn()
    const emptyManager = new McpManager({ enabled: false, url: '' }, { enabled: false, url: '' }, [])
    const emptyCtx = { llm: { complete }, mcp: emptyManager, log: vi.fn() } as unknown as EngineContext
    expect(await gatherToolEvidence(emptyCtx, 'c1', 'reflection', 'Review design')).toBeUndefined()
    expect(complete).not.toHaveBeenCalled()

    // With a permitted registry tool, runs the bounded tool loop and returns observations.
    const mcp = {
      toolsForAgent: vi.fn().mockResolvedValue([
        { serverId: 'sim', serverName: 'FBA', name: 'run_fba', description: 'Simulate flux' }
      ]),
      callAgentTool: vi.fn().mockResolvedValue('Predicted max yield: 0.48 g/g')
    }
    complete.mockResolvedValueOnce({
      text: JSON.stringify({
        done: true,
        toolCalls: [{ serverId: 'sim', tool: 'run_fba', arguments: { gene: 'ldhA' } }]
      }),
      model: 'test',
      usage: { inputTokens: 10, outputTokens: 10 }
    })
    const ctx = { llm: { complete }, mcp, log: vi.fn() } as unknown as EngineContext
    const evidence = await gatherToolEvidence(ctx, 'c1', 'reflection', 'Check ldhA knockout')
    expect(mcp.callAgentTool).toHaveBeenCalledWith('reflection', 'sim', 'run_fba', { gene: 'ldhA' })
    expect(evidence).toContain('[sim/run_fba] Predicted max yield: 0.48 g/g')
  })

  it('creates, parses, cleans, and validates custom MCP server drafts for the Settings UI', () => {
    const created = createNewMcpServer([], 'MCP Server')
    expect(created.name).toBe('MCP Server 1')
    expect(created.transport).toBe('streamable-http')
    expect(validateMcpServersDraft([created])).not.toBeNull()

    const httpServer = cleanMcpServerDraft({
      ...created,
      name: '  Lab ELN  ',
      url: ' https://eln.example.com/mcp ',
      accessToken: '  secret  ',
      allowedTools: parseAllowedToolsText('search_eln, fetch_entry, search_eln')
    })
    expect(httpServer).toMatchObject({
      name: 'Lab ELN',
      url: 'https://eln.example.com/mcp',
      accessToken: 'secret',
      allowedTools: ['search_eln', 'fetch_entry']
    })
    expect(validateMcpServersDraft([httpServer])).toBeNull()

    const stdioServer = cleanMcpServerDraft({
      id: 'local_fba',
      name: 'COBRApy FBA',
      enabled: true,
      transport: 'stdio',
      command: ' python3 ',
      args: parseArgsText(' -m \n cobra_mcp \n'),
      env: parseEnvText('# comment\nSOLVER=glpk\nTIMEOUT=30\n')
    })
    expect(stdioServer).toEqual({
      id: 'local_fba',
      name: 'COBRApy FBA',
      enabled: true,
      transport: 'stdio',
      command: 'python3',
      args: ['-m', 'cobra_mcp'],
      env: { SOLVER: 'glpk', TIMEOUT: '30' }
    })
    expect(validateMcpServersDraft([httpServer, stdioServer])).toBeNull()
  })
})
