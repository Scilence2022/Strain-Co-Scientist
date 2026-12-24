import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showMessageBox: vi.fn() }
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  ipcMain: { handle: (name: string, handler: (...args: any[]) => Promise<any>) => state.handlers.set(name, handler) },
  BrowserWindow: { getFocusedWindow: () => undefined, getAllWindows: () => [] },
  dialog: state.dialog
}))
import { registerIpc } from '../src/main/ipc'
import { TeamWorkspaceClient, approvedTeamOrigin } from '../src/main/ipc/TeamWorkspaceClient'
import { Store } from '../src/main/memory/Store'
import { serializeProjectShare, previewProjectShare } from '../src/main/memory/ProjectShare'
import { teamWorkspaceDialogs } from '../src/main/ipc/TeamWorkspaceDialogs'
import type { Engine } from '../src/main/engine/Engine'
import { campaign } from './fixtures'

const token = 'synthetic-test-token-not-real-000000000'
const actor = { userId: 'user-a', deviceId: 'device-a' }
const origin = 'http://127.0.0.1:8787'
const rootList: string[] = []
const stores: Store[] = []
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close()
  for (const root of rootList.splice(0)) await rm(root, { recursive: true, force: true })
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const mockFetch = (handler: (input: string, init: RequestInit | undefined) => Promise<Response>) => vi.fn(async (...args: Parameters<typeof fetch>) => handler(String(args[0]), args[1]))

async function makeShare() {
  const root = await mkdtemp(join(tmpdir(), 'team-client-test-'))
  rootList.push(root)
  const store = new Store(root)
  stores.push(store)
  const project = await store.createProject({ title: 'Synthetic document shelf', productTarget: 'Reference' })
  store.upsertCampaign({ ...campaign('synthetic-study'), projectId: project.id })
  await store.flush([project.id, 'synthetic-study'])
  const create = () => serializeProjectShare(store, project.id, {
    confirmedScope: true, includeChat: false, includeLiteratureAttachments: false, selectedFiles: []
  })
  const { contents, preview } = await create()
  const receipt = {
    packageId: preview.packageId, originProjectId: preview.originProjectId, revisionId: preview.revisionId,
    sha256: createHash('sha256').update(contents, 'utf8').digest('hex'), bytes: Buffer.byteLength(contents)
  }
  return { contents, receipt, create }
}

