import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatScopeForProject, CHAT_WORKSPACE_SCOPE, type ChatConversation, type ChatMessage } from '../src/shared/chat'
import { KnowledgeEntries } from '../src/main/knowledge/KnowledgeEntries'
import { LiteratureLibrary } from '../src/main/reference/LiteratureLibrary'
import { previewProjectBackup, restoreProjectBackup, serializeProjectBackup } from '../src/main/memory/ProjectBackup'
import { Store } from '../src/main/memory/Store'
import { campaign, design } from './fixtures'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const roots: string[] = []
const stores: Store[] = []
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'strain-backup-test-'))
  roots.push(root)
  const store = new Store(root)
  stores.push(store)
  const project = await store.createProject({ title: 'Demo', productTarget: 'Reference' })
  store.upsertCampaign({ ...campaign('study-1'), projectId: project.id, title: 'First' })
  store.upsertCampaign({ ...campaign('study-2'), projectId: project.id, title: 'Second', parentStudyId: 'study-1' })
  store.upsertDesign(design('record-a', 'study-1'))
  const knowledge = new KnowledgeEntries(store)
  const [entry] = await knowledge.save(project.id, { statement: 'Example record', kind: 'finding', status: 'active', sources: [] })
  const literature = new LiteratureLibrary(store)
  const [paper] = await literature.save(project.id, { title: 'Sample paper', fullText: 'Sample attachment' })
  const binary = Buffer.from([0, 254, 12])
  await writeFile(join(project.folderPath, 'data', 'sample.bin'), binary)
  const other = await store.createProject({ title: 'Unrelated', productTarget: 'Other' })
  const addChat = async (scopeId: string, projectId: string, name: string) => {
    const conversation: ChatConversation = { id: name, scopeId, projectId, title: name, createdAt: 1, updatedAt: 2, messageCount: 1, archived: true }
    const message: ChatMessage = { id: `${name}-message`, scopeId, conversationId: name, role: 'assistant', content: name, createdAt: 2, status: 'complete',
      context: { view: 'dashboard', projectId, campaignId: null } }
    await store.saveBranch(conversation, [message])
  }
  await addChat(chatScopeForProject(project.id), project.id, 'project-chat')
  await addChat('study-1', project.id, 'study-chat')
  await addChat(CHAT_WORKSPACE_SCOPE, project.id, 'legacy-chat')
  await addChat(chatScopeForProject(other.id), other.id, 'unrelated-chat')
  await store.flush()
  return { root, store, project, other, entry, paper, binary }
}
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('complete project backup', () => {
  it('verifies and restores an independent copy, with siblings, binary files, literature, knowledge and full project chat across restart', async () => {
    const { root, store, project, other, entry, paper, binary } = await setup()
    const filesBefore = await readdir(root)
    const { contents, filename } = await serializeProjectBackup(store, project.id)
    expect(filename).toMatch(/\.scsb$/)
    const preview = previewProjectBackup(contents)
    expect(preview).toMatchObject({ studyCount: 2, attachmentCount: 1, knowledgeCount: 1, conversationCount: 3, messageCount: 3 })
    expect(await readdir(root)).toEqual(filesBefore)
    const restored = await restoreProjectBackup(store, contents, join(root, 'projects'))
    expect(restored.id).not.toBe(project.id)
    expect(restored.folderPath).not.toBe(project.folderPath)
    expect(await readFile(join(restored.folderPath, 'data', 'sample.bin'))).toEqual(binary)
    const knowledge = new KnowledgeEntries(store)
    const [copiedEntry] = await knowledge.list(restored.id)
    expect(copiedEntry.id).not.toBe(entry.id)
    expect(copiedEntry.statement).toBe(entry.statement)
    const literature = new LiteratureLibrary(store)
    const [copiedPaper] = await literature.list(restored.id)
    expect(copiedPaper).toEqual(paper)
    expect(await readFile(await literature.filePath(restored.id, copiedPaper.id, copiedPaper.attachments[0].id), 'utf8')).toBe('Sample attachment')
    const studyCopies = store.listCampaigns().filter((study) => study.projectId === restored.id)
    const first = studyCopies.find((study) => study.title === 'First')!
    const second = studyCopies.find((study) => study.title === 'Second')!
    expect(first.id).not.toBe('study-1')
    expect(second.parentStudyId).toBe(first.id)
    expect(store.getSnapshot(first.id)?.designs[0].campaignId).toBe(first.id)
    const chats = store.listChatConversations(chatScopeForProject(restored.id), { includeArchived: true })
    expect(chats.map((chat) => chat.title).sort()).toEqual(['legacy-chat', 'project-chat', 'study-chat'])
    expect(chats.every((chat) => chat.projectId === restored.id && chat.id !== chat.title)).toBe(true)
    for (const chat of chats) expect(store.conversationHistory(chat.scopeId, chat.id)[0].content).toBe(chat.title)
    expect(store.listChatConversations(chatScopeForProject(other.id), { includeArchived: true })).toHaveLength(1)
    expect(store.listChatConversations(chatScopeForProject(project.id), { includeArchived: true })).toHaveLength(3)
    await store.close()
    stores.splice(stores.indexOf(store), 1)
    const reopened = new Store(root)
    stores.push(reopened)
    expect(reopened.listCampaigns().filter((study) => study.projectId === restored.id)).toHaveLength(2)
    expect(reopened.listChatConversations(chatScopeForProject(restored.id), { includeArchived: true })).toHaveLength(3)
  })

  it('rejects tampered bytes, omitted entries and forged unsafe paths before creating the destination', async () => {
    const { store, project, root } = await setup()
    const { contents } = await serializeProjectBackup(store, project.id)
    const original = JSON.parse(contents)
    original.files.find((file: { path: string }) => file.path === 'data/sample.bin').base64 = 'AAAA'
    await expect(restoreProjectBackup(store, JSON.stringify(original), root)).rejects.toThrow('integrity check failed')
    const omitted = JSON.parse(contents)
    omitted.files.pop()
    expect(() => previewProjectBackup(JSON.stringify(omitted))).toThrow('manifest integrity')
    const traversal = JSON.parse(contents)
    traversal.files[0].path = 'data/../../escape'
    const metadata = { format: traversal.format, version: traversal.version, exportedAt: traversal.exportedAt,
      files: traversal.files.map(({ path, bytes, sha256 }: { path: string; bytes: number; sha256: string }) => ({ path, bytes, sha256 })) }
    traversal.manifestSha256 = createHash('sha256').update(JSON.stringify(metadata, null, 2)).digest('hex')
    expect(() => previewProjectBackup(JSON.stringify(traversal))).toThrow('Unsafe backup path')
    expect((await readdir(root)).some((name) => name.startsWith('StrainForge-Restored-'))).toBe(false)
  })

  it('rejects missing attachments, linked files and failed restore operations without altering the original', async () => {
    const { store, project, root, paper } = await setup()
    const { contents } = await serializeProjectBackup(store, project.id)
    const attachment = paper.attachments[0]
    const source = join(project.folderPath, 'literature', `${attachment.id}.${attachment.format}`)
    await rm(source)
    await expect(serializeProjectBackup(store, project.id)).rejects.toThrow('Missing required backup file')
    await writeFile(source, 'Sample attachment')
    await symlink(source, join(project.folderPath, 'data', 'link.txt'))
    await expect(serializeProjectBackup(store, project.id)).rejects.toThrow(/links?/)
    await rm(join(project.folderPath, 'data', 'link.txt'))
    const failing = vi.spyOn(store, 'saveBranch').mockRejectedValueOnce(new Error('simulated disk failure'))
    const before = await readdir(join(root, 'projects'))
    await expect(restoreProjectBackup(store, contents, join(root, 'projects'))).rejects.toThrow('simulated disk failure')
    failing.mockRestore()
    expect(await readdir(join(root, 'projects'))).toEqual(before)
    expect(store.getProject(project.id)).toBeTruthy()
    expect(await readFile(source, 'utf8')).toBe('Sample attachment')
  })
})
