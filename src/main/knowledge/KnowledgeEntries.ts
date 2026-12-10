import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { effectiveHost } from '@shared/engineering'
import { knowledgeAppliesTo, knowledgeEntryRecordSchema, type KnowledgeEntry, type KnowledgeEntryInput } from '@shared/knowledge'
import type { HostContext } from '@shared/domain'
import type { Store } from '../memory/Store'
import { genId } from '../util/id'

/**
 * Three-tier scientist-maintained knowledge entries:
 * - `project`: stored beside the campaign (`campaigns/<id>/knowledge/entries.json`)
 *   and removed with the project.
 * - `chassis` & `lab`: stored in `<root>/shared-knowledge/entries.json` so
 *   validated host-specific and lab-wide priors compound across projects.
 */
export class KnowledgeEntries {
  constructor(private readonly store: Store) {}

  list(projectId: string): Promise<KnowledgeEntry[]> {
    return this.store.withKnowledgeDirectory(projectId, readEntries)
  }

  /** Cross-project chassis and lab knowledge entries. */
  listShared(): Promise<KnowledgeEntry[]> {
    return this.store.withSharedKnowledgeDirectory(readEntries)
  }

  /**
   * Active entries applicable to the given project/host/pathway across all
   * three tiers (`project` first, then matching `chassis`, then `lab`).
   */
  async listEffective(
    projectId: string,
    host: HostContext | undefined,
    pathwayId?: string
  ): Promise<KnowledgeEntry[]> {
    const [projectEntries, sharedEntries] = await Promise.all([
      this.list(projectId),
      this.listShared().catch(() => [] as KnowledgeEntry[])
    ])
    const projectActive = projectEntries
      .filter((entry) => entry.status === 'active' && knowledgeAppliesTo(entry, host, pathwayId))
      .map((entry) => ({ ...entry, tier: 'project' as const }))
    const sharedActive = sharedEntries
      .filter((entry) => {
        if (entry.status !== 'active') return false
        const tier = entry.tier === 'lab' ? 'lab' : 'chassis'
        if (tier === 'lab') return true
        return knowledgeAppliesTo({ host: entry.host, hostName: entry.hostName }, host, undefined)
      })
      .map((entry) => ({ ...entry, tier: entry.tier === 'lab' ? ('lab' as const) : ('chassis' as const) }))
    return [...projectActive, ...sharedActive]
  }

  /** Create a project entry, or replace the one with `entryId` keeping its creation time. */
  async save(projectId: string, input: KnowledgeEntryInput, entryId?: string): Promise<KnowledgeEntry[]> {
    const entry = buildEntry(input, 'project', entryId)
    const entries = await this.store.withKnowledgeDirectory(projectId, async (directory, write) => {
      const current = await readEntries(directory)
      const index = current.findIndex(({ id }) => id === entryId)
      if (entryId && index < 0) throw new Error('Knowledge entry not found')
      const next = { ...entry, createdAt: current[index]?.createdAt ?? entry.createdAt }
      if (index >= 0) current[index] = next
      else current.unshift(next)
      await write('entries.json', current)
      return current
    })
    this.store.syncKnowledgeIndex('project', projectId, entries)
    return entries
  }

  async remove(projectId: string, entryId: string): Promise<KnowledgeEntry[]> {
    const remaining = await this.store.withKnowledgeDirectory(projectId, async (directory, write) => {
      const current = await readEntries(directory)
      const next = current.filter(({ id }) => id !== entryId)
      if (next.length !== current.length) await write('entries.json', next)
      return next
    })
    this.store.syncKnowledgeIndex('project', projectId, remaining)
    return remaining
  }

