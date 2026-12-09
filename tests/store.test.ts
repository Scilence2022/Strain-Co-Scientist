import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import { campaign, snapshot, deferred } from './fixtures'
import { settingsSchema } from '../src/shared/validation'
import { resolveModelRef } from '../src/main/llm/ModelRouter'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { Store } from '../src/main/memory/Store'
import { isEncryptedSecret, type SecretCipher } from '../src/main/memory/SecretStore'

const testCipher: SecretCipher = {
  available: true,
  encrypt: (plain) => Buffer.from(`sealed:${plain}`, 'utf8').toString('base64'),
  decrypt: (encoded) => {
    const raw = Buffer.from(encoded, 'base64').toString('utf8')
    if (!raw.startsWith('sealed:')) throw new Error('corrupt ciphertext')
    return raw.slice('sealed:'.length)
  }
}

const roots: string[] = []
const stores: Store[] = []
async function create() {
  const root = await mkdtemp(join(tmpdir(), 'strain-store-'))
  roots.push(root)
  const store = new Store(root, testCipher)
  stores.push(store)
  return { store, root }
}
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(stores.splice(0).map((store) => store.flush()))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('persistent memory', () => {
  it('serializes overlapping flushes and preserves the latest update', async () => {
    const { store, root } = await create()
    store.upsertCampaign(campaign())
    const original = fs.writeFile.bind(fs)
    const entered = deferred<void>()
    const release = deferred<void>()
    vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (...args: Parameters<typeof fs.writeFile>) => {
      entered.resolve()
      await release.promise
      return original(...args)
    })
    const first = store.flush()
    await entered.promise
    store.upsertCampaign({ ...campaign(), title: 'Newest title' })
    const second = store.flush()
    release.resolve()
    await Promise.all([first, second])
    const dir = join(root, 'campaigns', 'campaign1')
    expect(JSON.parse(await readFile(join(dir, 'snapshot.json'), 'utf8')).campaign.title).toBe('Newest title')
    expect(await readdir(dir)).toEqual(['snapshot.json'])
  })

  it('retains dirty snapshots after a failed write and retries successfully', async () => {
    const { store, root } = await create()
    store.upsertCampaign(campaign())
    vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(new Error('Disk full'))
    await expect(store.flush()).rejects.toThrow('Disk full')
    await store.flush()
    expect(JSON.parse(await readFile(join(root, 'campaigns/campaign1/snapshot.json'), 'utf8')).campaign.id).toBe('campaign1')
  })

  it('does not recreate a campaign deleted during a flush', async () => {
    const { store, root } = await create()
    store.upsertCampaign(campaign())
    await Promise.all([store.flush(), store.deleteCampaign('campaign1')])
    expect(await readdir(join(root, 'campaigns'))).toEqual([])
  })

  it('keeps a campaign available when filesystem deletion fails', async () => {
    const { store } = await create()
    store.upsertCampaign(campaign())
    await store.flush()
    vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('Permission denied'))
    await expect(store.deleteCampaign('campaign1')).rejects.toThrow('Permission denied')
    expect(store.getSnapshot('campaign1')).not.toBeNull()
  })

  it('serializes settings and returns defensive copies', async () => {
    const { store } = await create()
    const first = store.getSettings()
    first.run.concurrency = 7
    expect(store.getSettings().run.concurrency).toBe(3)
    const second = store.getSettings()
    second.run.concurrency = 2
    await Promise.all([store.saveSettings(first), store.saveSettings(second)])
    expect(store.getSettings().run.concurrency).toBe(2)
    second.run.concurrency = 9
    expect(store.getSettings().run.concurrency).toBe(2)
  })

  it('persists the selected interface locale across reloads', async () => {
    const { store, root } = await create()
    const settings = store.getSettings()
    settings.ui.locale = 'zh-CN'
    await store.saveSettings(settings)

    const reopened = new Store(root)
    stores.push(reopened)
    expect(reopened.getSettings().ui.locale).toBe('zh-CN')
  })

  it('tolerates settings files written before the locale was persisted', async () => {
    const { store, root } = await create()
    const legacy = store.getSettings()
    delete legacy.ui.locale
    await writeFile(join(root, 'settings.json'), JSON.stringify(legacy))

    const reopened = new Store(root)
    stores.push(reopened)
    expect(reopened.getSettings().ui.locale).toBeUndefined()
  })

  it('keeps the previous settings when saving fails', async () => {
    const { store } = await create()
    const settings = store.getSettings()
    settings.run.concurrency = 8
    vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(new Error('Read-only disk'))
    await expect(store.saveSettings(settings)).rejects.toThrow()
    expect(store.getSettings().run.concurrency).toBe(3)
  })

  it('restores saved model options and routes only through the selected model', async () => {
    const { store, root } = await create()
    const oldSettings = store.getSettings()
    const active = { provider: 'local', model: 'active-model' } as const
    oldSettings.llm.overrides.reflection = active
    await writeFile(join(root, 'settings.json'), JSON.stringify(oldSettings))
    const migrated = new Store(root)
    stores.push(migrated)
    const next = migrated.getSettings()
    expect(resolveModelRef('reflection', next)).toEqual(active)
    next.llm.modelPresets = {
      reflection: [active, { provider: 'anthropic', model: 'other-model' }],
      ranking: [{ provider: 'local', model: 'saved-ranking-model' }]
    }
    expect(settingsSchema.safeParse(next).success).toBe(true)
    await migrated.saveSettings(next)

    const reopened = new Store(root)
    stores.push(reopened)
    const saved = reopened.getSettings()
    expect(saved.llm.modelPresets).toEqual(next.llm.modelPresets)
    expect(resolveModelRef('reflection', saved)).toEqual(active)
    expect(resolveModelRef('ranking', saved)).toEqual(next.llm.tiers.fastTier)
  })

  it('persists named key settings and their model references across reloads', async () => {
    const { store, root } = await create()
    const settings = store.getSettings()
    const profileId = '90159352-a284-4516-9b5d-5b15ae7616da'
    settings.llm.providers.zhongkeyu = {
      enabled: true, apiKey: 'default-key', fetchedModels: ['default-model'], timeoutSeconds: 180,
      profiles: {
        [profileId]: {
          name: 'Other account', apiKey: 'other-key', timeoutSeconds: 240,
          fetchedModels: ['other-model', 'shared-model'], selectedModels: ['other-model']
        }
      }
    }
    const named = { provider: 'zhongkeyu', profileId, model: 'other-model' } as const
    settings.llm.tiers.highTier = named
    settings.llm.tiers.fastTier = { provider: 'zhongkeyu', model: 'default-model' }
    settings.llm.overrides.ranking = named
    settings.llm.modelPresets = { ranking: [settings.llm.tiers.fastTier, named] }
    expect(settingsSchema.safeParse(settings).success).toBe(true)
    await store.saveSettings(settings)

    const reopened = new Store(root, testCipher)
    stores.push(reopened)
    expect(reopened.getSettings()).toEqual(settings)
  })

  it('persists per-step concurrency and worker lists across reloads while tolerating legacy files', async () => {
    const { store, root } = await create()
    const settings = store.getSettings()
    settings.run.concurrency = 6
    settings.run.stepConcurrency = { generation: 4, ranking: 2 }
    settings.run.stepWorkers = {
      generation: [
        { id: '11111111-1111-4111-8111-111111111111', model: { provider: 'anthropic', model: 'claude-opus-4-8' } },
        { id: '22222222-2222-4222-8222-222222222222', model: { provider: 'openai', model: 'gpt-4o' } }
      ],
      ranking: [
        { id: '33333333-3333-4333-8333-333333333333', model: { provider: 'deepseek', model: 'deepseek-chat' }, weight: 2 }
      ]
    }
    await store.saveSettings(settings)

    const reopened = new Store(root)
    stores.push(reopened)
    expect(reopened.getSettings().run).toEqual(settings.run)

    const legacy = store.getSettings()
    delete legacy.run.stepConcurrency
    delete legacy.run.stepWorkers
    await writeFile(join(root, 'settings.json'), JSON.stringify(legacy))
    const migrated = new Store(root)
    stores.push(migrated)
    expect(migrated.getSettings().run).toEqual({ concurrency: 6 })
  })

  it('recovers interrupted campaigns and old snapshots', async () => {
    const { root } = await create()
    const snap = snapshot()
    snap.campaign.status = 'running'
    snap.tasks.push({ id: 'task1', campaignId: 'campaign1', agent: 'generation', label: 'Interrupted', state: 'running', cycle: 1, createdAt: 1 })
    const { results, calibration, ...legacy } = snap
    await mkdir(join(root, 'campaigns/campaign1'), { recursive: true })
    await writeFile(join(root, 'campaigns/campaign1/snapshot.json'), JSON.stringify(legacy))
    const recovered = new Store(root)
    stores.push(recovered)
    expect(recovered.getSnapshot('campaign1')).toMatchObject({ campaign: { status: 'paused' }, tasks: [{ state: 'cancelled' }], results: [], calibration: [] })
    await recovered.flush()
    expect(JSON.parse(await readFile(join(root, 'campaigns/campaign1/snapshot.json'), 'utf8')).campaign.status).toBe('paused')
  })

  it('rejects identifiers that could escape the data directory', async () => {
    const { store } = await create()
    expect(() => store.upsertCampaign(campaign('../escape'))).toThrow('Invalid campaign id')
    await expect(store.deleteCampaign('../escape')).rejects.toThrow('Invalid campaign id')
  })

  it('encrypts provider keys and MCP tokens on disk while returning plaintext in memory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strain-store-'))
    roots.push(root)
    const store = new Store(root, testCipher)
    stores.push(store)
    const settings = store.getSettings()
    const profileId = '90159352-a284-4516-9b5d-5b15ae7616da'
    settings.llm.providers.anthropic = {
      enabled: true,
      apiKey: 'sk-ant-primary',
      profiles: { [profileId]: { name: 'Secondary', apiKey: 'sk-ant-secondary' } }
    }
    settings.mcp.deepResearch.accessToken = 'mcp-secret-token'
    settings.mcpServer = { enabled: true, port: 4321, allowWrite: false, accessToken: 'strain-mcp-secret-token' }
    await store.saveSettings(settings)

    const rawOnDisk = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'))
    expect(isEncryptedSecret(rawOnDisk.llm.providers.anthropic.apiKey)).toBe(true)
    expect(rawOnDisk.llm.providers.anthropic.apiKey).not.toContain('sk-ant-primary')
    expect(isEncryptedSecret(rawOnDisk.llm.providers.anthropic.profiles[profileId].apiKey)).toBe(true)
    expect(isEncryptedSecret(rawOnDisk.mcp.deepResearch.accessToken)).toBe(true)
    expect(isEncryptedSecret(rawOnDisk.mcpServer.accessToken)).toBe(true)
    expect(rawOnDisk.mcpServer.accessToken).not.toContain('strain-mcp-secret-token')

    const reopened = new Store(root, testCipher)
    stores.push(reopened)
    expect(reopened.getSettings().llm.providers.anthropic?.apiKey).toBe('sk-ant-primary')
    expect(reopened.getSettings().llm.providers.anthropic?.profiles?.[profileId].apiKey).toBe('sk-ant-secondary')
    expect(reopened.getSettings().mcp.deepResearch.accessToken).toBe('mcp-secret-token')
    expect(reopened.getSettings().mcpServer).toEqual(settings.mcpServer)

    // Do not expose or erase locked credentials when saving an unrelated setting.
    const unavailableCipher: SecretCipher = { available: false, encrypt: () => '', decrypt: () => '' }
    const locked = new Store(root, unavailableCipher)
    stores.push(locked)
    expect(locked.getSettings().llm.providers.anthropic?.apiKey).toBe('')
    const lockedSettings = locked.getSettings()
    lockedSettings.ui.locale = 'zh-CN'
    await locked.saveSettings(lockedSettings)
    const unlocked = new Store(root, testCipher)
    stores.push(unlocked)
    expect(unlocked.getSettings().llm.providers.anthropic).toEqual(settings.llm.providers.anthropic)
    expect(unlocked.getSettings().mcpServer).toEqual(settings.mcpServer)
    expect(unlocked.getSettings().ui.locale).toBe('zh-CN')
  })

  it('keeps new credentials session-only when secure storage is unavailable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strain-store-'))
    roots.push(root)
    const unavailableCipher: SecretCipher = { available: false, encrypt: vi.fn(), decrypt: vi.fn() }
    const store = new Store(root, unavailableCipher)
    stores.push(store)
    const settings = store.getSettings()
    settings.llm.providers.anthropic = { enabled: true, apiKey: 'session-only-key' }
    settings.mcp.deepResearch.accessToken = 'session-only-token'
    expect((await store.saveSettings(settings)).llm.providers.anthropic?.apiKey).toBe('session-only-key')
    expect(await readFile(join(root, 'settings.json'), 'utf8')).not.toContain('session-only-')
    expect(unavailableCipher.encrypt).not.toHaveBeenCalled()
  })

  it('does not downgrade to plaintext or replace settings when encryption throws', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strain-store-'))
    roots.push(root)
    const store = new Store(root, { ...testCipher, encrypt: () => { throw new Error('locked') } })
    stores.push(store)
    const settings = store.getSettings()
    await store.saveSettings(settings)
    const before = await readFile(join(root, 'settings.json'), 'utf8')
    settings.llm.providers.anthropic = { enabled: true, apiKey: 'not-persisted' }
    await expect(store.saveSettings(settings)).rejects.toThrow('Could not save credentials securely')
    expect(store.getSettings().llm.providers.anthropic?.apiKey).toBe('')
    expect(await readFile(join(root, 'settings.json'), 'utf8')).toBe(before)
  })

  it('migrates legacy plaintext settings on reload and encrypts them on the next save', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strain-store-'))
    roots.push(root)
    const plainStore = new Store(root, { available: false, encrypt: () => '', decrypt: () => '' })
    stores.push(plainStore)
    const settings = plainStore.getSettings()
    settings.llm.providers.anthropic = { enabled: true, apiKey: 'legacy-plain-key' }
    await writeFile(join(root, 'settings.json'), JSON.stringify(settings))

    const encryptedStore = new Store(root, testCipher)
    stores.push(encryptedStore)
    expect(encryptedStore.getSettings().llm.providers.anthropic?.apiKey).toBe('legacy-plain-key')
    await encryptedStore.saveSettings(encryptedStore.getSettings())
    const rawOnDisk = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'))
    expect(isEncryptedSecret(rawOnDisk.llm.providers.anthropic.apiKey)).toBe(true)
  })

  it('accumulates and persists campaign token usage across reloads', async () => {
    const { store, root } = await create()
    store.upsertCampaign(campaign())
    store.recordUsage('campaign1', 'generation', { inputTokens: 1200, outputTokens: 400, cacheReadTokens: 600, cacheCreationTokens: 100 })
    store.recordUsage('campaign1', 'ranking', { inputTokens: 500, outputTokens: 200 })
    await store.flush()

    const reopened = new Store(root)
    stores.push(reopened)
    expect(reopened.getUsage('campaign1')).toEqual({
      inputTokens: 1700,
      outputTokens: 600,
      cacheReadTokens: 600,
      cacheCreationTokens: 100,
      calls: 2,
      byAgent: {
        generation: { inputTokens: 1200, outputTokens: 400, cacheReadTokens: 600, cacheCreationTokens: 100, calls: 1 },
        ranking: { inputTokens: 500, outputTokens: 200, cacheReadTokens: 0, cacheCreationTokens: 0, calls: 1 }
      }
    })
  })
})
