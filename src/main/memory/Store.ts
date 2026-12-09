/**
 * Persistent context memory.
 *
 * Mirrors the paper's "persistent context memory" component: it stores and
 * retrieves the full state of every campaign (designs, reviews, tournament,
 * statistics, tasks, events) so long-horizon reasoning survives restarts.
 *
 * Backed by atomic JSON files under Electron's userData directory. An
 * in-memory cache front-runs reads; writes are debounced and flushed
 * atomically (temp file + rename). The repository surface is deliberately
 * narrow so it could later be swapped for SQLite without touching callers.
 */
import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  ActivityEvent,
  AgentRole,
  AppSettings,
  AssistantEffort,
  AssistantPlannerMode,
  AssistantResponseStyle,
  AssistantSettings,
  CalibrationProfile,
  Campaign,
  CampaignSnapshot,
  ExperimentalResult,
  LLMProvider,
  Match,
  MetaReview,
  ModelRef,
  ProviderAccountConfig,
  Review,
  StrainDesign,
  StrainInstance,
  SystemStatistics,
  TaskRecord,
  UsageCounter,
  UsageTotals
} from '@shared/domain'
import {
  DEFAULT_ASSISTANT_SETTINGS,
  DEFAULT_SETTINGS,
  emptyUsageCounter,
  emptyUsageTotals,
  evidenceGradeFor
} from '@shared/domain'
import {
  completionTimeoutSchema,
  modelPresetsSchema,
  providerProfilesSchema,
  settingsSchema,
  stepConcurrencySchema,
  stepWorkersSchema
} from '@shared/validation'
import {
  decryptSettingsSecrets,
  electronSecretCipher,
  encryptSettingsSecrets,
  type SecretCipher
} from './SecretStore'
import { SqliteStorage, legacyConversationId } from './SqliteStorage'
import {
  CHAT_ALL_SCOPES,
  CHAT_WORKSPACE_SCOPE,
  deriveConversationTitle,
  type ChatConversation,
  type ChatMessage,
  type ListChatConversationsOptions
} from '@shared/chat'
import type { GlobalSearchHit } from '@shared/ipc'
import type { KnowledgeEntry } from '@shared/knowledge'

const MAX_EVENTS = 2000

function emptySnapshot(campaign: Campaign): CampaignSnapshot {
  return {
    campaign,
    designs: [],
    reviews: [],
    matches: [],
    metaReviews: [],
    statistics: [],
    tasks: [],
    events: [],
    results: [],
    strains: [],
    calibration: [],
    usage: emptyUsageTotals()
  }
}

function normalizeUsageCounter(raw: Partial<UsageCounter> | undefined): UsageCounter {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  return {
    inputTokens: num(raw?.inputTokens),
    outputTokens: num(raw?.outputTokens),
    cacheReadTokens: num(raw?.cacheReadTokens),
    cacheCreationTokens: num(raw?.cacheCreationTokens),
    calls: num(raw?.calls)
  }
}

function normalizeUsageTotals(raw: Partial<UsageTotals> | undefined): UsageTotals {
  const base = normalizeUsageCounter(raw)
  const byAgent: Partial<Record<AgentRole, UsageCounter>> = {}
  if (raw?.byAgent && typeof raw.byAgent === 'object') {
    for (const [role, counter] of Object.entries(raw.byAgent)) {
      if (counter && typeof counter === 'object') {
        byAgent[role as AgentRole] = normalizeUsageCounter(counter)
      }
    }
  }
  return { ...base, byAgent }
}

/**
 * Backfill collections added after a snapshot was first written. `loadAll` casts
 * persisted JSON straight to CampaignSnapshot (no schema migration), so older
 * stores lack `results`/`calibration`/`usage`; without this they'd be `undefined`
 * and every reader would have to guard. Also recomputes each design's cached
 * evidence grade from its results so the comparators stay authoritative even if
 * the cache was written by an older build.
 */
function normalizeSnapshot(snap: CampaignSnapshot): CampaignSnapshot {
  for (const key of ['designs', 'reviews', 'matches', 'metaReviews', 'statistics', 'tasks', 'events', 'results', 'strains', 'calibration'] as const) {
    if (!Array.isArray(snap[key])) (snap[key] as unknown as unknown[]) = []
  }
  snap.usage = normalizeUsageTotals(snap.usage)
  for (const d of snap.designs) {
    d.evidence = evidenceGradeFor(snap.results.filter((r) => r.designId === d.id))
  }
  return snap
}

export class Store {
  private root: string
  private campaignsDir: string
  private chatDir: string
  private settingsPath: string
  private cache = new Map<string, CampaignSnapshot>()
  private chatFallbackCache = new Map<string, ChatMessage[]>()
  private chatConvFallbackCache: Map<string, ChatConversation> | null = null
  private dirty = new Set<string>()
  private flushTimer: NodeJS.Timeout | null = null
  private settings: AppSettings = structuredClone(DEFAULT_SETTINGS)
  private writes: Promise<unknown> = Promise.resolve()
  private cipher: SecretCipher
  private sqlite: SqliteStorage | null

  constructor(rootOverride?: string, cipher: SecretCipher = electronSecretCipher()) {
    this.cipher = cipher
    this.root = rootOverride ?? join(app.getPath('userData'), 'data')
    this.campaignsDir = join(this.root, 'campaigns')
    this.chatDir = join(this.root, 'chat')
    this.settingsPath = join(this.root, 'settings.json')
    mkdirSync(this.campaignsDir, { recursive: true })
    this.sqlite = SqliteStorage.open(this.root)
    this.loadAll()
  }

  /** Whether the embedded SQLite (WAL + FTS5) backend is active. */
  get sqliteEnabled(): boolean {
    return this.sqlite !== null
  }

