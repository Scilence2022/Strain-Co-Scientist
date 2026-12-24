import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Store } from '../src/main/memory/Store'
import { serializeProjectShare } from '../src/main/memory/ProjectShare'
import { importProjectShare, previewProjectShareImport } from '../src/main/memory/ProjectShareImport'
import type { Engine } from '../src/main/engine/Engine'
import type { ProjectShareOptions } from '../src/shared/projectShare'
import { teamWorkspaceDialogs } from '../src/main/ipc/TeamWorkspaceDialogs'
import { createTeamService } from '../src/team-server/service'
import { teamMembershipMigration, teamMembershipRoutes } from '../src/team-server/membership'
import { teamVersionMigration, teamVersionRoutes } from '../src/team-server/version-store'

const native = vi.hoisted(() => ({ showMessageBox: vi.fn(), showOpenDialog: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  BrowserWindow: { getFocusedWindow: () => undefined, getAllWindows: () => [] },
  dialog: native
}))
const dialogsFor = (store: Store) => teamWorkspaceDialogs({
  getSettings: () => ({ ui: { locale: 'en' } }),
  exportProjectShare: (id: string, options: ProjectShareOptions) => serializeProjectShare(store, id, options),
  previewProjectShareImport: (raw: string) => previewProjectShareImport(store, raw),
  restoreProjectShare: (raw: string, parent: string, options: { allowDuplicate?: boolean }) => importProjectShare(store, raw, parent, options)
} as unknown as Engine)

const scope = {
  confirmedScope: true as const, includeChat: false, includeLiteratureAttachments: false,
  selectedFiles: ['data/share.txt']
}
const actors = ['owner', 'contributor', 'reviewer', 'viewer', 'ungranted'] as const
type Actor = typeof actors[number]
type Reply = { status: number; body: any }

