import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import MiniSearch from 'minisearch'
import type {
  LiteratureAttachment, LiteratureFullTextResult, LiteratureFullTextStatus,
  LiteraturePassageHit, LiteraturePassageMatch
} from '@shared/literature'
import { passageTermsFor, prefixSearch, splitPassages, tokenize } from '@shared/knowledgeText'
import type { Store } from '../memory/Store'
import { attachmentFile, readIndex } from './LiteratureLibrary'
import { extractAttachmentText, MAX_EXTRACTED_CHARS } from './literatureText'

/**
 * Passage index over the full text of a project's literature attachments.
 *
 * Text is extracted once per attachment and cached beside it, keyed by the
 * attachment's content hash, so PDFs are never parsed twice. The index itself
 * lives in the main process and is rebuilt only when the set of attachments
 * changes — never per renderer request.
 */

const CACHE_VERSION = 1
const MATCHES_PER_RECORD = 2
const RECORD_LIMIT = 25

type CacheEntry = { v: number; text: string; error?: string }
type Passage = { id: string; recordId: string; fileId: string; fileName: string; title: string; text: string }
type ProjectIndex = {
  signature: string
  docs: Map<string, Passage>
  index: MiniSearch<Passage>
  status: LiteratureFullTextStatus
}
type Job = { done: Promise<void>; cancelled: boolean; recheck: boolean }

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const cachePath = (directory: string, file: LiteratureAttachment) => join(directory, 'fulltext', `${file.id}.json`)

async function readCache(path: string): Promise<CacheEntry | undefined> {
  try {
    const entry = JSON.parse(await readFile(path, 'utf8')) as CacheEntry
    return entry.v === CACHE_VERSION ? entry : undefined
  } catch (error) {
    if (isMissing(error) || error instanceof SyntaxError) return undefined
    throw error
  }
}

async function writeCache(path: string, entry: CacheEntry): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, JSON.stringify(entry), { mode: 0o600, flag: 'wx' })
    await rename(tmp, path)
  } finally {
    await rm(tmp, { force: true }).catch(() => {})
  }
}

export class LiteratureFullText {
  private indexes = new Map<string, ProjectIndex>()
  private jobs = new Map<string, Job>()

  constructor(private readonly store: Store, private readonly extract = extractAttachmentText) {}

  private resolveKey(idOrCampaignId: string): string | null {
    try {
      return this.store.resolveProjectId(idOrCampaignId)
    } catch {
      return null
    }
  }

  /** Bring a project's index up to date with its attachments; concurrent calls share one job. */
  index(projectId: string): Promise<void> {
    const key = this.resolveKey(projectId) ?? projectId
    return this.ensureIndex(key, true)
  }

  private ensureIndex(key: string, recheck = false): Promise<void> {
    const running = this.jobs.get(key)
    if (running && !running.cancelled) {
      running.recheck ||= recheck
      return running.done
    }
    const job: Job = { cancelled: false, recheck: false, done: Promise.resolve() }
    this.jobs.set(key, job)
    job.done = this.buildUntilCurrent(key, job)
    return job.done
  }

  private async buildUntilCurrent(key: string, job: Job): Promise<void> {
    try {
      do {
        job.recheck = false
        await this.build(key, job)
      } while (job.recheck && !job.cancelled)
    } finally {
      if (this.jobs.get(key) === job) this.jobs.delete(key)
    }
  }

  async search(projectId: string, query: string): Promise<LiteratureFullTextResult> {
    const key = this.resolveKey(projectId) ?? projectId
    await this.ensureIndex(key)
    const state = this.indexes.get(key)
    if (!state) return { matches: [], status: { total: 0, indexed: 0, unreadable: 0 } }
    const results = query.trim() ? state.index.search(query) : []
    const grouped = new Map<string, LiteraturePassageMatch>()
    const passageTerms = passageTermsFor(query)
    for (const { id, match } of results) {
      const doc = state.docs.get(id)!
      const terms = passageTerms(doc.text, [doc.title], match)
      // A metadata-only hit cannot supply a passage from the attachment.
      if (!terms?.length) continue
      const hit: LiteraturePassageHit = { fileId: doc.fileId, name: doc.fileName, passage: doc.text, terms }
      const group = grouped.get(doc.recordId)
      if (group) {
        if (group.hits.length < MATCHES_PER_RECORD) group.hits.push(hit)
      } else if (grouped.size < RECORD_LIMIT) {
        grouped.set(doc.recordId, { recordId: doc.recordId, hits: [hit] })
      }
    }
    return { matches: [...grouped.values()], status: state.status }
  }