  /** Absolute path to the local application data root. */
  get dataDirectory(): string {
    return this.root
  }

  /** Whether OS keychain credential encryption (`safeStorage`) is active. */
  get credentialEncryptionAvailable(): boolean {
    return this.cipher.available
  }

  async getStorageStats(): Promise<{
    campaignCount: number
    ftsIndexedRows: number
    diskUsage: { sqliteBytes: number; campaignsBytes: number; totalBytes: number }
  }> {
    const sqliteFiles = ['strain-co-scientist.db', 'strain-co-scientist.db-wal', 'strain-co-scientist.db-shm']
    const [sqliteSizes, campaignsBytes, totalBytes] = await Promise.all([
      Promise.all(sqliteFiles.map((name) => safeFileSize(join(this.root, name)))),
      dirSizeBytes(this.campaignsDir),
      dirSizeBytes(this.root)
    ])
    const sqliteBytes = sqliteSizes.reduce((sum, n) => sum + n, 0)
    return {
      campaignCount: this.cache.size,
      ftsIndexedRows: this.sqlite?.ftsRowCount() ?? 0,
      diskUsage: { sqliteBytes, campaignsBytes, totalBytes }
    }
  }

  async compactDatabase(): Promise<{ ok: boolean; beforeBytes: number; afterBytes: number; message: string }> {
    const sqliteFiles = ['strain-co-scientist.db', 'strain-co-scientist.db-wal', 'strain-co-scientist.db-shm']
    const measure = async () =>
      (await Promise.all(sqliteFiles.map((name) => safeFileSize(join(this.root, name))))).reduce((a, b) => a + b, 0)

    if (!this.sqlite) {
      return { ok: false, beforeBytes: 0, afterBytes: 0, message: 'SQLite storage is not active in this runtime.' }
    }
    await this.flush()
    return this.enqueue(async () => {
      const beforeBytes = await measure()
      this.sqlite!.compact()
      const afterBytes = await measure()
      return {
        ok: true,
        beforeBytes,
        afterBytes,
        message: `Compacted SQLite database (${formatBytesShort(beforeBytes)} → ${formatBytesShort(afterBytes)}).`
      }
    })
  }

  async rebuildSearchIndex(
    loadProjectEntries: (campaignId: string) => Promise<KnowledgeEntry[]>,
    loadSharedEntries: () => Promise<KnowledgeEntry[]>
  ): Promise<{
    ok: boolean
    campaignsIndexed: number
    knowledgeEntriesIndexed: number
    totalIndexedRows: number
    message: string
  }> {
    if (!this.sqlite) {
      return {
        ok: false,
        campaignsIndexed: 0,
        knowledgeEntriesIndexed: 0,
        totalIndexedRows: 0,
        message: 'SQLite FTS5 storage is not active in this runtime.'
      }
    }
    await this.flush()
    const snapshots = Array.from(this.cache.values())
    const projectEntryLists = await Promise.all(
      snapshots.map(async (snap) => ({
        snap,
        entries: await loadProjectEntries(snap.campaign.id).catch(() => [] as KnowledgeEntry[])
      }))
    )
    const sharedEntries = await loadSharedEntries().catch(() => [] as KnowledgeEntry[])

    return this.enqueue(async () => {
      this.sqlite!.clearSearchIndex()
      let knowledgeEntriesIndexed = 0
      for (const { snap, entries } of projectEntryLists) {
        this.sqlite!.upsertCampaignSnapshot(snap)
        if (entries.length) {
          this.sqlite!.syncKnowledgeEntries('project', snap.campaign.id, snap.campaign.title, entries)
          knowledgeEntriesIndexed += entries.length
        }
      }
      if (sharedEntries.length) {
        this.sqlite!.syncKnowledgeEntries('shared', '__shared__', 'Shared knowledge', sharedEntries)
        knowledgeEntriesIndexed += sharedEntries.length
      }
      const totalIndexedRows = this.sqlite!.ftsRowCount()
      return {
        ok: true,
        campaignsIndexed: snapshots.length,
        knowledgeEntriesIndexed,
        totalIndexedRows,
        message: `Rebuilt FTS5 index across ${snapshots.length} project(s) and ${knowledgeEntriesIndexed} knowledge entries (${totalIndexedRows} indexed rows).`
      }
    })
  }

  // -- Settings -------------------------------------------------------------

  getSettings(): AppSettings {
    return structuredClone(this.settings)
  }

  async saveSettings(settings: AppSettings): Promise<AppSettings> {
    const copy = structuredClone(settings)
    const onDisk = encryptSettingsSecrets(copy, this.cipher)
    return this.enqueue(async () => {
      await this.atomicWrite(this.settingsPath, onDisk)
      this.settings = copy
      return this.getSettings()
    })
  }

  // -- Loading --------------------------------------------------------------

