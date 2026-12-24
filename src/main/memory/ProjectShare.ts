import { createHash, randomUUID } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { ProjectShareFileCandidate, ProjectShareManifest, ProjectShareOmissionCounts, ProjectShareOptions, ProjectSharePreview } from '@shared/projectShare'
import { CHAT_ALL_SCOPES, chatScopeForProject } from '@shared/chat'
import type { Store } from './Store'
import { backupFileEntry, backupManifestHash, MAX_BACKUP_BYTES, MAX_BACKUP_JSON_BYTES, previewProjectBackup, safeBackupPath, serializeProjectBackup, type BackupFile } from './ProjectBackup'

const FORMAT = 'strainforge-project-share' as const
const VERSION = 1 as const
export const MAX_SHARE_JSON_BYTES = MAX_BACKUP_JSON_BYTES
const ORIGIN_PATH = 'data/.sfproj-origin.json'
const core = new Set(['project.json', 'strains.json', 'plasmids.json', 'knowledge/entries.json', 'literature/index.json', 'project-chat.json'])
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const origin = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const selectionSchema = z.strictObject({
  confirmedScope: z.literal(true), includeChat: z.boolean(), includeLiteratureAttachments: z.boolean(),
  selectedFiles: z.array(z.string().min(1).max(1024)).max(10000)
})
const omissionCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const omissionCountsSchema = z.strictObject({
  conversations: omissionCount, messages: omissionCount, literatureAttachments: omissionCount,
  managedFiles: omissionCount.nullable()
})
const manifestSchema = z.strictObject({
  format: z.literal(FORMAT), version: z.literal(VERSION), packageId: z.uuid(), originProjectId: origin,
  revisionId: digest, exportedAt: z.number().finite().nonnegative(),
  includedCategories: z.array(z.string()).max(20), omissions: z.array(z.string()).max(20),
  selectedFiles: z.array(z.string()).max(10000), omissionCounts: omissionCountsSchema.optional(), manifestSha256: digest,
  files: z.array(z.strictObject({ path: z.string().min(1).max(1024), bytes: z.number().int().nonnegative().max(MAX_BACKUP_BYTES), sha256: digest, base64: z.string() })).max(10000)
})
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2))
const isStudy = (path: string) => /^studies\/[^/]+\/study\.json$/.test(path)
const isAttachment = (path: string) => /^literature\/[a-f0-9]{64}\.(pdf|xml|txt|md)$/.test(path)
function isOptionalFile(path: string): boolean {
  try { safeBackupPath(path) } catch { return false }
  return /^(data|models|exports)\/.+/.test(path) &&
    !path.split('/').some((part) => part.startsWith('.') || /^(settings|credentials?|secrets?|passwords?|tokens?)(?:\.|$)/i.test(part)) &&
    !/\.(exe|dll|msi|bat|cmd|ps1|sh|js|mjs|cjs|py|app|dmg|pem|key|pfx|p12|env)$/i.test(path)
}
function entriesSummary(files: BackupFile[]) {
  return files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }))
}
function comparePath(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0 }
function manifestDigest(manifest: Omit<ProjectShareManifest, 'manifestSha256'>, files: BackupFile[]): string {
  return hash(json({
    format: manifest.format, version: manifest.version, packageId: manifest.packageId,
    originProjectId: manifest.originProjectId, revisionId: manifest.revisionId, exportedAt: manifest.exportedAt,
    includedCategories: manifest.includedCategories, omissions: manifest.omissions, selectedFiles: manifest.selectedFiles,
    omissionCounts: manifest.omissionCounts,
    files: entriesSummary(files)
  }))
}
function revisionDigest(originProjectId: string, files: BackupFile[], categories: string[], selectedFiles: string[], omissionCounts?: ProjectShareOmissionCounts): string {
  return hash(json({ originProjectId, files: entriesSummary(files), categories, selectedFiles, omissionCounts }))
}
function internalBackup(files: BackupFile[], exportedAt: number): string {
  return JSON.stringify({ format: 'strainforge-project-backup', version: 1, exportedAt, manifestSha256: backupManifestHash(exportedAt, files), files })
}
function decode(file: BackupFile): Buffer {
  const data = Buffer.from(file.base64, 'base64')
  if (data.length !== file.bytes || data.toString('base64') !== file.base64 || hash(data) !== file.sha256) throw new Error('Share file integrity check failed: ' + file.path)
  return data
}
/** Refuse credential-bearing structured keys; human review remains necessary for opaque content and free text. */
function assertNoPrivateFields(value: unknown): void {
  if (Array.isArray(value)) { value.forEach(assertNoPrivateFields); return }
  if (!value || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value)) {
    if (/^(api[-_]?(?:key|token|secret)|token|access[-_]?(?:token|password)|refresh[-_]?token|bearer[-_]?token|authorization|password|secret|credentials?|client[-_]?secret|private[-_]?key|mcpServers?|providerCredentials)$/i.test(key)) {
      throw new Error('Structured private credential field cannot be shared: ' + key)
    }
    if (typeof item === 'string' && /^(?:path|filePath|folderPath|localPath|absolutePath)$/i.test(key) && /^(?:[a-z]:[\\/]|[/\\])/.test(item)) {
      throw new Error('Machine-local path cannot be shared: ' + key)
    }
    assertNoPrivateFields(item)
  }
}
function categories(opts: ProjectShareOptions): string[] {
  return ['project-records', 'study-snapshots', 'project-knowledge', 'literature-metadata',
    ...(opts.includeChat ? ['project-chat'] : []), ...(opts.includeLiteratureAttachments ? ['literature-attachments'] : []),
    ...(opts.selectedFiles.length ? ['selected-managed-files'] : [])]
}
function omissions(opts: ProjectShareOptions): string[] {
  return ['application-settings-and-credentials', 'other-projects-and-shared-knowledge', 'unowned-workspace-chat', 'knowledge-proposals', 'unselected-managed-files',
    ...(!opts.includeChat ? ['project-chat'] : []), ...(!opts.includeLiteratureAttachments ? ['literature-attachments'] : [])]
}

