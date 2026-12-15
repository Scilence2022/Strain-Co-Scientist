import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import {
  DEFAULT_LITERATURE_COLLECTION_LIMIT, literatureFormats,
  type LiteratureAttachment, type LiteratureCandidate, type LiteratureCollection,
  type LiteratureEdit, type LiteratureFormat, type LiteratureImport, type LiteratureMetadata,
  type LiteraturePreview, type LiteratureRecord
} from '@shared/literature'
import type { Store } from '../memory/Store'
import { identifyLiteraturePdf } from './literaturePdf'
import { MAX_LITERATURE_FILE_BYTES, readOpenFullText, searchLiterature } from './literatureSearch'

const FULL_TEXT_BATCH_SIZE = 5
const MAX_PREVIEW_BYTES = 2_000_000

type PendingAttachment = { data: Buffer; name: string; format: LiteratureFormat }
type LibraryEntry = { metadata: LiteratureMetadata; attachment?: PendingAttachment }

const normalizedTitle = (title: string) => title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
export const attachmentFile = (directory: string, attachment: LiteratureAttachment) => {
  if (!/^[a-f0-9]{64}$/.test(attachment.id) || !literatureFormats.includes(attachment.format)) throw new Error('Invalid literature attachment')
  return join(directory, `${attachment.id}.${attachment.format}`)
}

export async function readIndex(directory: string): Promise<LiteratureRecord[]> {
  try {
    return JSON.parse(await readFile(join(directory, 'index.json'), 'utf8')) as LiteratureRecord[]
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}

function matchingRecord(records: LiteratureRecord[], metadata: LiteratureMetadata, attachment?: LiteratureAttachment): LiteratureRecord | undefined {
  const doi = metadata.doi?.toLowerCase()
  const direct = doi && records.find((record) => record.doi?.toLowerCase() === doi)
  if (direct) return direct
  const title = normalizedTitle(metadata.title)
  return records.find((record) =>
    attachment && record.attachments.some((file) => file.id === attachment.id && file.format === attachment.format) ||
    (!doi || !record.doi) && !!title && normalizedTitle(record.title) === title &&
      (!record.year || !metadata.year || record.year === metadata.year)
  )
}

async function readLocalAttachment(path: string): Promise<PendingAttachment> {
  const name = basename(path)
  const extension = extname(name).slice(1).toLowerCase()
  const format = extension === 'markdown' ? 'md' : extension as LiteratureFormat
  if (!literatureFormats.includes(format)) throw new Error('Unsupported literature file')
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    const { size } = info
    if (!info.isFile() || size < 1 || size > MAX_LITERATURE_FILE_BYTES) throw new Error('Invalid literature file size')
    const data = Buffer.alloc(size)
    const { bytesRead } = await handle.read(data, 0, size, 0)
    if (bytesRead !== size) throw new Error('Literature file changed during import')
    if (format === 'pdf' && !data.subarray(0, 1024).includes('%PDF-')) throw new Error('Invalid PDF header')
    return { data, name, format }
  } finally {
    await handle.close()
  }
}

export class LiteratureLibrary {
  constructor(
    private readonly store: Store,
    /** Called after a project's set of attachments changes, so full text gets indexed. */
    private readonly onAttachmentsChanged?: (projectId: string) => void,
    private readonly onRecordsChanged?: (projectId: string) => void
  ) {}

  list(projectId: string): Promise<LiteratureRecord[]> {
    return this.store.withLiteratureDirectory(projectId, readIndex)
  }

  async search(projectId: string, query: string): Promise<LiteratureCandidate[]> {
    await this.list(projectId)
    return searchLiterature(query)
  }

  async collect(projectId: string, query: string, limit = DEFAULT_LITERATURE_COLLECTION_LIMIT): Promise<LiteratureCollection> {
    const current = await this.list(projectId)
    const results = await searchLiterature(query, limit)
    const candidates = results.filter((candidate) => {
      const record = matchingRecord(current, candidate)
      return !record || (!!candidate.fullTextId && !record.attachments.length)
    }).slice(0, limit)
    return this.addCandidates(projectId, candidates)
  }