  /** Create or update a shared (`chassis` or `lab`) knowledge entry. */
  async saveShared(input: KnowledgeEntryInput, entryId?: string, originProjectTitle?: string): Promise<KnowledgeEntry[]> {
    const tier: 'chassis' | 'lab' = input.tier === 'lab' ? 'lab' : 'chassis'
    const normalizedInput: KnowledgeEntryInput = tier === 'lab'
      ? { ...input, tier: 'lab', host: undefined, hostName: undefined, pathwayId: undefined }
      : { ...input, tier: 'chassis', pathwayId: undefined }
    const entry = buildEntry(normalizedInput, tier, entryId, originProjectTitle)
    const entries = await this.store.withSharedKnowledgeDirectory(async (directory, write) => {
      const current = await readEntries(directory)
      const index = current.findIndex(({ id }) => id === entryId)
      if (entryId && index < 0) throw new Error('Shared knowledge entry not found')
      const next: KnowledgeEntry = {
        ...entry,
        createdAt: current[index]?.createdAt ?? entry.createdAt,
        originProjectTitle: originProjectTitle ?? current[index]?.originProjectTitle
      }
      if (index >= 0) current[index] = next
      else current.unshift(next)
      await write('entries.json', current)
      return current
    })
    this.store.syncKnowledgeIndex('shared', '__shared__', entries)
    return entries
  }

  async removeShared(entryId: string): Promise<KnowledgeEntry[]> {
    const remaining = await this.store.withSharedKnowledgeDirectory(async (directory, write) => {
      const current = await readEntries(directory)
      const next = current.filter(({ id }) => id !== entryId)
      if (next.length !== current.length) await write('entries.json', next)
      return next
    })
    this.store.syncKnowledgeIndex('shared', '__shared__', remaining)
    return remaining
  }

  /**
   * Promote a validated project entry into the cross-project `chassis` or `lab`
   * knowledge base so future campaigns automatically inherit it.
   */
  async promoteToShared(
    idOrStudyId: string,
    entryId: string,
    targetTier: 'chassis' | 'lab'
  ): Promise<KnowledgeEntry[]> {
    const projectId = this.store.resolveProjectId(idOrStudyId)
    const projectEntries = await this.list(projectId)
    const source = projectEntries.find(({ id }) => id === entryId)
    if (!source) throw new Error('Knowledge entry not found')
    const project = this.store.getProject(projectId)
    const projectHost = project ? effectiveHost(project) : undefined
    let host = source.host
    let hostName = source.hostName
    if (targetTier === 'chassis' && !host && projectHost && projectHost.preset !== 'agnostic') {
      host = projectHost.preset
      hostName = projectHost.preset === 'custom' ? projectHost.customName : undefined
    }
    if (targetTier === 'chassis' && !host) {
      throw new Error('Select a host on the entry or project before promoting to chassis knowledge')
    }
    const input: KnowledgeEntryInput = {
      statement: source.statement,
      kind: source.kind,
      status: source.status,
      tier: targetTier,
      host: targetTier === 'chassis' ? host : undefined,
      hostName: targetTier === 'chassis' && host === 'custom' ? hostName : undefined,
      scope: source.scope,
      sources: [],
      notes: source.notes,
      refutation: source.refutation,
      author: source.author
    }
    return this.saveShared(input, undefined, project?.title)
  }
}

function buildEntry(
  input: KnowledgeEntryInput,
  tier: 'project' | 'chassis' | 'lab',
  entryId?: string,
  originProjectTitle?: string
): KnowledgeEntry {
  return {
    id: entryId ?? genId(12),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    author: input.author?.trim() || 'Scientist',
    statement: input.statement,
    kind: input.kind,
    status: input.status,
    ...(tier !== 'project' ? { tier } : {}),
    ...(originProjectTitle ? { originProjectTitle } : {}),
    host: input.host,
    hostName: input.host === 'custom' ? input.hostName?.trim() || undefined : undefined,
    pathwayId: tier === 'project' ? input.pathwayId : undefined,
    scope: input.scope?.trim() || undefined,
    sources: input.sources.map(({ kind, id, note }) => ({ kind, id, note: note?.trim() || undefined })),
    notes: input.notes?.trim() || undefined,
    refutation: input.refutation?.trim() || undefined
  }
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const storedEntries = z.array(knowledgeEntryRecordSchema)

async function readEntries(directory: string): Promise<KnowledgeEntry[]> {
  const parsed = storedEntries.safeParse(await readJson<unknown>(directory, 'entries.json'))
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new Error(`Invalid knowledge file (entry ${issue.path.join('.')}: ${issue.message})`)
  }
  return parsed.data
}

/** Parse a JSON file in a project folder; a missing file is an empty list. */
export async function readJson<T>(directory: string, name: string): Promise<T[]> {
  try {
    return JSON.parse(await readFile(join(directory, name), 'utf8')) as T[]
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}
