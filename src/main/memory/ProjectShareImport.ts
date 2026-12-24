import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { CHAT_WORKSPACE_SCOPE, chatScopeForProject, type ChatConversation, type ChatMessage } from '@shared/chat'
import type { CampaignSnapshot, Project } from '@shared/domain'
import { knowledgeEntryRecordSchema, type KnowledgeEntry } from '@shared/knowledge'
import { plasmidInputSchema, projectStrainInputSchema, type Plasmid, type ProjectStrain } from '@shared/projectAssets'
import { checkProjectLocation } from './ProjectFolders'
import { verifyProjectBackup } from './ProjectBackup'
import { archiveEnvelopeSchema } from './ProjectArchiveSchema'
import { verifyProjectShare } from './ProjectShare'
import { readProjectShareReceipt, SHARE_RECEIPT_PATH, type ProjectShareReceipt } from './ProjectShareReceipt'
import type { Store } from './Store'

type VerifiedShare = ReturnType<typeof verifyProjectShare>
type SharePreview = VerifiedShare['preview']
type VerifiedBackup = ReturnType<typeof verifyProjectBackup>
export type ProjectShareImportPreview = SharePreview & {
  existing: { projectId: string; title: string; relation: 'same-package' | 'same-revision' | 'same-origin' }[]
  historicalProposalsDiscarded: number
  unavailableSelections: number
}

const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2), 'utf8')
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const identity = { id: identifier, createdAt: z.number().finite(), updatedAt: z.number().finite() }
const strainsSchema = z.array(projectStrainInputSchema.extend(identity))
const plasmidsSchema = z.array(plasmidInputSchema.extend(identity))
const locks = new WeakMap<Store, Promise<unknown>>()

/** Only typed references are rewritten. Other historical record IDs stay project/study scoped. */
function assertOwnedRecords<T extends { id?: string; campaignId?: string }>(records: T[] | undefined, studyId: string, label: string): void {
  const ids = new Set<string>()
  for (const record of records ?? []) {
    if (record.campaignId !== undefined && record.campaignId !== studyId) throw new Error(`Cross-study owner in ${label}`)
    if (record.id !== undefined) {
      if (!identifier.safeParse(record.id).success || ids.has(record.id)) throw new Error(`Duplicate or invalid ${label} identifier`)
      ids.add(record.id)
    }
  }
}
function assertReference(id: string | null | undefined, ids: Set<string>, label: string): void {
  if (id != null && !ids.has(id)) throw new Error(`Unresolved ${label} reference in shared records`)
}
function fileJson<T>(backup: VerifiedBackup, path: string, schema: z.ZodType<T>, defaultValue: T): T {
  const data = backup.files.get(path)
  if (!data) return defaultValue
  const parsed = schema.safeParse(JSON.parse(data.toString('utf8')))
  if (!parsed.success) throw new Error(`Invalid share record: ${path}`)
  return parsed.data
}
function recordsIds(records: { id: string }[]): Set<string> { return new Set(records.map(({ id }) => id)) }

