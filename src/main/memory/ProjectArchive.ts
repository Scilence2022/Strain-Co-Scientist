import { randomUUID } from 'node:crypto'
import type { Campaign, CampaignSnapshot } from '@shared/domain'
import type { KnowledgeEntry } from '@shared/knowledge'
import type { LiteratureRecord } from '@shared/literature'
import type { Store } from './Store'
import type { KnowledgeEntries } from '../knowledge/KnowledgeEntries'
import type { LiteratureLibrary } from '../reference/LiteratureLibrary'

import { ARCHIVE_FORMAT, ARCHIVE_VERSION, archiveEnvelopeSchema } from './ProjectArchiveSchema'

export { ARCHIVE_FORMAT, ARCHIVE_VERSION }

export interface ProjectArchive {
  format: typeof ARCHIVE_FORMAT
  version: typeof ARCHIVE_VERSION
  exportedAt: number
  snapshot: CampaignSnapshot
  knowledgeEntries: KnowledgeEntry[]
  literature: LiteratureRecord[]
}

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
    const issue = validated.error.issues[0]
    const field = issue.path.join('.') || 'archive'
    throw new Error(`Archive file does not match the StrainForge AI archive format (${field}: ${issue.message})`)
  }

  const archive = validated.data as unknown as ProjectArchive
  // Knowledge IDs are global keys in the local SQLite mirror. Reject an ambiguous
  // source archive before registering a new project, then allocate fresh IDs for
  // every imported knowledge entry (even when no collision exists yet).
  if (new Set(archive.knowledgeEntries.map(({ id }) => id)).size !== archive.knowledgeEntries.length) {
    throw new Error('Duplicate knowledge identifier in study archive')
  }
  const now = Date.now()
  const src = archive.snapshot
  const { id: newId } = await store.createProject({
    title: src.campaign.title, productTarget: src.campaign.productTarget
  })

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
  try {
    store.upsertCampaign(rebasedCampaign)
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
    if (validated.data.snapshot.usage) store.restoreUsage(newId, validated.data.snapshot.usage)
    await store.flush([newId])

    // Knowledge records need distinct IDs in the receiving workspace. Their typed
    // sources reference owner-scoped design/result/literature/roadmap records,
    // whose IDs are preserved by this import; do not rewrite those source IDs
    // or historical origin provenance into the new knowledge ID namespace.
    let importedEntries = 0
    if (archive.knowledgeEntries.length) {
      const sanitized: KnowledgeEntry[] = archive.knowledgeEntries.map((entry) => ({
        ...structuredClone(entry),
        id: randomUUID(),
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
      store.syncLiteratureIndex(newId, sanitizedPapers)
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