async function shareOrigin(store: Store, projectId: string): Promise<string> {
  return store.withProjectFile(projectId, async (directory) => {
    const path = join(directory, ...ORIGIN_PATH.split('/'))
    try {
      const stat = await fs.lstat(path)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4096 || await fs.realpath(path) !== path) throw new Error('Invalid share origin receipt')
      const handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const current = await handle.stat()
        if (!current.isFile() || current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) throw new Error('Share origin receipt changed')
        const data = Buffer.alloc(current.size)
        const { bytesRead } = await handle.read(data, 0, data.length, 0)
        const after = await handle.stat()
        if (bytesRead !== current.size || after.size !== current.size || after.mtimeMs !== current.mtimeMs) throw new Error('Share origin receipt changed')
        return z.object({ originProjectId: origin, status: z.literal('complete') }).parse(JSON.parse(data.toString('utf8'))).originProjectId
      } finally { await handle.close() }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return projectId
      throw error
    }
  })
}

export async function listShareableProjectFiles(store: Store, id: string): Promise<ProjectShareFileCandidate[]> {
  const projectId = store.resolveProjectId(id)
  await shareOrigin(store, projectId)
  return store.withProjectFile(projectId, async (directory) => {
    const output: ProjectShareFileCandidate[] = []
    let visited = 0
    const visit = async (path: string): Promise<void> => {
      if (++visited > 10000) throw new Error('Too many files to inventory')
      try { safeBackupPath(path) } catch { return }
      const absolute = join(directory, ...path.split('/'))
      const stat = await fs.lstat(absolute).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (!stat || stat.isSymbolicLink() || await fs.realpath(absolute) !== absolute) return
      if (stat.isDirectory()) {
        if (path.split('/').some((part) => part.startsWith('.')) || path.split('/').length >= 30) return
        for (const name of await fs.readdir(absolute)) await visit(path + '/' + name)
      } else if (stat.isFile() && stat.nlink === 1 && stat.size <= MAX_BACKUP_BYTES && isOptionalFile(path)) output.push({ path, bytes: stat.size })
    }
    for (const name of ['data', 'models', 'exports']) {
      // Root directory name is allowed by the collector, but safeBackupPath
      // applies only to leaf file paths; the sentinel validates nested paths.
      const absolute = join(directory, name)
      const stat = await fs.lstat(absolute).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e })
      if (!stat?.isDirectory() || stat.isSymbolicLink() || await fs.realpath(absolute) !== absolute) continue
      for (const item of await fs.readdir(absolute)) await visit(name + '/' + item)
    }
    return output.sort((a, b) => comparePath(a.path, b.path))
  })
}