/** Strict validation of owned, typed records before destination creation. */
function inspectRecords(backup: VerifiedBackup) {
  const studies = new Map([...backup.studies.values()].map(snapshot => [snapshot.campaign.id, snapshot]))
  const studyIds = new Set(studies.keys())
  const projectId = backup.project.id
  const projectDesigns = new Set<string>()
  const projectResults = new Set<string>()
  const projectRoadmaps = new Set<string>()
  const ambiguousSources = { design: new Set<string>(), result: new Set<string>(), roadmap: new Set<string>() }
  const noteSource = (ids: Set<string>, ambiguous: Set<string>, id: string) => {
    if (ids.has(id)) ambiguous.add(id)
    ids.add(id)
  }
  // Reuse current archive schema's stored field shapes. This is data
  // validation only; neither this path nor recovery invokes the engine.
  const campaignFields = archiveEnvelopeSchema.shape.snapshot.shape.campaign.shape
  if ((backup.project.host !== undefined && !campaignFields.host.safeParse(backup.project.host).success) ||
    !campaignFields.engineering.safeParse(backup.project.engineering).success ||
    !campaignFields.literatureResearchByPathway.safeParse(backup.project.literatureResearchByPathway).success) {
    throw new Error('Invalid shared project metadata fields')
  }
  const plan = backup.project.engineering
  if (plan) {
    if (!Array.isArray(plan.hosts) || !Array.isArray(plan.pathways)) throw new Error('Invalid shared project plan')
    const hosts = recordsIds(plan.hosts), pathways = recordsIds(plan.pathways)
    if (hosts.size !== plan.hosts.length || pathways.size !== plan.pathways.length ||
      [...hosts, ...pathways].some(id => !identifier.safeParse(id).success)) throw new Error('Invalid shared plan identifiers')
    assertReference(plan.selectedHostId, hosts, 'selected plan option')
    assertReference(plan.selectedPathwayId, pathways, 'selected plan route')
  }
  for (const snapshot of studies.values()) {
    const oldStudy = snapshot.campaign.id
    // Reject a tree containing a cycle as well as an invalid parent.
    const seen = new Set([oldStudy])
    let parent = snapshot.campaign.parentStudyId
    while (parent) {
      if (!studyIds.has(parent) || seen.has(parent)) throw new Error('Invalid or cyclic shared study tree')
      seen.add(parent)
      parent = studies.get(parent)?.campaign.parentStudyId
    }
    const designs = recordsIds(snapshot.designs ?? [])
    const strains = recordsIds(snapshot.strains ?? [])
    for (const [records, label] of [
      [snapshot.designs, 'design'], [snapshot.reviews, 'review'], [snapshot.matches, 'match'],
      [snapshot.metaReviews, 'roadmap'], [snapshot.tasks, 'task'], [snapshot.events, 'event'],
      [snapshot.results, 'result'], [snapshot.strains, 'study registry'], [snapshot.statistics, 'statistics'],
      [snapshot.calibration, 'calibration']
    ] as [({ id?: string; campaignId?: string })[] | undefined, string][]) {
      assertOwnedRecords(records, oldStudy, label)
    }
    for (const design of snapshot.designs ?? []) {
      for (const id of design.lineage?.parentIds ?? []) assertReference(id, designs, 'design ancestry')
      noteSource(projectDesigns, ambiguousSources.design, design.id)
    }
    for (const result of snapshot.results ?? []) {
      assertReference(result.designId, designs, 'result design')
      assertReference(result.strainId, strains, 'result registry')
      noteSource(projectResults, ambiguousSources.result, result.id)
    }
    for (const review of snapshot.reviews ?? []) assertReference(review.designId, designs, 'review design')
    for (const match of snapshot.matches ?? []) {
      assertReference(match.designAId, designs, 'match participant')
      assertReference(match.designBId, designs, 'match participant')
      if (match.winnerId !== null && match.winnerId !== match.designAId && match.winnerId !== match.designBId) {
        throw new Error('Invalid winner reference in shared match')
      }
    }
    for (const meta of snapshot.metaReviews ?? []) {
      noteSource(projectRoadmaps, ambiguousSources.roadmap, meta.id)
      for (const area of meta.overview?.areas ?? []) for (const id of area.relatedDesignIds ?? []) assertReference(id, designs, 'roadmap design')
    }
    for (const task of snapshot.tasks ?? []) for (const id of task.resultDesignIds ?? []) assertReference(id, designs, 'task result')
    for (const strain of snapshot.strains ?? []) {
      assertReference(strain.parentStrainId, strains, 'registry parent')
      assertReference(strain.designId, designs, 'registry design')
    }
  }
  // Literature structure and attachment hashes have already been checked by the shared verifier.
  const literature = backup.files.has('literature/index.json')
    ? fileJson(backup, 'literature/index.json', z.array(z.object({ id: identifier })), []) : []
  const literatureIds = recordsIds(literature)
  if (literatureIds.size !== literature.length) throw new Error('Duplicate literature record identifier')
  const knowledge = fileJson(backup, 'knowledge/entries.json', z.array(knowledgeEntryRecordSchema), [])
  const knowledgeIds = recordsIds(knowledge)
  if (knowledgeIds.size !== knowledge.length) throw new Error('Duplicate knowledge identifier')
  const possibleSources = { design: projectDesigns, result: projectResults, literature: literatureIds, roadmap: projectRoadmaps }
  for (const entry of knowledge) {
    if (entry.tier && entry.tier !== 'project') throw new Error('Shared/global knowledge is not a project-owned share record')
    for (const source of entry.sources) {
      assertReference(source.id, possibleSources[source.kind], 'knowledge source')
      if (source.kind !== 'literature' && ambiguousSources[source.kind].has(source.id)) throw new Error('Ambiguous knowledge source identifier across shared studies')
    }
  }
  const plasmids = fileJson(backup, 'plasmids.json', plasmidsSchema, [])
  const strains = fileJson(backup, 'strains.json', strainsSchema, [])
  const plasmidIds = recordsIds(plasmids)
  if (plasmidIds.size !== plasmids.length || recordsIds(strains).size !== strains.length) throw new Error('Duplicate project registry identifier')
  for (const entry of [...strains, ...plasmids]) {
    if (entry.source.kind === 'study') {
      const owner = studies.get(entry.source.studyId)
      if (!owner) throw new Error('Unresolved project registry study reference')
      assertReference(entry.source.designId, recordsIds(owner.designs ?? []), 'project registry design')
      assertReference(entry.source.strainId, recordsIds(owner.strains ?? []), 'project registry lineage')
    }
  }
  for (const strain of strains) for (const id of strain.plasmidIds) assertReference(id, plasmidIds, 'project registry link')
  const proposals = fileJson(backup, 'knowledge/proposals.json', z.array(z.unknown()), [])
  // Never carry pending knowledge proposals into a receiver's active work queue.
  const pendingCount = proposals.length + backup.chats.reduce((sum, { messages }) => sum + messages.reduce((n, message) => n + (message.proposals ?? []).filter(p => p.status === 'pending').length, 0), 0)
  // A stale historical selection is not a live reference. The UI receipt reports
  // these cleared selections instead of binding them to a coincidental local ID.
  let unavailableSelections = 0
  const cleanContexts = backup.chats.map(({ conversation, messages }) => ({ conversation, messages: messages.map(message => {
    const copy = structuredClone(message)
    if (!copy.context) return copy
    const owner = copy.context.campaignId ? studies.get(copy.context.campaignId) : undefined
    const selected = {
      selectedDesignId: owner ? recordsIds(owner.designs ?? []) : projectDesigns,
      selectedMatchId: owner ? recordsIds(owner.matches ?? []) : new Set<string>(),
      selectedMetaReviewId: owner ? recordsIds(owner.metaReviews ?? []) : projectRoadmaps,
      selectedResultId: owner ? recordsIds(owner.results ?? []) : projectResults,
      selectedStrainId: owner ? recordsIds(owner.strains ?? []) : new Set<string>(),
      selectedKnowledgeEntryId: knowledgeIds, selectedLiteratureId: literatureIds,
      selectedHostOptionId: recordsIds(backup.project.engineering?.hosts ?? []),
      selectedPathwayId: recordsIds(backup.project.engineering?.pathways ?? [])
    } as const
    for (const key of Object.keys(selected) as (keyof typeof selected)[]) {
      const id = copy.context[key]
      if (id != null && !selected[key].has(id)) { copy.context[key] = null; unavailableSelections++ }
    }
    return copy
  }) }))
  if (backup.files.has(SHARE_RECEIPT_PATH)) throw new Error('A share cannot include a local import receipt')
  return { projectId, studies, studyIds, knowledge, strains, plasmids, cleanContexts, pendingCount, unavailableSelections }
}

