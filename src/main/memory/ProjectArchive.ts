import { z } from 'zod'
import type { Campaign, CampaignSnapshot } from '@shared/domain'
import type { KnowledgeEntry } from '@shared/knowledge'
import type { LiteratureRecord } from '@shared/literature'
import type { Store } from './Store'
import type { KnowledgeEntries } from '../knowledge/KnowledgeEntries'
import type { LiteratureLibrary } from '../reference/LiteratureLibrary'
import { genId } from '../util/id'

export const ARCHIVE_FORMAT = 'strain-co-scientist-archive'
export const ARCHIVE_VERSION = 1

export interface ProjectArchive {
  format: typeof ARCHIVE_FORMAT
  version: typeof ARCHIVE_VERSION
  exportedAt: number
  snapshot: CampaignSnapshot
  knowledgeEntries: KnowledgeEntry[]
  literature: LiteratureRecord[]
}

const archivedRecord = z.object({ id: z.string().min(1) }).passthrough()
const archivedRecords = z.array(archivedRecord).optional()
const archiveEnvelopeSchema = z.object({
  format: z.literal(ARCHIVE_FORMAT),
  version: z.literal(ARCHIVE_VERSION),
  exportedAt: z.number().finite(),
  snapshot: z.object({
    campaign: z.object({
      id: z.string().min(1),
      title: z.string().min(1),
      productTarget: z.string().min(1),
      goal: z.string().min(1),
      host: z.object({ preset: z.string().min(1) }).passthrough(),
      objective: z.string().min(1),
      constraints: z.object({ availableTools: z.array(z.string()) }).passthrough(),
      computeBudget: z.object({ maxCycles: z.number().finite() }).passthrough(),
      tournamentConfig: z.object({ kFactor: z.number().finite() }).passthrough()
    }).passthrough(),
    designs: archivedRecords,
    reviews: archivedRecords,
    matches: archivedRecords,
    metaReviews: archivedRecords,
    statistics: z.array(z.object({}).passthrough()).optional(),
    tasks: archivedRecords,
    events: archivedRecords,
    results: archivedRecords,
    strains: archivedRecords,
    calibration: z.array(z.object({}).passthrough()).optional(),
    usage: z.object({
      calls: z.number().finite().nonnegative(),
      byAgent: z.record(z.string(), z.object({
        calls: z.number().finite().nonnegative(),
        inputTokens: z.number().finite().nonnegative(),
        outputTokens: z.number().finite().nonnegative(),
        cacheReadTokens: z.number().finite().nonnegative(),
        cacheCreationTokens: z.number().finite().nonnegative()
      })).optional()
    }).passthrough().optional()
  }).passthrough(),
  knowledgeEntries: z.array(z.object({ id: z.string().min(1), statement: z.string().min(1) }).passthrough()).default([]),
  literature: z.array(z.object({ id: z.string().min(1), title: z.string().min(1) }).passthrough()).default([])
})

export async function serializeProjectArchive(
  store: Store,
  knowledge: KnowledgeEntries,
  literature: LiteratureLibrary,
  campaignId: string
): Promise<{ filename: string; contents: string }> {
  const snapshot = store.getSnapshot(campaignId)
  if (!snapshot) throw new Error('Research project not found')
  const [knowledgeEntries, papers] = await Promise.all([
    knowledge.list(campaignId),
    literature.list(campaignId)
  ])
  // Strip machine-local attachment files while keeping bibliographic records intact.
  const sanitizedLiterature: LiteratureRecord[] = papers.map((record) => ({
    ...record,
    attachments: []
  }))
  const archive: ProjectArchive = {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    exportedAt: Date.now(),
    snapshot,
    knowledgeEntries,
    literature: sanitizedLiterature
  }
  const slug = snapshot.campaign.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || campaignId
  return {
    filename: `${slug}.scs`,
    contents: JSON.stringify(archive, null, 2)
  }
}

