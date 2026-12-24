import { createHash, randomUUID } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { CHAT_ACTION_KINDS, CHAT_ALL_SCOPES, CHAT_WORKSPACE_SCOPE, chatScopeForProject, chatScopeIdSchema, type ChatConversation, type ChatMessage } from '@shared/chat'
import type { CampaignSnapshot, Project } from '@shared/domain'
import type { ProjectBackupPreview } from '@shared/ipc'
import { knowledgeEntryRecordSchema } from '@shared/knowledge'
import { literatureMetadataSchema, literatureFormats } from '@shared/literature'
import { archiveEnvelopeSchema, ARCHIVE_FORMAT, ARCHIVE_VERSION } from './ProjectArchiveSchema'
import { checkProjectLocation } from './ProjectFolders'
import type { Store } from './Store'

const FORMAT = 'strainforge-project-backup'
export const MAX_BACKUP_BYTES = 100 * 1024 * 1024
export const MAX_BACKUP_JSON_BYTES = Math.ceil(MAX_BACKUP_BYTES * 4 / 3) + 4 * 1024 * 1024
const MAX_FILES = 10_000
const MANAGED_DIRS = new Set(['studies', 'literature', 'knowledge', 'models', 'data', 'exports'])
const ROOT_FILES = new Set(['project.json', 'strains.json', 'plasmids.json'])
const CHAT_FILE = 'project-chat.json' // archive-only record, not copied into the project directory
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const projectSchema = z.looseObject({
  id, title: z.string().min(1), productTarget: z.string().min(1),
  createdAt: z.number(), updatedAt: z.number(), folderPath: z.string()
})
const literatureSchema = z.array(literatureMetadataSchema.extend({
  id, addedAt: z.number(),
  attachments: z.array(z.object({ id: digest, name: z.string(), format: z.enum(literatureFormats) }))
}))
const conversationSchema = z.looseObject({
  id, scopeId: chatScopeIdSchema, projectId: id.optional(), title: z.string(),
  createdAt: z.number(), updatedAt: z.number(), messageCount: z.number().int().nonnegative(),
  archived: z.boolean().optional(), pinned: z.boolean().optional(), lastMessagePreview: z.string().optional(), lastModel: z.string().optional()
})
const messageSchema = z.looseObject({
  id, scopeId: chatScopeIdSchema, conversationId: id.optional(), role: z.enum(['user', 'assistant']),
  createdAt: z.number(), content: z.string(), status: z.enum(['complete', 'cancelled', 'error', 'streaming']),
  context: z.looseObject({ campaignId: id.nullable().optional(), projectId: id.nullable().optional() }).optional(),
  proposals: z.array(z.looseObject({ id, kind: z.enum(CHAT_ACTION_KINDS), summary: z.string(), payload: z.record(z.string(), z.unknown()),
    status: z.enum(['pending', 'applied', 'dismissed', 'failed', 'copied']) })).optional(),
  citations: z.array(z.looseObject({ title: z.string(), status: z.enum(['verified', 'unverified']) })).optional(),
  toolTraces: z.array(z.looseObject({ id, tool: z.string(), source: z.enum(['builtin', 'mcp']), args: z.record(z.string(), z.unknown()),
    summary: z.string(), status: z.enum(['ok', 'error']) })).optional()
})
const chatSchema = z.array(z.object({ conversation: conversationSchema, messages: z.array(messageSchema) }))
const backupSchema = z.object({
  format: z.literal(FORMAT), version: z.literal(1), exportedAt: z.number().finite().nonnegative(), manifestSha256: digest,
  files: z.array(z.object({ path: z.string().min(1).max(1024), bytes: z.number().int().nonnegative().max(MAX_BACKUP_BYTES), sha256: digest, base64: z.string() })).max(MAX_FILES)
})
type ChatRecord = { conversation: ChatConversation; messages: ChatMessage[] }
export type BackupFile = z.infer<typeof backupSchema>['files'][number]
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2), 'utf8')
export const backupManifestHash = (exportedAt: number, files: BackupFile[]) => hash(json({ format: FORMAT, version: 1, exportedAt, files: files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })) }))
export function backupFileEntry(path: string, bytes: Buffer): BackupFile {
  return { path, bytes: bytes.length, sha256: hash(bytes), base64: bytes.toString('base64') }
}
export function safeBackupPath(path: string) {
  const parts = path.split('/')
  if (parts.length > 30 || parts.some((p) => !p || p === '.' || p === '..' || p !== p.normalize('NFC') ||
    /[\\:\x00-\x1f<>|"?*]/.test(p) || /[. ]$/.test(p) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw new Error(`Unsafe backup path: ${path}`)
  if (parts.length === 1 ? !ROOT_FILES.has(path) && path !== CHAT_FILE : !MANAGED_DIRS.has(parts[0]) ||
    parts.slice(1).some((p) => p.toLowerCase() === 'project.json')) throw new Error(`Unsupported backup path: ${path}`)
}
function parseJson(bytes: Buffer, path: string): unknown {
  try { return JSON.parse(bytes.toString('utf8')) } catch { throw new Error(`Invalid JSON: ${path}`) }
}
function parse<T>(schema: z.ZodType<T>, bytes: Buffer, path: string): T {
  const result = schema.safeParse(parseJson(bytes, path))
  if (!result.success) throw new Error(`Invalid backup record: ${path}: ${result.error.issues[0]?.path.join('.')}`)
  return result.data
}
function requireFile(files: Map<string, Buffer>, path: string) {
  const bytes = files.get(path)
  if (!bytes) throw new Error(`Missing required backup file: ${path}`)
  return bytes
}
function chatRecords(store: Store, projectId: string, studyIds: Set<string>): ChatRecord[] {
  const scopes = new Set([projectId, chatScopeForProject(projectId), ...studyIds])
  return store.listChatConversations(CHAT_ALL_SCOPES, { includeArchived: true })
    .filter((conversation) => scopes.has(conversation.scopeId) || conversation.projectId === projectId)
    .map((conversation) => {
      if (!scopes.has(conversation.scopeId) && conversation.scopeId !== CHAT_WORKSPACE_SCOPE) {
        throw new Error('Cannot safely include a conversation owned by another study')
      }
      const messages = store.conversationHistory(conversation.scopeId, conversation.id)
      if (messages.some((message) => message.status === 'streaming')) throw new Error(`Wait for chat to finish before backing up: ${conversation.title}`)
      if (messages.some((message) => (message.context?.projectId && message.context.projectId !== projectId) ||
        (message.context?.campaignId && !studyIds.has(message.context.campaignId)))) {
        throw new Error(`Conversation "${conversation.title}" references another project; resolve its ownership before backing up`)
      }
      if (conversation.messageCount !== messages.length) throw new Error(`Incomplete chat history: ${conversation.title}`)
      return { conversation, messages }
    })
}
export interface Verified {
  files: Map<string, Buffer>
  project: Project
  studies: Map<string, CampaignSnapshot>
  chats: ChatRecord[]
  knowledgeIds: string[]
  preview: ProjectBackupPreview
}
function verify(raw: string): Verified {
  if (Buffer.byteLength(raw, 'utf8') > MAX_BACKUP_JSON_BYTES) throw new Error('Backup exceeds the supported size limit')
  const envelope = backupSchema.safeParse(parseJson(Buffer.from(raw), 'backup'))
  if (!envelope.success) throw new Error('Invalid or unsupported project backup')
  const { files: entries, exportedAt, manifestSha256 } = envelope.data
  if (backupManifestHash(exportedAt, entries) !== manifestSha256) throw new Error('Backup manifest integrity check failed')
  const files = new Map<string, Buffer>()
  const casePaths = new Set<string>()
  const casePrefixes = new Map<string, string>()
  let totalBytes = 0
  for (const entry of entries) {
    safeBackupPath(entry.path)
    if (casePaths.has(entry.path.toLowerCase())) throw new Error(`Duplicate backup path: ${entry.path}`)
    casePaths.add(entry.path.toLowerCase())
    const parts = entry.path.split('/')
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join('/')
      const previous = casePrefixes.get(prefix.toLowerCase())
      if (previous && previous !== prefix) throw new Error(`Case-conflicting backup paths: ${previous} and ${prefix}`)
      casePrefixes.set(prefix.toLowerCase(), prefix)
    }
    totalBytes += entry.bytes
    if (totalBytes > MAX_BACKUP_BYTES || entry.base64.length !== 4 * Math.ceil(entry.bytes / 3)) throw new Error('Backup exceeds declared or supported size')
    const bytes = Buffer.from(entry.base64, 'base64')
    if (bytes.length !== entry.bytes || bytes.toString('base64') !== entry.base64 || hash(bytes) !== entry.sha256) {
      throw new Error(`Backup integrity check failed: ${entry.path}`)
    }
    files.set(entry.path, bytes)
  }
  for (const path of files.keys()) {
    const parts = path.toLowerCase().split('/')
    for (let i = 1; i < parts.length; i++) if (casePaths.has(parts.slice(0, i).join('/'))) throw new Error(`Conflicting file and directory: ${path}`)
  }
  const project = parse(projectSchema, requireFile(files, 'project.json'), 'project.json') as Project
  const studies = new Map<string, CampaignSnapshot>()
  const studyIds = new Set<string>()
  for (const [path, data] of files) {
    if (!/^studies\/[^/]+\/study\.json$/.test(path)) continue
    const snapshot = parseJson(data, path) as CampaignSnapshot
    const checked = archiveEnvelopeSchema.safeParse({ format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION, exportedAt, snapshot })
    if (!checked.success || snapshot.campaign.projectId !== project.id || studyIds.has(snapshot.campaign.id)) throw new Error(`Invalid or duplicate study: ${path}`)
    studyIds.add(snapshot.campaign.id)
    studies.set(path, snapshot)
  }
  for (const path of files.keys()) {
    if (path.startsWith('studies/') && !studies.has(path.split('/').slice(0, 2).join('/') + '/study.json')) throw new Error(`Study directory has no study.json: ${path}`)
  }
  for (const { campaign } of studies.values()) {
    if (campaign.parentStudyId && !studyIds.has(campaign.parentStudyId)) throw new Error(`Missing parent study: ${campaign.parentStudyId}`)
  }
  const literature = files.has('literature/index.json') ? parse(literatureSchema, requireFile(files, 'literature/index.json'), 'literature/index.json') : []
  let attachmentCount = 0
  for (const record of literature) for (const attachment of record.attachments) {
    const path = `literature/${attachment.id}.${attachment.format}`
    if (createHash('sha256').update(attachment.format).update('\0').update(requireFile(files, path)).digest('hex') !== attachment.id) throw new Error(`Literature attachment contents do not match its identifier: ${path}`)
    attachmentCount++
  }
  const knowledge = files.has('knowledge/entries.json') ? parse(z.array(knowledgeEntryRecordSchema), requireFile(files, 'knowledge/entries.json'), 'knowledge/entries.json') : []
  if (new Set(knowledge.map((entry) => entry.id)).size !== knowledge.length) throw new Error('Duplicate project knowledge identifier')
  const chats = parse(chatSchema, requireFile(files, CHAT_FILE), CHAT_FILE) as ChatRecord[]
  const scopes = new Set([project.id, chatScopeForProject(project.id), ...studyIds])
  const chatIds = new Set<string>()
  const messageIds = new Set<string>()
  for (const { conversation, messages } of chats) {
    if (chatIds.has(conversation.id) || (conversation.projectId && conversation.projectId !== project.id) ||
      (!scopes.has(conversation.scopeId) && !(conversation.scopeId === CHAT_WORKSPACE_SCOPE && conversation.projectId === project.id)) ||
      conversation.messageCount !== messages.length) throw new Error(`Invalid project conversation: ${conversation.id}`)
    chatIds.add(conversation.id)
    for (const message of messages) {
      if (messageIds.has(message.id) || message.scopeId !== conversation.scopeId ||
        (message.conversationId && message.conversationId !== conversation.id) ||
        (message.context?.projectId && message.context.projectId !== project.id) ||
        (message.context?.campaignId && !studyIds.has(message.context.campaignId))) throw new Error(`Invalid project chat message: ${message.id}`)
      messageIds.add(message.id)
    }
  }
  return {
    files, project, studies, chats, knowledgeIds: knowledge.map((entry) => entry.id),
    preview: { title: project.title, exportedAt, fileCount: files.size - 1, totalBytes,
      studyCount: studies.size, attachmentCount, conversationCount: chats.length, messageCount: messageIds.size,
      knowledgeCount: knowledge.length, literatureCount: literature.length }
  }
}

/** Read-only integrity and scope check; does not create folders or modify the Store. */
export const verifyProjectBackup = verify

export function previewProjectBackup(raw: string): ProjectBackupPreview {
  return verify(raw).preview
}

/** Internal selective collector used by share export. The legacy public backup
 * always includes all managed content; only explicitly scoped share calls filter.
 */
export interface BackupSelection {
  includeChat: boolean
  includePath: (path: string, isDirectory: boolean) => boolean
  transform: (path: string, data: Buffer) => Buffer
}
export async function serializeProjectBackup(store: Store, id: string, selection?: BackupSelection): Promise<{ filename: string; contents: string }> {
  const projectId = store.resolveProjectId(id)
  const studies = store.listCampaigns().filter((study) => (study.projectId ?? study.id) === projectId)
  if (studies.some((study) => study.status === 'running')) throw new Error('Pause running studies before creating a complete backup')
  await store.flush([projectId, ...studies.map((study) => study.id)])
  return store.withProjectFile(projectId, async (directory) => {
    const snapshots = () => store.listCampaigns().filter((study) => (study.projectId ?? study.id) === projectId)
      .map((study) => store.getSnapshot(study.id))
    const initial = snapshots()
    const studyIds = new Set(initial.map((snapshot) => snapshot!.campaign.id))
    const chat = !selection || selection.includeChat ? chatRecords(store, projectId, studyIds) : []
    const files: BackupFile[] = []
    let total = 0
    const add = (path: string, data: Buffer) => {
      total += data.length
      if (total > MAX_BACKUP_BYTES || files.length >= MAX_FILES) throw new Error('Project backup exceeds supported limits (100 MiB or 10,000 files)')
      files.push(backupFileEntry(path, data))
    }
    const collect = async (path: string) => {
      const absolute = join(directory, ...path.split('/'))
      const info = await fs.lstat(absolute)
      if (selection && !selection.includePath(path, info.isDirectory())) return
      if (await fs.realpath(absolute) !== absolute) throw new Error(`Backup cannot follow symbolic links: ${path}`)
      if (info.isDirectory()) {
        if (!MANAGED_DIRS.has(path.split('/')[0])) throw new Error(`Unexpected project directory: ${path}`)
        for (const item of await fs.readdir(absolute)) await collect(`${path}/${item}`)
        return
      }
      safeBackupPath(path)
      if (!info.isFile() || info.nlink !== 1) throw new Error(`Backup cannot include links or non-regular files: ${path}`)
      if (info.size + total > MAX_BACKUP_BYTES) throw new Error(`Project backup exceeds supported limit at ${path}`)
      const handle = await fs.open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const before = await handle.stat()
        if (!before.isFile() || before.ino !== info.ino || before.dev !== info.dev) throw new Error(`File changed while creating backup: ${path}`)
        const data = await handle.readFile()
        const after = await handle.stat()
        if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || data.length !== before.size) throw new Error(`File changed while creating backup: ${path}`)
        add(path, selection ? selection.transform(path, data) : data)
      } finally { await handle.close() }
    }
    const names = await fs.readdir(directory)
    if (!names.includes('project.json')) throw new Error('Complete backup requires an independent project folder; legacy studies can use .scs exchange')
    for (const item of names) {
      if (ROOT_FILES.has(item) || MANAGED_DIRS.has(item)) await collect(item)
      else if (!selection && !['.DS_Store', 'Thumbs.db'].includes(item)) throw new Error(`Unmanaged project root file: ${item}. Move project assets into data/ or another managed folder before creating a complete backup.`)
    }
    add(CHAT_FILE, selection ? selection.transform(CHAT_FILE, json(chat)) : json(chat))
    const exportedAt = Date.now()
    const contents = JSON.stringify({ format: FORMAT, version: 1, exportedAt, manifestSha256: backupManifestHash(exportedAt, files), files })
    const verified = verify(contents)
    if (verified.project.id !== projectId || verified.studies.size !== studyIds.size ||
      [...verified.studies.values()].some(({ campaign }) => !studyIds.has(campaign.id))) throw new Error('Project folder is missing a registered study or contains an unregistered study')
    if (initial.some((snapshot) => ![...verified.studies.values()].some((saved) => saved.campaign.id === snapshot!.campaign.id &&
      JSON.stringify(saved) === JSON.stringify(selection ? JSON.parse(selection.transform('study.json', json(snapshot)).toString('utf8')) : snapshot)))) throw new Error('Persisted study differs from the current in-memory record. Save and retry.')
    if (JSON.stringify(snapshots()) !== JSON.stringify(initial) || (!selection || selection.includeChat) && JSON.stringify(chatRecords(store, projectId, studyIds)) !== JSON.stringify(chat)) {
      throw new Error('Project or chat changed during backup. Retry when it is idle.')
    }
    const slug = verified.project.title.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 60) || projectId
    return { filename: `${slug}-${new Date(exportedAt).toISOString().slice(0, 10)}.scsb`, contents }
  })
}