  private loadAll(): void {
    if (existsSync(this.settingsPath)) {
      try {
        const raw = JSON.parse(readFileSync(this.settingsPath, 'utf8'))
        // Merge to tolerate older settings files missing new keys, then decrypt
        // any OS-keychain-encrypted credentials (passing legacy plaintext through).
        const merged = mergeSettings(DEFAULT_SETTINGS, raw)
        const decrypted = decryptSettingsSecrets(merged, this.cipher)
        this.settings = settingsSchema.parse(decrypted) as AppSettings
      } catch {
        this.settings = structuredClone(DEFAULT_SETTINGS)
      }
    }
    // 1) Load campaigns persisted in SQLite (primary indexed store when available).
    const recoverInterrupted = (snap: CampaignSnapshot): boolean => {
      let recovered = false
      if (snap.campaign.status === 'running') {
        snap.campaign.status = 'paused'
        recovered = true
      }
      for (const task of snap.tasks) {
        if (task.state === 'queued' || task.state === 'running') {
          task.state = 'cancelled'
          task.finishedAt = Date.now()
          task.error = 'Interrupted by application shutdown or restart'
          recovered = true
        }
      }
      return recovered
    }

    if (this.sqlite) {
      for (const rawSnap of this.sqlite.listCampaignSnapshots()) {
        try {
          const snap = normalizeSnapshot(rawSnap)
          this.assertId(snap.campaign.id)
          const recovered = recoverInterrupted(snap)
          this.cache.set(snap.campaign.id, snap)
          if (recovered) this.markDirty(snap.campaign.id)
        } catch (err) {
          console.error('Could not load campaign snapshot from SQLite', err)
        }
      }
    }

    // 2) Scan legacy snapshot.json directories and migrate any missing or newer snapshots into SQLite.
    if (!existsSync(this.campaignsDir)) return
    for (const dir of readdirSync(this.campaignsDir)) {
      const file = join(this.campaignsDir, dir, 'snapshot.json')
      if (!existsSync(file)) continue
      try {
        const snap = normalizeSnapshot(JSON.parse(readFileSync(file, 'utf8')) as CampaignSnapshot)
        this.assertId(snap.campaign.id)
        if (snap.campaign.id !== dir) throw new Error('Campaign directory does not match its id')
        const existing = this.cache.get(snap.campaign.id)
        if (existing && existing.campaign.updatedAt >= snap.campaign.updatedAt) continue
        // Workers cannot survive a process restart. Keep their results, but
        // expose an honest, resumable state instead of a permanent Running badge.
        const recovered = recoverInterrupted(snap)
        this.cache.set(snap.campaign.id, snap)
        this.sqlite?.upsertCampaignSnapshot(snap)
        if (recovered) this.markDirty(snap.campaign.id)
      } catch (err) {
        console.error(`Could not load campaign snapshot: ${file}`, err)
      }
    }
  }

  // -- Campaign-level access ------------------------------------------------