  /** Stop indexing a project that is being deleted and drop its in-memory index. */
  forget(projectId: string): void {
    const keys = new Set([projectId])
    const resolved = this.resolveKey(projectId)
    if (resolved) keys.add(resolved)
    for (const key of keys) {
      const job = this.jobs.get(key)
      if (job) job.cancelled = true
      this.indexes.delete(key)
    }
  }

  private async build(projectId: string, job: Job): Promise<void> {
    if (!this.store.getProject(projectId) && !this.store.getCampaign(projectId)) {
      this.indexes.delete(projectId)
      return
    }
    const directory = this.store.literatureDirectory(projectId)
    const attachments = (await readIndex(directory)).flatMap((record) =>
      record.attachments.map((file) => ({ record, file })))
    if (job.cancelled) return
    // Titles are indexed for boosting, so a metadata edit must refresh the index too.
    const signature = attachments.map(({ record, file }) => `${record.id}\n${record.title}\n${file.id}`).sort().join('\n')
    if (this.indexes.get(projectId)?.signature === signature) return

    const cache = join(directory, 'fulltext')
    const kept = new Set(attachments.map(({ file }) => file.id))
    if (attachments.length) await mkdir(cache, { mode: 0o700 }).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    })
    for (const { file } of attachments) {
      if (job.cancelled) return
      const path = cachePath(directory, file)
      if (await readCache(path)) continue
      let entry: CacheEntry
      try {
        const data = await readFile(attachmentFile(directory, file))
        const text = (await this.extract(data, file.format)).slice(0, MAX_EXTRACTED_CHARS)
        entry = { v: CACHE_VERSION, text }
      } catch (error) {
        // Remember the failure so an unreadable file is not retried on every search.
        entry = { v: CACHE_VERSION, text: '', error: error instanceof Error ? error.message : String(error) }
      }
      if (job.cancelled) return
      // A project deleted during extraction takes its folder with it; stop quietly then.
      await writeCache(path, entry).catch((error) => {
        if (!job.cancelled && this.store.getCampaign(projectId)) throw error
      })
    }
    if (job.cancelled) return
    await this.prune(cache, kept)

    const docs = new Map<string, Passage>()
    let unreadable = 0
    for (const { record, file } of attachments) {
      const entry = await readCache(cachePath(directory, file))
      if (!entry?.text) {
        unreadable++
        continue
      }
      splitPassages(entry.text).forEach((text, position) => {
        const id = `${file.id}:${position}`
        docs.set(id, { id, recordId: record.id, fileId: file.id, fileName: file.name, title: record.title, text })
      })
    }
    const index = new MiniSearch<Passage>({
      fields: ['title', 'text'],
      tokenize,
      searchOptions: { boost: { title: 2 }, combineWith: 'AND', prefix: prefixSearch }
    })
    if (job.cancelled) return
    index.addAll([...docs.values()])
    this.indexes.set(projectId, {
      signature, docs, index,
      status: { total: attachments.length, indexed: attachments.length - unreadable, unreadable }
    })
  }

  /** Drop cached text of attachments the project no longer references. */
  private async prune(cache: string, kept: Set<string>): Promise<void> {
    const names = await readdir(cache).catch(() => [] as string[])
    for (const name of names) {
      if (name.endsWith('.json') && kept.has(name.slice(0, -5))) continue
      await rm(join(cache, name), { force: true }).catch(() => {})
    }
  }
}
