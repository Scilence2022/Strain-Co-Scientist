import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { KnowledgeEntry, KnowledgeEntryInput } from '@shared/knowledge'
import type { Store } from '../memory/Store'
import { genId } from '../util/id'

/**
 * The scientist-maintained knowledge entries of each project, stored beside the
 * campaign so they are removed with it. Entries cite project records by id; a
 * cited record may later disappear, which the interface reports rather than
 * treating as an error.
 */
export class KnowledgeEntries {
  constructor(private readonly store: Store) {}

  list(projectId: string): Promise<KnowledgeEntry[]> {
    return this.store.withKnowledgeDirectory(projectId, (directory) => readJson<KnowledgeEntry>(directory, 'entries.json'))
  }

  /** Create an entry, or replace the one with `entryId` keeping its creation time. */
  save(projectId: string, input: KnowledgeEntryInput, entryId?: string): Promise<KnowledgeEntry[]> {
    const entry: KnowledgeEntry = {
      id: entryId ?? genId(12),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      author: input.author?.trim() || 'Scientist',
      statement: input.statement,
      kind: input.kind,
      status: input.status,
      host: input.host,
      hostName: input.host === 'custom' ? input.hostName?.trim() || undefined : undefined,
      pathwayId: input.pathwayId,
      scope: input.scope?.trim() || undefined,
      sources: input.sources.map(({ kind, id, note }) => ({ kind, id, note: note?.trim() || undefined })),
      notes: input.notes?.trim() || undefined,
      refutation: input.refutation?.trim() || undefined
    }
    return this.store.withKnowledgeDirectory(projectId, async (directory, write) => {
      const entries = await readJson<KnowledgeEntry>(directory, 'entries.json')
      const index = entries.findIndex(({ id }) => id === entryId)
      if (entryId && index < 0) throw new Error('Knowledge entry not found')
      const next = { ...entry, createdAt: entries[index]?.createdAt ?? entry.createdAt }
      if (index >= 0) entries[index] = next
      else entries.unshift(next)
      await write('entries.json', entries)
      return entries
    })
  }

  async remove(projectId: string, entryId: string): Promise<KnowledgeEntry[]> {
    return this.store.withKnowledgeDirectory(projectId, async (directory, write) => {
      const entries = await readJson<KnowledgeEntry>(directory, 'entries.json')
      const remaining = entries.filter(({ id }) => id !== entryId)
      if (remaining.length !== entries.length) await write('entries.json', remaining)
      return remaining
    })
  }
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

/** Parse a JSON file in a project folder; a missing file is an empty list. */
export async function readJson<T>(directory: string, name: string): Promise<T[]> {
  try {
    return JSON.parse(await readFile(join(directory, name), 'utf8')) as T[]
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}
