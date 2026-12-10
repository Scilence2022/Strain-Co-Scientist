import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/shared/domain'
import { campaignInputSchema, ipcArguments, settingsSchema, tournamentConfigSchema } from '../src/shared/validation'
import { campaign } from './fixtures'

describe('IPC input validation', () => {
  it('accepts current defaults and a valid campaign', () => {
    expect(settingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true)
    expect(campaignInputSchema.safeParse(campaign()).success).toBe(true)
  })

  it.each([0, -1, 1.5, NaN, Infinity, 100])('rejects invalid concurrency %s', (concurrency) => {
    const settings = structuredClone(DEFAULT_SETTINGS)
    settings.run.concurrency = concurrency
    expect(settingsSchema.safeParse(settings).success).toBe(false)
  })

  it('validates per-step concurrency and worker configurations', () => {
    const valid = structuredClone(DEFAULT_SETTINGS)
    valid.run.concurrency = 4
    valid.run.stepConcurrency = { generation: 4, reflection: 2 }
    valid.run.stepWorkers = {
      generation: [{ id: '90159352-a284-4516-9b5d-5b15ae7616da', model: { provider: 'anthropic', model: 'claude-opus-4-8' } }],
      reflection: [{ id: '90159352-a284-4516-9b5d-5b15ae7616db', model: { provider: 'openai', model: 'gpt-4o' }, weight: 1.5 }]
    }
    expect(settingsSchema.safeParse(valid).success).toBe(true)

    const exceedsGlobal = structuredClone(valid)
    exceedsGlobal.run.concurrency = 3
    exceedsGlobal.run.stepConcurrency = { generation: 4, reflection: 2 }
    expect(settingsSchema.safeParse(exceedsGlobal).success).toBe(false)

    const badStepConcurrency = structuredClone(valid)
    badStepConcurrency.run.stepConcurrency = { generation: 0 }
    expect(settingsSchema.safeParse(badStepConcurrency).success).toBe(false)

    const badStepKey = structuredClone(valid)
    badStepKey.run.stepConcurrency = { supervisor: 2 } as never
    expect(settingsSchema.safeParse(badStepKey).success).toBe(false)

    const badWorkerWeight = structuredClone(valid)
    badWorkerWeight.run.stepWorkers!.reflection![0].weight = 0
    expect(settingsSchema.safeParse(badWorkerWeight).success).toBe(false)

    const emptyWorkerModel = structuredClone(valid)
    emptyWorkerModel.run.stepWorkers!.generation![0].model.model = '   '
    expect(settingsSchema.safeParse(emptyWorkerModel).success).toBe(false)
  })

  it('accepts only supported interface locales', () => {
    const settings = structuredClone(DEFAULT_SETTINGS)
    settings.ui.locale = 'zh-CN'
    expect(settingsSchema.safeParse(settings).success).toBe(true)
    settings.ui.locale = 'fr' as never
    expect(settingsSchema.safeParse(settings).success).toBe(false)
  })

  it('rejects invalid budgets, custom hosts and empty goals', () => {
    const c = campaign()
    c.computeBudget.maxCycles = 0
    expect(campaignInputSchema.safeParse(c).success).toBe(false)
    expect(campaignInputSchema.safeParse({ ...campaign(), goal: '  ' }).success).toBe(false)
    // A study brings no host of its own: it shares its project's. A custom host given to a project's plan needs a name.
    expect(campaignInputSchema.safeParse({ ...campaign(), host: { preset: 'custom' } }).success).toBe(true)
    const decision = ipcArguments.updateEngineeringPlan
    expect(decision.safeParse(['project1', { action: 'set-host', host: { preset: 'custom' } }]).success).toBe(false)
    expect(decision.safeParse(['project1', { action: 'set-host', host: { preset: 'custom', customName: 'Soil isolate' } }]).success).toBe(true)
  })

  it('validates the exposed MCP server port and access token', () => {
    const settings = structuredClone(DEFAULT_SETTINGS)
    settings.mcpServer = { enabled: true, port: 3927, allowWrite: false, accessToken: 'a-secure-access-token' }
    expect(settingsSchema.safeParse(settings).success).toBe(true)
    settings.mcpServer.port = 80
    expect(settingsSchema.safeParse(settings).success).toBe(false)
    settings.mcpServer.port = 3927
    settings.mcpServer.accessToken = 'short'
    expect(settingsSchema.safeParse(settings).success).toBe(false)
  })

  it('rejects all-zero scoring weights', () => {
    const config = campaign().tournamentConfig
    for (const key of Object.keys(config.weights)) config.weights[key as keyof typeof config.weights] = 0
    expect(tournamentConfigSchema.safeParse(config).success).toBe(false)
  })

  it.each(['../escape', '/tmp/data', '', 'a/b'])('rejects unsafe identifiers %s', (id) => {
    expect(ipcArguments.deleteCampaign.safeParse([id]).success).toBe(false)
  })

  it('rejects nonfinite measurements and fractional replicate counts', () => {
    const input = { campaignId: 'campaign1', designId: 'design1', outcome: 'confirmed', observations: 'Test observation' }
    expect(ipcArguments.recordExperimentalResult.safeParse([{ ...input, measuredValue: Infinity }]).success).toBe(false)
    expect(ipcArguments.recordExperimentalResult.safeParse([{ ...input, replicates: 1.5 }]).success).toBe(false)
  })

  it('requires both reaction sides and trims and deduplicates participant names', () => {
    const reaction = { name: 'Conversion', reactants: [' A ', 'A'], products: ['B'], reversible: true }
    const args = ipcArguments.updateEngineeringPlan
    const decision = { action: 'set-pathway-reactions', optionId: 'route1', reactions: [reaction] }
    const [, parsed] = args.parse(['campaign1', decision])
    if (parsed.action !== 'set-pathway-reactions') throw new Error('Unexpected decision')
    expect(parsed.reactions[0].reactants).toEqual(['A'])
    expect(args.safeParse(['campaign1', { ...decision, reactions: [{ ...reaction, products: [' '] }] }]).success).toBe(false)
    expect(args.safeParse(['campaign1', { ...decision, reactions: [] }]).success).toBe(true)
  })

  it.each(['file:///etc/passwd', 'javascript:alert(1)', 'http://user:secret@localhost'])('rejects unsafe server URLs %s', (url) => {
    const settings = structuredClone(DEFAULT_SETTINGS)
    settings.mcp.deepResearch = { enabled: true, url }
    expect(settingsSchema.safeParse(settings).success).toBe(false)
  })
})