  async addCandidates(projectId: string, candidates: LiteratureCandidate[]): Promise<LiteratureCollection> {
    let records = await this.list(projectId)
    let saved = 0
    let downloadFailed = 0
    let attachmentsChanged = false
    try {
      for (let start = 0; start < candidates.length; start += FULL_TEXT_BATCH_SIZE) {
        const batch = candidates.slice(start, start + FULL_TEXT_BATCH_SIZE)
        const downloaded = await Promise.all(batch.map(async ({ key: _key, fullTextId, ...metadata }) => {
          const existing = matchingRecord(records, metadata)
          if (!fullTextId || existing?.attachments.length) return { metadata }
          try {
            const attachment = await readOpenFullText(fullTextId, metadata.doi)
            return { metadata, attachment }
          } catch {
            return { metadata, failed: true }
          }
        }))
        // Write each batch before downloading the next to keep attachment buffers bounded.
        const result = await this.saveEntries(projectId, downloaded)
        records = result.records
        saved += result.added + result.updated
        downloadFailed += downloaded.filter((entry) => entry.failed).length
        attachmentsChanged ||= result.attachmentsChanged
      }
    } finally {
      if (attachmentsChanged) this.onAttachmentsChanged?.(projectId)
    }
    return { records, saved, downloadFailed }
  }

  async save(projectId: string, input: LiteratureEdit, recordId?: string): Promise<LiteratureRecord[]> {
    const { fullText, ...metadata } = input
    const attachment = fullText
      ? { data: Buffer.from(fullText, 'utf8'), name: 'full-text.txt', format: 'txt' as const }
      : undefined
    const { records, attachmentsChanged } = await this.saveEntries(projectId, [{ metadata, attachment }], recordId, true)
    if (attachmentsChanged) this.onAttachmentsChanged?.(projectId)
    return records
  }

  async import(projectId: string, paths: string[], recordId?: string): Promise<LiteratureImport> {
    let records = await this.list(projectId)
    let added = 0
    let updated = 0
    let failed = 0
    let unrecognized = 0
    let duplicates = 0
    for (const path of paths) {
      const attachment = await readLocalAttachment(path).catch(() => undefined)
      if (!attachment) {
        failed++
        continue
      }
      let metadata: LiteratureMetadata = { title: basename(attachment.name, extname(attachment.name)) || attachment.name }
      if (attachment.format === 'pdf' && !recordId) {
        const identified = await identifyLiteraturePdf(attachment.data, attachment.name)
        metadata = identified.metadata
        if (!identified.recognized) unrecognized++
      }
      const saved = await this.saveEntries(projectId, [{ metadata, attachment }], recordId)
      if (saved.attachmentsChanged) this.onAttachmentsChanged?.(projectId)
      records = saved.records
      added += saved.added
      updated += saved.updated
      if (!saved.added && !saved.updated) duplicates++
    }
    return { records, added, updated, duplicates, unrecognized, failed }
  }

  async remove(projectId: string, recordId: string): Promise<LiteratureRecord[]> {
    return this.store.withLiteratureDirectory(projectId, async (directory, writeIndex) => {
      const records = await readIndex(directory)
      const removed = records.find((record) => record.id === recordId)
      if (!removed) return records
      const remaining = records.filter((record) => record.id !== recordId)
      await writeIndex(remaining)
      this.store.syncLiteratureIndex(projectId, remaining)
      this.onRecordsChanged?.(this.store.resolveProjectId(projectId))
      if (removed.attachments.length) this.onAttachmentsChanged?.(projectId)
      for (const file of removed.attachments) {
        if (!remaining.some((record) => record.attachments.some(({ id, format }) => id === file.id && format === file.format))) {
          await rm(attachmentFile(directory, file), { force: true }).catch(() => {})
        }
      }
      return remaining
    })
  }

  filePath(projectId: string, recordId: string, fileId: string): Promise<string> {
    return this.withAttachment(projectId, recordId, fileId, async (path) => path)
  }

