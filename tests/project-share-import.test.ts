import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatScopeForProject, CHAT_WORKSPACE_SCOPE, type ChatConversation, type ChatMessage } from '../src/shared/chat'
import { KnowledgeEntries } from '../src/main/knowledge/KnowledgeEntries'
import { LiteratureLibrary } from '../src/main/reference/LiteratureLibrary'
import { serializeProjectShare } from '../src/main/memory/ProjectShare'
import { importProjectShare, previewProjectShareImport } from '../src/main/memory/ProjectShareImport'
import { readProjectShareReceipt, SHARE_RECEIPT_PATH } from '../src/main/memory/ProjectShareReceipt'
import { Store } from '../src/main/memory/Store'
import { campaign } from './fixtures'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const roots: string[] = []
const stores: Store[] = []
const scope = { confirmedScope: true, includeChat: true, includeLiteratureAttachments: false, selectedFiles: ['data/sample.bin'] } as const
async function newWorkspace() {
  const root = await mkdtemp(join(tmpdir(), 'strain-share-import-test-'))
  roots.push(root)
  const store = new Store(root)
  stores.push(store)
  await mkdir(join(root, 'incoming'), { recursive: true })
  return { store, root, parent: join(root, 'incoming') }
}
async function sourceWorkspace() {
  const workspace = await newWorkspace()
  const { store } = workspace
  const project = await store.createProject({ title: 'Portable demo', productTarget: 'Reference' })
  store.upsertCampaign({ ...campaign('study-a'), projectId: project.id, title: 'First' })
  store.upsertCampaign({ ...campaign('study-b'), projectId: project.id, title: 'Second', parentStudyId: 'study-a' })
  const [paper] = await new LiteratureLibrary(store).save(project.id, { title: 'Reference note', fullText: 'Optional sample text' })
  const [entry] = await new KnowledgeEntries(store).save(project.id, { statement: 'Reference note', kind: 'finding', status: 'active', sources: [{ kind: 'literature', id: paper.id }] })
  const binary = Buffer.from([0, 12, 254])
  await writeFile(join(project.folderPath, 'data', 'sample.bin'), binary)
  await writeFile(join(project.folderPath, 'data', 'omitted.txt'), 'not selected')
  const conversation: ChatConversation = { id: 'test-history', scopeId: CHAT_WORKSPACE_SCOPE, projectId: project.id, title: 'History', createdAt: 1, updatedAt: 2, messageCount: 1 }
  const message: ChatMessage = { id: 'history-note', scopeId: conversation.scopeId, conversationId: conversation.id, role: 'assistant', content: 'Historical text', createdAt: 2, status: 'complete',
    context: { view: 'dashboard', projectId: project.id, campaignId: 'study-a', selectedKnowledgeEntryId: entry.id, selectedDesignId: 'no-longer-present' },
    proposals: [{ id: 'historical-action', kind: 'regenerate-overview', summary: 'History only', payload: {}, status: 'pending' }] }
  await store.saveBranch(conversation, [message])
  await store.flush()
  return { ...workspace, project, entry, paper, binary }
}
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('offline project share import', () => {
  it('previews without writes and restores a scoped independent copy in another workspace across restart', async () => {
    const source = await sourceWorkspace()
    const receiver = await newWorkspace()
    const unrelated = await receiver.store.createProject({ title: 'Other project', productTarget: 'Other' })
    const { contents, preview } = await serializeProjectShare(source.store, source.project.id, { ...scope, selectedFiles: [...scope.selectedFiles] })
    const before = await readdir(receiver.parent)
    const inspected = await previewProjectShareImport(receiver.store, contents)
    expect(inspected).toMatchObject({ existing: [], studyCount: 2, conversationCount: 1, attachmentCount: 0, historicalProposalsDiscarded: 1, unavailableSelections: 1 })
    expect(await readdir(receiver.parent)).toEqual(before)
    expect(receiver.store.listProjects().map(p => p.id)).toEqual([unrelated.id])
    const copied = await importProjectShare(receiver.store, contents, receiver.parent)
    expect(copied.id).not.toBe(source.project.id)
    expect(copied.shareImportIncomplete).toBeUndefined()
    const receipt = readProjectShareReceipt(copied.folderPath)
    expect(receipt).toMatchObject({ status: 'complete', originProjectId: source.project.id, revisionId: preview.revisionId, packageId: preview.packageId,
      omissionCounts: { conversations: 0, messages: 0, literatureAttachments: 1, managedFiles: 1 }, selectedFileCount: 1 })
    const studies = receiver.store.listCampaigns().filter(s => s.projectId === copied.id)
    const first = studies.find(s => s.title === 'First')!
    const second = studies.find(s => s.title === 'Second')!
    expect(first.id).not.toBe('study-a')
    expect(second.parentStudyId).toBe(first.id)
    expect(await readFile(join(copied.folderPath, 'data/sample.bin'))).toEqual(source.binary)
    await expect(readFile(join(copied.folderPath, 'data/omitted.txt'))).rejects.toThrow()
    const [entry] = await new KnowledgeEntries(receiver.store).list(copied.id)
    expect(entry.id).not.toBe(source.entry.id)
    expect(entry.sources).toEqual(source.entry.sources)
    const [paper] = await new LiteratureLibrary(receiver.store).list(copied.id)
    expect(paper.id).toBe(source.paper.id)
    expect(paper.attachments).toEqual([])
    const [chat] = receiver.store.listChatConversations(chatScopeForProject(copied.id))
    const [message] = receiver.store.conversationHistory(chat.scopeId, chat.id)
    expect(chat.id).not.toBe('test-history')
    expect(message.context).toMatchObject({ projectId: copied.id, campaignId: first.id, selectedKnowledgeEntryId: entry.id, selectedDesignId: null })
    expect(message.proposals?.[0].status).toBe('dismissed')
    expect(await readFile(join(source.project.folderPath, 'data/sample.bin'))).toEqual(source.binary)
    expect(receiver.store.getProject(unrelated.id)).toBeTruthy()
    await receiver.store.close()
    stores.splice(stores.indexOf(receiver.store), 1)
    const restarted = new Store(receiver.root)
    stores.push(restarted)
    expect(restarted.getProject(copied.id)?.shareImportIncomplete).toBeUndefined()
    expect(restarted.listCampaigns().filter(s => s.projectId === copied.id)).toHaveLength(2)
    expect(restarted.listChatConversations(chatScopeForProject(copied.id))).toHaveLength(1)
  })

  it('keeps typed identifier namespaces distinct when old records happen to share one identifier', async () => {
    const source = await newWorkspace()
    const receiver = await newWorkspace()
    const project = await source.store.createProject({ title: 'Namespace fixture', productTarget: 'Reference' })
    const sharedId = project.id
    // Old single-study projects may use the same ID as the project. Other
    // collections have their own identifier namespace, even for equal strings.
    source.store.upsertCampaign({ ...campaign(sharedId), projectId: sharedId, title: 'Study' })
    await source.store.withKnowledgeDirectory(project.id, async (_directory, write) => {
      await write('entries.json', [{ id: sharedId, createdAt: 1, updatedAt: 2, author: 'Fixture', statement: 'Saved note', kind: 'finding', status: 'active', tier: 'project', sources: [] }])
    })
    const scopeId = chatScopeForProject(sharedId)
    const conversation: ChatConversation = { id: sharedId, scopeId, projectId: sharedId, title: 'Notes', createdAt: 1, updatedAt: 2, messageCount: 1 }
    const message: ChatMessage = { id: sharedId, scopeId, conversationId: sharedId, role: 'assistant', content: 'Text', createdAt: 2, status: 'complete', context: { view: 'dashboard', campaignId: sharedId, projectId: sharedId, selectedKnowledgeEntryId: sharedId } }
    await source.store.saveBranch(conversation, [message])
    await source.store.flush()
    const { contents } = await serializeProjectShare(source.store, project.id, { confirmedScope: true, includeChat: true, includeLiteratureAttachments: false, selectedFiles: [] })
    const copied = await importProjectShare(receiver.store, contents, receiver.parent)
    const [study] = receiver.store.listCampaigns().filter(s => s.projectId === copied.id)
    const [entry] = await new KnowledgeEntries(receiver.store).list(copied.id)
    const [chat] = receiver.store.listChatConversations(chatScopeForProject(copied.id))
    const [record] = receiver.store.conversationHistory(chat.scopeId, chat.id)
    expect(new Set([copied.id, study.id, entry.id, chat.id, record.id]).size).toBe(5)
    expect(record.context).toMatchObject({ campaignId: study.id, projectId: copied.id, selectedKnowledgeEntryId: entry.id })
  })

  it('detects duplicates and revisions without overwriting existing copies', async () => {
    const source = await sourceWorkspace()
    const receiver = await newWorkspace()
    const opts = { ...scope, selectedFiles: [...scope.selectedFiles] }
    const first = await serializeProjectShare(source.store, source.project.id, opts)
    const copied = await importProjectShare(receiver.store, first.contents, receiver.parent)
    expect((await previewProjectShareImport(receiver.store, first.contents)).existing).toMatchObject([{ projectId: copied.id, relation: 'same-package' }])
    const before = await readdir(receiver.parent)
    await expect(importProjectShare(receiver.store, first.contents, receiver.parent)).rejects.toThrow('already in this workspace')
    expect(await readdir(receiver.parent)).toEqual(before)
    const again = await serializeProjectShare(source.store, source.project.id, opts)
    expect((await previewProjectShareImport(receiver.store, again.contents)).existing[0].relation).toBe('same-revision')
    const secondCopy = await importProjectShare(receiver.store, again.contents, receiver.parent, { allowDuplicate: true })
    expect(secondCopy.id).not.toBe(copied.id)
    await writeFile(join(source.project.folderPath, 'data/sample.bin'), Buffer.from([1, 2]))
    const revised = await serializeProjectShare(source.store, source.project.id, opts)
    expect((await previewProjectShareImport(receiver.store, revised.contents)).existing.every(e => e.relation === 'same-origin')).toBe(true)
    expect(await readFile(join(copied.folderPath, 'data/sample.bin'))).toEqual(source.binary)
    expect(receiver.store.getProject(copied.id)).toBeTruthy()
  })

  it('rejects tampered packages and unresolved typed records before creating a destination', async () => {
    const source = await sourceWorkspace()
    const receiver = await newWorkspace()
    const opts = { ...scope, selectedFiles: [...scope.selectedFiles] }
    const { contents } = await serializeProjectShare(source.store, source.project.id, opts)
    const tampered = JSON.parse(contents)
    tampered.files[0].base64 = 'AAAA'
    await expect(importProjectShare(receiver.store, JSON.stringify(tampered), receiver.parent)).rejects.toThrow()
    const [entry] = await new KnowledgeEntries(source.store).list(source.project.id)
    await source.store.withKnowledgeDirectory(source.project.id, async (_dir, write) => {
      await write('entries.json', [{ ...entry, sources: [{ kind: 'literature', id: 'missing-ref' }] }])
    })
    const validHashesInvalidRefs = await serializeProjectShare(source.store, source.project.id, opts)
    await expect(previewProjectShareImport(receiver.store, validHashesInvalidRefs.contents)).rejects.toThrow('Unresolved knowledge source')
    await expect(importProjectShare(receiver.store, validHashesInvalidRefs.contents, receiver.parent)).rejects.toThrow('Unresolved knowledge source')
    expect(await readdir(receiver.parent)).toEqual([])
    expect(receiver.store.listProjects()).toEqual([])
  })

  it('reports a post-registration failure as an incomplete isolated copy even after restart', async () => {
    const source = await sourceWorkspace()
    const receiver = await newWorkspace()
    const unrelated = await receiver.store.createProject({ title: 'Safe existing copy', productTarget: 'Other' })
    const { contents } = await serializeProjectShare(source.store, source.project.id, { ...scope, selectedFiles: [...scope.selectedFiles] })
    const failure = vi.spyOn(receiver.store, 'saveBranch').mockRejectedValueOnce(new Error('fixture interrupted persistence'))
    await expect(importProjectShare(receiver.store, contents, receiver.parent)).rejects.toThrow('Shared project import incomplete')
    failure.mockRestore()
    const pending = receiver.store.listProjects().find(p => p.id !== unrelated.id)!
    expect(pending.shareImportIncomplete).toBe(true)
    expect(readProjectShareReceipt(pending.folderPath)).toMatchObject({ status: 'pending' })
    expect(JSON.parse(await readFile(join(pending.folderPath, SHARE_RECEIPT_PATH), 'utf8')).status).toBe('pending')
    await receiver.store.close()
    stores.splice(stores.indexOf(receiver.store), 1)
    const restarted = new Store(receiver.root)
    stores.push(restarted)
    expect(restarted.getProject(pending.id)?.shareImportIncomplete).toBe(true)
    expect(restarted.getProject(unrelated.id)?.shareImportIncomplete).toBeUndefined()
    expect(await readFile(join(source.project.folderPath, 'data/sample.bin'))).toEqual(source.binary)
  })
})