  listCampaigns(): Campaign[] {
    return Array.from(this.cache.values())
      .map((s) => s.campaign)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  getSnapshot(campaignId: string): CampaignSnapshot | null {
    const snap = this.cache.get(campaignId)
    return snap ? structuredClone(snap) : null
  }

  /** Live (non-cloned) campaign reference for internal engine use. */
  getCampaign(id: string): Campaign | undefined {
    return this.cache.get(id)?.campaign
  }

  upsertCampaign(campaign: Campaign): Campaign {
    this.assertId(campaign.id)
    const existing = this.cache.get(campaign.id)
    if (existing) {
      existing.campaign = campaign
    } else {
      this.cache.set(campaign.id, emptySnapshot(campaign))
    }
    this.markDirty(campaign.id)
    return campaign
  }

  async deleteCampaign(id: string): Promise<void> {
    this.assertId(id)
    const dir = join(this.campaignsDir, id)
    await this.enqueue(async () => {
      await fs.rm(dir, { recursive: true, force: true })
      await fs.rm(join(this.chatDir, `${id}.json`), { force: true })
      this.sqlite?.deleteCampaign(id)
      this.cache.delete(id)
      this.chatFallbackCache.delete(id)
      if (!this.sqlite) {
        const convs = this.readConversationsFallback()
        let changed = false
        for (const [convId, conv] of convs.entries()) {
          if (conv.scopeId === id) {
            convs.delete(convId)
            changed = true
          }
        }
        if (changed) {
          await fs.mkdir(this.chatDir, { recursive: true, mode: 0o700 })
          await this.atomicWrite(join(this.chatDir, 'conversations.json'), Array.from(convs.values()))
        }
      }
      this.dirty.delete(id)
    })
  }

  /** Serialized access to the cross-project shared knowledge folder (chassis + lab tiers). */
  withSharedKnowledgeDirectory<T>(
    operation: (directory: string, write: (name: string, value: unknown) => Promise<void>) => Promise<T>
  ): Promise<T> {
    return this.enqueue(async () => {
      const directory = join(this.root, 'shared-knowledge')
      return operation(directory, async (name, value) => {
        await fs.mkdir(directory, { recursive: true, mode: 0o700 })
        await this.atomicWrite(join(directory, name), value)
      })
    })
  }

  /** Mirror knowledge entries into the SQLite FTS5 index for cross-project search. */
  syncKnowledgeIndex(tierScope: 'project' | 'shared', campaignId: string, entries: KnowledgeEntry[]): void {
    const title = tierScope === 'shared'
      ? 'Shared knowledge'
      : this.cache.get(campaignId)?.campaign.title ?? campaignId
    try {
      this.sqlite?.syncKnowledgeEntries(tierScope, campaignId, title, entries)
    } catch (err) {
      console.error('Could not sync knowledge index to SQLite', err)
    }
  }

  /** Cross-project full-text search via SQLite FTS5 (falls back to in-memory scan). */
  searchGlobal(query: string, opts: { campaignId?: string; limit?: number } = {}): GlobalSearchHit[] {
    if (this.sqlite) {
      return this.sqlite.searchGlobal(query, opts)
    }
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    const limit = Math.max(1, Math.min(100, opts.limit ?? 30))
    const hits: GlobalSearchHit[] = []
    for (const snap of this.cache.values()) {
      if (opts.campaignId && snap.campaign.id !== opts.campaignId) continue
      for (const d of snap.designs) {
        const text = `${d.title}\n${d.summary}\n${d.mechanism}`
        if (text.toLowerCase().includes(needle)) {
          hits.push({
            recordId: d.id,
            kind: 'design',
            campaignId: snap.campaign.id,
            campaignTitle: snap.campaign.title,
            title: d.title,
            snippet: d.summary.slice(0, 200),
            score: 1
          })
          if (hits.length >= limit) return hits
        }
      }
    }
    return hits
  }

  /** Keep library file operations ordered with project deletion and snapshot writes. */
  withLiteratureDirectory<T>(
    id: string,
    operation: (directory: string, writeIndex: (value: unknown) => Promise<void>) => Promise<T>
  ): Promise<T> {
    return this.withProjectDirectory(id, 'literature',
      (directory, write) => operation(directory, (value) => write('index.json', value)))
  }

  withKnowledgeDirectory<T>(
    id: string,
    operation: (directory: string, write: (name: string, value: unknown) => Promise<void>) => Promise<T>
  ): Promise<T> {
    return this.withProjectDirectory(id, 'knowledge', operation)
  }

  /** The literature folder of a campaign, for readers that must not queue behind its writes. */
  literatureDirectory(id: string): string {
    this.assertId(id)
    return join(this.campaignsDir, id, 'literature')
  }

  private withProjectDirectory<T>(
    id: string,
    folder: string,
    operation: (directory: string, write: (name: string, value: unknown) => Promise<void>) => Promise<T>
  ): Promise<T> {
    this.assertId(id)
    return this.enqueue(async () => {
      if (!this.cache.has(id)) throw new Error('Research project not found')
      const directory = join(this.campaignsDir, id, folder)
      return operation(directory, async (name, value) => {
        await fs.mkdir(directory, { recursive: true, mode: 0o700 })
        await this.atomicWrite(join(directory, name), value)
      })
    })
  }

  // -- Designs --------------------------------------------------------------

  upsertDesign(design: StrainDesign): void {
    const snap = this.cache.get(design.campaignId)
    if (!snap) return
    const idx = snap.designs.findIndex((d) => d.id === design.id)
    if (idx >= 0) snap.designs[idx] = design
    else snap.designs.push(design)
    snap.campaign.updatedAt = Date.now()
    this.markDirty(design.campaignId)
  }

  getDesign(campaignId: string, designId: string): StrainDesign | undefined {
    return this.cache.get(campaignId)?.designs.find((d) => d.id === designId)
  }

  getDesigns(campaignId: string): StrainDesign[] {
    return this.cache.get(campaignId)?.designs ?? []
  }

  /** Live (non-cloned) matches for the campaign — used by the Elo replay. */
  getMatches(campaignId: string): Match[] {
    return this.cache.get(campaignId)?.matches ?? []
  }

  // -- Experimental results / calibration -----------------------------------

  addResult(result: ExperimentalResult): void {
    const snap = this.cache.get(result.campaignId)
    if (!snap) return
    snap.results.push(result)
    this.markDirty(result.campaignId)
  }

  /** Replace a result in place (e.g. dispute/restore); no-op if not found. */
  updateResult(result: ExperimentalResult): void {
    const snap = this.cache.get(result.campaignId)
    if (!snap) return
    const idx = snap.results.findIndex((r) => r.id === result.id)
    if (idx >= 0) {
      snap.results[idx] = result
      this.markDirty(result.campaignId)
    }
  }

  getResults(campaignId: string): ExperimentalResult[] {
    return this.cache.get(campaignId)?.results ?? []
  }

  getResultsForDesign(campaignId: string, designId: string): ExperimentalResult[] {
    return this.getResults(campaignId).filter((r) => r.designId === designId)
  }

  getResult(campaignId: string, resultId: string): ExperimentalResult | undefined {
    return this.cache.get(campaignId)?.results.find((r) => r.id === resultId)
  }

  // -- Strain lineage instances ---------------------------------------------

  upsertStrain(strain: StrainInstance): void {
    const snap = this.cache.get(strain.campaignId)
    if (!snap) return
    if (!Array.isArray(snap.strains)) snap.strains = []
    const idx = snap.strains.findIndex((s) => s.id === strain.id)
    if (idx >= 0) snap.strains[idx] = strain
    else snap.strains.push(strain)
    this.markDirty(strain.campaignId)
  }

  removeStrain(campaignId: string, strainId: string): boolean {
    const snap = this.cache.get(campaignId)
    if (!snap || !Array.isArray(snap.strains)) return false
    const next = snap.strains.filter((s) => s.id !== strainId)
    if (next.length === snap.strains.length) return false
    snap.strains = next
    this.markDirty(campaignId)
    return true
  }

  getStrains(campaignId: string): StrainInstance[] {
    return this.cache.get(campaignId)?.strains ?? []
  }

  addCalibration(profile: CalibrationProfile): void {
    const snap = this.cache.get(profile.campaignId)
    if (!snap) return
    snap.calibration.push(profile)
    this.markDirty(profile.campaignId)
  }

  getCalibration(campaignId: string): CalibrationProfile[] {
    return this.cache.get(campaignId)?.calibration ?? []
  }

  latestCalibration(campaignId: string): CalibrationProfile | undefined {
    const list = this.cache.get(campaignId)?.calibration ?? []
    return list[list.length - 1]
  }

  // -- Reviews / matches / meta-reviews / stats / tasks / events ------------

  addReview(review: Review): void {
    const snap = this.cache.get(review.campaignId)
    if (!snap) return
    snap.reviews.push(review)
    this.markDirty(review.campaignId)
  }

  addMatch(match: Match): void {
    const snap = this.cache.get(match.campaignId)
    if (!snap) return
    snap.matches.push(match)
    this.markDirty(match.campaignId)
  }

  addMetaReview(metaReview: MetaReview): void {
    const snap = this.cache.get(metaReview.campaignId)
    if (!snap) return
    snap.metaReviews.push(metaReview)
    this.markDirty(metaReview.campaignId)
  }

  addStatistics(stats: SystemStatistics): void {
    const snap = this.cache.get(stats.campaignId)
    if (!snap) return
    snap.statistics.push(stats)
    this.markDirty(stats.campaignId)
  }

  upsertTask(task: TaskRecord): void {
    const snap = this.cache.get(task.campaignId)
    if (!snap) return
    const idx = snap.tasks.findIndex((t) => t.id === task.id)
    if (idx >= 0) snap.tasks[idx] = task
    else snap.tasks.push(task)
    this.markDirty(task.campaignId)
  }

  addEvent(event: ActivityEvent): void {
    const snap = this.cache.get(event.campaignId)
    if (!snap) return
    snap.events.push(event)
    if (snap.events.length > MAX_EVENTS) {
      snap.events.splice(0, snap.events.length - MAX_EVENTS)
    }
    this.markDirty(event.campaignId)
  }

  /** Accumulate token usage for a completed LLM call and return the updated totals. */
  recordUsage(
    campaignId: string,
    agent: AgentRole,
    usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheCreationTokens?: number }
  ): UsageTotals | undefined {
    const snap = this.cache.get(campaignId)
    if (!snap) return undefined
    const totals = snap.usage ?? (snap.usage = emptyUsageTotals())
    const add = (target: UsageCounter) => {
      target.inputTokens += Math.max(0, Math.round(usage.inputTokens || 0))
      target.outputTokens += Math.max(0, Math.round(usage.outputTokens || 0))
      target.cacheReadTokens += Math.max(0, Math.round(usage.cacheReadTokens || 0))
      target.cacheCreationTokens += Math.max(0, Math.round(usage.cacheCreationTokens || 0))
      target.calls += 1
    }
    add(totals)
    const perAgent = totals.byAgent[agent] ?? (totals.byAgent[agent] = emptyUsageCounter())
    add(perAgent)
    this.markDirty(campaignId)
    return structuredClone(totals)
  }

