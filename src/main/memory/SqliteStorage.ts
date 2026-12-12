import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { CampaignSnapshot, Project } from '@shared/domain'
import {
  CHAT_ALL_SCOPES,
  CHAT_WORKSPACE_SCOPE,
  chatScopeForProject,
  deriveConversationTitle,
  projectIdFromChatScope,
  type ChatConversation,
  type ChatMessage,
  type ListChatConversationsOptions
} from '@shared/chat'
import type { GlobalSearchHit, GlobalSearchOptions } from '@shared/ipc'
import type { KnowledgeEntry, KnowledgeEntryTier } from '@shared/knowledge'
import type { LiteratureRecord } from '@shared/literature'
import { hostDisplayName } from '@shared/hosts'
import { buildFtsQuery, ftsDocumentText, ftsQueryTokens, leadOf, markedExcerpt } from '@shared/knowledgeText'

interface SqliteStatement {
  run(...params: unknown[]): unknown
  all(...params: unknown[]): Record<string, unknown>[]
  get(...params: unknown[]): Record<string, unknown> | undefined
}

interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}

type DatabaseSyncCtor = new (location: string) => SqliteDatabase

function loadDatabaseSync(): DatabaseSyncCtor | null {
  try {
    const req = typeof require === 'function' ? require : createRequire(import.meta.url)
    const modName = ['node', 'sqlite'].join(':')
    const mod = req(modName) as { DatabaseSync?: DatabaseSyncCtor }
    return typeof mod?.DatabaseSync === 'function' ? mod.DatabaseSync : null
  } catch {
    return null
  }
}

/**
 * Layout version of the cross-project search index. The index only caches the
 * stored records, so a layout change drops it and rebuilds it from them.
 * Earlier databases carry version 0 and the first layout.
 */
const SEARCH_INDEX_VERSION = 2

const SEARCH_COLUMNS = '(record_id, kind, campaign_id, campaign_title, title, body, title_tokens, body_tokens, knowledge_status, knowledge_tier, updated_at)'
/** bm25 weights follow the column order; only the two token columns are searched, the title above the body. */
const SEARCH_RANK = 'bm25(search_fts, 0, 0, 0, 0, 0, 0, 2.0, 1.0, 0, 0)'
/**
 * Embedded SQLite (WAL + FTS5) persistence and cross-project full-text search
 * engine backed by Node's built-in `node:sqlite`. Degrades cleanly to null when
 * running on older runtimes without `node:sqlite`.
 */
export class SqliteStorage {
  private db: SqliteDatabase
  private closed = false
  private searchRowInsert: SqliteStatement | null = null
  private indexedStudies = new Map<string, string>()

  private constructor(db: SqliteDatabase) {
    this.db = db
    this.migrate()
  }

  static open(rootDir: string): SqliteStorage | null {
    const DatabaseSync = loadDatabaseSync()
    if (!DatabaseSync) return null
    let db: SqliteDatabase | undefined
    try {
      db = new DatabaseSync(join(rootDir, 'strain-co-scientist.db'))
      return new SqliteStorage(db)
    } catch (err) {
      try { db?.close() } catch { /* The database could not be opened. */ }
      console.error('Could not initialize SQLite storage; falling back to JSON files', err)
      return null
    }
  }