/** Restore an independently registered copy; rebase IDs that are globally unique in the local Store. */
export async function restoreProjectBackup(store: Store, raw: string, parent: string): Promise<Project> {
  const backup = verify(raw)
  const ids = new Map<string, string>()
  for (const old of [backup.project.id, ...Array.from(backup.studies.values(), (snapshot) => snapshot.campaign.id),
    ...backup.knowledgeIds, ...backup.chats.flatMap(({ conversation, messages }) => [conversation.id, ...messages.map((message) => message.id)])]) {
    if (!ids.has(old)) ids.set(old, randomUUID())
  }
  ids.set(chatScopeForProject(backup.project.id), chatScopeForProject(ids.get(backup.project.id)!))
  const rebase = (value: unknown, key?: string): unknown => {
    if (typeof value === 'string') return key && /(?:^id$|Ids?$)/.test(key) ? ids.get(value) ?? value : value
    if (Array.isArray(value)) return value.map((entry) => rebase(entry, key))
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, rebase(item, name)]))
    return value
  }
  const projectId = ids.get(backup.project.id)!
  const directory = join(await fs.realpath(resolve(parent)), `StrainForge-Restored-${projectId}`)
  checkProjectLocation(directory, store.listProjects())
  await fs.mkdir(directory, { mode: 0o700 }) // exclusive: an existing directory is never replaced
  try {
    for (const [path, original] of backup.files) {
      if (path === CHAT_FILE) continue
      let data = original
      if (path === 'project.json') data = json({ ...rebase(backup.project) as Project, folderPath: directory })
      else if (backup.studies.has(path) || ['knowledge/entries.json', 'knowledge/proposals.json', 'strains.json', 'plasmids.json'].includes(path)) {
        data = json(rebase(parseJson(original, path)))
      }
      const destination = join(directory, ...path.split('/'))
      await fs.mkdir(resolve(destination, '..'), { recursive: true, mode: 0o700 })
      await fs.writeFile(destination, data, { flag: 'wx', mode: 0o600 })
      if (hash(await fs.readFile(destination)) !== hash(data)) throw new Error(`Restored file integrity check failed: ${path}`)
    }
    const { project } = await store.attachProjectFolder(directory)
    for (const record of backup.chats) {
      const conversation = rebase(record.conversation) as ChatConversation
      const messages = rebase(record.messages) as ChatMessage[]
      // A restored historical workspace chat now belongs only to this copied project.
      if (conversation.scopeId === CHAT_WORKSPACE_SCOPE) conversation.scopeId = chatScopeForProject(projectId)
      conversation.projectId = projectId
      for (const message of messages) {
        message.scopeId = conversation.scopeId
        message.conversationId = conversation.id
        if (message.status === 'streaming') message.status = 'cancelled'
        // Historical proposals are evidence, not outstanding authorization to mutate a restored copy.
        for (const proposal of message.proposals ?? []) if (proposal.status === 'pending') proposal.status = 'dismissed'
      }
      await store.saveBranch(conversation, messages)
    }
    await store.flush([projectId, ...Array.from(backup.studies.values(), ({ campaign }) => ids.get(campaign.id)!)])
    return project
  } catch (error) {
    try {
      if (store.getProject(projectId)?.folderPath === directory) await store.deleteProject(projectId, true)
      else await fs.rm(directory, { recursive: true, force: true })
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `Restore failed and could not clean the incomplete copy at ${directory}: ${String(error)}`)
    }
    throw new Error(`Restore failed; incomplete copy removed: ${String(error)}`, { cause: error })
  }
}
