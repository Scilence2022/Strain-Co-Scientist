/**
 * Persistent context memory.
 *
 * Mirrors the paper's "persistent context memory" component: it stores and
 * retrieves the full state of every campaign (designs, reviews, tournament,
 * statistics, tasks, events) so long-horizon reasoning survives restarts.
 *
 * Portable project folders hold manifests, study snapshots and shared assets.
 * SQLite mirrors snapshots, indexes search records and stores chat history.
 * Snapshot writes are debounced and serialized through the same queue as
 * folder operations. JSON chat files are recovered when SQLite returns.
 */
import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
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
  Project,
  ProviderAccountConfig,
  Review,
  StrainDesign,
  StrainInstance,
  SystemStatistics,
  TaskRecord,
  UsageCounter,
  UsageTotals
} from '@shared/domain'
import { checkProjectLocation, checkRemoval, containsPath } from './ProjectFolders'
import { readProjectShareReceipt } from './ProjectShareReceipt'
import { genId } from '../util/id'
import {
  DEFAULT_ASSISTANT_SETTINGS,
  DEFAULT_SETTINGS,
  emptyUsageCounter,
  emptyUsageTotals,
  budgetTokenTotal,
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
  type SavedSecrets,
  type SecretCipher
} from './SecretStore'
import { recoverChatFiles } from './ChatRecovery'
import { SqliteStorage, legacyConversationId } from './SqliteStorage'
import { knowledgeDocument, literatureDocument, searchDocuments, studyDocuments, type SearchDocument } from './GlobalSearch'
import {
  CHAT_ALL_SCOPES,
  CHAT_WORKSPACE_SCOPE,
  chatScopeForProject,
  chatScopeIdSchema,
  conversationMatchesScope,
  deriveConversationTitle,
  projectIdFromChatScope,
  type ChatConversation,
  type ChatMessage,
  type ListChatConversationsOptions
} from '@shared/chat'
import type {
  CreateProjectInput,
  GlobalSearchHit,
  GlobalSearchOptions,
  ProjectFolderSummary,
  StudyRecords,
  UpdateProjectInput
} from '@shared/ipc'
import { knowledgeEntryRecordSchema, type KnowledgeEntry } from '@shared/knowledge'
import type { LiteratureRecord } from '@shared/literature'
import {
  adoptPlan,
  mirrorPlan,
  planFields,
  readPlan,
  type ProjectPlan
} from '@shared/projectPlan'
import { projectIdOf, studiesOfProject } from '@shared/studyTree'

const MAX_EVENTS = 2000
const PROJECT_SUBDIRS = ['literature', 'knowledge', 'models', 'data', 'exports', 'studies'] as const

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
  const byAgent = Object.fromEntries(Object.entries(raw?.byAgent ?? {})
    .filter(([, counter]) => counter && typeof counter === 'object')
    .map(([role, counter]) => [role, normalizeUsageCounter(counter)]))
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens'] as const) {
    if (raw?.[key] === undefined) base[key] = Object.values(byAgent).reduce((total, counter) => total + counter[key], 0)
  }
  return { ...base, byAgent, ...(typeof raw?.budgetTokens === 'number' && Number.isFinite(raw.budgetTokens)
    && raw.budgetTokens >= 0 ? { budgetTokens: raw.budgetTokens } : {}) }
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

function snapshotRevision(snap: CampaignSnapshot): number {
  const revision = snap.revision ?? 0
  return Number.isSafeInteger(revision) && revision >= 0 && revision < Number.MAX_SAFE_INTEGER ? revision : 0
}

function compareSnapshots(a: CampaignSnapshot, b: CampaignSnapshot): number {
  return snapshotRevision(a) - snapshotRevision(b) || a.campaign.updatedAt - b.campaign.updatedAt
}