  preview(projectId: string, recordId: string, fileId: string): Promise<LiteraturePreview> {
    return this.withAttachment(projectId, recordId, fileId, async (path, file) => {
      if (file.format === 'pdf') throw new Error('Open the PDF in your PDF reader')
      const handle = await open(path, 'r')
      try {
        const { size } = await handle.stat()
        const buffer = Buffer.alloc(Math.min(size, MAX_PREVIEW_BYTES))
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        return { text: buffer.toString('utf8', 0, bytesRead), format: file.format, truncated: size > bytesRead }
      } finally {
        await handle.close()
      }
    })
  }

  private withAttachment<T>(
    projectId: string, recordId: string, fileId: string,
    operation: (path: string, file: LiteratureAttachment) => Promise<T>
  ): Promise<T> {
    return this.store.withLiteratureDirectory(projectId, async (directory) => {
      const record = (await readIndex(directory)).find(({ id }) => id === recordId)
      const file = record?.attachments.find(({ id }) => id === fileId)
      if (!file) throw new Error('Literature attachment not found')
      return operation(attachmentFile(directory, file), file)
    })
  }

  private saveEntries(projectId: string, entries: LibraryEntry[], recordId?: string, replaceMetadata = false) {
    return this.store.withLiteratureDirectory(projectId, async (directory, writeIndex) => {
      const records = await readIndex(directory)
      let added = 0
      let updated = 0
      let attachmentsChanged = false
      const createdPaths: string[] = []
      try {
        for (const { metadata, attachment } of entries) {
          const file = attachment && {
            id: createHash('sha256').update(attachment.format).update('\0').update(attachment.data).digest('hex'),
            format: attachment.format,
            name: attachment.name
          }
          const existing = recordId ? records.find(({ id }) => recordId === id) : matchingRecord(records, metadata, file)
          if (recordId && !existing) throw new Error('Literature record not found')
          if (recordId && replaceMetadata && metadata.doi &&
              records.some((record) => record.id !== recordId && record.doi?.toLowerCase() === metadata.doi?.toLowerCase())) {
            throw new Error('This DOI already belongs to another record in the project')
          }
          const attachments = existing?.attachments ?? []
          if (attachment && file && !attachments.some(({ id, format }) => id === file.id && format === file.format)) {
            await mkdir(directory, { recursive: true, mode: 0o700 })
            const path = attachmentFile(directory, file)
            const exists = await stat(path).then(() => true, (error) => {
              if (isMissing(error)) return false
              throw error
            })
            if (!exists) {
              const tmp = `${path}.${randomUUID()}.tmp`
              try {
                await writeFile(tmp, attachment.data, { mode: 0o600, flag: 'wx' })
                await rename(tmp, path)
                createdPaths.push(path)
              } finally {
                await rm(tmp, { force: true }).catch(() => {})
              }
            }
            attachments.push(file)
            attachmentsChanged = true
          }
          if (existing) {
            const next = replaceMetadata && recordId ? metadata : {
              title: existing.title,
              doi: existing.doi ?? metadata.doi,
              firstAuthor: existing.firstAuthor ?? metadata.firstAuthor,
              year: existing.year ?? metadata.year,
              url: existing.url ?? metadata.url
            }
            const changed = (file && attachments.includes(file)) ||
              next.title !== existing.title || next.doi !== existing.doi || next.firstAuthor !== existing.firstAuthor ||
              next.year !== existing.year || next.url !== existing.url
            if (changed) {
              records[records.indexOf(existing)] = { ...next, id: existing.id, addedAt: existing.addedAt, attachments }
              updated++
            }
          } else {
            records.unshift({ ...metadata, id: randomUUID(), addedAt: Date.now(), attachments })
            added++
          }
        }
        if (added || updated) await writeIndex(records)
      } catch (error) {
        await Promise.all(createdPaths.map((path) => rm(path, { force: true }).catch(() => {})))
        throw error
      }
      // The file is committed. A failed index or change notification must
      // never remove attachments now referenced by that file.
      if (added || updated) {
        this.store.syncLiteratureIndex(projectId, records)
        this.onRecordsChanged?.(this.store.resolveProjectId(projectId))
      }
      return { records, added, updated, attachmentsChanged }
    })
  }
}