export async function serializeProjectShare(store: Store, id: string, options: ProjectShareOptions): Promise<{ filename: string; contents: string; preview: ProjectSharePreview }> {
  const opts = selectionSchema.parse(options)
  opts.selectedFiles.sort(comparePath)
  if (new Set(opts.selectedFiles).size !== opts.selectedFiles.length || opts.selectedFiles.some((path) => !isOptionalFile(path))) throw new Error('Invalid selected managed file')
  let inventory: ProjectShareFileCandidate[] | null = null
  try { inventory = await listShareableProjectFiles(store, id) }
  catch (error) {
    // Excluded file trees need not be readable for a basic share. Never
    // claim zero omissions when the bounded inventory is unavailable.
    if (opts.selectedFiles.length) throw error
  }
  if (opts.selectedFiles.length) {
    const allowed = new Set(inventory?.map(({ path }) => path))
    if (opts.selectedFiles.some((path) => !allowed.has(path))) throw new Error('Selected managed file is unavailable')
  }
  const projectId = store.resolveProjectId(id)
  const omissionCounts: ProjectShareOmissionCounts = {
    conversations: 0, messages: 0, literatureAttachments: 0,
    managedFiles: inventory ? inventory.length - opts.selectedFiles.length : null
  }
  if (!opts.includeChat) {
    // Holdings only, not history content: the omission receipt never carries
    // conversation title, message text, filename or attachment digest.
    const studyIds = store.listCampaigns().filter((study) => (study.projectId ?? study.id) === projectId).map((study) => study.id)
    const scopes = new Set([projectId, chatScopeForProject(projectId), ...studyIds])
    const chats = store.listChatConversations(CHAT_ALL_SCOPES, { includeArchived: true })
      .filter((chat) => scopes.has(chat.scopeId) || chat.projectId === projectId)
    omissionCounts.conversations = chats.length
    omissionCounts.messages = chats.reduce((sum, chat) => sum + chat.messageCount, 0)
  }
  const originProjectId = await shareOrigin(store, projectId)
  const selected = new Set(opts.selectedFiles)
  const share = await serializeProjectBackup(store, projectId, {
    includeChat: opts.includeChat,
    includePath(path, directory) {
      if (directory) return ['studies', 'knowledge', 'literature'].includes(path) ||
        /^studies\/[^/]+$/.test(path) || opts.selectedFiles.some((file) => file.startsWith(path + '/'))
      return core.has(path) || isStudy(path) || (opts.includeLiteratureAttachments && isAttachment(path)) || selected.has(path)
    },
    transform(path, bytes) {
      if (!core.has(path) && !isStudy(path) && path !== 'study.json') {
        if (path.toLowerCase().endsWith('.json')) assertNoPrivateFields(JSON.parse(bytes.toString('utf8')))
        return bytes
      }
      const value = JSON.parse(bytes.toString('utf8'))
      if (path === 'project.json') value.folderPath = '.'
      if (path === 'literature/index.json' && !opts.includeLiteratureAttachments) {
        for (const paper of value) { omissionCounts.literatureAttachments += paper.attachments.length; paper.attachments = [] }
      }
      assertNoPrivateFields(value)
      return json(value)
    }
  })
  const parsed = JSON.parse(share.contents) as { files: BackupFile[]; exportedAt: number }
  const files = parsed.files.map((file) => {
    if (file.path !== 'project.json') return file
    const { folderPath: _local, ...record } = JSON.parse(decode(file).toString('utf8'))
    return backupFileEntry(file.path, json(record))
  }).sort((a, b) => comparePath(a.path, b.path))
  const includedCategories = categories(opts)
  const manifest: Omit<ProjectShareManifest, 'manifestSha256'> = {
    format: FORMAT, version: VERSION, packageId: randomUUID(), originProjectId, exportedAt: parsed.exportedAt,
    revisionId: revisionDigest(originProjectId, files, includedCategories, opts.selectedFiles, omissionCounts),
    includedCategories, omissions: omissions(opts), selectedFiles: opts.selectedFiles, omissionCounts
  }
  const contents = JSON.stringify({ ...manifest, manifestSha256: manifestDigest(manifest, files), files })
  return { filename: share.filename.replace(/\.scsb$/, '.sfproj'), contents, preview: previewProjectShare(contents) }
}