function recoverInterrupted(snap: CampaignSnapshot): boolean {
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

export class Store {
  private root: string
  private rootOverridden: boolean
  private campaignsDir: string
  private chatDir: string
  private settingsPath: string
  private projectsRegistryPath: string
  private unlinkedLegacyProjectsPath: string
  private unlinkedLegacyProjects = new Set<string>()
  private projects = new Map<string, Project>()
  private explicitProjectIds = new Set<string>()
  private cache = new Map<string, CampaignSnapshot>()
  private chatFallbackCache = new Map<string, ChatMessage[]>()
  private chatConvFallbackCache: Map<string, ChatConversation> | null = null
  private dirty = new Set<string>()
  /** Projects whose plan changed in memory and is not written to their folder yet. */
  private dirtyProjects = new Set<string>()
  private flushTimer: NodeJS.Timeout | null = null
  private settings: AppSettings = structuredClone(DEFAULT_SETTINGS)
  private writes: Promise<unknown> = Promise.resolve()
  private cipher: SecretCipher
  private savedSecrets: SavedSecrets = new Map()
  private sqlite: SqliteStorage | null
  /** Only populated without SQLite. Searches never read project files on the UI request path. */
  private searchAssets = new Map<string, SearchDocument[]>()

  constructor(rootOverride?: string, cipher: SecretCipher = electronSecretCipher()) {
    this.cipher = cipher
    this.rootOverridden = Boolean(rootOverride)
    this.root = rootOverride ?? join(app.getPath('userData'), 'data')
    this.campaignsDir = join(this.root, 'campaigns')
    this.chatDir = join(this.root, 'chat')
    this.settingsPath = join(this.root, 'settings.json')
    this.projectsRegistryPath = join(this.root, 'projects.json')
    this.unlinkedLegacyProjectsPath = join(this.root, 'unlinked-legacy-projects.json')
    mkdirSync(this.campaignsDir, { recursive: true })
    this.sqlite = SqliteStorage.open(this.root)
    this.loadAll()
    if (this.sqlite) recoverChatFiles(this.chatDir, this.sqlite)
    this.sqlite?.recoverWorkspaceChatProjects((messages) => this.inferWorkspaceChatProject(messages))
  }

  /** Whether the embedded SQLite (WAL + FTS5) backend is active. */
  get sqliteEnabled(): boolean {
    return this.sqlite !== null
  }

  /** Absolute path to the local application data root. */
  get dataDirectory(): string {
    return this.root
  }

  /** Default root directory where newly created independent project folders live. */
  get projectsRoot(): string {
    const configured = this.settings.storage?.workspaceRoot?.trim()
    if (configured) return resolve(configured)
    if (this.rootOverridden) return join(this.root, 'projects')
    try {
      return join(app.getPath('documents'), 'StrainForgeAI')
    } catch {
      return join(this.root, 'projects')
    }
  }

  /** Whether OS keychain credential encryption (`safeStorage`) is active. */
  get credentialEncryptionAvailable(): boolean {
    return this.cipher.available
  }

  async getStorageStats(): Promise<{
    projectCount: number
    campaignCount: number
    ftsIndexedRows: number
    diskUsage: { sqliteBytes: number; campaignsBytes: number; totalBytes: number }
  }> {
    const sqliteFiles = ['strain-co-scientist.db', 'strain-co-scientist.db-wal', 'strain-co-scientist.db-shm']
    const externalProjectDirs = Array.from(this.explicitProjectIds)
      .map((id) => this.projects.get(id)?.folderPath)
      .filter((dir): dir is string => Boolean(dir) && !containsPath(this.root, dir!))
    const [sqliteSizes, campaignsDirBytes, externalBytes, totalInternalBytes] = await Promise.all([
      Promise.all(sqliteFiles.map((name) => safeFileSize(join(this.root, name)))),
      dirSizeBytes(this.campaignsDir),
      Promise.all(externalProjectDirs.map((dir) => dirSizeBytes(dir))).then((arr) => arr.reduce((a, b) => a + b, 0)),
      dirSizeBytes(this.root)
    ])
    const sqliteBytes = sqliteSizes.reduce((sum, n) => sum + n, 0)
    const internalProjectsDirBytes = await dirSizeBytes(join(this.root, 'projects'))
    const campaignsBytes = campaignsDirBytes + internalProjectsDirBytes + externalBytes
    return {
      projectCount: this.projects.size,
      campaignCount: this.cache.size,
      ftsIndexedRows: this.sqlite?.ftsRowCount() ?? 0,
      diskUsage: { sqliteBytes, campaignsBytes, totalBytes: totalInternalBytes + externalBytes }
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

  async rebuildSearchIndex(): Promise<{
    ok: boolean
    campaignsIndexed: number
    knowledgeEntriesIndexed: number
    totalIndexedRows: number
    message: string
  }> {
    const sqlite = this.sqlite
    if (!sqlite) {
      return {
        ok: false,
        campaignsIndexed: 0,
        knowledgeEntriesIndexed: 0,
        totalIndexedRows: 0,
        message: 'SQLite FTS5 storage is not active in this runtime.'
      }
    }
    await this.flush()
    return this.enqueue(async () => {
      const snapshots = [...this.cache.values()]
      const projects = this.listProjects().map((project) => {
        if (this.explicitProjectIds.has(project.id)) this.requireProjectManifest(project)
        return {
          project,
          entries: readKnowledgeFile(join(project.folderPath, 'knowledge', 'entries.json')),
          literature: readLiteratureFile(join(project.folderPath, 'literature', 'index.json'))
        }
      })
      const shared = readKnowledgeFile(join(this.root, 'shared-knowledge', 'entries.json'))
      sqlite.rebuildSearchIndex(snapshots, projects, shared)
      const knowledgeEntriesIndexed = projects.reduce((total, { entries }) => total + entries.length, shared.length)
      const totalIndexedRows = sqlite.ftsRowCount()
      return {
        ok: true,
        campaignsIndexed: snapshots.length,
        knowledgeEntriesIndexed,
        totalIndexedRows,
        message: `Rebuilt FTS5 index across ${projects.length} project(s), ${snapshots.length} study/studies, and ${knowledgeEntriesIndexed} knowledge entries (${totalIndexedRows} indexed rows).`
      }
    })
  }

  // -- Settings -------------------------------------------------------------

  getSettings(): AppSettings {
    return structuredClone(this.settings)
  }

  get hasLockedMcpExposureToken(): boolean {
    return this.savedSecrets.get('mcp:exposure')?.readable === false
  }

  async saveSettings(settings: AppSettings): Promise<AppSettings> {
    const copy = structuredClone(settings)
    return this.enqueue(async () => {
      const saved: SavedSecrets = new Map()
      const onDisk = encryptSettingsSecrets(copy, this.cipher, this.savedSecrets, saved)
      await this.atomicWrite(this.settingsPath, onDisk)
      this.savedSecrets = saved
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
        const saved: SavedSecrets = new Map()
        const decrypted = decryptSettingsSecrets(merged, this.cipher, saved)
        this.settings = settingsSchema.parse(decrypted) as AppSettings
        this.savedSecrets = saved
      } catch {
        this.settings = structuredClone(DEFAULT_SETTINGS)
      }
    }
    if (existsSync(this.unlinkedLegacyProjectsPath)) {
      try {
        const ids: unknown = JSON.parse(readFileSync(this.unlinkedLegacyProjectsPath, 'utf8'))
        if (Array.isArray(ids)) this.unlinkedLegacyProjects = new Set(ids.filter((id) => typeof id === 'string'))
      } catch (error) {
        console.error('Could not load unlinked legacy projects', error)
      }
    }
    // 0) Load explicit Projects from SQLite + projects.json registry.
    const registerExplicitProject = (raw: Project): void => {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.folderPath !== 'string') return
      this.assertId(raw.id)
      let project: Project = { ...raw, folderPath: resolve(raw.folderPath) }
      // Prefer newer metadata from on-disk project.json when the folder exists.
      const metaFile = join(project.folderPath, 'project.json')
      if (existsSync(metaFile)) {
        try {
          const onDisk = JSON.parse(readFileSync(metaFile, 'utf8')) as Partial<Project>
          if (onDisk.id === project.id && (onDisk.updatedAt ?? 0) >= project.updatedAt) {
            // The plan is kept on the project. A manifest written before it moved there
            // has none to contribute, and leaves it to the copy that has it.
            const diskPlan = readPlan(onDisk)
            project = {
              ...project,
              title: typeof onDisk.title === 'string' && onDisk.title.trim() ? onDisk.title : project.title,
              productTarget: typeof onDisk.productTarget === 'string' && onDisk.productTarget.trim() ? onDisk.productTarget : project.productTarget,
              description: typeof onDisk.description === 'string' ? onDisk.description : undefined,
              createdAt: typeof onDisk.createdAt === 'number' ? onDisk.createdAt : project.createdAt,
              updatedAt: typeof onDisk.updatedAt === 'number' ? onDisk.updatedAt : project.updatedAt,
              ...diskPlan
            }
          }
        } catch {
          // Keep registry metadata if on-disk project.json is unreadable.
        }
      }
      const existing = this.projects.get(project.id)
      if (!existing || project.updatedAt >= existing.updatedAt) {
        this.projects.set(project.id, project)
        this.explicitProjectIds.add(project.id)
      }
    }

    if (this.sqlite) {
      for (const proj of this.sqlite.listProjects()) {
        try {
          registerExplicitProject(proj)
        } catch (err) {
          console.error('Could not load project from SQLite', err)
        }
      }
    }
    if (existsSync(this.projectsRegistryPath)) {
      try {
        const list = JSON.parse(readFileSync(this.projectsRegistryPath, 'utf8'))
        if (Array.isArray(list)) {
          for (const proj of list) {
            try {
              registerExplicitProject(proj as Project)
            } catch (err) {
              console.error('Could not load project from projects.json', err)
            }
          }
        }
      } catch (err) {
        console.error('Could not parse projects.json', err)
      }
    }

    // 1) Load campaigns persisted in SQLite (primary indexed store when available).
    if (this.sqlite) {
      for (const rawSnap of this.sqlite.listCampaignSnapshots()) {
        try {
          const snap = normalizeSnapshot(rawSnap)
          this.assertId(snap.campaign.id)
          if (this.unlinkedLegacyProjects.has(projectIdOf(snap.campaign))) continue
          this.cache.set(snap.campaign.id, snap)
        } catch (err) {
          console.error('Could not load campaign snapshot from SQLite', err)
        }
      }
    }

    // 2) Scan studies inside registered explicit project folders (<projectFolder>/studies/*/study.json).
    for (const project of this.projects.values()) {
      const studiesDir = join(project.folderPath, 'studies')
      let entries: string[]
      try {
        const info = lstatSync(studiesDir, { throwIfNoEntry: false })
        if (!info) continue
        if (!info.isDirectory()) throw new Error('Expected a regular studies directory')
        entries = readdirSync(studiesDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      } catch (err) {
        console.warn(`Could not scan the studies folder for project ${project.id}`, err)
        continue
      }
      for (const entry of entries) {
        const file = join(studiesDir, entry, 'study.json')
        try {
          if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue
          const snap = normalizeSnapshot(JSON.parse(readFileSync(file, 'utf8')) as CampaignSnapshot)
          this.assertId(snap.campaign.id)
          snap.campaign.projectId = project.id
          snap.campaign.studyFolderName = entry
          const existing = this.cache.get(snap.campaign.id)
          if (existing && (projectIdOf(existing.campaign) !== project.id || compareSnapshots(existing, snap) > 0)) continue
          this.cache.set(snap.campaign.id, snap)
          if (!existing || compareSnapshots(existing, snap) !== 0 || !snapshotRevision(snap)) {
            this.sqlite?.upsertCampaignSnapshot(snap)
          }
        } catch (err) {
          console.error(`Could not load study snapshot: ${file}`, err)
        }
      }
    }

    // Load legacy snapshots unless the user previously unlinked their folder.
    for (const dir of readdirSync(this.campaignsDir, { withFileTypes: true })) {
      if (!dir.isDirectory() || this.unlinkedLegacyProjects.has(dir.name)) continue
      // A converted project is loaded through its registry entry, even when its
      // original directory still lives under campaigns. Respect a later unlink.
      if (existsSync(join(this.campaignsDir, dir.name, 'project.json'))) continue
      for (const snap of this.readLegacySnapshots(dir.name)) {
        if (this.unlinkedLegacyProjects.has(projectIdOf(snap.campaign))) continue
        const existing = this.cache.get(snap.campaign.id)
        if (existing && (this.explicitProjectIds.has(projectIdOf(existing.campaign)) ||
            projectIdOf(existing.campaign) !== projectIdOf(snap.campaign) || compareSnapshots(existing, snap) > 0)) continue
        this.cache.set(snap.campaign.id, snap)
        if (!existing || compareSnapshots(existing, snap) !== 0 || !snapshotRevision(snap)) {
          try {
            this.sqlite?.upsertCampaignSnapshot(snap)
          } catch (error) {
            console.error('Could not index the recovered study', error)
          }
        }
      }
    }

    // Backfill wrappers and repair folder collisions from older releases on the next flush.
    const assignedStudyFolders = new Map<string, string>()
    for (const snap of this.cache.values()) {
      if (recoverInterrupted(snap)) this.markDirty(snap.campaign.id)
      const project = this.ensureProjectForCampaign(snap.campaign)
      const { id, studyFolderName } = snap.campaign
      if (studyFolderName) {
        const key = join(project.folderPath, 'studies', studyFolderName.toLowerCase())
        const previous = assignedStudyFolders.get(key)
        if (previous) {
          this.markDirty(id)
          this.markDirty(previous)
        }
        assignedStudyFolders.set(key, id)
      }
    }

    // 5) A project owns the plan its studies share. One saved before the plan
    //    moved up to the project takes over the plan its studies carried, and
    //    every study is brought in line with its project's plan.
    const campaigns = this.listCampaigns()
    for (const project of this.projects.values()) {
      if (this.adoptProjectPlan(project, campaigns)) {
        this.dirtyProjects.add(project.id)
      }
      this.mirrorProjectStudies(project)
    }

    // A project's knowledge and literature files are the record and the search index only
    // caches them, so bring the index in line with every file, whatever wrote it last.
    for (const project of this.projects.values()) this.indexProjectFiles(project)
    this.indexKnowledgeFile(join(this.root, 'shared-knowledge', 'entries.json'), 'shared', '__shared__')
  }

  private readLegacySnapshots(projectId: string): CampaignSnapshot[] {
    const directory = join(this.campaignsDir, projectId)
    const studiesDir = join(directory, 'studies')
    const files: Array<{ file: string; studyFolderName?: string }> = [{ file: join(directory, 'snapshot.json') }]
    if (lstatSync(studiesDir, { throwIfNoEntry: false })?.isDirectory()) {
      for (const entry of readdirSync(studiesDir, { withFileTypes: true })) {
        if (entry.isDirectory()) files.push({ file: join(studiesDir, entry.name, 'study.json'), studyFolderName: entry.name })
      }
    }
    const snapshots: CampaignSnapshot[] = []
    for (const { file, studyFolderName } of files) {
      try {
        if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue
        const snap = normalizeSnapshot(JSON.parse(readFileSync(file, 'utf8')) as CampaignSnapshot)
        this.assertId(snap.campaign.id)
        if (!studyFolderName && snap.campaign.id !== projectId) throw new Error('Campaign directory does not match its id')
        snap.campaign.projectId ||= projectId
        snap.campaign.studyFolderName = studyFolderName
        snapshots.push(snap)
      } catch (error) {
        console.error(`Could not load legacy study snapshot: ${file}`, error)
      }
    }
    return snapshots
  }

  /**
   * Give a project that has planned nothing the plan held by its studies, for
   * data saved before the plan moved up to the project. Returns whether the
   * project took one over.
   */
  private adoptProjectPlan(project: Project, studies: readonly Campaign[]): boolean {
    const plan = adoptPlan(studies.filter((study) => projectIdOf(study) === project.id), project)
    if (!plan) return false
    Object.assign(project, structuredClone(plan))
    return true
  }

  /** Copy a project's plan into each of its studies; returns those that changed. */
  private mirrorProjectStudies(project: Project): Campaign[] {
    const changed: Campaign[] = []
    for (const snap of this.cache.values()) {
      if (projectIdOf(snap.campaign) !== project.id) continue
      if (mirrorPlan(snap.campaign, project)) {
        this.markDirty(snap.campaign.id)
        changed.push(snap.campaign)
      }
    }
    return changed
  }

  private ensureProjectForCampaign(campaign: Campaign): Project {
    const pid = campaign.projectId && this.projects.has(campaign.projectId)
      ? campaign.projectId
      : campaign.projectId && this.explicitProjectIds.has(campaign.projectId)
        ? campaign.projectId
        : (campaign.projectId ?? campaign.id)

    const existing = this.projects.get(pid)
    if (existing) {
      if (campaign.projectId !== existing.id) campaign.projectId = existing.id
      return existing
    }
    const implicit: Project = {
      id: pid,
      createdAt: campaign.createdAt,
      updatedAt: campaign.updatedAt,
      title: campaign.title || campaign.productTarget || pid,
      productTarget: campaign.productTarget || campaign.title || pid,
      folderPath: join(this.campaignsDir, pid)
    }
    this.projects.set(pid, implicit)
    campaign.projectId = pid
    return implicit
  }

  // -- Project-level access & independent project folders -------------------

  private projectForDisplay(project: Project): Project {
    const copy = structuredClone(project)
    const receipt = readProjectShareReceipt(project.folderPath)
    // Derive the status from the local-only receipt on every read (including restart).
    // Never accept a stale status flag from project metadata or an imported record.
    delete copy.shareImportIncomplete
    if (receipt === 'invalid' || receipt?.status === 'pending') copy.shareImportIncomplete = true
    return copy
  }

  listProjects(): Project[] {
    return Array.from(this.projects.values())
      .map((project) => this.projectForDisplay(project))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  getProject(id: string): Project | undefined {
    const project = this.projects.get(id)
    return project ? this.projectForDisplay(project) : undefined
  }

  /** Resolve either a Project ID or a Study/Campaign ID to its owning Project ID. */
  resolveProjectId(idOrCampaignId: string): string {
    this.assertId(idOrCampaignId)
    if (this.projects.has(idOrCampaignId)) return idOrCampaignId
    const campaign = this.cache.get(idOrCampaignId)?.campaign
    if (campaign) return this.ensureProjectForCampaign(campaign).id
    throw new Error('Research project not found')
  }

  /** Absolute directory path for a project (accepts Project ID or Study/Campaign ID). */
  projectDirectory(idOrCampaignId: string): string {
    const projectId = this.resolveProjectId(idOrCampaignId)
    return this.projects.get(projectId)!.folderPath
  }

  async createProject(input: CreateProjectInput): Promise<Project> {
    const now = Date.now()
    const id = genId(12)
    const title = input.title.trim()
    const productTarget = input.productTarget.trim()
    const description = input.description?.trim() || undefined

    return this.enqueue(async () => {
      let folderPath: string
      const requested = input.folderPath?.trim()
      if (requested) {
        const resolved = resolve(requested)
        if (existsSync(join(resolved, 'project.json'))) {
          throw new Error('Selected folder already contains a StrainForge AI project. Use "Open existing folder" instead.')
        }
        if (existsSync(resolved) && statSync(resolved).isDirectory() && readdirSync(resolved).length > 0) {
          folderPath = join(resolved, uniqueFolderSlug(resolved, title || productTarget, id))
        } else {
          folderPath = resolved
        }
      } else {
        await fs.mkdir(this.projectsRoot, { recursive: true, mode: 0o755 })
        folderPath = join(this.projectsRoot, uniqueFolderSlug(this.projectsRoot, title || productTarget, id))
      }

      checkProjectLocation(folderPath, this.projects.values())
      await this.scaffoldProjectFolder(folderPath)
      folderPath = realpathSync(folderPath)
      const project: Project = {
        id,
        createdAt: now,
        updatedAt: now,
        title,
        productTarget,
        ...(description ? { description } : {}),
        folderPath
      }
      await this.atomicWrite(join(folderPath, 'project.json'), project)
      this.projects.set(id, project)
      this.explicitProjectIds.add(id)
      try {
        await this.persistProjectsRegistry()
      } catch (error) {
        this.projects.delete(id)
        this.explicitProjectIds.delete(id)
        // Leave any user-supplied folder intact. Remove only our new manifest.
        await fs.rm(join(folderPath, 'project.json'), { force: true })
        throw error
      }
      try {
        this.sqlite?.upsertProject(project)
      } catch (error) {
        console.warn('Project registered, but the SQLite index could not be updated', error)
      }
      return structuredClone(project)
    })
  }

  async updateProject(projectId: string, patch: UpdateProjectInput): Promise<Project> {
    this.assertId(projectId)
    return this.enqueue(async () => {
      const existing = this.projects.get(projectId)
      if (!existing) throw new Error('Research project not found')
      const updated: Project = {
        ...existing,
        ...(patch.title !== undefined ? { title: patch.title.trim() || existing.title } : {}),
        ...(patch.productTarget !== undefined ? { productTarget: patch.productTarget.trim() || existing.productTarget } : {}),
        ...(patch.description !== undefined ? { description: patch.description.trim() || undefined } : {}),
        updatedAt: Math.max(Date.now(), existing.updatedAt + 1)
      }
      await this.ensureProjectManifest(existing)

      // The portable manifest is authoritative. Do not show an edit that failed
      // to reach disk, or recreate a removed folder while saving metadata.
      await this.commitProject(updated)
      return structuredClone(updated)
    })
  }

  /**
   * Replace the plan every study of the project shares and copy it into those
   * studies, in one turn of the write queue. `touchStudy` runs on each study of
   * the project before it takes the new plan, e.g. to drop what it derived from
   * the old one. Returns the updated project and its studies.
   */
  async saveProjectPlan(
    projectId: string,
    plan: ProjectPlan | ((current: Project) => ProjectPlan),
    touchStudy?: (study: Campaign, previous: Project, next: Project) => void
  ): Promise<{ project: Project; studies: Campaign[] }> {
    this.assertId(projectId)
    return this.enqueue(async () => {
      const existing = this.projects.get(projectId)
      if (!existing) throw new Error('Research project not found')
      const replacement = structuredClone(planFields(typeof plan === 'function' ? plan(existing) : plan))
      const next: Project = { ...existing, updatedAt: Math.max(Date.now(), existing.updatedAt + 1) }
      delete next.host
      delete next.engineering
      delete next.literatureResearchByPathway
      Object.assign(next, replacement)
      // A legacy wrapper project has no folder of its own: its studies carry the plan.
      if (this.explicitProjectIds.has(projectId)) await this.commitProject(next)
      else this.projects.set(projectId, next)
      const studies = studiesOfProject(this.listCampaigns(), projectId)
      for (const study of studies) {
        touchStudy?.(study, existing, next)
        if (mirrorPlan(study, next)) this.markDirty(study.id)
      }
      return { project: structuredClone(next), studies: studies.map((study) => structuredClone(study)) }
    })
  }

  async deleteProject(projectId: string, deleteFiles = false): Promise<string[]> {
    this.assertId(projectId)
    return this.enqueue(async () => {
      const project = this.projects.get(projectId)
      if (!project) return []
      const isExplicit = this.explicitProjectIds.has(projectId)
      const studies = [...this.cache.values()].filter(({ campaign }) => projectIdOf(campaign) === projectId)
      const studyIds = studies.map(({ campaign }) => campaign.id)
      if (deleteFiles && lstatSync(project.folderPath, { throwIfNoEntry: false })) {
        const actual = realpathSync(project.folderPath)
        const metaPath = join(actual, 'project.json')
        const matchesProject = isExplicit
          ? lstatSync(metaPath, { throwIfNoEntry: false })?.isFile() && JSON.parse(readFileSync(metaPath, 'utf8'))?.id === projectId
          : actual === join(realpathSync(this.campaignsDir), projectId)
        if (lstatSync(project.folderPath).isSymbolicLink() || !matchesProject || containsPath(actual, realpathSync(this.root))) {
          throw new Error('Cannot safely delete this project folder. Unlink it without deleting files instead.')
        }
        await checkRemoval(actual, this.projects.values(), projectId)
        // Do not unlink the project in the app if deleting the folder fails.
        await fs.rm(actual, { recursive: true, force: true })
      }
      if (!deleteFiles) {
        // Already inside the write queue. Awaiting flush() here would deadlock.
        if (isExplicit && this.dirtyProjects.has(projectId)) await this.commitProject(project)
        const revisions = studies.map(snapshotRevision)
        for (const snap of studies) {
          if (!isExplicit || this.dirty.has(snap.campaign.id)) await this.persistCampaignSnapshot(snap, project)
        }
        if (studies.some((snap, index) => snapshotRevision(snap) !== revisions[index])) {
          throw new Error('Studies changed while saving. Retry unlinking the project.')
        }
        if (!isExplicit) await this.setLegacyProjectLinked(projectId, false)
      }
      const chatScopes = new Set([projectId, chatScopeForProject(projectId), ...studyIds])
      if (!this.sqlite) {
        const conversations = this.readConversationsFallback()
        for (const [id, conversation] of conversations) {
          if (chatScopes.has(conversation.scopeId)) conversations.delete(id)
          else if (conversation.projectId === projectId) conversations.set(id, { ...conversation, projectId: undefined })
        }
        if (existsSync(this.chatDir)) {
          await this.atomicWrite(join(this.chatDir, 'conversations.json'), Array.from(conversations.values()))
        }
      }
      for (const sid of studyIds) {
        this.cache.delete(sid)
        this.chatFallbackCache.delete(sid)
        this.dirty.delete(sid)
        this.sqlite?.deleteCampaign(sid, false)
        await fs.rm(join(this.chatDir, `${sid}.json`), { force: true }).catch(() => {})
      }
      this.searchAssets.delete(`knowledge:${projectId}`)
      this.searchAssets.delete(`literature:${projectId}`)
      this.projects.delete(projectId)
      this.explicitProjectIds.delete(projectId)
      this.dirtyProjects.delete(projectId)
      this.sqlite?.deleteProject(projectId)
      for (const scopeId of [projectId, chatScopeForProject(projectId)]) {
        this.chatFallbackCache.delete(scopeId)
        await fs.rm(join(this.chatDir, `${scopeId}.json`), { force: true }).catch(() => {})
      }
      if (isExplicit) await this.persistProjectsRegistry()
      return studyIds
    })
  }

  async attachProjectFolder(folderPath: string): Promise<{ project: Project; studiesLoaded: number }> {
    if (!folderPath.trim()) throw new Error('Select an existing StrainForge AI project folder')
    return this.enqueue(async () => {
      const resolved = realpathSync(resolve(folderPath.trim()))
      if (!statSync(resolved).isDirectory()) throw new Error('Selected path is not a readable folder')

      const metaPath = join(resolved, 'project.json')
      if (!lstatSync(metaPath, { throwIfNoEntry: false })?.isFile()) {
        const legacyId = basename(resolved)
        if (this.unlinkedLegacyProjects.has(legacyId) && resolved === join(realpathSync(this.campaignsDir), legacyId)) {
          return this.reattachLegacyProject(legacyId)
        }
        throw new Error('Selected folder does not contain a StrainForge AI project')
      }
      const raw = JSON.parse(readFileSync(metaPath, 'utf8')) as Partial<Project> | null
      if (!raw || typeof raw.id !== 'string') throw new Error('Invalid project metadata')
      this.assertId(raw.id)
      const studyUsingProjectId = this.cache.get(raw.id)?.campaign
      if (studyUsingProjectId && studyUsingProjectId.projectId !== raw.id) {
        throw new Error('The project ID is already used by a study')
      }
      const existingProject = this.projects.get(raw.id)
      const previousFolder = existingProject && lstatSync(existingProject.folderPath, { throwIfNoEntry: false })
      if (existingProject && previousFolder && realpathSync(existingProject.folderPath) !== resolved) {
        throw new Error('A project with this ID is already open from a different folder. Unlink it before opening this copy.')
      }
      const now = Date.now()
      const project: Project = {
        id: raw.id,
        createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now,
        updatedAt: now,
        title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : basename(resolved),
        productTarget: typeof raw.productTarget === 'string' && raw.productTarget.trim() ? raw.productTarget.trim() : basename(resolved),
        ...(typeof raw.description === 'string' && raw.description.trim() ? { description: raw.description.trim() } : {}),
        folderPath: resolved,
        ...readPlan(raw)
      }

      checkProjectLocation(resolved, this.projects.values(), project.id)
      // Preflight every managed path and study before updating any project metadata.
      for (const sub of PROJECT_SUBDIRS) {
        const info = lstatSync(join(resolved, sub), { throwIfNoEntry: false })
        if (info && !info.isDirectory()) throw new Error(`Invalid project subfolder: ${sub}`)
      }
      const studies = new Map<string, CampaignSnapshot>()
      const studiesDir = join(resolved, 'studies')
      if (existsSync(studiesDir)) {
        for (const entry of readdirSync(studiesDir, { withFileTypes: true })) {
          if (entry.isSymbolicLink()) throw new Error('Study folders cannot be symbolic links')
          if (!entry.isDirectory()) continue
          const studyFile = join(studiesDir, entry.name, 'study.json')
          const info = lstatSync(studyFile, { throwIfNoEntry: false })
          if (!info) continue
          if (!info.isFile()) throw new Error(`Invalid study metadata: ${entry.name}`)
          const snap = normalizeSnapshot(JSON.parse(readFileSync(studyFile, 'utf8')) as CampaignSnapshot)
          this.assertId(snap.campaign.id)
          const id = snap.campaign.id
          const existing = this.cache.get(id)?.campaign
          if (studies.has(id) || (existing && (
            existing.projectId !== project.id || existing.studyFolderName !== entry.name
          )) || (id !== project.id && this.projects.has(id))) {
            throw new Error(`Study ID is already registered: ${id}`)
          }
          snap.campaign.projectId = project.id
          snap.campaign.studyFolderName = entry.name
          studies.set(id, snap)
        }
      }

      // A folder saved before the plan moved up to the project carries no plan
      // of its own: the plan its studies held becomes the project's, so that
      // the manifest written below is complete and the studies already follow it.
      this.adoptProjectPlan(project, [...studies.values()].map((snap) => snap.campaign))
      for (const snap of studies.values()) mirrorPlan(snap.campaign, project)

      await this.scaffoldProjectFolder(resolved)
      await this.atomicWrite(metaPath, project)
      this.projects.set(project.id, project)
      this.explicitProjectIds.add(project.id)
      this.sqlite?.upsertProject(project)
      await this.persistProjectsRegistry()

      let studiesLoaded = 0
      for (const [id, snap] of studies) {
        const existing = this.cache.get(id)
        if (existing && (this.dirty.has(id) || compareSnapshots(existing, snap) >= 0)) continue
        const recovered = recoverInterrupted(snap)
        this.sqlite?.upsertCampaignSnapshot(snap)
        this.cache.set(id, snap)
        if (recovered) this.markDirty(id)
        studiesLoaded++
      }
      // Studies of the folder that were loaded earlier follow the project's plan as well.
      this.mirrorProjectStudies(project)

      this.indexProjectFiles(project)
      if (existingProject && !previousFolder) this.scheduleFlush()

      return { project: structuredClone(project), studiesLoaded }
    })
  }

  private async setLegacyProjectLinked(id: string, linked: boolean): Promise<void> {
    const next = new Set(this.unlinkedLegacyProjects)
    if (linked) next.delete(id)
    else next.add(id)
    await this.atomicWrite(this.unlinkedLegacyProjectsPath, [...next])
    this.unlinkedLegacyProjects = next
  }

  private async reattachLegacyProject(id: string): Promise<{ project: Project; studiesLoaded: number }> {
    const snapshots = this.readLegacySnapshots(id)
    if (!snapshots.length) throw new Error('Selected folder does not contain a readable legacy study')
    const ids = new Set<string>()
    for (const { campaign } of snapshots) {
      if (projectIdOf(campaign) !== id || ids.has(campaign.id) || this.cache.has(campaign.id) || this.projects.has(campaign.id)) {
        throw new Error(`Study ID is already registered or belongs to a different project: ${campaign.id}`)
      }
      ids.add(campaign.id)
    }
    if (this.projects.has(id)) throw new Error('The project ID is already registered')
    await this.setLegacyProjectLinked(id, true)
    const project = this.ensureProjectForCampaign(snapshots[0].campaign)
    for (const snap of snapshots) {
      recoverInterrupted(snap)
      this.cache.set(snap.campaign.id, snap)
      this.markDirty(snap.campaign.id)
    }
    this.adoptProjectPlan(project, snapshots.map(({ campaign }) => campaign))
    this.mirrorProjectStudies(project)
    this.indexProjectFiles(project)
    return { project: structuredClone(project), studiesLoaded: snapshots.length }
  }

  /** A project folder's knowledge and literature files are the record; the search index caches them. */
  private indexProjectFiles(project: Project): void {
    this.indexProjectKnowledge(project)
    this.indexProjectLiterature(project)
  }

  /** Mirror a project folder's saved knowledge entries for cross-project search. */
  private indexProjectKnowledge(project: Project): void {
    try {
      if (!lstatSync(project.folderPath, { throwIfNoEntry: false })?.isDirectory()) return
    } catch (error) {
      console.warn(`Could not access the knowledge folder of ${project.id}`, error)
      return
    }
    this.indexKnowledgeFile(join(project.folderPath, 'knowledge', 'entries.json'), 'project', project.id)
  }

  private indexKnowledgeFile(file: string, scope: 'project' | 'shared', ownerId: string): void {
    try {
      this.syncKnowledgeIndex(scope, ownerId, readKnowledgeFile(file))
    } catch (error) {
      console.warn(`Could not index the knowledge of ${ownerId}`, error)
    }
  }

  private indexProjectLiterature(project: Project): void {
    try {
      this.syncLiteratureIndex(project.id, readLiteratureFile(join(project.folderPath, 'literature', 'index.json')))
    } catch (error) {
      console.warn(`Could not index the literature of ${project.id}`, error)
    }
  }

  async getProjectFolderSummary(projectId: string): Promise<ProjectFolderSummary> {
    const resolvedProjectId = this.resolveProjectId(projectId)
    const project = this.projects.get(resolvedProjectId)!
    const exists = existsSync(project.folderPath)
    const subfolders = await Promise.all(
      PROJECT_SUBDIRS.map(async (name) => {
        const sub = join(project.folderPath, name)
        const stats = exists ? await countFilesAndBytes(sub) : { fileCount: 0, totalBytes: 0 }
        return { name, ...stats }
      })
    )
    return {
      projectId: project.id,
      folderPath: project.folderPath,
      exists,
      subfolders
    }
  }

  private async scaffoldProjectFolder(folderPath: string): Promise<void> {
    await fs.mkdir(folderPath, { recursive: true })
    await Promise.all(PROJECT_SUBDIRS.map((sub) => fs.mkdir(join(folderPath, sub), { recursive: true })))
  }

  /**
   * Commit a project's metadata and plan as far as the portable manifest in its
   * folder: the manifest is written first and must still belong to this
   * project, the in-memory project follows, and the SQLite index and the local
   * registry are updated as the caches a restart rebuilds from the folder.
   */
  private async commitProject(project: Project): Promise<void> {
    const manifest = this.requireProjectManifest(project)
    await this.atomicWrite(manifest, project)
    this.projects.set(project.id, project)
    // The registry and index are recoverable from the existing folder on
    // restart. If a cache write fails, the committed edit still succeeded.
    try {
      this.sqlite?.upsertProject(project)
    } catch (err) {
      console.warn('Project metadata saved, but the SQLite index could not be updated', err)
    }
    try {
      await this.persistProjectsRegistry()
    } catch (err) {
      console.warn('Project metadata saved, but the local registry could not be updated', err)
    }
  }

  /** Older standalone imports stored their only study at the root. Give the
   * project its own lifetime before editing it or removing its final study. */
  private async ensureProjectManifest(project: Project): Promise<void> {
    if (this.explicitProjectIds.has(project.id)) return
    const root = project.folderPath
    const manifest = join(root, 'project.json')
    if (lstatSync(manifest, { throwIfNoEntry: false })) throw new Error('Project folder already contains a manifest')
    await this.ensureDirectory(root)
    for (const sub of PROJECT_SUBDIRS) await this.ensureDirectory(join(root, sub))
    const original = this.cache.get(project.id)
    let created: string | undefined
    let folderName: string | undefined
    try {
      if (original) {
        const existing = this.ownedStudyDirectory(project, original.campaign)
        folderName = existing ? basename(existing) : this.allocateStudyFolder(project, original.campaign)
        const directory = join(root, 'studies', folderName)
        if (!existing) {
          await fs.mkdir(directory, { mode: 0o700 })
          created = directory
        }
        const staged = structuredClone(original)
        staged.campaign.studyFolderName = folderName
        await this.atomicWrite(join(directory, 'study.json'), staged)
      }
      // Until registration succeeds the original snapshot remains recoverable.
      this.explicitProjectIds.add(project.id)
      await this.persistProjectsRegistry()
      await this.atomicWrite(manifest, project)
    } catch (error) {
      if (this.explicitProjectIds.delete(project.id)) await this.persistProjectsRegistry().catch(() => {})
      if (created) {
        await fs.rm(join(created, 'study.json'), { force: true })
        await fs.rmdir(created)
      }
      throw error
    }
    if (original) {
      original.campaign.studyFolderName = folderName
      this.markDirty(project.id)
    }
    await fs.rm(join(root, 'snapshot.json'), { force: true })
  }

  private requireProjectManifest(project: Project): string {
    const manifest = join(project.folderPath, 'project.json')
    if (!lstatSync(project.folderPath, { throwIfNoEntry: false })?.isDirectory() ||
        !lstatSync(manifest, { throwIfNoEntry: false })?.isFile() ||
        JSON.parse(readFileSync(manifest, 'utf8'))?.id !== project.id) {
      throw new Error('The project folder is unavailable or no longer matches this project')
    }
    return manifest
  }

  private async persistProjectsRegistry(): Promise<void> {
    const list = Array.from(this.explicitProjectIds)
      .map((id) => this.projects.get(id))
      .filter((p): p is Project => Boolean(p))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    await this.atomicWrite(this.projectsRegistryPath, list)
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

  /**
   * The records of every study in a project, without the matches, tasks,
   * events and telemetry that its knowledge base does not search.
   */
  listStudyRecords(idOrProjectId: string): StudyRecords[] {
    const projectId = this.resolveProjectId(idOrProjectId)
    return Array.from(this.cache.values())
      .filter((snap) => projectIdOf(snap.campaign) === projectId)
      .map(({ campaign, designs, reviews, results, metaReviews }) => structuredClone({ campaign, designs, reviews, results, metaReviews }))
  }

  /** Live (non-cloned) campaign reference for internal engine use. */
  getCampaign(id: string): Campaign | undefined {
    return this.cache.get(id)?.campaign
  }

  upsertCampaign(campaign: Campaign): Campaign {
    this.assertId(campaign.id)
    const existing = this.cache.get(campaign.id)
    if (!campaign.projectId && existing?.campaign.projectId) {
      campaign.projectId = existing.campaign.projectId
    }
    if (!campaign.studyFolderName && existing?.campaign.studyFolderName) {
      campaign.studyFolderName = existing.campaign.studyFolderName
    }
    const project = this.ensureProjectForCampaign(campaign)
    // A study written into a project that has planned nothing hands its plan up
    // to the project; from then on the project's plan is what every study carries.
    if (this.adoptProjectPlan(project, [campaign])) {
      this.dirtyProjects.add(project.id)
      this.mirrorProjectStudies(project)
    }
    mirrorPlan(campaign, project)
    if (!campaign.studyFolderName && (this.explicitProjectIds.has(project.id) || campaign.id !== project.id)) {
      campaign.studyFolderName = this.allocateStudyFolder(project, campaign)
    }
    if (existing) {
      existing.campaign = campaign
    } else {
      this.cache.set(campaign.id, emptySnapshot(campaign))
    }
    // Keep implicit wrapper project title/updatedAt synchronized for legacy single-study campaigns.
    if (!this.explicitProjectIds.has(project.id) && project.id === campaign.id) {
      project.title = campaign.title || project.title
      project.productTarget = campaign.productTarget || project.productTarget
      project.updatedAt = Math.max(project.updatedAt, campaign.updatedAt)
    } else if (campaign.updatedAt > project.updatedAt) {
      project.updatedAt = campaign.updatedAt
    }
    this.markDirty(campaign.id)
    return campaign
  }

  private allocateStudyFolder(project: Project, campaign: Campaign): string {
    const titleSlug = slugifyFolderName(campaign.title || campaign.productTarget, campaign.id).slice(0, 48)
    const reserved = new Set([...this.cache.values()].map((snap) => snap.campaign)
      .filter((study) => projectIdOf(study) === project.id && study.id !== campaign.id)
      .map((study) => study.studyFolderName?.toLowerCase()))
    return uniqueFolderSlug(join(project.folderPath, 'studies'), `${titleSlug}-${campaign.id}`, campaign.id,
      (name) => reserved.has(name.toLowerCase()))
  }

  private ownedStudyDirectory(project: Project, campaign: Campaign): string | undefined {
    const name = campaign.studyFolderName
    if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) return
    if (!lstatSync(project.folderPath, { throwIfNoEntry: false })?.isDirectory()) return
    const studiesDir = join(project.folderPath, 'studies')
    if (!lstatSync(studiesDir, { throwIfNoEntry: false })?.isDirectory()) return
    const directory = join(studiesDir, name)
    const manifest = join(directory, 'study.json')
    if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() ||
        !lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) return
    try {
      if (JSON.parse(readFileSync(manifest, 'utf8'))?.campaign?.id === campaign.id) return directory
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
  }

  /**
   * Delete a study. Its sub-studies are spliced out with it: each one is
   * re-attached to the deleted study's parent (or becomes a top-level study),
   * and the re-attached studies are returned so callers can announce them.
   */
  async deleteCampaign(id: string, { keepProject = false } = {}): Promise<{ grafted: Campaign[]; removedProjectId?: string }> {
    this.assertId(id)
    return this.enqueue(async () => {
      const snap = this.cache.get(id)
      if (!snap) return { grafted: [] }
      const projectId = snap.campaign.projectId ?? id
      const project = this.projects.get(projectId)
      if (keepProject && project) await this.ensureProjectManifest(project)
      const isExplicit = this.explicitProjectIds.has(projectId)
      const remainingSiblings = Array.from(this.cache.values()).filter(
        (s) => s.campaign.id !== id && (s.campaign.projectId ?? s.campaign.id) === projectId
      ).length
      const grafted: Campaign[] = []
      const preserveKnowledge = isExplicit || remainingSiblings > 0
      const removedProjectId = project && !preserveKnowledge ? projectId : undefined
      const removedProjectScope = removedProjectId ? chatScopeForProject(removedProjectId) : undefined
      if (project) {
        const studyDir = this.ownedStudyDirectory(project, snap.campaign)
        if (studyDir) {
          await checkRemoval(studyDir, this.projects.values())
          await fs.rm(studyDir, { recursive: true, force: true })
        }
        if (!isExplicit && id === projectId) {
          if (preserveKnowledge) await fs.rm(join(project.folderPath, 'snapshot.json'), { force: true })
          else if (existsSync(project.folderPath)) {
            await checkRemoval(project.folderPath, this.projects.values(), projectId)
            await fs.rm(project.folderPath, { recursive: true, force: true })
          }
        }
      }
      await fs.rm(join(this.chatDir, `${id}.json`), { force: true })
      if (removedProjectId && removedProjectScope) {
        await fs.rm(join(this.chatDir, `${removedProjectScope}.json`), { force: true })
        this.searchAssets.delete(`knowledge:${removedProjectId}`)
        this.searchAssets.delete(`literature:${removedProjectId}`)
        this.projects.delete(removedProjectId)
        this.chatFallbackCache.delete(removedProjectScope)
        this.sqlite?.deleteProject(removedProjectId)
      }
      this.sqlite?.deleteCampaign(id, preserveKnowledge)
      this.cache.delete(id)
      this.chatFallbackCache.delete(id)
      if (!this.sqlite) {
        const convs = this.readConversationsFallback()
        let changed = false
        for (const [convId, conv] of convs.entries()) {
          if (conv.scopeId === id || conv.scopeId === removedProjectScope) {
            convs.delete(convId)
            changed = true
          } else if (removedProjectId && conv.projectId === removedProjectId) {
            convs.set(convId, { ...conv, projectId: undefined })
            changed = true
          }
        }
        if (changed) {
          await fs.mkdir(this.chatDir, { recursive: true, mode: 0o700 })
          await this.atomicWrite(join(this.chatDir, 'conversations.json'), Array.from(convs.values()))
        }
      }
      const grandparentId = snap.campaign.parentStudyId
      for (const other of this.cache.values()) {
        if (other.campaign.parentStudyId !== id) continue
        if (grandparentId) other.campaign.parentStudyId = grandparentId
        else delete other.campaign.parentStudyId
        grafted.push(structuredClone(other.campaign))
        this.markDirty(other.campaign.id)
      }

      this.dirty.delete(id)
      return { grafted, removedProjectId }
    })
  }

  /**
   * Serialized access to the project folder itself (accepts Project ID or
   * Study/Campaign ID): read a registry file there, or atomically write one.
   */
  withProjectFile<T>(
    id: string,
    operation: (directory: string, write: (name: string, value: unknown) => Promise<void>) => Promise<T>
  ): Promise<T> {
    return this.withProjectDirectory(id, '', operation)
  }

  withSharedKnowledgeDirectory<T>(
    operation: (directory: string, write: (name: string, value: unknown) => Promise<void>) => Promise<T>
  ): Promise<T> {
    return this.enqueue(() => this.accessSharedKnowledgeDirectory(operation))
  }

  withKnowledgePromotion<T>(
    id: string,
    operation: (projectDirectory: string, sharedDirectory: string, write: (name: string, value: unknown) => Promise<void>) => Promise<T>
  ): Promise<T> {
    return this.withKnowledgeDirectory(id, (projectDirectory) =>
      this.accessSharedKnowledgeDirectory((sharedDirectory, write) => operation(projectDirectory, sharedDirectory, write)))
  }

  private accessSharedKnowledgeDirectory<T>(
    operation: (directory: string, write: (name: string, value: unknown) => Promise<void>) => Promise<T>
  ): Promise<T> {
    const directory = join(this.root, 'shared-knowledge')
    return operation(directory, async (name, value) => {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      await this.atomicWrite(join(directory, name), value)
    })
  }

  /** Mirror knowledge entries for cross-project search. */
  syncKnowledgeIndex(tierScope: 'project' | 'shared', idOrCampaignId: string, entries: KnowledgeEntry[]): void {
    const ownerId = tierScope === 'shared'
      ? '__shared__'
      : (() => {
          try {
            return this.resolveProjectId(idOrCampaignId)
          } catch {
            return idOrCampaignId
          }
        })()
    const title = tierScope === 'shared'
      ? 'Shared knowledge'
      : this.projects.get(ownerId)?.title ?? this.cache.get(idOrCampaignId)?.campaign.title ?? ownerId
    try {
      if (this.sqlite) this.sqlite.syncKnowledgeEntries(tierScope, ownerId, title, entries)
      else this.searchAssets.set(`knowledge:${ownerId}`, entries.map((entry) => knowledgeDocument(
        entry, ownerId, title, tierScope === 'project' ? 'project' : entry.tier === 'lab' ? 'lab' : 'chassis'
      )))
    } catch (err) {
      console.error('Could not update the knowledge search index', err)
    }
  }

  /** Mirror a project's literature records for cross-project search. */
  syncLiteratureIndex(idOrCampaignId: string, records: LiteratureRecord[]): void {
    let ownerId: string
    try {
      ownerId = this.resolveProjectId(idOrCampaignId)
    } catch {
      return
    }
    const title = this.projects.get(ownerId)?.title ?? this.cache.get(idOrCampaignId)?.campaign.title ?? ownerId
    try {
      if (this.sqlite) this.sqlite.syncLiteratureEntries(ownerId, title, records)
      else this.searchAssets.set(`literature:${ownerId}`, records.map((record) => literatureDocument(record, ownerId, title)))
    } catch (err) {
      console.error('Could not update the literature search index', err)
    }
  }

  /** Cross-project full-text search via SQLite FTS5 (falls back to in-memory scan). */
  searchGlobal(query: string, opts: GlobalSearchOptions = {}): GlobalSearchHit[] {
    const campaign = opts.campaignId ? this.getCampaign(opts.campaignId) : undefined
    const options = { ...opts, projectId: campaign ? projectIdOf(campaign) : undefined }
    const hits = this.sqlite
      ? this.sqlite.searchGlobal(query, options)
      : searchDocuments(this.searchableRecords(opts), query, options)
    for (const hit of hits) {
      if (hit.owner.kind === 'project') hit.campaignTitle = this.projects.get(hit.owner.id)?.title ?? hit.campaignTitle
    }
    return hits
  }

  private *searchableRecords(opts: GlobalSearchOptions): Generator<SearchDocument> {
    if (!opts.kind || opts.kind === 'knowledge' || opts.kind === 'literature') {
      for (const docs of this.searchAssets.values()) yield* docs
    }
    if (opts.kind === 'knowledge' || opts.kind === 'literature' || opts.knowledgeStatus || opts.knowledgeTier) return
    for (const snap of this.cache.values()) {
      if (!opts.campaignId || snap.campaign.id === opts.campaignId) yield* studyDocuments(snap)
    }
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

  /** The literature folder of a project (accepts Project ID or Study/Campaign ID). */
  literatureDirectory(id: string): string {
    const projectDir = this.projectDirectory(id)
    return join(projectDir, 'literature')
  }

  private withProjectDirectory<T>(
    id: string,
    folder: string,
    operation: (directory: string, write: (name: string, value: unknown) => Promise<void>) => Promise<T>
  ): Promise<T> {
    this.assertId(id)
    return this.enqueue(async () => {
      const projectId = this.resolveProjectId(id)
      const project = this.projects.get(projectId)
      if (!project) throw new Error('Research project not found')
      const directory = join(project.folderPath, folder)
      const isExplicit = this.explicitProjectIds.has(projectId)
      if (isExplicit) this.requireProjectManifest(project)
      return operation(directory, async (name, value) => {
        if (isExplicit) {
          this.requireProjectManifest(project)
          if (folder) await this.ensureDirectory(directory)
        } else {
          await fs.mkdir(directory, { recursive: true, mode: 0o700 })
        }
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

  /** Commit all new results together before making any of them visible. */
  async persistResultBatch(campaignId: string, results: ExperimentalResult[]): Promise<void> {
    await this.enqueue(async () => {
      const current = this.cache.get(campaignId)
      if (!current) throw new Error('Campaign not found')
      const revision = snapshotRevision(current)
      const staged = structuredClone(current)
      staged.revision = revision + 1
      staged.results.push(...results)
      let indexNeedsRetry = false
      await this.persistCampaignSnapshot(staged, this.ensureProjectForCampaign(current.campaign), (error) => {
        indexNeedsRetry = true
        console.warn('Result batch saved, but the SQLite index could not be updated', error)
      })
      current.results.push(...results)
      if (staged.campaign.studyFolderName) current.campaign.studyFolderName = staged.campaign.studyFolderName
      if (snapshotRevision(current) === revision) {
        current.revision = staged.revision
        this.dirty.delete(campaignId)
      } else {
        this.markDirty(campaignId)
      }
      if (indexNeedsRetry) {
        this.dirty.add(campaignId)
        this.scheduleFlush()
      }
    })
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

  /** Atomically debit the conservative reservation before dispatch; settlements may reduce it. */
  adjustBudget(campaignId: string, delta: number, cap?: number): UsageTotals | undefined {
    const snap = this.cache.get(campaignId)
    if (!snap) return undefined
    const totals = snap.usage ?? (snap.usage = emptyUsageTotals())
    const next = Math.max(0, budgetTokenTotal(totals) + delta)
    if (cap && cap > 0 && next > cap) return undefined
    totals.budgetTokens = next
    this.markDirty(campaignId)
    return structuredClone(totals)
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

  restoreUsage(campaignId: string, usage: Partial<UsageTotals>): void {
    const snap = this.cache.get(campaignId)
    if (!snap) throw new Error('Study not found')
    snap.usage = normalizeUsageTotals(usage)
    this.markDirty(campaignId)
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
      const projectId = projectIdFromChatScope(scopeId)
      const studies = projectId ? studiesOfProject(this.listCampaigns(), projectId) : []
      return this.sqlite.listChatConversations(scopeId, opts, studies.map((study) => study.id))
        .map((conversation) => this.withChatProject(conversation))
    }
    const all = Array.from(this.readConversationsFallback().values(), (conversation) => this.withChatProject(conversation))
    const query = opts.query?.trim().toLowerCase()
    const filtered = all.filter((c) => {
      if (!conversationMatchesScope(c, scopeId)) return false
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
    const found = this.sqlite
      ? this.sqlite.getChatConversation(conversationId)
      : this.readConversationsFallback().get(conversationId)
    return found ? this.withChatProject(found) : null
  }

  withChatProject(conversation: ChatConversation): ChatConversation {
    const study = this.getCampaign(conversation.scopeId)
    const projectId = study
      ? projectIdOf(study)
      : projectIdFromChatScope(conversation.scopeId) ?? conversation.projectId
    return { ...conversation, ...(projectId ? { projectId } : {}) }
  }

  private inferWorkspaceChatProject(messages: ChatMessage[]): string | undefined {
    const projects = new Set<string | undefined>()
    for (const message of messages) {
      if (message?.role !== 'user') continue
      const context = message.context
      const study = context?.campaignId ? this.getCampaign(context.campaignId) : undefined
      const studyProject = study ? projectIdOf(study) : undefined
      if (context?.projectId && studyProject && context.projectId !== studyProject) return undefined
      projects.add(context?.projectId ?? studyProject)
    }
    const [projectId] = projects
    return projects.size === 1 && projectId && this.projects.has(projectId) ? projectId : undefined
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

  /** Branching requires the entire prefix, independent of the UI history window. */
  conversationHistory(scopeId: string, conversationId: string): ChatMessage[] {
    this.assertChatScopeId(scopeId)
    this.assertId(conversationId)
    if (this.sqlite) return this.sqlite.conversationHistory(scopeId, conversationId)
    return structuredClone(this.readChatFallback(scopeId).filter(
      (message) => (message.conversationId || legacyConversationId(scopeId)) === conversationId
    ))
  }

  async saveBranch(conversation: ChatConversation, messages: ChatMessage[]): Promise<void> {
    this.assertChatScopeId(conversation.scopeId)
    this.assertId(conversation.id)
    if (this.sqlite) return this.sqlite.saveBranch(conversation, messages)
    await this.enqueue(async () => {
      const { scopeId } = conversation
      const list = [...this.readChatFallback(scopeId), ...messages]
      const conversations = new Map(this.readConversationsFallback())
      conversations.set(conversation.id, conversation)
      await fs.mkdir(this.chatDir, { recursive: true, mode: 0o700 })
      await this.atomicWrite(join(this.chatDir, `${scopeId}.json`), list)
      this.chatFallbackCache.set(scopeId, list)
      await this.atomicWrite(join(this.chatDir, 'conversations.json'), [...conversations.values()])
      this.chatConvFallbackCache = conversations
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

  countChatMessages(scopeId: string, conversationId: string): number {
    if (this.sqlite) return this.sqlite.countChatMessages(conversationId)
    return this.readChatFallback(scopeId).filter(
      (message) => (message.conversationId || legacyConversationId(scopeId)) === conversationId
    ).length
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
      await fs.mkdir(this.chatDir, { recursive: true, mode: 0o700 })
      await this.atomicWrite(join(this.chatDir, `${copy.scopeId}.json`), list)
      this.chatFallbackCache.set(copy.scopeId, list)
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
          const msgs = this.readChatFallback(scopeId).filter((message) => !message.conversationId || message.conversationId === legacyId)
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
    const workspaceMessages = this.readChatFallback(CHAT_WORKSPACE_SCOPE)
    for (const [id, conversation] of map) {
      if (conversation.scopeId !== CHAT_WORKSPACE_SCOPE || conversation.projectId) continue
      const projectId = this.inferWorkspaceChatProject(workspaceMessages.filter(
        (message) => (message.conversationId || legacyConversationId(CHAT_WORKSPACE_SCOPE)) === id
      ))
      if (projectId) map.set(id, { ...conversation, projectId })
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
    if (!chatScopeIdSchema.safeParse(scopeId).success) throw new Error('Invalid chat scope identifier')
  }

  // -- Persistence plumbing -------------------------------------------------

  private markDirty(campaignId: string): void {
    const snapshot = this.cache.get(campaignId)
    if (snapshot) snapshot.revision = snapshotRevision(snapshot) + 1
    this.dirty.add(campaignId)
    this.scheduleFlush()
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.flush().catch((err) => console.error('Could not persist campaign data; pending changes retained', err))
    }, 400)
  }

  async flush(campaignIds?: readonly string[]): Promise<void> {
    if (!campaignIds && this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    await this.enqueue(async () => {
      const selected = campaignIds && new Set(campaignIds)
      const selectedProjects = campaignIds && new Set(campaignIds.map((id) => this.cache.get(id)?.campaign.projectId ?? id))
      const failures: Error[] = []
      for (const projectId of [...this.dirtyProjects]) {
        if (selectedProjects && !selectedProjects.has(projectId)) continue
        this.dirtyProjects.delete(projectId)
        const project = this.projects.get(projectId)
        if (!project || !this.explicitProjectIds.has(projectId)) continue
        try {
          await this.commitProject(project)
        } catch (err) {
          this.dirtyProjects.add(projectId)
          failures.push(new Error(`Could not write the plan of project ${projectId}: ${String(err)}`, { cause: err }))
        }
      }
      const ids = Array.from(this.dirty)
      for (const id of ids) {
        if (selected && !selected.has(id)) continue
        const snap = this.cache.get(id)
        if (!snap) continue
        this.dirty.delete(id)
        try {
          await this.persistCampaignSnapshot(snap, this.ensureProjectForCampaign(snap.campaign))
        } catch (err) {
          this.dirty.add(id)
          failures.push(new Error(`Could not save study ${id}: ${String(err)}`, { cause: err }))
        }
      }
      if (failures.length === 1) throw failures[0]
      if (failures.length) throw new AggregateError(failures, failures.map((failure) => failure.message).join('\n'))
    })
  }

  private async persistCampaignSnapshot(
    snap: CampaignSnapshot,
    project: Project,
    onIndexError?: (error: unknown) => void
  ): Promise<void> {
    const { campaign } = snap
    const isExplicit = this.explicitProjectIds.has(project.id)
    if (isExplicit) this.requireProjectManifest(project)
    const info = lstatSync(project.folderPath, { throwIfNoEntry: false })
    if (info && !info.isDirectory()) throw new Error('Expected a regular project directory')
    let directory = project.folderPath
    let filename = 'snapshot.json'
    if (isExplicit || campaign.id !== project.id) {
      const studiesDir = join(project.folderPath, 'studies')
      const studiesInfo = lstatSync(studiesDir, { throwIfNoEntry: false })
      if (studiesInfo && !studiesInfo.isDirectory()) throw new Error('Expected a regular studies directory')
      const existing = this.ownedStudyDirectory(project, campaign)
      if (existing) {
        directory = existing
      } else {
        campaign.studyFolderName = this.allocateStudyFolder(project, campaign)
        directory = join(studiesDir, campaign.studyFolderName)
      }
      filename = 'study.json'
    }
    const contents = structuredClone(snap)
    if (isExplicit) {
      await this.ensureDirectory(join(project.folderPath, 'studies'), 0o755)
      await this.ensureDirectory(directory, 0o755)
    } else {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    }
    await this.atomicWrite(join(directory, filename), contents)
    try {
      if (isExplicit) this.sqlite?.upsertProject(project)
      this.sqlite?.upsertCampaignSnapshot(contents)
    } catch (error) {
      if (!onIndexError) throw error
      onIndexError(error)
    }
  }

  private async ensureDirectory(directory: string, mode = 0o700): Promise<void> {
    try {
      await fs.mkdir(directory, { mode })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' ||
          !(await fs.lstat(directory)).isDirectory()) throw error
    }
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
    mcpServer: { ...base.mcpServer, ...raw.mcpServer },
    run: migrateRun(base.run, raw.run),
    safety: { ...base.safety, ...raw.safety },
    ...(raw.simulation && typeof raw.simulation === 'object' ? { simulation: raw.simulation } : {}),
    ...(raw.storage && typeof raw.storage === 'object' && raw.storage.workspaceRoot?.trim()
      ? { storage: { workspaceRoot: raw.storage.workspaceRoot.trim() } }
      : {}),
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

function slugifyFolderName(raw: string, fallback: string): string {
  const cleaned = raw
    .normalize('NFKC')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64)
  return cleaned || fallback
}

function uniqueFolderSlug(parentDir: string, title: string, fallbackId: string, reserved = (_name: string) => false): string {
  const base = slugifyFolderName(title, fallbackId)
  const available = (name: string) => !reserved(name) && !lstatSync(join(parentDir, name), { throwIfNoEntry: false })
  if (available(base)) return base
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`
    if (available(candidate)) return candidate
  }
  throw new Error('Could not allocate a unique folder name')
}

async function countFilesAndBytes(dir: string): Promise<{ fileCount: number; totalBytes: number }> {
  let fileCount = 0
  let totalBytes = 0
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return { fileCount: 0, totalBytes: 0 }
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const sub = await countFilesAndBytes(full)
      fileCount += sub.fileCount
      totalBytes += sub.totalBytes
    } else if (entry.isFile()) {
      fileCount += 1
      totalBytes += await safeFileSize(full)
    }
  }
  return { fileCount, totalBytes }
}

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function readKnowledgeFile(file: string): KnowledgeEntry[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(raw)) throw new Error('Expected a list of knowledge entries')
    return raw.map((entry) => knowledgeEntryRecordSchema.parse(entry))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error(`Could not read knowledge entries at ${file}`, { cause: error })
  }
}

function readLiteratureFile(file: string): LiteratureRecord[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(raw)) throw new Error('Expected a list of literature records')
    return raw.filter((record): record is LiteratureRecord => typeof record?.id === 'string' && typeof record.title === 'string')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error(`Could not read literature records at ${file}`, { cause: error })
  }
}
