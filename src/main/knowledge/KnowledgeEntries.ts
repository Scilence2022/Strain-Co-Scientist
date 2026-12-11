import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { effectiveHost, hostKey } from '@shared/engineering'
import {
  inheritedKnowledge, knowledgeAppliesTo, knowledgeEntryInput, knowledgeEntryRecordSchema, knowledgeKey, sameKnowledge,
  type KnowledgeEntry, type KnowledgeEntryInput, type KnowledgeProposal
} from '@shared/knowledge'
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
  constructor(
    private readonly store: Store,
    private readonly onChanged?: (projectId: string | null) => void
  ) {}

  list(projectId: string): Promise<KnowledgeEntry[]> {
    return this.store.withKnowledgeDirectory(projectId, readEntries)
  }

  /** Cross-project chassis and lab knowledge entries. */
  listShared(): Promise<KnowledgeEntry[]> {
    return this.store.withSharedKnowledgeDirectory(readEntries)
  }

  /**
   * Active entries applicable to the given project/host/pathway across all
   * three tiers (`project` first, then matching `chassis`, then `lab`). A
   * conclusion that several tiers record is returned once, from the most
   * specific tier that applies, so promoting an entry never repeats it.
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
    const project = projectEntries.filter((entry) => knowledgeAppliesTo(entry, host, pathwayId))
    const refuted = new Set(project.filter((entry) => entry.status === 'refuted' &&
      (!entry.host || !!host && host.preset !== 'agnostic')).map(knowledgeKey))
    const applicable = [
      ...project.filter(({ status }) => status === 'active').map((entry) => ({ ...entry, tier: 'project' as const })),
      ...inheritedKnowledge(sharedEntries, host)
        .filter((entry) => entry.status === 'active' && !refuted.has(knowledgeKey(entry)))
        .sort((a, b) => Number(a.tier === 'lab') - Number(b.tier === 'lab'))
        .map((entry) => ({ ...entry, tier: entry.tier === 'lab' ? 'lab' as const : 'chassis' as const }))
    ]
    const seen = new Set<string>()
    return applicable.filter((entry) => {
      const unselectedHost = !host || host.preset === 'agnostic'
      const key = unselectedHost && entry.host
        ? `${knowledgeKey(entry)}\u0000${hostKey({ preset: entry.host, customName: entry.hostName })}`
        : knowledgeKey(entry)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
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
      this.store.syncKnowledgeIndex('project', projectId, current)
      this.onChanged?.(this.store.resolveProjectId(projectId))
      return current
    })
    return entries
  }

  async remove(projectId: string, entryId: string): Promise<KnowledgeEntry[]> {
    const remaining = await this.store.withKnowledgeDirectory(projectId, async (directory, write) => {
      const current = await readEntries(directory)
      const next = current.filter(({ id }) => id !== entryId)
      if (next.length !== current.length) await write('entries.json', next)
      this.store.syncKnowledgeIndex('project', projectId, next)
      if (next.length !== current.length) this.onChanged?.(this.store.resolveProjectId(projectId))
      return next
    })
    return remaining
  }

  /** Commit the entry before removing its proposal. Its stable ID makes retries safe after a partial write. */
  acceptProposal(projectId: string, proposalId: string, input: KnowledgeEntryInput): Promise<{
    entries: KnowledgeEntry[]; proposals: KnowledgeProposal[]
  }> {
    return this.store.withKnowledgeDirectory(projectId, async (directory, write) => {
      const entries = await readEntries(directory)
      const proposals = await readJson<KnowledgeProposal>(directory, 'proposals.json')
      const pending = proposals.some(({ id }) => id === proposalId)
      if (!entries.some(({ id }) => id === proposalId)) {
        if (!pending) throw new Error('Knowledge proposal not found')
        entries.unshift(buildEntry(input, 'project', proposalId))
        await write('entries.json', entries)
      }
      this.store.syncKnowledgeIndex('project', projectId, entries)
      const remaining = proposals.filter(({ id }) => id !== proposalId)
      if (pending) await write('proposals.json', remaining)
      if (pending) this.onChanged?.(this.store.resolveProjectId(projectId))
      return { entries, proposals: remaining }
    })
  }

  /**
   * Create or update a shared (`chassis` or `lab`) knowledge entry. Chassis
   * knowledge is matched by host, so it has to name the host it holds for;
   * lab knowledge drops host and pathway, as it applies everywhere.
   */
  async saveShared(input: KnowledgeEntryInput, entryId?: string, originProjectTitle?: string): Promise<KnowledgeEntry[]> {
    const tier: 'chassis' | 'lab' = input.tier === 'lab' ? 'lab' : 'chassis'
    const normalizedInput: KnowledgeEntryInput = tier === 'lab'
      ? { ...input, tier: 'lab', host: undefined, hostName: undefined, pathwayId: undefined }
      : { ...input, tier: 'chassis', pathwayId: undefined }
    if (tier === 'chassis' && !normalizedInput.host) {
      throw new Error('Chassis knowledge must name the host it was established in')
    }
    const entry = buildEntry(normalizedInput, tier, entryId, originProjectTitle)
    const entries = await this.store.withSharedKnowledgeDirectory(async (directory, write) => {
      const current = await readEntries(directory)
      const index = current.findIndex(({ id }) => id === entryId)
      if (entryId && index < 0) throw new Error('Shared knowledge entry not found')
      const next: KnowledgeEntry = {
        ...entry,
        createdAt: current[index]?.createdAt ?? entry.createdAt,
        originProjectTitle: originProjectTitle ?? current[index]?.originProjectTitle,
        origin: current[index]?.origin
      }
      if (index >= 0) current[index] = next
      else current.unshift(next)
      await write('entries.json', current)
      this.store.syncKnowledgeIndex('shared', '__shared__', current)
      this.onChanged?.(null)
      return current
    })
    return entries
  }

  async removeShared(entryId: string): Promise<KnowledgeEntry[]> {
    const remaining = await this.store.withSharedKnowledgeDirectory(async (directory, write) => {
      const current = await readEntries(directory)
      const next = current.filter(({ id }) => id !== entryId)
      if (next.length !== current.length) await write('entries.json', next)
      this.store.syncKnowledgeIndex('shared', '__shared__', next)
      if (next.length !== current.length) this.onChanged?.(null)
      return next
    })
    return remaining
  }

  /**
   * Promote a validated project entry into the cross-project `chassis` or `lab`
   * knowledge base so future campaigns automatically inherit it. Promoting
   * again adds nothing; a conclusion already held as chassis knowledge is
   * widened to the whole lab when that is the target.
   */
  async promoteToShared(
    idOrStudyId: string,
    entryId: string,
    targetTier: 'chassis' | 'lab'
  ): Promise<KnowledgeEntry[]> {
    return this.store.withKnowledgePromotion(idOrStudyId, async (projectDirectory, directory, write) => {
      const projectId = this.store.resolveProjectId(idOrStudyId)
      const source = (await readEntries(projectDirectory)).find(({ id }) => id === entryId)
      if (!source) throw new Error('Knowledge entry not found')
      if (source.status !== 'active') throw new Error('Only an active knowledge entry can be promoted')
      const project = this.store.getProject(projectId)
      const projectHost = project ? effectiveHost(project) : undefined
      const targetHost = source.host ? { preset: source.host, customName: source.hostName } : projectHost
      if (targetTier === 'chassis' && (!targetHost || targetHost.preset === 'agnostic')) {
        throw new Error('Select a host on the entry or project before promoting to chassis knowledge')
      }
      const host = targetTier === 'chassis' && targetHost?.preset !== 'agnostic' ? targetHost?.preset : undefined
      const input: KnowledgeEntryInput = {
        ...knowledgeEntryInput(source), tier: targetTier, host,
        hostName: host === 'custom' ? targetHost?.customName : undefined, pathwayId: undefined, sources: []
      }
      const origin = { projectId, entryId: source.id }
      const shared = await readEntries(directory)
      const equivalent = inheritedKnowledge(shared, targetHost).find((entry) =>
        (targetTier === 'chassis' || entry.tier === 'lab') && sameKnowledge(entry, source))
      if (equivalent) return shared
      // Widen a copy from this entry only. Independent records retain their existing scope.
      const index = targetTier === 'lab' ? shared.findIndex((entry) => entry.tier !== 'lab' &&
        entry.status === 'active' && entry.origin?.projectId === projectId &&
        entry.origin.entryId === entryId && sameKnowledge(entry, source)) : -1
      const previous = shared[index]
      const entry: KnowledgeEntry = {
        ...buildEntry(input, targetTier, previous?.id, project?.title),
        origin,
        createdAt: previous?.createdAt ?? Date.now()
      }
      if (previous) shared[index] = entry
      else shared.unshift(entry)
      await write('entries.json', shared)
      this.store.syncKnowledgeIndex('shared', '__shared__', shared)
      this.onChanged?.(null)
      return shared
    })
  }
}

function buildEntry(
  input: KnowledgeEntryInput,
  tier: 'project' | 'chassis' | 'lab',
  entryId?: string,
  originProjectTitle?: string
): KnowledgeEntry {
  if (input.host === 'custom' && !input.hostName?.trim()) throw new Error('Name the custom host')
  const now = Date.now()
  return {
    id: entryId ?? genId(12),
    createdAt: now,
    updatedAt: now,
    author: input.author?.trim() || 'Scientist',
    statement: input.statement.trim(),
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
    refutation: input.status === 'active' ? undefined : input.refutation?.trim() || undefined
  }
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const storedEntries = z.array(knowledgeEntryRecordSchema)

export async function readEntries(directory: string): Promise<KnowledgeEntry[]> {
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
    const data: unknown = JSON.parse(await readFile(join(directory, name), 'utf8'))
    if (!Array.isArray(data)) throw new Error(`Expected a list in ${name}`)
    return data as T[]
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}