export function verifyProjectShare(raw: string): { backupContents: string; preview: ProjectSharePreview; manifest: ProjectShareManifest } {
  if (Buffer.byteLength(raw, 'utf8') > MAX_BACKUP_JSON_BYTES) throw new Error('Share package exceeds supported size limit')
  const { files, manifestSha256, ...manifestBase } = manifestSchema.parse(JSON.parse(raw))
  if (manifestDigest(manifestBase, files) !== manifestSha256) throw new Error('Share manifest integrity check failed')
  const opts: ProjectShareOptions = {
    confirmedScope: true, includeChat: manifestBase.includedCategories.includes('project-chat'),
    includeLiteratureAttachments: manifestBase.includedCategories.includes('literature-attachments'), selectedFiles: manifestBase.selectedFiles
  }
  if (JSON.stringify(categories(opts)) !== JSON.stringify(manifestBase.includedCategories) || JSON.stringify(omissions(opts)) !== JSON.stringify(manifestBase.omissions) ||
      new Set(opts.selectedFiles).size !== opts.selectedFiles.length || opts.selectedFiles.some((path) => !isOptionalFile(path))) throw new Error('Invalid share scope receipt')
  if (manifestBase.omissionCounts && (
    (opts.includeChat && (manifestBase.omissionCounts.conversations !== 0 || manifestBase.omissionCounts.messages !== 0)) ||
    (opts.includeLiteratureAttachments && manifestBase.omissionCounts.literatureAttachments !== 0)
  )) throw new Error('Share omission counts conflict with included scope')
  if (files.some((file, index) => index > 0 && comparePath(files[index - 1].path, file.path) >= 0)) throw new Error('Invalid or duplicate share file order')
  if (revisionDigest(manifestBase.originProjectId, files, manifestBase.includedCategories, opts.selectedFiles, manifestBase.omissionCounts) !== manifestBase.revisionId) throw new Error('Share revision integrity check failed')
  const received = new Set<string>()
  const attachments = new Set<string>()
  let total = 0
  const backupFiles = files.map((file) => {
    safeBackupPath(file.path)
    if (!core.has(file.path) && !isStudy(file.path) &&
      !(opts.includeLiteratureAttachments && isAttachment(file.path)) && !opts.selectedFiles.includes(file.path)) throw new Error('File not authorized by share scope: ' + file.path)
    if ((total += file.bytes) > MAX_BACKUP_BYTES || file.base64.length !== 4 * Math.ceil(file.bytes / 3)) throw new Error('Share package exceeds declared or supported size')
    const data = decode(file)
    received.add(file.path)
    if (isAttachment(file.path)) attachments.add(file.path)
    if (!core.has(file.path) && !isStudy(file.path)) {
      if (file.path.toLowerCase().endsWith('.json')) assertNoPrivateFields(JSON.parse(data.toString('utf8')))
      return file
    }
    const value = JSON.parse(data.toString('utf8'))
    if (file.path === 'project.json') {
      if (Object.hasOwn(value, 'folderPath')) throw new Error('Project share must not contain source folderPath')
      assertNoPrivateFields(value)
      return backupFileEntry(file.path, json({ ...value, folderPath: '.' }))
    }
    if (file.path === 'project-chat.json' && !opts.includeChat && (!Array.isArray(value) || value.length)) throw new Error('Chat is not authorized by share scope')
    if (file.path === 'literature/index.json' && !opts.includeLiteratureAttachments && value.some((record: { attachments: unknown[] }) => record.attachments.length)) throw new Error('Attachments are not authorized by share scope')
    assertNoPrivateFields(value)
    return file
  })
  if (opts.selectedFiles.some((path) => !received.has(path))) throw new Error('Selected file missing from share package')
  // Only indexed attachments are allowed; no orphan arbitrary files.
  const index = files.find((file) => file.path === 'literature/index.json')
  const expected = new Set<string>()
  if (index) for (const record of JSON.parse(decode(index).toString('utf8'))) {
    for (const attachment of record.attachments) expected.add(`literature/${attachment.id}.${attachment.format}`)
  }
  if (attachments.size !== expected.size || [...attachments].some((path) => !expected.has(path))) throw new Error('Share attachment index mismatch')
  const backupContents = internalBackup(backupFiles, manifestBase.exportedAt)
  const basePreview = previewProjectBackup(backupContents)
  const manifest: ProjectShareManifest = { ...manifestBase, manifestSha256 }
  return { backupContents, manifest, preview: { ...basePreview, version: VERSION, packageId: manifest.packageId, originProjectId: manifest.originProjectId,
    revisionId: manifest.revisionId, includedCategories: manifest.includedCategories, omissions: manifest.omissions, selectedFiles: manifest.selectedFiles, omissionCounts: manifest.omissionCounts } }
}
export function previewProjectShare(raw: string): ProjectSharePreview { return verifyProjectShare(raw).preview }
