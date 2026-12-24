import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Project } from '../src/shared/domain'
import type { RecordResultInput } from '../src/shared/ipc'
import { campaign, design, snapshot } from './fixtures'
import { StrainMcpServer } from '../src/main/mcp/StrainMcpServer'
import type { StrainMcpAdapter } from '../src/main/mcp/StrainMcpTools'

const TOKEN = 'test-access-token-with-32-bytes'
const clients: Client[] = []
let server: StrainMcpServer

function adapter(allowWrite = false) {
  const study = campaign()
  const project: Project = {
    id: 'campaign1', title: 'Test project', productTarget: 'Test product',
    createdAt: 1, updatedAt: 1, folderPath: '/private/project'
  }
  const snap = snapshot()
  snap.designs.push(design())
  const recorded = {
    id: 'result1', campaignId: 'campaign1', designId: 'design1', createdAt: 2,
    outcome: 'confirmed' as const, observations: 'Measured improvement', author: 'MCP client', status: 'recorded' as const
  }
  return {
    listProjects: vi.fn(() => [project]),
    listCampaigns: vi.fn(() => [study]),
    getSnapshot: vi.fn(() => snap),
    searchGlobalKnowledge: vi.fn(() => []),
    literature: { list: vi.fn(async () => []) },
    startNewStudy: vi.fn(async () => study),
    startCampaign: vi.fn(async () => {}),
    pauseCampaign: vi.fn(async () => {}),
    resumeCampaign: vi.fn(async () => {}),
    stopCampaign: vi.fn(async () => {}),
    continueResearch: vi.fn(async () => ({ ok: true, roundId: 'round1', fromCycle: 1, toCycle: 2, started: true, message: 'Started' })),
    recordExperimentalResult: vi.fn(async (_input: RecordResultInput) => recorded),
    runDesignSimulation: vi.fn(async () => ({
      backend: 'core-ts' as const, modelId: 'core', computedAt: 2,
      verdict: 'feasible' as const, essentialityAlerts: [], notes: []
    })),
    allowWrite
  }
}

async function connect(token = TOKEN): Promise<Client> {
  const url = server.getStatus().url
  if (!url) throw new Error(server.getStatus().error ?? 'Server did not start')
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  })
  const client = new Client({ name: 'strain-mcp-test', version: '1.0.0' })
  clients.push(client)
  await client.connect(transport)
  return client
}

beforeEach(async () => {
  server = new StrainMcpServer(adapter())
  await server.configure({ enabled: true, port: 0, accessToken: TOKEN, allowWrite: false })
})

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close().catch(() => {})))
  await server.close()
})

describe('StrainForge AI MCP server', () => {
  it('requires a bearer token and rejects untrusted browser origins', async () => {
    const url = server.getStatus().url!
    const unauthorized = await fetch(url)
    expect(unauthorized.status).toBe(401)

    const wrongOrigin = await fetch(url, {
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'https://attacker.example' }
    })
    expect(wrongOrigin.status).toBe(403)
    await expect(connect('wrong-token')).rejects.toThrow()
  })

  it('does not echo malformed request contents in parse errors', async () => {
    const response = await fetch(server.getStatus().url!, {
      method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` },
      body: 'PRIVATE_FIXTURE_PAYLOAD'
    })
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain('PRIVATE_FIXTURE_PAYLOAD')
  })

  it('discovers and calls read tools through a real MCP HTTP session', async () => {
    const client = await connect()
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name)).toEqual([
      'strain_list_projects', 'strain_get_study', 'strain_search_workspace', 'strain_list_literature'
    ])

    const result = await client.callTool({ name: 'strain_list_projects', arguments: {} })
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toMatchObject({
      studyCount: 1,
      projects: [{ id: 'campaign1', studies: [{ id: 'campaign1', status: 'draft' }] }]
    })
    expect(result.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'text' })]))

    const study = await client.callTool({ name: 'strain_get_study', arguments: { campaignId: 'campaign1' } })
    expect(study.structuredContent).toMatchObject({ counts: { designs: 1 }, designs: [{ id: 'design1' }] })
    expect(server.getStatus()).toMatchObject({ running: true, toolCount: 4 })
  })

  it('names the study each sub-study of a project builds on', async () => {
    const engine = adapter()
    const child = { ...campaign('child1'), projectId: 'campaign1', parentStudyId: 'campaign1' }
    engine.listCampaigns.mockReturnValue([campaign(), child])
    await server.close()

    server = new StrainMcpServer(engine)
    await server.configure({ enabled: true, port: 0, accessToken: TOKEN, allowWrite: false })
    const client = await connect()
    const result = await client.callTool({ name: 'strain_list_projects', arguments: {} })
    expect(result.structuredContent).toMatchObject({
      studyCount: 2,
      projects: [{ id: 'campaign1', studies: [{ id: 'campaign1' }, { id: 'child1', parentStudyId: 'campaign1' }] }]
    })
    // A top-level study carries no parent field at all.
    const { projects } = result.structuredContent as { projects: { studies: Record<string, unknown>[] }[] }
    expect(projects[0].studies[0]).not.toHaveProperty('parentStudyId')
  })

  it('exposes mutation tools only after write access is enabled', async () => {
    const engine = adapter()
    await server.configure({ enabled: true, port: 0, accessToken: TOKEN, allowWrite: false })
    expect(server.getStatus().running).toBe(true)
    await server.close()

    server = new StrainMcpServer(engine)
    await server.configure({ enabled: true, port: 0, accessToken: TOKEN, allowWrite: true })
    const client = await connect()
    const { tools } = await client.listTools()
    expect(tools).toHaveLength(9)

    const result = await client.callTool({
      name: 'strain_record_experiment_result',
      arguments: {
        campaignId: 'campaign1', designId: 'design1', outcome: 'confirmed',
        metric: 'titer', measuredValue: 2.5, baselineValue: 2,
        unit: 'g/L', replicates: 3, observations: 'Measured improvement'
      }
    })
    expect(result.isError).not.toBe(true)
    expect(engine.recordExperimentalResult).toHaveBeenCalledWith(expect.objectContaining({
      campaignId: 'campaign1', designId: 'design1', author: 'MCP client', measuredValue: 2.5
    }))

    await client.callTool({ name: 'strain_control_study', arguments: { campaignId: 'campaign1', action: 'pause' } })
    expect(engine.pauseCampaign).toHaveBeenCalledWith('campaign1')
    expect(server.getStatus()).toMatchObject({ running: true, allowWrite: true, toolCount: 9 })
  })

  it('does not start without a token and stops accepting requests after shutdown', async () => {
    await server.close()
    server = new StrainMcpServer(adapter())
    await server.configure({ enabled: true, port: 0, allowWrite: false })
    expect(server.getStatus()).toMatchObject({ running: false, enabled: true })
    expect(server.getStatus().error).toContain('access token')

    await server.configure({ enabled: true, port: 0, accessToken: TOKEN, allowWrite: false })
    const url = server.getStatus().url!
    await server.close()
    await expect(fetch(url)).rejects.toThrow()
    expect(server.getStatus()).toMatchObject({ running: false, enabled: false })
  })
})