describe('Team Workspace desktop privileged client', () => {
  it('uses explicit discussion scope and operation ID, rejects forged cross-project response', async () => {
    const entry={id:'entry-a',teamId:'team-a',projectId:'project-a',targetType:'revision',targetId:'rev-a',createdBy:actor.userId,createdAt:1,operationId:'op-a',text:'Plain note',kind:'comment',decision:null,baseRevision:null}
    const f=mockFetch(async(url,init)=>{
      if(url.endsWith('/me'))return jsonResponse(actor)
      if(url.endsWith('/discussion'))return jsonResponse({entries:[entry]})
      expect(JSON.parse(String(init?.body))).toEqual({operationId:'op-a',text:'Plain note',confirmed:true})
      return jsonResponse({entry})
    })
    const client=new TeamWorkspaceClient(f)
    await client.connect(origin,token)
    expect(await client.discussion('team-a','project-a','revision','rev-a')).toEqual([entry])
    const input={operationId:'op-a',text:'Plain note',decision:null,baseRevision:null}
    expect(await client.appendDiscussion('team-a','project-a','revision','rev-a',input)).toEqual(entry)
    expect(f.mock.calls.at(-1)?.[0]).toBe(origin+'/api/v1/teams/team-a/projects/project-a/revisions/rev-a/comments')
    f.mockImplementationOnce(async()=>jsonResponse({entry:{...entry,projectId:'other'}}))
    await expect(client.appendDiscussion('team-a','project-a','revision','rev-a',input)).rejects.toThrow('MUTATION_OUTCOME_UNKNOWN')
    f.mockImplementationOnce(async()=>jsonResponse({entries:[{...entry,targetId:'other'}]}))
    await expect(client.discussion('team-a','project-a','revision','rev-a')).rejects.toThrow('INVALID_RESPONSE')
  })
  it('rejects remote, ambiguous and credential-bearing destinations; network is explicit and token not returned', async () => {
    for (const url of ['https://example.com', 'http://127.0.0.1', 'http://localhost:8787', 'http://127.1:8787', 'http://2130706433:8787',
      'http://127.0.0.1:8787/path', 'http://127.0.0.1:8787?q=1', 'http://127.0.0.1:8787#x',
      'http://user@127.0.0.1:8787', 'http://127.0.0.1:99999']) {
      expect(() => approvedTeamOrigin(url)).toThrow('LOCAL_ORIGIN_REQUIRED')
    }
    const f = mockFetch(async () => jsonResponse(actor))
    const client = new TeamWorkspaceClient(f)
    expect(client.status()).toBeNull()
    expect(f).not.toHaveBeenCalled()
    await expect(client.connect('https://example.com', token)).rejects.toThrow('LOCAL_ORIGIN_REQUIRED')
    expect(f).not.toHaveBeenCalled()
    await expect(client.connect(origin, token)).resolves.toEqual({ origin, actor })
    expect(f).toHaveBeenCalledWith(origin + '/api/v1/me', expect.objectContaining({
      redirect: 'error', credentials: 'omit', headers: expect.objectContaining({ Authorization: 'Bearer ' + token })
    }))
    expect(JSON.stringify(client.status())).not.toContain(token)
    client.disconnect()
    await expect(client.listTeams()).rejects.toThrow('DISCONNECTED')
    expect(f).toHaveBeenCalledTimes(1)
  })
  it('never follows redirect or exposes untrusted response bodies; enforces bounded metadata', async () => {
    const f = mockFetch(async (url) => {
      if (url.endsWith('/me')) return jsonResponse(actor)
      return new Response(null, { status: 302, headers: { location: 'https://example.com' } })
    })
    const client = new TeamWorkspaceClient(f)
    await client.connect(origin, token)
    await expect(client.listTeams()).rejects.toThrow('REQUEST_FAILED')
    f.mockImplementationOnce(async () => new Response('{}', { headers: { 'Content-Length': '9999999999' } }))
    await expect(client.listTeams()).rejects.toThrow('RESPONSE_TOO_LARGE')
    f.mockImplementationOnce(async () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: token } }, 401))
    await expect(client.listTeams()).rejects.toThrow('UNAUTHORIZED')
    expect(f.mock.calls.every(([url]) => String(url).startsWith(origin + '/api/v1/'))).toBe(true)
  })
  it('reuses an operation ID for an exact byte-identical ambiguous upload and blocks different intent until reconciliation', async () => {
    const sample = await makeShare()
    let draft: Record<string, unknown> | undefined
    const ids: string[] = []
    const f = mockFetch(async (url, init) => {
      if (url.endsWith('/me')) return jsonResponse(actor)
      if (url.endsWith('/drafts') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        ids.push(body.operationId)
        // The server committed the first request; simulate lost response.
        draft = { id: 'draft-a', teamId: 'team-a', projectId: 'project-a', baseRevision: null,
          createdAt: 1, createdBy: actor.userId, operationId: body.operationId, receipt: sample.receipt,
          revision: 1, status: 'draft', publishedRevisionId: null }
        if (ids.length === 1) throw new Error('synthetic timeout')
        return jsonResponse({ draft })
      }
      if (url.endsWith('/drafts')) return jsonResponse({ drafts: draft ? [draft] : [] })
      throw new Error('unexpected call')
    })
    const client = new TeamWorkspaceClient(f)
    await client.connect(origin, token)
    await expect(client.uploadDraft('team-a', 'project-a', null, sample.contents)).rejects.toThrow('MUTATION_OUTCOME_UNKNOWN')
    const different = await sample.create()
    await expect(client.uploadDraft('team-a', 'project-a', null, different.contents)).rejects.toThrow('RECONCILE_REQUIRED')
    expect(ids).toHaveLength(1)
    const verified = await client.reconcilePending('team-a', 'project-a')
    expect(verified).toMatchObject({ confirmedId: 'draft-a', pending: { operationId: ids[0] } })
    await expect(client.uploadDraft('team-a', 'project-a', null, sample.contents)).resolves.toMatchObject({ id: 'draft-a' })
    expect(ids).toEqual([ids[0], ids[0]])
    expect(await client.reconcilePending('team-a', 'project-a')).toBeNull()
  })
  it('keeps an uncertain publish receipt across disconnect/reconnect and allows explicit reconciliation before another intent', async () => {
    const sample = await makeShare()
    let published: Record<string, unknown> | undefined
    const f = mockFetch(async (url, init) => {
      if (url.endsWith('/me')) return jsonResponse(actor)
      if (url.endsWith('/publish')) {
        const body = JSON.parse(String(init?.body))
        published = {
          id: 'revision-a', teamId: 'team-a', projectId: 'project-a', parentRevisionId: null,
          sequence: 1, createdAt: 1, createdBy: actor.userId, operationId: body.operationId, receipt: sample.receipt
        }
        throw new Error('synthetic lost response')
      }
      if (url.endsWith('/revisions')) return jsonResponse({ revisions: published ? [published] : [] })
      throw new Error('unexpected call')
    })
    const client = new TeamWorkspaceClient(f)
    await client.connect(origin, token)
    await expect(client.publishDraft('team-a', 'project-a', 'draft-a', null, sample.receipt)).rejects.toThrow('MUTATION_OUTCOME_UNKNOWN')
    client.disconnect()
    await client.connect(origin, token)
    await expect(client.publishDraft('team-a', 'project-a', 'draft-b', null, sample.receipt)).rejects.toThrow('RECONCILE_REQUIRED')
    const reconciliation = await client.reconcilePending('team-a', 'project-a')
    expect(reconciliation).toMatchObject({ confirmedId: 'revision-a' })
    client.acknowledgePending(reconciliation!.pending.operationId)
    expect(await client.reconcilePending('team-a', 'project-a')).toBeNull()
  })
  it('native connection requires trusted IPC and explicit consent without revealing the token', async () => {
    const f = mockFetch(async () => jsonResponse(actor))
    vi.stubGlobal('fetch', f)
    const engine = { getSettings: () => ({ ui: { locale: 'en' } }) } as unknown as Engine
    registerIpc(engine, () => false)
    await expect(state.handlers.get('teamConnect')!({}, { url: origin, token })).rejects.toThrow('Untrusted IPC sender')
    registerIpc(engine, () => true)
    await expect(state.handlers.get('teamConnect')!({}, { url: origin, token: 'short' })).rejects.toThrow('Invalid teamConnect request')
    expect(f).not.toHaveBeenCalled()
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(state.handlers.get('teamConnect')!({}, { url: origin, token })).resolves.toEqual({ ok: false, cancelled: true })
    expect(f).not.toHaveBeenCalled()
    state.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(state.handlers.get('teamConnect')!({}, { url: origin, token })).resolves.toEqual({ ok: true, value: { origin, actor } })
    expect(JSON.stringify(state.dialog.showMessageBox.mock.calls)).not.toContain(token)
  })
  it('reports an incomplete local import distinctly without leaking internal errors or retrying', async () => {
    const sample = await makeShare()
    const preview = { ...previewProjectShare(sample.contents), existing: [], historicalProposalsDiscarded: 0, unavailableSelections: 0 }
    const restore = vi.fn().mockRejectedValue(new Error('synthetic interrupted local write /private/path'))
    const engine = {
      getSettings: () => ({ ui: { locale: 'en' } }),
      previewProjectShareImport: async () => preview,
      restoreProjectShare: restore
    } as unknown as Engine
    const client = {
      status: () => ({ origin, actor }),
      listTeams: async () => [{ id: 'team-a', name: 'Synthetic team' }],
      listProjects: async () => [{ id: 'project-a', name: 'Synthetic project' }],
      fetchRevision: async () => ({ revision: { id: 'revision-a' }, package: sample.contents })
    } as unknown as TeamWorkspaceClient
    state.dialog.showMessageBox.mockResolvedValue({ response: 1 })
    state.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/tmp'] })
    const result = await teamWorkspaceDialogs(engine, client).importRevision('team-a', 'project-a', 'revision-a')
    expect(result).toEqual({ ok: false, code: 'LOCAL_IMPORT_INCOMPLETE' })
    expect(restore).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(result)).not.toContain('/private/path')
  })

})