export async function importProjectArchive(
  store: Store,
  knowledge: KnowledgeEntries,
  literature: LiteratureLibrary,
  rawJson: string
): Promise<{ campaign: Campaign; knowledgeEntries: number; literatureRecords: number }> {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawJson)
  } catch {
    throw new Error('Archive file is not valid JSON')
  }
  const validated = archiveEnvelopeSchema.safeParse(parsedJson)
  if (!validated.success) {
    throw new Error('Archive file does not match the Strain Co-Scientist archive format')
  }

  const archive = validated.data as unknown as ProjectArchive
  const newId = genId(12)
  const now = Date.now()
  const src = archive.snapshot

  const rebasedCampaign: Campaign = {
    ...structuredClone(src.campaign),
    id: newId,
    projectId: newId,
    status: src.campaign.status === 'running' ? 'paused' : src.campaign.status,
    updatedAt: now
  }

  // These identifiers belong to the source workspace, not to a standalone import.
  delete rebasedCampaign.studyFolderName
  delete rebasedCampaign.parentStudyId
  store.upsertCampaign(rebasedCampaign)
  try {
    for (const d of src.designs ?? []) store.upsertDesign({ ...structuredClone(d), campaignId: newId })
    for (const r of src.reviews ?? []) store.addReview({ ...structuredClone(r), campaignId: newId })
    for (const m of src.matches ?? []) store.addMatch({ ...structuredClone(m), campaignId: newId })
    for (const meta of src.metaReviews ?? []) store.addMetaReview({ ...structuredClone(meta), campaignId: newId })
    for (const stat of src.statistics ?? []) store.addStatistics({ ...structuredClone(stat), campaignId: newId })
    for (const task of src.tasks ?? []) {
      const nextTask = { ...structuredClone(task), campaignId: newId }
      if (nextTask.state === 'queued' || nextTask.state === 'running') nextTask.state = 'cancelled'
      store.upsertTask(nextTask)
    }
    for (const ev of src.events ?? []) store.addEvent({ ...structuredClone(ev), campaignId: newId })
    for (const res of src.results ?? []) store.addResult({ ...structuredClone(res), campaignId: newId })
    for (const strain of src.strains ?? []) store.upsertStrain({ ...structuredClone(strain), campaignId: newId })
    for (const cal of src.calibration ?? []) store.addCalibration({ ...structuredClone(cal), campaignId: newId })
    if (src.usage && src.usage.calls > 0) {
      for (const [agent, counter] of Object.entries(src.usage.byAgent ?? {})) {
        if (counter && counter.calls > 0) {
          store.recordUsage(newId, agent as keyof typeof src.usage.byAgent, counter)
        }
      }
    }
    await store.flush()

    // Restore project knowledge entries (preserving original ids so design/result source links stay valid).
    let importedEntries = 0
    if (archive.knowledgeEntries.length) {
      const sanitized: KnowledgeEntry[] = archive.knowledgeEntries.map((entry) => ({
        ...structuredClone(entry),
        tier: 'project'
      }))
      await store.withKnowledgeDirectory(newId, async (_dir, write) => {
        await write('entries.json', sanitized)
      })
      store.syncKnowledgeIndex('project', newId, sanitized)
      importedEntries = sanitized.length
    }

    // Restore bibliographic literature records.
    let importedPapers = 0
    if (archive.literature.length) {
      const sanitizedPapers: LiteratureRecord[] = archive.literature.map((paper) => ({
        ...structuredClone(paper),
        attachments: []
      }))
      await store.withLiteratureDirectory(newId, async (_dir, writeIndex) => {
        await writeIndex(sanitizedPapers)
      })
      importedPapers = sanitizedPapers.length
    }
    return {
      campaign: store.getCampaign(newId) ?? rebasedCampaign,
      knowledgeEntries: importedEntries,
      literatureRecords: importedPapers
    }
  } catch (error) {
    // Roll back only the isolated import, never a source project or study.
    try {
      await store.deleteProject(newId, true)
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Archive import failed and the incomplete copy could not be removed')
    }
    throw error
  }
}