it('assures real two-client project publication, independent import, conflict, authorization and restart', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'strain-team-assurance-')))
  const sourceRoot = join(root, 'source')
  const receiverRoot = join(root, 'receiver')
  await mkdir(sourceRoot)
  await mkdir(receiverRoot)
  const sourceStore = new Store(sourceRoot)
  const receiverStore = new Store(receiverRoot)
  const devDevices = actors.map(userId => ({ userId, deviceId: `dev-${userId}`, token: randomBytes(32).toString('hex') }))
  const serviceOptions = {
    databasePath: join(root, 'team.sqlite'),
    devDevices,
    routes: [...teamMembershipRoutes, ...teamVersionRoutes],
    migrations: [teamMembershipMigration, teamVersionMigration]
  }
  let server: Awaited<ReturnType<typeof createTeamService>> | undefined
  let origin = ''
  const start = async (options = serviceOptions) => {
    server = await createTeamService(options)
    const { host, port } = await server.listen(0)
    origin = `http://${host}:${port}`
  }
  const request = async (actor: Actor | null, method: string, path: string, body?: unknown): Promise<Reply> => {
    const token = actor && devDevices.find(device => device.userId === actor)!.token
    const response = await fetch(origin + path, {
      method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10_000)
    })
    return { status: response.status, body: await response.json() }
  }
  const success = (reply: Reply) => {
    expect(reply.status).toBeGreaterThanOrEqual(200)
    expect(reply.status).toBeLessThan(300)
    return reply.body
  }
  const denied = (reply: Reply) => {
    expect([401, 403, 404]).toContain(reply.status)
    expect(reply.body).toHaveProperty('error.code')
    expect(reply.body).not.toHaveProperty('package')
    expect(reply.body).not.toHaveProperty('revision')
    expect(reply.body).not.toHaveProperty('draft')
    expect(JSON.stringify(reply.body)).not.toContain('Synthetic document share')
  }
  try {
    await start()
    expect(success(await request(null, 'GET', '/health'))).toMatchObject({ status: 'ok', apiVersion: 1 })
    denied(await request(null, 'GET', '/api/v1/me'))
    expect(success(await request('owner', 'GET', '/api/v1/me'))).toMatchObject({ userId: 'owner', deviceId: 'dev-owner' })
    expect(success(await request('contributor', 'GET', '/api/v1/me'))).toMatchObject({ userId: 'contributor', deviceId: 'dev-contributor' })
    const team = success(await request('owner', 'POST', '/api/v1/teams', { name: 'Synthetic archive team' })).team
    const teamPath = `/api/v1/teams/${team.id}`
    for (const member of ['contributor', 'reviewer', 'viewer', 'ungranted']) {
      success(await request('owner', 'PUT', `${teamPath}/members/${member}`, { role: member === 'ungranted' ? 'admin' : 'member' }))
    }
    const project = success(await request('owner', 'POST', `${teamPath}/projects`, { name: 'Synthetic document share' })).project
    const projectPath = `${teamPath}/projects/${project.id}`
    for (const role of ['contributor', 'reviewer', 'viewer']) {
      success(await request('owner', 'PUT', `${projectPath}/members/${role}`, { role }))
    }
    expect((await request('owner', 'DELETE', `${projectPath}/members/owner`)).status).toBeGreaterThanOrEqual(400)
    expect((await request('owner', 'DELETE', `${teamPath}/members/owner`)).status).toBeGreaterThanOrEqual(400)
    denied(await request('ungranted', 'GET', projectPath))
    denied(await request('ungranted', 'GET', `${projectPath}/revisions`))
    expect(success(await request('ungranted', 'GET', `${teamPath}/projects`)).projects).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: project.id })]))

    const localProject = await sourceStore.createProject({ title: 'Synthetic document shelf', productTarget: 'Archive' })
    await sourceStore.flush()
    await writeFile(join(localProject.folderPath, 'data', 'share.txt'), 'Only explicitly selected synthetic data')
    await writeFile(join(localProject.folderPath, 'data', 'private.txt'), 'Unselected dummy file')
    const firstPackage = await serializeProjectShare(sourceStore, localProject.id, scope)
    const secondPackage = await serializeProjectShare(sourceStore, localProject.id, scope)
    expect(firstPackage.contents).not.toContain('data/private.txt')
    const draftRequest = { baseRevision: null, operationId: randomUUID(), package: firstPackage.contents, reviewed: true }
    denied(await request('viewer', 'POST', `${projectPath}/drafts`, draftRequest))
    denied(await request('reviewer', 'POST', `${projectPath}/drafts`, draftRequest))
    expect((await request('contributor', 'POST', `${projectPath}/drafts`, { ...draftRequest, reviewed: false })).status).toBeGreaterThanOrEqual(400)
    expect((await request('contributor', 'POST', `${projectPath}/drafts`, { ...draftRequest, package: 'invalid package' })).status).toBeGreaterThanOrEqual(400)
    const draft = success(await request('contributor', 'POST', `${projectPath}/drafts`, draftRequest)).draft
    expect(draft.receipt.sha256).toBe(createHash('sha256').update(firstPackage.contents).digest('hex'))
    expect(success(await request('contributor', 'POST', `${projectPath}/drafts`, draftRequest)).draft.id).toBe(draft.id)
    expect((await request('contributor', 'POST', `${projectPath}/drafts`, { ...draftRequest, package: secondPackage.contents })).status).toBe(409)
    const competing = success(await request('contributor', 'POST', `${projectPath}/drafts`, { ...draftRequest, operationId: randomUUID(), package: secondPackage.contents })).draft
    denied(await request('viewer', 'GET', `${projectPath}/drafts`))
    denied(await request('viewer', 'GET', `${projectPath}/drafts/${draft.id}/package`))
    expect(success(await request('reviewer', 'GET', `${projectPath}/drafts/${draft.id}/package`)).package).toBe(firstPackage.contents)

    const publish = { expectedRevision: 1, baseRevision: null, operationId: randomUUID(), reviewed: true }
    denied(await request('contributor', 'POST', `${projectPath}/drafts/${draft.id}/publish`, publish))
    expect((await request('reviewer', 'POST', `${projectPath}/drafts/${draft.id}/publish`, { ...publish, reviewed: false })).status).toBeGreaterThanOrEqual(400)
    const revision = success(await request('reviewer', 'POST', `${projectPath}/drafts/${draft.id}/publish`, publish)).revision
    expect(revision.receipt.sha256).toBe(draft.receipt.sha256)
    expect(success(await request('reviewer', 'POST', `${projectPath}/drafts/${draft.id}/publish`, publish)).revision.id).toBe(revision.id)
    expect((await request('reviewer', 'POST', `${projectPath}/drafts/${competing.id}/publish`, { ...publish, operationId: randomUUID() })).status).toBe(409)
    const revisions = success(await request('viewer', 'GET', `${projectPath}/revisions`)).revisions
    expect(revisions).toHaveLength(1)
    expect(revisions[0].id).toBe(revision.id)
    expect(revisions[0]).not.toHaveProperty('package')
    denied(await request('ungranted', 'GET', `${projectPath}/revisions/${revision.id}/package`))
    const another = success(await request('owner', 'POST', `${teamPath}/projects`, { name: 'Separate synthetic project' })).project
    denied(await request('owner', 'GET', `${teamPath}/projects/${another.id}/revisions/${revision.id}/package`))
    const otherTeam = success(await request('owner', 'POST', '/api/v1/teams', { name: 'Second synthetic team' })).team
    denied(await request('owner', 'GET', `/api/v1/teams/${otherTeam.id}/projects/${project.id}/revisions/${revision.id}/package`))
    const downloaded = success(await request('viewer', 'GET', `${projectPath}/revisions/${revision.id}/package`))
    expect(downloaded.package).toBe(firstPackage.contents)
    expect(downloaded.revision.receipt.sha256).toBe(revision.receipt.sha256)

    // Main-process desktop dialog handlers, real client and real server. Only
    // the native UI's explicit responses are stubbed; no fake HTTP or Store.
    const receiverDialogs = dialogsFor(receiverStore)
    const receiverConnection = { url: origin, token: devDevices.find(device => device.userId === 'viewer')!.token }
    expect(await receiverDialogs.connect({ ...receiverConnection, url: 'https://example.invalid' })).toMatchObject({ ok: false, code: 'LOCAL_ORIGIN_REQUIRED' })
    expect(native.showMessageBox).not.toHaveBeenCalled()
    native.showMessageBox.mockResolvedValueOnce({ response: 0 })
    expect(await receiverDialogs.connect(receiverConnection)).toMatchObject({ ok: false, cancelled: true })
    expect(receiverDialogs.status()).toBeNull()
    native.showMessageBox.mockResolvedValueOnce({ response: 1 })
    expect(await receiverDialogs.connect(receiverConnection)).toMatchObject({ ok: true, value: { actor: { userId: 'viewer' } } })
    expect(receiverDialogs.status()).not.toHaveProperty('token')
    native.showMessageBox.mockResolvedValueOnce({ response: 0 })
    expect(await receiverDialogs.importRevision(team.id, project.id, revision.id)).toMatchObject({ ok: false, cancelled: true })
    native.showMessageBox.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 })
    expect(await receiverDialogs.importRevision(team.id, project.id, revision.id)).toMatchObject({ ok: false, cancelled: true })
    expect(receiverStore.listProjects()).toHaveLength(0)
    native.showMessageBox.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 1 })
    native.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    expect(await receiverDialogs.importRevision(team.id, project.id, revision.id)).toMatchObject({ ok: false, cancelled: true })
    expect(receiverStore.listProjects()).toHaveLength(0)
    native.showMessageBox.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 1 })
    native.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [receiverRoot] })
    const importedResult = await receiverDialogs.importRevision(team.id, project.id, revision.id)
    expect(importedResult).toMatchObject({ ok: true })
    if (!importedResult.ok || !importedResult.project) throw new Error('Import did not complete')
    const imported = importedResult.project
    expect(imported.id).not.toBe(localProject.id)
    expect(imported.folderPath).not.toBe(localProject.folderPath)
    expect(await readFile(join(imported.folderPath, 'data', 'share.txt'), 'utf8')).toBe('Only explicitly selected synthetic data')
    await expect(readFile(join(imported.folderPath, 'data', 'private.txt'), 'utf8')).rejects.toThrow()
    expect(await readFile(join(localProject.folderPath, 'data', 'private.txt'), 'utf8')).toBe('Unselected dummy file')
    native.showMessageBox.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 })
    expect(await receiverDialogs.importRevision(team.id, project.id, revision.id)).toMatchObject({ ok: false, cancelled: true })
    expect(native.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({
      buttons: ['Cancel', 'Confirm duplicate copy and choose location']
    }))
    expect(receiverStore.listProjects()).toHaveLength(1)
    expect(sourceStore.listProjects()).toHaveLength(1)

    const secondPath = `${teamPath}/projects/${another.id}`
    success(await request('owner', 'PUT', `${secondPath}/members/contributor`, { role: 'contributor' }))
    success(await request('owner', 'PUT', `${secondPath}/members/reviewer`, { role: 'reviewer' }))
    const sourceDialogs = dialogsFor(sourceStore)
    const reviewerDialogs = dialogsFor(receiverStore)
    native.showMessageBox.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 1 })
    expect(await sourceDialogs.connect({ url: origin, token: devDevices.find(device => device.userId === 'contributor')!.token })).toMatchObject({ ok: true })
    expect(await reviewerDialogs.connect({ url: origin, token: devDevices.find(device => device.userId === 'reviewer')!.token })).toMatchObject({ ok: true })
    native.showMessageBox.mockResolvedValueOnce({ response: 0 })
    expect(await sourceDialogs.uploadDraft(localProject.id, team.id, another.id, null, scope)).toMatchObject({ ok: false, cancelled: true })
    expect(success(await request('reviewer', 'GET', `${secondPath}/drafts`)).drafts).toHaveLength(0)
    native.showMessageBox.mockResolvedValueOnce({ response: 1 })
    const uploaded = await sourceDialogs.uploadDraft(localProject.id, team.id, another.id, null, scope)
    expect(uploaded).toMatchObject({ ok: true })
    const uploadedId = uploaded.value!.id
    native.showMessageBox.mockResolvedValueOnce({ response: 0 })
    expect(await reviewerDialogs.publishDraft(team.id, another.id, uploadedId)).toMatchObject({ ok: false, cancelled: true })
    expect(success(await request('reviewer', 'GET', `${secondPath}/revisions`)).revisions).toHaveLength(0)
    native.showMessageBox.mockResolvedValueOnce({ response: 1 })
    expect(await reviewerDialogs.publishDraft(team.id, another.id, uploadedId)).toMatchObject({ ok: true })
    expect(success(await request('owner', 'GET', `${secondPath}/revisions`)).revisions).toHaveLength(1)

    // Revoke access while the actor's device remains authenticated.
    success(await request('owner', 'DELETE', `${projectPath}/members/viewer`))
    denied(await request('viewer', 'GET', `${projectPath}/revisions/${revision.id}/package`))
    expect(success(await request('viewer', 'GET', '/api/v1/me')).userId).toBe('viewer')
    success(await request('owner', 'DELETE', `${teamPath}/members/contributor`))
    denied(await request('contributor', 'GET', `${projectPath}/revisions/${revision.id}/package`))
    expect(success(await request('contributor', 'GET', '/api/v1/me')).userId).toBe('contributor')

    await server!.close()
    server = undefined
    await expect(request('owner', 'GET', `${projectPath}/revisions`)).rejects.toThrow()
    expect(await sourceDialogs.listRevisions(team.id, another.id)).toMatchObject({ ok: false })
    sourceDialogs.disconnect(); reviewerDialogs.disconnect(); receiverDialogs.disconnect()
    await start()
    expect(success(await request('owner', 'GET', `${projectPath}/revisions`)).revisions).toHaveLength(1)
    expect(success(await request('owner', 'GET', `${projectPath}/revisions/${revision.id}/package`)).package).toBe(firstPackage.contents)
    denied(await request('viewer', 'GET', `${projectPath}/revisions/${revision.id}/package`))

    // Exercise stopped-service backup recovery into a distinct disposable DB.
    // This is not an online backup or an implemented server restore endpoint.
    await server!.close()
    server = undefined
    const copy = join(root, 'restored-team.sqlite')
    await copyFile(serviceOptions.databasePath, copy)
    if (process.platform !== 'win32') await chmod(copy, 0o600)
    await start({ ...serviceOptions, databasePath: copy,
      devDevices: devDevices.filter(device => device.userId !== 'reviewer') })
    expect(success(await request('owner', 'GET', `${projectPath}/revisions/${revision.id}/package`)).package).toBe(firstPackage.contents)
    expect((await request('reviewer', 'GET', '/api/v1/me')).status).toBe(401)
    denied(await request('viewer', 'GET', `${projectPath}/revisions/${revision.id}/package`))
  } finally {
    await server?.close()
    await sourceStore.close()
    await receiverStore.close()
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)