  getUsage(campaignId: string): UsageTotals {
    return structuredClone(this.cache.get(campaignId)?.usage ?? emptyUsageTotals())
  }

  /** Latest meta-review feedback (used to inject into agent prompts). */
  latestMetaReview(campaignId: string): MetaReview | undefined {
    const list = this.cache.get(campaignId)?.metaReviews ?? []
    return list[list.length - 1]
  }

  // -- Chat persistence (SQLite primary, atomic JSON fallback) -------------

  listChatConversations(scopeId: string, opts: ListChatConversationsOptions = {}): ChatConversation[] {
    if (scopeId !== CHAT_ALL_SCOPES) {
      this.assertChatScopeId(scopeId)
    }
    if (this.sqlite) {
      return this.sqlite.listChatConversations(scopeId, opts)
    }
    const all = Array.from(this.readConversationsFallback().values())
    const query = opts.query?.trim().toLowerCase()
    const filtered = all.filter((c) => {
      if (scopeId !== CHAT_ALL_SCOPES && c.scopeId !== scopeId) return false
      if (!opts.includeArchived && c.archived) return false
      if (query) {
        const inTitle = c.title.toLowerCase().includes(query)
        const inPreview = (c.lastMessagePreview ?? '').toLowerCase().includes(query)
        if (inTitle || inPreview) return true
        const msgs = this.readChatFallback(c.scopeId).filter(
          (m) => (m.conversationId || legacyConversationId(m.scopeId)) === c.id
        )
        return msgs.some((m) => m.content.toLowerCase().includes(query))
      }
      return true
    })
    filtered.sort((a, b) => {
      const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
      if (pinDiff !== 0) return pinDiff
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
      return b.createdAt - a.createdAt
    })
    return filtered.map((c) => structuredClone(c))
  }

  getChatConversation(conversationId: string): ChatConversation | null {
    this.assertId(conversationId)
    if (this.sqlite) {
      return this.sqlite.getChatConversation(conversationId)
    }
    const found = this.readConversationsFallback().get(conversationId)
    return found ? structuredClone(found) : null
  }

  async upsertChatConversation(conversation: ChatConversation): Promise<void> {
    this.assertId(conversation.id)
    this.assertChatScopeId(conversation.scopeId)
    const copy = structuredClone(conversation)
    if (this.sqlite) {
      this.sqlite.upsertChatConversation(copy)
      return
    }
    await this.enqueue(async () => {
      const map = this.readConversationsFallback()
      map.set(copy.id, copy)
      await fs.mkdir(this.chatDir, { recursive: true, mode: 0o700 })
      await this.atomicWrite(join(this.chatDir, 'conversations.json'), Array.from(map.values()))
    })
  }

  async deleteChatConversation(conversationId: string): Promise<void> {
    this.assertId(conversationId)
    if (this.sqlite) {
      this.sqlite.deleteChatConversation(conversationId)
      return
    }
    await this.enqueue(async () => {
      const map = this.readConversationsFallback()
      const conv = map.get(conversationId)
      map.delete(conversationId)
      await fs.mkdir(this.chatDir, { recursive: true, mode: 0o700 })
      await this.atomicWrite(join(this.chatDir, 'conversations.json'), Array.from(map.values()))
      if (conv) {
        const list = this.readChatFallback(conv.scopeId).filter(
          (m) => (m.conversationId || legacyConversationId(m.scopeId)) !== conversationId
        )
        this.chatFallbackCache.set(conv.scopeId, list)
        await this.atomicWrite(join(this.chatDir, `${conv.scopeId}.json`), list)
      }
    })
  }

  listChatMessages(scopeId: string, limit = 200, conversationId?: string): ChatMessage[] {
    this.assertChatScopeId(scopeId)
    if (conversationId) this.assertId(conversationId)
    if (this.sqlite) {
      return this.sqlite.listChatMessages(scopeId, limit, conversationId)
    }
    const existing = this.readChatFallback(scopeId)
    const filtered = conversationId
      ? existing.filter((m) => (m.conversationId || legacyConversationId(m.scopeId)) === conversationId)
      : existing
    const bounded = Math.max(1, Math.min(500, Math.floor(limit)))
    return filtered.slice(-bounded).map((m) => structuredClone(m))
  }