function prepare(store: Store, raw: string) {
  const share = verifyProjectShare(raw)
  const backup = verifyProjectBackup(share.backupContents)
  const inspected = inspectRecords(backup)
  const existing: ProjectShareImportPreview['existing'] = []
  for (const project of store.listProjects()) {
    const receipt = readProjectShareReceipt(project.folderPath)
    if (receipt && receipt !== 'invalid' && receipt.packageId === share.manifest.packageId && receipt.manifestSha256 !== share.manifest.manifestSha256) {
      throw new Error('Share package identifier conflicts with an earlier imported package')
    }
    const relation = receipt && receipt !== 'invalid' && receipt.originProjectId === share.manifest.originProjectId
      ? (receipt.packageId === share.manifest.packageId ? 'same-package' : receipt.revisionId === share.manifest.revisionId ? 'same-revision' : 'same-origin')
      : project.id === share.manifest.originProjectId ? 'same-origin' : null
    if (relation) existing.push({ projectId: project.id, title: project.title, relation })
  }
  const preview: ProjectShareImportPreview = { ...share.preview, existing, historicalProposalsDiscarded: inspected.pendingCount, unavailableSelections: inspected.unavailableSelections }
  return { share, backup, inspected, preview }
}

/** No destination or Store mutation occurs during preview. */
export async function previewProjectShareImport(store: Store, raw: string): Promise<ProjectShareImportPreview> {
  return prepare(store, raw).preview
}