  private migrate(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        updated_at INTEGER NOT NULL,
        title TEXT NOT NULL,
        product_target TEXT NOT NULL,
        folder_path TEXT NOT NULL,
        project_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY,
        updated_at INTEGER NOT NULL,
        title TEXT NOT NULL,
        product_target TEXT NOT NULL,
        host_preset TEXT NOT NULL,
        status TEXT NOT NULL,
        snapshot_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS knowledge_entries (
        id TEXT PRIMARY KEY,
        tier TEXT NOT NULL,
        campaign_id TEXT NOT NULL,
        host TEXT,
        pathway_id TEXT,
        status TEXT NOT NULL,
        kind TEXT NOT NULL,
        statement TEXT NOT NULL,
        scope TEXT,
        notes TEXT,
        updated_at INTEGER NOT NULL,
        entry_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS recovered_chat_batches (
        digest TEXT PRIMARY KEY
      );

      CREATE TABLE IF NOT EXISTS chat_conversations (
        id TEXT PRIMARY KEY,
        scope_id TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        message_count INTEGER NOT NULL DEFAULT 0,
        last_message_preview TEXT,
        last_model TEXT,
        project_id TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_chat_conversations_scope_updated
        ON chat_conversations(scope_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        scope_id TEXT NOT NULL,
        conversation_id TEXT,
        role TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        message_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chat_messages_scope_created
        ON chat_messages(scope_id, created_at);
    `)

    const cols = this.db.prepare('PRAGMA table_info(chat_messages)').all() as Array<{ name?: string }>
    if (!cols.some((c) => c.name === 'conversation_id')) {
      this.db.exec('ALTER TABLE chat_messages ADD COLUMN conversation_id TEXT')
    }
    const conversationCols = this.db.prepare('PRAGMA table_info(chat_conversations)').all()
    if (!conversationCols.some((c) => c.name === 'project_id')) {
      this.db.exec('ALTER TABLE chat_conversations ADD COLUMN project_id TEXT')
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_chat_messages_conv_created
        ON chat_messages(conversation_id, created_at);
    `)
    this.migrateLegacyChatMessages()
    this.migrateSearchIndex()
  }

  /**
   * Create the search index, or replace one written in an earlier layout.
   * Records are indexed as pre-tokenized text next to their raw title and body
   * (kept for snippets), because FTS5's tokenizer cannot split Chinese text.
   */
  private migrateSearchIndex(): void {
    const columns = (this.db.prepare('PRAGMA table_info(search_fts)').all() as Array<{ name?: string }>)
      .map(({ name }) => name)
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    if (columns.includes('updated_at') && version >= SEARCH_INDEX_VERSION) return
    this.runTransaction(() => {
      if (columns.length) this.db.exec('DROP TABLE search_fts')
      this.db.exec(`
        CREATE VIRTUAL TABLE search_fts USING fts5(
          record_id UNINDEXED,
          kind UNINDEXED,
          campaign_id UNINDEXED,
          campaign_title UNINDEXED,
          title UNINDEXED,
          body UNINDEXED,
          title_tokens,
          body_tokens,
          knowledge_status UNINDEXED,
          knowledge_tier UNINDEXED,
          updated_at UNINDEXED,
          tokenize = 'unicode61'
        )
      `)
      this.searchRowInsert = null
      this.reindexStoredRecords()
      this.db.exec(`PRAGMA user_version = ${SEARCH_INDEX_VERSION}`)
    })
  }

  /** Fill a fresh search index from the studies and knowledge entries stored in SQLite. */
  private reindexStoredRecords(): void {
    for (const row of this.db.prepare('SELECT snapshot_json FROM campaigns').all()) {
      try {
        this.indexSnapshot(JSON.parse(String(row.snapshot_json)) as CampaignSnapshot)
      } catch {
        // Skip damaged rows rather than failing startup.
      }
    }
    const ownerTitle = this.db.prepare(`
      SELECT COALESCE(
        (SELECT CASE WHEN json_valid(p.project_json) THEN json_extract(p.project_json, '$.title') END
          FROM projects p WHERE p.id = ?),
        (SELECT c.title FROM campaigns c WHERE c.id = ?),
        ?
      ) AS title
    `)
    for (const row of this.db.prepare('SELECT entry_json, campaign_id, tier FROM knowledge_entries').all()) {
      try {
        const entry = JSON.parse(String(row.entry_json)) as KnowledgeEntry
        const tier = row.tier as KnowledgeEntryTier
        const shared = tier === 'chassis' || tier === 'lab'
        const ownerId = String(row.campaign_id)
        this.indexSearchRow(
          entry.id, 'knowledge', ownerId,
          shared ? (tier === 'lab' ? 'Lab knowledge' : 'Chassis knowledge') : String(ownerTitle.get(ownerId, ownerId, ownerId)?.title ?? ownerId),
          entry.statement, knowledgeSearchBody(entry), entry.updatedAt, { ...entry, tier }
        )
      } catch {
        // Skip damaged rows rather than failing startup.
      }
    }
  }

  private insertSearchRowStatement(): SqliteStatement {
    this.searchRowInsert ??= this.db.prepare(
      `INSERT INTO search_fts ${SEARCH_COLUMNS} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    return this.searchRowInsert
  }

  /** Add one record to the search index: its raw text for snippets, its tokens for matching, its date for listing. */
  private indexSearchRow(
    recordId: string, kind: GlobalSearchHit['kind'], ownerId: string, ownerTitle: string, title: string, body: string,
    updatedAt: number, knowledge?: Pick<KnowledgeEntry, 'status' | 'tier'>
  ): void {
    this.insertSearchRowStatement().run(
      recordId, kind, ownerId, ownerTitle, title, body, ftsDocumentText(`${title}\n${recordId}`), ftsDocumentText(body),
      knowledge?.status ?? null, knowledge?.tier ?? null, updatedAt
    )
  }

  /** Replace the indexed records of one study; its knowledge entries are managed by `syncKnowledgeEntries`. */
  private indexSnapshot(snap: CampaignSnapshot): void {
    const { campaign } = snap
    this.db.prepare("DELETE FROM search_fts WHERE campaign_id = ? AND kind NOT IN ('knowledge', 'literature')").run(campaign.id)
    for (const d of snap.designs ?? []) {
      const body = [
        d.summary,
        d.mechanism,
        d.predictedEffect,
        ...(d.interventions ?? []).map((iv) => `${iv.type} ${iv.targets.join(' ')} ${iv.details}`),
        ...(d.metabolicTargets ?? []).map((t) => `${t.name} ${t.hypothesis} ${t.readout}`),
        ...(d.risks ?? []),
        ...(d.citations ?? []).map((c) => `${c.title} ${c.note ?? ''}`)
      ].filter(Boolean).join('\n')
      this.indexSearchRow(d.id, 'design', campaign.id, campaign.title, d.title, body, d.createdAt)
    }
    for (const r of snap.reviews ?? []) {
      this.indexSearchRow(r.id, 'review', campaign.id, campaign.title, `${r.type} review (${r.verdict})`, [r.narrative, ...r.evidence].join('\n'), r.createdAt)
    }
    for (const res of snap.results ?? []) {
      const title = [res.runLabel, res.strainLabel, res.outcome].filter(Boolean).join(' · ') || res.outcome
      const body = [res.observations, res.conditions, res.assay, res.controlStrain].filter(Boolean).join('\n')
      this.indexSearchRow(res.id, 'result', campaign.id, campaign.title, title, body, res.createdAt)
    }
    for (const meta of snap.metaReviews ?? []) {
      const body = [
        meta.overview.summary,
        ...(meta.overview.openGaps ?? []),
        ...meta.critiquePatterns,
        ...meta.overview.areas.map((a) =>
          [
            a.phaseLabel,
            a.title,
            a.justification,
            ...(a.dependsOn ?? []),
            a.decisionRule,
            ...(a.readouts ?? []),
            ...a.exampleExperiments
          ].filter(Boolean).join(' ')
        )
      ].filter(Boolean).join('\n')
      this.indexSearchRow(meta.id, 'roadmap', campaign.id, campaign.title, `Cycle ${meta.cycle} roadmap`, body, meta.createdAt)
    }
  }

  private migrateLegacyChatMessages(): void {
    const scopeRows = this.db.prepare(`
      SELECT DISTINCT scope_id FROM chat_messages
      WHERE conversation_id IS NULL OR conversation_id = ''
    `).all()
    if (!scopeRows.length) return

    this.runTransaction(() => {
      for (const row of scopeRows) {
        const scopeId = String(row.scope_id)
        const convId = legacyConversationId(scopeId)
        const msgRows = this.db.prepare(`
          SELECT id, created_at, message_json FROM chat_messages
          WHERE scope_id = ? AND (conversation_id IS NULL OR conversation_id = '')
          ORDER BY created_at ASC, rowid ASC
        `).all(scopeId)
        if (!msgRows.length) continue

        const parsed: ChatMessage[] = []
        for (const mRow of msgRows) {
          try {
            const msg = JSON.parse(String(mRow.message_json)) as ChatMessage
            parsed.push({ ...msg, conversationId: convId })
          } catch {
            // Skip malformed legacy rows
          }
        }
        if (!parsed.length) continue

        const firstUser = parsed.find((m) => m.role === 'user' && m.content.trim())
        const lastMsg = parsed[parsed.length - 1]
        const lastWithModel = [...parsed].reverse().find((m) => m.model)
        const title = firstUser ? deriveConversationTitle(firstUser.content) || 'Conversation' : 'Conversation'
        const preview = lastMsg?.content ? lastMsg.content.replace(/\s+/g, ' ').trim().slice(0, 120) : undefined

        this.db.prepare(`
          INSERT OR IGNORE INTO chat_conversations
            (id, scope_id, title, created_at, updated_at, pinned, archived, message_count, last_message_preview, last_model)
          VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?)
        `).run(
          convId,
          scopeId,
          title,
          parsed[0].createdAt,
          lastMsg.createdAt,
          parsed.length,
          preview ?? null,
          lastWithModel?.model ?? null
        )

        const updateMsg = this.db.prepare(`
          UPDATE chat_messages
          SET conversation_id = ?, message_json = ?
          WHERE id = ?
        `)
        for (const msg of parsed) {
          updateMsg.run(convId, JSON.stringify(msg), msg.id)
        }
      }
    })
  }

  listProjects(): Project[] {
    if (this.closed) return []
    const rows = this.db.prepare('SELECT project_json FROM projects ORDER BY updated_at DESC').all()
    const projects: Project[] = []
    for (const row of rows) {
      try {
        projects.push(JSON.parse(String(row.project_json)) as Project)
      } catch {
        // Skip damaged rows rather than failing startup.
      }
    }
    return projects
  }

  upsertProject(project: Project): void {
    if (this.closed) return
    this.db.prepare(`
      INSERT INTO projects (id, updated_at, title, product_target, folder_path, project_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        updated_at = excluded.updated_at,
        title = excluded.title,
        product_target = excluded.product_target,
        folder_path = excluded.folder_path,
        project_json = excluded.project_json
    `).run(
      project.id,
      project.updatedAt,
      project.title,
      project.productTarget,
      project.folderPath,
      JSON.stringify(project)
    )
  }

  deleteProject(id: string): void {
    if (this.closed) return
    this.runTransaction(() => {
      this.db.prepare('DELETE FROM projects WHERE id = ?').run(id)
      this.db.prepare('DELETE FROM knowledge_entries WHERE campaign_id = ?').run(id)
      this.db.prepare('DELETE FROM search_fts WHERE campaign_id = ?').run(id)
      const projectScope = chatScopeForProject(id)
      this.db.prepare('DELETE FROM chat_messages WHERE scope_id IN (?, ?)').run(id, projectScope)
      this.db.prepare('DELETE FROM chat_conversations WHERE scope_id IN (?, ?)').run(id, projectScope)
      this.db.prepare('UPDATE chat_conversations SET project_id = NULL WHERE scope_id = ? AND project_id = ?')
        .run(CHAT_WORKSPACE_SCOPE, id)
    })
    this.indexedStudies.delete(id)
  }

  listCampaignSnapshots(): CampaignSnapshot[] {
    if (this.closed) return []
    const rows = this.db.prepare('SELECT snapshot_json FROM campaigns ORDER BY updated_at DESC').all()
    const snapshots: CampaignSnapshot[] = []
    for (const row of rows) {
      try {
        snapshots.push(JSON.parse(String(row.snapshot_json)) as CampaignSnapshot)
      } catch {
        // Skip damaged rows rather than failing startup.
      }
    }
    return snapshots
  }

  upsertCampaignSnapshot(snap: CampaignSnapshot): void {
    if (this.closed) return
    const { campaign } = snap
    const fingerprint = createHash('sha256').update(JSON.stringify([
      campaign.title, snap.designs, snap.reviews, snap.results, snap.metaReviews
    ])).digest('hex')
    const searchChanged = this.indexedStudies.get(campaign.id) !== fingerprint
    const tx = () => {
      this.db.prepare(`
        INSERT INTO campaigns (id, updated_at, title, product_target, host_preset, status, snapshot_json)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          updated_at = excluded.updated_at,
          title = excluded.title,
          product_target = excluded.product_target,
          host_preset = excluded.host_preset,
          status = excluded.status,
          snapshot_json = excluded.snapshot_json
      `).run(
        campaign.id,
        campaign.updatedAt,
        campaign.title,
        campaign.productTarget,
        campaign.host.preset,
        campaign.status,
        JSON.stringify(snap)
      )

      if (searchChanged) this.indexSnapshot(snap)
    }
    this.runTransaction(tx)
    this.indexedStudies.set(campaign.id, fingerprint)
  }

  deleteCampaign(id: string, preserveKnowledge = false): void {
    if (this.closed) return
    this.runTransaction(() => {
      this.db.prepare('DELETE FROM campaigns WHERE id = ?').run(id)
      if (!preserveKnowledge) {
        this.db.prepare('DELETE FROM knowledge_entries WHERE campaign_id = ?').run(id)
        this.db.prepare('DELETE FROM search_fts WHERE campaign_id = ?').run(id)
      } else {
        // The project outlives the study, and so do the knowledge and literature it owns.
        this.db.prepare("DELETE FROM search_fts WHERE campaign_id = ? AND kind NOT IN ('knowledge', 'literature')").run(id)
      }
      this.db.prepare('DELETE FROM chat_messages WHERE scope_id = ?').run(id)
      this.db.prepare('DELETE FROM chat_conversations WHERE scope_id = ?').run(id)
    })
    this.indexedStudies.delete(id)
  }

  syncKnowledgeEntries(
    tierScope: 'project' | 'shared',
    campaignId: string,
    campaignTitle: string,
    entries: KnowledgeEntry[]
  ): void {
    if (this.closed) return
    this.runTransaction(() => this.replaceKnowledgeEntries(tierScope, campaignId, campaignTitle, entries))
  }

  private replaceKnowledgeEntries(
    tierScope: 'project' | 'shared', ownerId: string, ownerTitle: string, entries: KnowledgeEntry[]
  ): void {
    this.db.prepare('DELETE FROM knowledge_entries WHERE campaign_id = ?').run(ownerId)
    this.db.prepare("DELETE FROM search_fts WHERE campaign_id = ? AND kind = 'knowledge'").run(ownerId)
    const insertEntry = this.db.prepare(`
      INSERT OR REPLACE INTO knowledge_entries
        (id, tier, campaign_id, host, pathway_id, status, kind, statement, scope, notes, updated_at, entry_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    for (const entry of entries) {
      const tier: KnowledgeEntryTier = tierScope === 'shared'
        ? (entry.tier === 'lab' ? 'lab' : 'chassis')
        : 'project'
      const title = tierScope === 'shared'
        ? (tier === 'lab' ? 'Lab knowledge' : 'Chassis knowledge')
        : ownerTitle
      insertEntry.run(
        entry.id,
        tier,
        ownerId,
        entry.host ?? null,
        entry.pathwayId ?? null,
        entry.status,
        entry.kind,
        entry.statement,
        entry.scope ?? null,
        entry.notes ?? null,
        entry.updatedAt,
        JSON.stringify({ ...entry, tier })
      )
      this.indexSearchRow(entry.id, 'knowledge', ownerId, title, entry.statement, knowledgeSearchBody(entry), entry.updatedAt, { ...entry, tier })
    }
  }

  /** Mirror a project's literature records into the search index for cross-project search. */
  syncLiteratureEntries(projectId: string, projectTitle: string, records: LiteratureRecord[]): void {
    if (this.closed) return
    this.runTransaction(() => this.replaceLiteratureEntries(projectId, projectTitle, records))
  }

  private replaceLiteratureEntries(projectId: string, projectTitle: string, records: LiteratureRecord[]): void {
    this.db.prepare("DELETE FROM search_fts WHERE campaign_id = ? AND kind = 'literature'").run(projectId)
    for (const record of records) {
      this.indexSearchRow(record.id, 'literature', projectId, projectTitle, record.title, literatureSearchBody(record), record.addedAt)
    }
  }

  /**
   * Records matching every query word, best first. Without a query, the newest
   * records first, so the knowledge base can be browsed.
   */
  searchGlobal(query: string, opts: GlobalSearchOptions & { projectId?: string } = {}): GlobalSearchHit[] {
    if (this.closed) return []
    const browsing = !query.trim()
    const phrases = browsing ? '' : buildFtsQuery(query)
    if (!browsing && !phrases) return []
    const terms = ftsQueryTokens(query)
    const limit = Number.isFinite(opts.limit) ? Math.max(1, Math.min(100, Math.trunc(opts.limit!))) : 30
    const clauses: string[] = []
    const params: (string | number)[] = []
    if (!browsing) {
      clauses.push('search_fts MATCH ?')
      params.push(`({title_tokens body_tokens} : (${phrases}))`)
    }
    if (opts.campaignId) {
      clauses.push("(campaign_id IN (?, ?) OR (kind = 'knowledge' AND campaign_id = '__shared__'))")
      params.push(opts.campaignId, opts.projectId ?? opts.campaignId)
    }
    if (opts.kind) {
      clauses.push('kind = ?')
      params.push(opts.kind)
    } else if (browsing) {
      // A review is reached through its design or a search; listed alone it would crowd out the other records.
      clauses.push("kind != 'review'")
    }
    const rows = this.db.prepare(`
      SELECT record_id, kind, campaign_id, campaign_title, title, body, knowledge_status, knowledge_tier,
        ${browsing ? 0 : SEARCH_RANK} AS rank
      FROM search_fts
      ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
      ORDER BY ${browsing ? 'updated_at DESC' : 'rank'}, campaign_id, kind, record_id
      LIMIT ?
    `).all(...params, limit)

    return rows.map((row): GlobalSearchHit => {
      const id = String(row.campaign_id)
      const kind = row.kind as GlobalSearchHit['kind']
      // Knowledge and literature belong to a project, the other records to one of its studies.
      const owner: GlobalSearchHit['owner'] = kind !== 'knowledge' && kind !== 'literature'
        ? { kind: 'study', id }
        : id === '__shared__' ? { kind: 'shared' } : { kind: 'project', id }
      // Show where the record matched: its body where the words occur, or its title. A listed
      // record opens with the first line of its body.
      const title = String(row.title ?? row.record_id)
      const body = typeof row.body === 'string' ? row.body : ''
      return {
        recordId: String(row.record_id),
        kind,
        owner,
        campaignId: id,
        campaignTitle: String(row.campaign_title),
        title,
        snippet: markedExcerpt(body, terms) ?? markedExcerpt(title, terms) ?? (leadOf(body) || title),
        score: Math.abs(Number(row.rank) || 0),
        ...(kind === 'knowledge' ? {
          knowledgeStatus: row.knowledge_status as GlobalSearchHit['knowledgeStatus'],
          knowledgeTier: row.knowledge_tier as GlobalSearchHit['knowledgeTier']
        } : {})
      }
    })
  }

  listChatConversations(
    scopeId: string,
    opts: ListChatConversationsOptions = {},
    projectStudyIds: string[] = []
  ): ChatConversation[] {
    if (this.closed) return []
    const clauses: string[] = []
    const params: unknown[] = []

    const projectId = projectIdFromChatScope(scopeId)
    if (projectId) {
      const scopes = [scopeId, ...projectStudyIds]
      clauses.push(`(c.scope_id IN (${scopes.map(() => '?').join(', ')}) OR (c.scope_id = ? AND c.project_id = ?))`)
      params.push(...scopes, CHAT_WORKSPACE_SCOPE, projectId)
    } else if (scopeId !== CHAT_ALL_SCOPES) {
      clauses.push('c.scope_id = ?')
      params.push(scopeId)
      if (scopeId === CHAT_WORKSPACE_SCOPE) clauses.push('c.project_id IS NULL')
    }
    if (!opts.includeArchived) {
      clauses.push('c.archived = 0')
    }
    const query = opts.query?.trim().toLowerCase()
    if (query) {
      clauses.push(`(
        instr(lower(c.title), ?) OR instr(lower(c.last_message_preview), ?) OR EXISTS (
          SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id
            AND CASE WHEN json_valid(m.message_json)
              THEN instr(lower(json_extract(m.message_json, '$.content')), ?)
            END
        )
      )`)
      params.push(query, query, query)
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db.prepare(`
      SELECT c.*
      FROM chat_conversations c
      ${where}
      ORDER BY c.pinned DESC, c.updated_at DESC, c.created_at DESC
    `).all(...params)

    return rows.map(rowToConversation)
  }

  getChatConversation(conversationId: string): ChatConversation | null {
    if (this.closed) return null
    const row = this.db.prepare(`
      SELECT *
      FROM chat_conversations
      WHERE id = ?
    `).get(conversationId)
    return row ? rowToConversation(row) : null
  }

  upsertChatConversation(conversation: ChatConversation): void {
    if (this.closed) return
    this.db.prepare(`
      INSERT INTO chat_conversations
        (id, scope_id, title, created_at, updated_at, pinned, archived, message_count, last_message_preview, last_model, project_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        scope_id = excluded.scope_id,
        title = excluded.title,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        pinned = excluded.pinned,
        archived = excluded.archived,
        message_count = excluded.message_count,
        last_message_preview = excluded.last_message_preview,
        last_model = excluded.last_model,
        project_id = excluded.project_id
    `).run(
      conversation.id,
      conversation.scopeId,
      conversation.title,
      conversation.createdAt,
      conversation.updatedAt,
      conversation.pinned ? 1 : 0,
      conversation.archived ? 1 : 0,
      conversation.messageCount,
      conversation.lastMessagePreview ?? null,
      conversation.lastModel ?? null,
      conversation.scopeId === CHAT_WORKSPACE_SCOPE ? conversation.projectId ?? null : null
    )
  }

  recoverWorkspaceChatProjects(resolveProject: (messages: ChatMessage[]) => string | undefined): void {
    const rows = this.db.prepare(`
      SELECT c.id, m.message_json FROM chat_conversations c
      JOIN chat_messages m ON m.conversation_id = c.id AND m.role = 'user'
      WHERE c.scope_id = ? AND c.project_id IS NULL
    `).all(CHAT_WORKSPACE_SCOPE)
    const byConversation = new Map<string, ChatMessage[] | null>()
    for (const row of rows) {
      const id = String(row.id)
      const existing = byConversation.get(id)
      if (existing === null) continue
      const messages = existing ?? []
      try {
        const message = JSON.parse(String(row.message_json)) as ChatMessage
        if (message?.role !== 'user') {
          byConversation.set(id, null)
          continue
        }
        messages.push(message)
        byConversation.set(id, messages)
      } catch {
        byConversation.set(id, null)
      }
    }
    const update = this.db.prepare('UPDATE chat_conversations SET project_id = ? WHERE id = ?')
    if (byConversation.size) {
      this.runTransaction(() => {
        for (const [id, messages] of byConversation) {
          if (!messages) continue
          const projectId = resolveProject(messages)
          if (projectId) update.run(projectId, id)
        }
      })
    }
  }

  deleteChatConversation(conversationId: string): void {
    if (this.closed) return
    this.runTransaction(() => {
      this.db.prepare('DELETE FROM chat_messages WHERE conversation_id = ?').run(conversationId)
      this.db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(conversationId)
    })
  }

  /** Never replace an existing SQLite record with a stale fallback copy. */
  importChats(conversations: ChatConversation[], messages: ChatMessage[]): void {
    // The process can exit after commit but before the JSON directory is archived.
    const digest = createHash('sha256').update(JSON.stringify([conversations, messages])).digest('hex')
    this.runTransaction(() => {
      if (this.db.prepare('SELECT 1 FROM recovered_chat_batches WHERE digest = ?').get(digest)) return
      this.db.prepare('INSERT INTO recovered_chat_batches (digest) VALUES (?)').run(digest)
      const known = this.db.prepare('SELECT conversation_id FROM chat_messages WHERE id = ?')
      for (const conversation of conversations) {
        const existing = this.getChatConversation(conversation.id)
        if (!existing) this.upsertChatConversation(conversation)
        else if (existing.scopeId !== conversation.scopeId) throw new Error('Conflicting chat scopes')
      }
      for (const message of messages) {
        const existing = known.get(message.id)
        if (!existing) this.upsertChatMessage(message)
        else if (existing.conversation_id !== message.conversationId) throw new Error('Conflicting chat messages')
      }
      for (const { id } of conversations) {
        const conversation = this.getChatConversation(id)!
        const [last] = this.listChatMessages(conversation.scopeId, 1, id)
        this.upsertChatConversation({
          ...conversation,
          messageCount: this.countChatMessages(id),
          updatedAt: Math.max(conversation.updatedAt, last?.createdAt ?? 0),
          lastMessagePreview: last?.content.replace(/\s+/g, ' ').trim().slice(0, 120)
        })
      }
    })
  }

  saveBranch(conversation: ChatConversation, messages: ChatMessage[]): void {
    this.runTransaction(() => {
      this.upsertChatConversation(conversation)
      for (const message of messages) this.upsertChatMessage(message)
    })
  }

  conversationHistory(scopeId: string, conversationId: string): ChatMessage[] {
    return this.readMessages(scopeId, -1, conversationId)
  }

  listChatMessages(scopeId: string, limit = 200, conversationId?: string): ChatMessage[] {
    if (this.closed) return []
    return this.readMessages(scopeId, Math.max(1, Math.min(500, Math.floor(limit))), conversationId)
  }

  private readMessages(scopeId: string, bounded: number, conversationId?: string): ChatMessage[] {
    const rows = conversationId
      ? this.db.prepare(`
          SELECT message_json FROM chat_messages
          WHERE conversation_id = ? AND scope_id = ?
          ORDER BY created_at DESC, rowid DESC
          LIMIT ?
        `).all(conversationId, scopeId, bounded)
      : this.db.prepare(`
          SELECT message_json FROM chat_messages
          WHERE scope_id = ?
          ORDER BY created_at DESC, rowid DESC
          LIMIT ?
        `).all(scopeId, bounded)
    const messages: ChatMessage[] = []
    for (let i = rows.length - 1; i >= 0; i--) {
      try {
        messages.push(JSON.parse(String(rows[i].message_json)) as ChatMessage)
      } catch {
        // Skip damaged rows rather than breaking chat history load.
      }
    }
    return messages
  }

  countChatMessages(conversationId: string): number {
    if (this.closed) return 0
    return Number(this.db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE conversation_id = ?')
      .get(conversationId)?.count ?? 0)
  }

  upsertChatMessage(message: ChatMessage): void {
    if (this.closed) return
    const convId = message.conversationId || legacyConversationId(message.scopeId)
    const payload = message.conversationId ? message : { ...message, conversationId: convId }
    this.db.prepare(`
      INSERT INTO chat_messages (id, scope_id, conversation_id, role, created_at, message_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        scope_id = excluded.scope_id,
        conversation_id = excluded.conversation_id,
        role = excluded.role,
        created_at = excluded.created_at,
        message_json = excluded.message_json
    `).run(payload.id, payload.scopeId, convId, payload.role, payload.createdAt, JSON.stringify(payload))
  }

  clearChatMessages(scopeId: string, conversationId?: string): void {
    if (this.closed) return
    if (conversationId) {
      this.runTransaction(() => {
        this.db.prepare('DELETE FROM chat_messages WHERE conversation_id = ? AND scope_id = ?').run(conversationId, scopeId)
        this.db.prepare(`
          UPDATE chat_conversations
          SET message_count = 0, last_message_preview = NULL, last_model = NULL, updated_at = ?
          WHERE id = ? AND scope_id = ?
        `).run(Date.now(), conversationId, scopeId)
      })
      return
    }
    this.runTransaction(() => {
      this.db.prepare('DELETE FROM chat_messages WHERE scope_id = ?').run(scopeId)
      this.db.prepare('DELETE FROM chat_conversations WHERE scope_id = ?').run(scopeId)
    })
  }

  ftsRowCount(): number {
    if (this.closed) return 0
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM search_fts').get()
    return Number(row?.cnt ?? 0) || 0
  }

  rebuildSearchIndex(
    snapshots: CampaignSnapshot[],
    projects: { project: Project; entries: KnowledgeEntry[]; literature: LiteratureRecord[] }[],
    shared: KnowledgeEntry[]
  ): void {
    if (this.closed) return
    this.runTransaction(() => {
      this.db.prepare('DELETE FROM search_fts').run()
      this.db.prepare('DELETE FROM knowledge_entries').run()
      for (const snapshot of snapshots) this.indexSnapshot(snapshot)
      for (const { project, entries, literature } of projects) {
        this.replaceKnowledgeEntries('project', project.id, project.title, entries)
        this.replaceLiteratureEntries(project.id, project.title, literature)
      }
      this.replaceKnowledgeEntries('shared', '__shared__', 'Shared knowledge', shared)
    })
    this.indexedStudies.clear()
  }

  compact(): void {
    if (this.closed) return
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    this.db.exec('VACUUM;')
  }

  private runTransaction(fn: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      fn()
      this.db.exec('COMMIT')
    } catch (err) {
      try { this.db.exec('ROLLBACK') } catch { /* ignore rollback error */ }
      throw err
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    try {
      this.db.close()
    } catch {
      // ignore close errors on shutdown
    }
  }
}

export function legacyConversationId(scopeId: string): string {
  return `legacy_${scopeId}`
}

/** What cross-project search reads in a knowledge entry besides its statement. */
function knowledgeSearchBody(entry: KnowledgeEntry): string {
  // Free text comes first: the opening line of a listed entry is shown under its statement.
  return [
    entry.notes, entry.refutation, entry.scope,
    entry.host && hostDisplayName(entry.host, entry.hostName),
    ...entry.sources.map(({ note }) => note), entry.originProjectTitle
  ].filter(Boolean).join('\n')
}

/** What cross-project search reads in a literature record besides its title. */
function literatureSearchBody(record: LiteratureRecord): string {
  return [[record.firstAuthor, record.year, record.doi].filter(Boolean).join(' · '), record.url]
    .filter(Boolean).join('\n')
}

function rowToConversation(row: Record<string, unknown>): ChatConversation {
  return {
    id: String(row.id),
    scopeId: String(row.scope_id),
    ...(row.project_id ? { projectId: String(row.project_id) } : {}),
    title: String(row.title),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    pinned: Boolean(Number(row.pinned)),
    archived: Boolean(Number(row.archived)),
    messageCount: Number(row.message_count) || 0,
    ...(row.last_message_preview ? { lastMessagePreview: String(row.last_message_preview) } : {}),
    ...(row.last_model ? { lastModel: String(row.last_model) } : {})
  }
}