  async upsertChatMessage(message: ChatMessage): Promise<void> {
    this.assertChatScopeId(message.scopeId)
    if (message.conversationId) this.assertId(message.conversationId)
    const convId = message.conversationId || legacyConversationId(message.scopeId)
    const copy: ChatMessage = structuredClone({ ...message, conversationId: convId })
    if (this.sqlite) {
      this.sqlite.upsertChatMessage(copy)
      return
    }
    await this.enqueue(async () => {
      const list = [...this.readChatFallback(copy.scopeId)]
      const idx = list.findIndex((m) => m.id === copy.id)
      if (idx >= 0) list[idx] = copy
      else list.push(copy)
      const trimmed = list.slice(-500)
      this.chatFallbackCache.set(copy.scopeId, trimmed)
      await fs.mkdir(this.chatDir, { recursive: true, mode: 0o700 })
      await this.atomicWrite(join(this.chatDir, `${copy.scopeId}.json`), trimmed)
    })
  }

  async clearChatMessages(scopeId: string, conversationId?: string): Promise<void> {
    this.assertChatScopeId(scopeId)
    if (conversationId) this.assertId(conversationId)
    if (this.sqlite) {
      this.sqlite.clearChatMessages(scopeId, conversationId)
      return
    }
    await this.enqueue(async () => {
      if (conversationId) {
        const list = this.readChatFallback(scopeId).filter(
          (m) => (m.conversationId || legacyConversationId(m.scopeId)) !== conversationId
        )
        this.chatFallbackCache.set(scopeId, list)
        await fs.mkdir(this.chatDir, { recursive: true, mode: 0o700 })
        await this.atomicWrite(join(this.chatDir, `${scopeId}.json`), list)
        const map = this.readConversationsFallback()
        const conv = map.get(conversationId)
        if (conv) {
          map.set(conversationId, {
            ...conv,
            messageCount: 0,
            lastMessagePreview: undefined,
            lastModel: undefined,
            updatedAt: Date.now()
          })
          await this.atomicWrite(join(this.chatDir, 'conversations.json'), Array.from(map.values()))
        }
        return
      }
      this.chatFallbackCache.set(scopeId, [])
      await fs.rm(join(this.chatDir, `${scopeId}.json`), { force: true })
      const map = this.readConversationsFallback()
      let changed = false
      for (const [convId, conv] of map.entries()) {
        if (conv.scopeId === scopeId) {
          map.delete(convId)
          changed = true
        }
      }
      if (changed) {
        await fs.mkdir(this.chatDir, { recursive: true, mode: 0o700 })
        await this.atomicWrite(join(this.chatDir, 'conversations.json'), Array.from(map.values()))
      }
    })
  }

