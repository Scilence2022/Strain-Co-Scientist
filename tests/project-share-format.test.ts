import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { Store } from '../src/main/memory/Store'
import { LiteratureLibrary } from '../src/main/reference/LiteratureLibrary'
import { listShareableProjectFiles, serializeProjectShare, verifyProjectShare } from '../src/main/memory/ProjectShare'
import { previewProjectBackup } from '../src/main/memory/ProjectBackup'
import { chatScopeForProject } from '../src/shared/chat'
import { campaign } from './fixtures'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const roots: string[] = []
const stores: Store[] = []
const scope = { confirmedScope: true as const, includeChat: false, includeLiteratureAttachments: false, selectedFiles: [] }
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'strain-share-format-'))
  roots.push(root)
  const store = new Store(root)
  stores.push(store)
  const project = await store.createProject({ title: 'Synthetic workspace', productTarget: 'Reference' })
  store.upsertCampaign({ ...campaign('study-a'), projectId: project.id, title: 'Sample study' })
  await store.flush()
  const library = new LiteratureLibrary(store)
  await library.save(project.id, { title: 'Sample reference', fullText: 'Opaque attachment fixture' })
  const scopeId = chatScopeForProject(project.id)
  await store.saveBranch({ id: 'chat-a', projectId: project.id, scopeId, title: 'Chat', createdAt: 1, updatedAt: 2, messageCount: 1 },
    [{ id: 'message-a', scopeId, conversationId: 'chat-a', role: 'user', content: 'Synthetic chat', createdAt: 2, status: 'complete' }])
  await writeFile(join(project.folderPath, 'data', 'fixture.bin'), Buffer.from([0, 128, 255]))
  await writeFile(join(project.folderPath, 'data', 'private.txt'), 'Private file not selected')
  await writeFile(join(project.folderPath, 'data', '.env'), 'apiKey=synthetic')
  return { store, project }
}
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

it('exports only default project records and identifies stable repeated revisions', async () => {
  const { store, project } = await setup()
  const result = await serializeProjectShare(store, project.id, scope)
  expect(result.filename).toMatch(/\.sfproj$/)
  expect(result.preview).toMatchObject({ version: 1, studyCount: 1, literatureCount: 1, conversationCount: 0, attachmentCount: 0, originProjectId: project.id })
  expect(result.preview.omissions).toContain('project-chat')
  expect(result.preview.omissionCounts).toEqual({ conversations: 1, messages: 1, literatureAttachments: 1, managedFiles: 2 })
  expect(result.preview.omissions).toContain('literature-attachments')
  expect(result.contents).not.toContain(project.folderPath)
  const envelope = JSON.parse(result.contents)
  expect(envelope.files.some((f: {path: string}) => f.path.startsWith('data/'))).toBe(false)
  expect(JSON.parse(Buffer.from(envelope.files.find((f: {path: string}) => f.path === 'project.json').base64, 'base64').toString()).folderPath).toBeUndefined()
  expect(previewProjectBackup(verifyProjectShare(result.contents).backupContents).studyCount).toBe(1)
  const repeat = await serializeProjectShare(store, project.id, scope)
  expect(repeat.preview.revisionId).toBe(result.preview.revisionId)
  expect(repeat.preview.packageId).not.toBe(result.preview.packageId)
})

it('lists safe candidates, includes only explicitly selected records and refuses bad selection', async () => {
  const { store, project } = await setup()
  expect((await listShareableProjectFiles(store, project.id)).map(f => f.path)).toEqual(['data/fixture.bin', 'data/private.txt'])
  const result = await serializeProjectShare(store, project.id, { ...scope, includeChat: true, includeLiteratureAttachments: true, selectedFiles: ['data/fixture.bin'] })
  expect(result.preview).toMatchObject({ conversationCount: 1, messageCount: 1, attachmentCount: 1, selectedFiles: ['data/fixture.bin'], omissionCounts: { conversations: 0, messages: 0, literatureAttachments: 0, managedFiles: 1 } })
  const envelope = JSON.parse(result.contents)
  expect(envelope.files.map((f: {path: string}) => f.path)).not.toContain('data/private.txt')
  expect(await readFile(join(project.folderPath, 'data', 'private.txt'), 'utf8')).toBe('Private file not selected')
  await expect(serializeProjectShare(store, project.id, { ...scope, selectedFiles: ['data/../private.txt'] })).rejects.toThrow('Invalid selected')
  await expect(serializeProjectShare(store, project.id, { ...scope, selectedFiles: ['data/missing.txt'] })).rejects.toThrow('unavailable')
  const broken = JSON.parse(result.contents); broken.files[0].base64 = 'AAAA'
  expect(() => verifyProjectShare(JSON.stringify(broken))).toThrow()
})

it('refuses structured credentials and pending import origin; preserves completed origin', async () => {
  const { store, project } = await setup()
  await writeFile(join(project.folderPath, 'data', 'fixture.json'), JSON.stringify({ apiKey: 'synthetic' }))
  await expect(serializeProjectShare(store, project.id, { ...scope, selectedFiles: ['data/fixture.json'] })).rejects.toThrow('private credential')
  const receipt = join(project.folderPath, 'data', '.sfproj-origin.json')
  await writeFile(receipt, JSON.stringify({ originProjectId: 'original-origin', status: 'pending' }))
  await expect(serializeProjectShare(store, project.id, scope)).rejects.toThrow()
  await expect(listShareableProjectFiles(store, project.id)).rejects.toThrow()
  await writeFile(receipt, JSON.stringify({ originProjectId: 'original-origin', status: 'complete' }))
  expect((await serializeProjectShare(store, project.id, scope)).preview.originProjectId).toBe('original-origin')
})