function remapSnapshot(snapshot: CampaignSnapshot, newProjectId: string, studyIds: Map<string, string>): CampaignSnapshot {
  const copy = structuredClone(snapshot)
  const newStudyId = studyIds.get(copy.campaign.id)!
  copy.campaign.id = newStudyId
  copy.campaign.projectId = newProjectId
  if (copy.campaign.parentStudyId) copy.campaign.parentStudyId = studyIds.get(copy.campaign.parentStudyId)!
  if (copy.campaign.status === 'running') copy.campaign.status = 'paused'
  const groups = [copy.designs, copy.reviews, copy.matches, copy.metaReviews, copy.tasks, copy.events, copy.results, copy.strains, copy.statistics]
  for (const group of groups) for (const record of group ?? []) {
    record.campaignId = newStudyId
  }
  for (const task of copy.tasks ?? []) {
    if (task.state === 'queued' || task.state === 'running') {
      task.state = 'cancelled'
      task.finishedAt = Date.now()
      task.error = 'Historical task cancelled during project share import'
    }
  }
  return copy
}
function remapRegistry<T extends ProjectStrain | Plasmid>(entries: T[], ids: Map<string, string>): T[] {
  return entries.map(entry => ({ ...entry, source: entry.source.kind === 'study' ? { ...entry.source, studyId: ids.get(entry.source.studyId)! } : entry.source }))
}

async function writeReceipt(directory: string, receipt: ProjectShareReceipt): Promise<void> {
  const path = join(directory, SHARE_RECEIPT_PATH)
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temp = join(dirname(path), `.sfproj-receipt-${randomUUID()}.tmp`)
  const handle = await fs.open(temp, 'wx', 0o600)
  try {
    try { await handle.writeFile(json(receipt)); await handle.sync() } finally { await handle.close() }
    await fs.rename(temp, path)
    // On POSIX, flush the directory entry in addition to the receipt bytes.
    // Windows does not support opening a directory handle this way.
    if (process.platform !== 'win32') {
      const dirHandle = await fs.open(dirname(path), 'r')
      try { await dirHandle.sync() } finally { await dirHandle.close() }
    }
  } finally { await fs.rm(temp, { force: true }).catch(() => {}) }
}