  private readConversationsFallback(): Map<string, ChatConversation> {
    if (this.chatConvFallbackCache) return this.chatConvFallbackCache
    const map = new Map<string, ChatConversation>()
    const file = join(this.chatDir, 'conversations.json')
    if (existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8'))
        if (Array.isArray(raw)) {
          for (const item of raw as ChatConversation[]) {
            if (item && typeof item.id === 'string') map.set(item.id, item)
          }
        }
      } catch {
        // ignore corrupt fallback file
      }
    }
    // Migrate any legacy scope files that don't yet have a conversation entry
    if (existsSync(this.chatDir)) {
      try {
        for (const entry of readdirSync(this.chatDir)) {
          if (!entry.endsWith('.json') || entry === 'conversations.json') continue
          const scopeId = entry.slice(0, -5)
          const legacyId = legacyConversationId(scopeId)
          if (map.has(legacyId)) continue
          const msgs = this.readChatFallback(scopeId)
          if (!msgs.length) continue
          const firstUser = msgs.find((m) => m.role === 'user' && m.content.trim())
          const lastMsg = msgs[msgs.length - 1]
          const lastWithModel = [...msgs].reverse().find((m) => m.model)
          map.set(legacyId, {
            id: legacyId,
            scopeId,
            title: firstUser ? deriveConversationTitle(firstUser.content) || 'Conversation' : 'Conversation',
            createdAt: msgs[0].createdAt,
            updatedAt: lastMsg.createdAt,
            pinned: false,
            archived: false,
            messageCount: msgs.length,
            ...(lastMsg.content ? { lastMessagePreview: lastMsg.content.replace(/\s+/g, ' ').trim().slice(0, 120) } : {}),
            ...(lastWithModel?.model ? { lastModel: lastWithModel.model } : {})
          })
        }
      } catch {
        // ignore scan errors
      }
    }
    this.chatConvFallbackCache = map
    return map
  }

  private readChatFallback(scopeId: string): ChatMessage[] {
    const cached = this.chatFallbackCache.get(scopeId)
    if (cached) return cached
    const file = join(this.chatDir, `${scopeId}.json`)
    let parsed: ChatMessage[] = []
    if (existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8'))
        if (Array.isArray(raw)) parsed = raw as ChatMessage[]
      } catch {
        parsed = []
      }
    }
    this.chatFallbackCache.set(scopeId, parsed)
    return parsed
  }

  private assertChatScopeId(scopeId: string): void {
    if (scopeId === CHAT_WORKSPACE_SCOPE) return
    this.assertId(scopeId)
  }

  // -- Persistence plumbing -------------------------------------------------

  private markDirty(campaignId: string): void {
    this.dirty.add(campaignId)
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.flush().catch((err) => console.error('Could not persist campaign data; pending changes retained', err))
    }, 400)
  }

  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    await this.enqueue(async () => {
      const ids = Array.from(this.dirty)
      for (const id of ids) {
        const snap = this.cache.get(id)
        if (!snap) continue
        this.dirty.delete(id)
        try {
          const dir = join(this.campaignsDir, id)
          const contents = structuredClone(snap)
          await fs.mkdir(dir, { recursive: true, mode: 0o700 })
          await this.atomicWrite(join(dir, 'snapshot.json'), contents)
          this.sqlite?.upsertCampaignSnapshot(contents)
        } catch (err) {
          this.dirty.add(id)
          throw err
        }
      }
    })
  }

  /** Flush pending writes and close the SQLite handle cleanly. */
  async close(): Promise<void> {
    await this.flush()
    this.sqlite?.close()
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.writes.then(operation)
    this.writes = next.catch(() => {})
    return next
  }

  private assertId(id: string): void {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid campaign id')
  }

  private async atomicWrite(path: string, value: unknown): Promise<void> {
    const tmp = `${path}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 })
      await fs.rename(tmp, path)
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => {})
    }
  }
}

/** Deep-ish merge so older settings files gain new default keys. */
function mergeSettings(base: AppSettings, raw: Partial<AppSettings>): AppSettings {
  const llm = migrateLlm(base.llm, (raw.llm ?? {}) as Record<string, unknown>)
  return {
    llm,
    mcp: {
      deepResearch: { ...base.mcp.deepResearch, ...raw.mcp?.deepResearch },
      codexomics: { ...base.mcp.codexomics, ...raw.mcp?.codexomics },
      ...(Array.isArray(raw.mcp?.servers) ? { servers: raw.mcp.servers } : {})
    },
    run: migrateRun(base.run, raw.run),
    safety: { ...base.safety, ...raw.safety },
    ...(raw.simulation && typeof raw.simulation === 'object' ? { simulation: raw.simulation } : {}),
    assistant: migrateAssistant(
      base.assistant ?? DEFAULT_ASSISTANT_SETTINGS,
      raw.assistant as Record<string, unknown> | undefined,
      llm.provider,
      llm.chatModel
    ),
    ui: { ...base.ui, ...raw.ui }
  }
}

function migrateAssistant(
  base: AssistantSettings,
  raw: Record<string, any> | undefined,
  legacyProvider: LLMProvider,
  legacyChatModel?: ModelRef
): AssistantSettings {
  const r = raw && typeof raw === 'object' ? raw : {}
  const model = toOverrideRef(r.model, legacyProvider) ?? legacyChatModel
  const toolPlannerModel = toOverrideRef(r.toolPlannerModel, legacyProvider)
  const modelPresets = Array.isArray(r.modelPresets)
    ? r.modelPresets
        .map((item) => toOverrideRef(item, legacyProvider))
        .filter((ref): ref is ModelRef => Boolean(ref))
        .slice(0, 20)
    : undefined
  const toolPlannerMode: AssistantPlannerMode =
    r.toolPlannerMode === 'fast-tier' || r.toolPlannerMode === 'same-as-chat' || r.toolPlannerMode === 'custom'
      ? r.toolPlannerMode
      : base.toolPlannerMode
  const effort: AssistantEffort =
    r.effort === 'low' || r.effort === 'medium' || r.effort === 'high' || r.effort === 'max'
      ? r.effort
      : base.effort
  const responseStyle: AssistantResponseStyle =
    r.responseStyle === 'balanced' || r.responseStyle === 'concise' || r.responseStyle === 'deep-scientific'
      ? r.responseStyle
      : base.responseStyle
  const maxTokens =
    typeof r.maxTokens === 'number' && Number.isInteger(r.maxTokens) && r.maxTokens >= 0 && r.maxTokens <= 1_000_000
      ? r.maxTokens
      : base.maxTokens
  const maxToolSteps =
    typeof r.maxToolSteps === 'number' && Number.isInteger(r.maxToolSteps) && r.maxToolSteps >= 1 && r.maxToolSteps <= 5
      ? r.maxToolSteps
      : base.maxToolSteps
  const maxHistoryMessages =
    typeof r.maxHistoryMessages === 'number' &&
    Number.isInteger(r.maxHistoryMessages) &&
    r.maxHistoryMessages >= 4 &&
    r.maxHistoryMessages <= 40
      ? r.maxHistoryMessages
      : base.maxHistoryMessages
  const disabledTools = Array.isArray(r.disabledTools)
    ? [
        ...new Set(
          r.disabledTools
            .filter((item): item is string => typeof item === 'string' && item.trim().length > 0 && item.trim().length <= 80)
            .map((item) => item.trim())
        )
      ].slice(0, 50)
    : undefined

  return {
    ...(model ? { model } : {}),
    ...(modelPresets?.length ? { modelPresets } : {}),
    toolPlannerMode,
    ...(toolPlannerModel ? { toolPlannerModel } : {}),
    effort,
    think: typeof r.think === 'boolean' ? r.think : base.think,
    maxTokens,
    enableTools: typeof r.enableTools === 'boolean' ? r.enableTools : base.enableTools,
    maxToolSteps,
    ...(disabledTools?.length ? { disabledTools } : {}),
    allowMcpTools: typeof r.allowMcpTools === 'boolean' ? r.allowMcpTools : base.allowMcpTools,
    autoVerifyCitations: typeof r.autoVerifyCitations === 'boolean' ? r.autoVerifyCitations : base.autoVerifyCitations,
    enableActionProposals:
      typeof r.enableActionProposals === 'boolean' ? r.enableActionProposals : base.enableActionProposals,
    maxHistoryMessages,
    responseStyle,
    customInstructions: typeof r.customInstructions === 'string' ? r.customInstructions.slice(0, 4_000) : base.customInstructions
  }
}

function migrateRun(base: AppSettings['run'], raw?: Partial<AppSettings['run']>): AppSettings['run'] {
  const stepConcurrency = stepConcurrencySchema.safeParse(raw?.stepConcurrency)
  const parsedStepWorkers = stepWorkersSchema.safeParse(raw?.stepWorkers)
  const nonEmptyWorkers = parsedStepWorkers.success
    ? Object.fromEntries(Object.entries(parsedStepWorkers.data).filter(([, workers]) => workers.length > 0))
    : undefined

  return {
    concurrency: raw?.concurrency ?? base.concurrency,
    ...(stepConcurrency.success && Object.keys(stepConcurrency.data).length > 0
      ? { stepConcurrency: stepConcurrency.data }
      : {}),
    ...(nonEmptyWorkers && Object.keys(nonEmptyWorkers).length > 0 ? { stepWorkers: nonEmptyWorkers } : {})
  }
}

/**
 * Migrate the persisted `llm` block to the multi-provider shape.
 *
 * Tolerates two legacy layouts:
 *   - the original single-provider flat shape (`apiKey`/`baseUrl` at top level,
 *     `tiers.highTierModel`/`fastTierModel` as bare strings, string overrides);
 *   - the new shape (`providers` map, ModelRef tiers/overrides).
 */
function migrateLlm(base: AppSettings['llm'], raw: Record<string, any>): AppSettings['llm'] {
  const legacyProvider = (raw.provider ?? base.provider) as LLMProvider

  // Provider accounts: start from any stored map, normalising each entry.
  const providers: Partial<Record<LLMProvider, ProviderAccountConfig>> = {}
  for (const [id, acct] of Object.entries((raw.providers ?? {}) as Record<string, any>)) {
    if (!acct || typeof acct !== 'object') continue
    const profiles = providerProfilesSchema.safeParse(acct.profiles)
    const timeout = completionTimeoutSchema.safeParse(acct.timeoutSeconds)
    providers[id as LLMProvider] = {
      enabled: acct.enabled ?? true,
      apiKey: acct.apiKey ?? '',
      ...(acct.baseUrl ? { baseUrl: acct.baseUrl } : {}),
      ...(timeout.success ? { timeoutSeconds: timeout.data } : {}),
      ...(profiles.success ? { profiles: profiles.data } : {}),
      ...(Array.isArray(acct.fetchedModels) ? { fetchedModels: acct.fetchedModels } : {}),
      ...(Array.isArray(acct.selectedModels) ? { selectedModels: acct.selectedModels } : {})
    }
  }
  // Seed the legacy single-provider credentials if they weren't migrated yet.
  if ((raw.apiKey !== undefined || raw.baseUrl !== undefined) && !providers[legacyProvider]) {
    providers[legacyProvider] = {
      enabled: true,
      apiKey: raw.apiKey ?? '',
      ...(raw.baseUrl ? { baseUrl: raw.baseUrl } : {})
    }
  }
  if (Object.keys(providers).length === 0) {
    providers.anthropic = { enabled: true, apiKey: '' }
  }

  const tiers = {
    highTier: toRef(raw.tiers?.highTier, raw.tiers?.highTierModel, legacyProvider, base.tiers.highTier),
    fastTier: toRef(raw.tiers?.fastTier, raw.tiers?.fastTierModel, legacyProvider, base.tiers.fastTier)
  }

  const overrides: AppSettings['llm']['overrides'] = {}
  for (const [agent, val] of Object.entries((raw.overrides ?? {}) as Record<string, any>)) {
    const ref = toOverrideRef(val, legacyProvider)
    if (ref) overrides[agent as keyof typeof overrides] = ref
  }

  const presets = modelPresetsSchema.safeParse(raw.modelPresets)
  const chatModel = toOverrideRef(raw.chatModel, legacyProvider)

  return {
    provider: legacyProvider,
    providers,
    tiers,
    overrides,
    ...(chatModel ? { chatModel } : {}),
    ...(presets.success ? { modelPresets: presets.data } : {}),
    temperature: raw.temperature ?? base.temperature,
    maxTokens: raw.maxTokens ?? base.maxTokens
  }
}

/** Resolve a tier ModelRef from either the new ref, a legacy model string, or the default. */
function toRef(
  newRef: any,
  legacyModel: any,
  legacyProvider: LLMProvider,
  fallback: ModelRef
): ModelRef {
  const ref = typeof newRef === 'object' ? toOverrideRef(newRef, legacyProvider) : undefined
  if (ref) return ref
  if (typeof legacyModel === 'string' && legacyModel.trim()) {
    return { provider: legacyProvider, model: legacyModel }
  }
  return fallback
}

/** Resolve a per-agent override ModelRef, dropping empty entries. */
function toOverrideRef(val: any, legacyProvider: LLMProvider): ModelRef | undefined {
  if (!val) return undefined
  if (typeof val === 'string') {
    return val.trim() ? { provider: legacyProvider, model: val } : undefined
  }
  if (typeof val === 'object' && typeof val.model === 'string' && val.model.trim()) {
    return {
      provider: (val.provider ?? legacyProvider) as LLMProvider,
      model: val.model,
      ...(typeof val.profileId === 'string' ? { profileId: val.profileId } : {})
    }
  }
  return undefined
}

async function safeFileSize(path: string): Promise<number> {
  try {
    const st = await fs.stat(path)
    return st.isFile() ? st.size : 0
  } catch {
    return 0
  }
}

async function dirSizeBytes(dir: string): Promise<number> {
  let total = 0
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      total += await dirSizeBytes(full)
    } else if (entry.isFile()) {
      total += await safeFileSize(full)
    }
  }
  return total
}

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