/** Independent local copy. No model/tool invocation, external fetch or in-place update. */
export function importProjectShare(store: Store, raw: string, parent: string, options: { allowDuplicate?: boolean } = {}): Promise<Project> {
  // Scope duplicate detection to this Store (concurrent calls are serialized).
  const run = (locks.get(store) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const { share, backup, inspected, preview } = prepare(store, raw)
    if (!options.allowDuplicate && preview.existing.some(entry => entry.relation !== 'same-origin')) {
      throw new Error('This shared package or revision is already in this workspace. Confirm a separate duplicate copy.')
    }
    const projectId = randomUUID()
    const studyIds = new Map<string, string>([...inspected.studyIds].map(id => [id, randomUUID()]))
    const knowledgeIds = new Map(inspected.knowledge.map(entry => [entry.id, randomUUID()]))
    const directory = join(await fs.realpath(resolve(parent)), `StrainForge-Shared-${projectId}`)
    checkProjectLocation(directory, store.listProjects())
    // Every mutation below is confined to one newly created directory and new IDs.
    await fs.mkdir(directory, { mode: 0o700 })
    const receipt: ProjectShareReceipt = {
      originProjectId: share.manifest.originProjectId, revisionId: share.manifest.revisionId,
      packageId: share.manifest.packageId, manifestSha256: share.manifest.manifestSha256,
      status: 'pending', importedAt: Date.now(),
      includedCategories: share.manifest.includedCategories, omissions: share.manifest.omissions, omissionCounts: share.manifest.omissionCounts,
      selectedFileCount: share.manifest.selectedFiles.length, historicalProposalsDiscarded: preview.historicalProposalsDiscarded,
      unavailableSelections: preview.unavailableSelections
    }
    const origin = await fs.lstat(directory)
    const checkDirectory = async () => {
      const current = await fs.lstat(directory)
      if (!current.isDirectory() || current.ino !== origin.ino || current.dev !== origin.dev || await fs.realpath(directory) !== directory) throw new Error('Share destination changed during import')
    }
    try {
      // Pending receipt is written before the project can be registered. It survives restart.
      await writeReceipt(directory, receipt)
      const project = { ...backup.project, id: projectId, folderPath: directory }
      delete project.shareImportIncomplete
      const knowledge = inspected.knowledge.map((entry): KnowledgeEntry => ({ ...entry, tier: 'project', id: knowledgeIds.get(entry.id)! }))
      for (const [path, original] of backup.files) {
        if (path === 'project-chat.json' || path === 'knowledge/proposals.json') continue
        await checkDirectory()
        let bytes = original
        if (path === 'project.json') bytes = json(project)
        else if (backup.studies.has(path)) bytes = json(remapSnapshot(backup.studies.get(path)!, projectId, studyIds))
        else if (path === 'knowledge/entries.json') bytes = json(knowledge)
        else if (path === 'strains.json') bytes = json(remapRegistry(inspected.strains, studyIds))
        else if (path === 'plasmids.json') bytes = json(remapRegistry(inspected.plasmids, studyIds))
        const destination = join(directory, ...path.split('/'))
        await fs.mkdir(dirname(destination), { recursive: true, mode: 0o700 })
        // New directory is exclusive, but still refuse a changed or linked ancestor.
        if (await fs.realpath(dirname(destination)) !== dirname(destination)) throw new Error('Share destination contains a directory link')
        const handle = await fs.open(destination, 'wx', 0o600)
        try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
        if (hash(await fs.readFile(destination)) !== hash(bytes)) throw new Error('Share file integrity check failed after write')
      }
      await checkDirectory()
      await store.attachProjectFolder(directory)
      const expectedConversations = new Map<string, {scopeId: string; count: number}>()
      for (const record of inspected.cleanContexts) {
        const source = record.conversation
        const isProjectScope = source.scopeId === inspected.projectId || source.scopeId === chatScopeForProject(inspected.projectId) || source.scopeId === CHAT_WORKSPACE_SCOPE
        const scopeId = isProjectScope ? chatScopeForProject(projectId) : studyIds.get(source.scopeId)!
        const conversation: ChatConversation = { ...source, id: randomUUID(), projectId, scopeId }
        const messages: ChatMessage[] = record.messages.map(message => {
          const copy = structuredClone(message)
          copy.id = randomUUID()
          copy.scopeId = scopeId
          copy.conversationId = conversation.id
          if (copy.status === 'streaming') copy.status = 'cancelled'
          if (copy.context) {
            copy.context.projectId = projectId
            if (copy.context.campaignId) copy.context.campaignId = studyIds.get(copy.context.campaignId)!
            if (copy.context.selectedKnowledgeEntryId) copy.context.selectedKnowledgeEntryId = knowledgeIds.get(copy.context.selectedKnowledgeEntryId)!
          }
          // Historical actions may be inspected, not dispatched or re-authorized.
          for (const proposal of copy.proposals ?? []) {
            if (proposal.status === 'pending') proposal.status = 'dismissed'
          }
          return copy
        })
        await store.saveBranch(conversation, messages)
        expectedConversations.set(conversation.id, { scopeId, count: messages.length })
      }
      await store.flush([projectId, ...studyIds.values()])
      await checkDirectory()
      const imported = store.getProject(projectId)
      const registeredStudies = store.listCampaigns().filter(study => study.projectId === projectId)
      const registeredChats = store.listChatConversations(chatScopeForProject(projectId), { includeArchived: true })
      if (!imported || imported.folderPath !== directory || registeredStudies.length !== studyIds.size ||
        !registeredStudies.every(study => [...studyIds.values()].includes(study.id)) || registeredChats.length !== expectedConversations.size ||
        registeredChats.some(chat => {
          const expected = expectedConversations.get(chat.id)
          return !expected || chat.scopeId !== expected.scopeId || chat.projectId !== projectId ||
            store.conversationHistory(chat.scopeId, chat.id).length !== expected.count
        })) throw new Error('Imported project registration was not confirmed')
      await writeReceipt(directory, { ...receipt, status: 'complete' })
      delete imported.shareImportIncomplete
      return imported
    } catch (error) {
      // Never delete files or registry entries on behalf of a receiver. A staged,
      // unregistered folder or a registered incomplete copy remains recognizable
      // via its pending receipt, including after restart. The source is untouched.
      throw new Error(`Shared project import incomplete; review the isolated copy at ${directory}. Existing projects were not overwritten. ${String(error)}`, { cause: error })
    }
  })
  locks.set(store, run)
  void run.finally(() => { if (locks.get(store) === run) locks.delete(store) }).catch(() => {})
  return run
}
