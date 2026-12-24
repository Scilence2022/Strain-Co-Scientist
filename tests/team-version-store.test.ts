import { afterEach, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { TeamDatabase, type TeamMigration } from '../src/team-server/database'
import { teamAuthMigration, provisionDevDevices } from '../src/team-server/auth'
import { teamMembershipMigration } from '../src/team-server/membership'
import { type TeamContext, type TeamResponse, TeamHttpError } from '../src/team-server/service'
import { teamVersionMigration, teamVersionRoutes } from '../src/team-server/version-store'
import { verifyProjectShare } from '../src/main/memory/ProjectShare'

// A valid inert package with only generic project metadata; no real data,
// external tools, scientific workflow or Electron required.
function share(title = 'Example', originProjectId = 'local-origin'): string {
  const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
  const json = (value: unknown) => JSON.stringify(value, null, 2)
  const files = [
    ['project-chat.json', []],
    ['project.json', { id: 'local-project', title, productTarget: 'Reference', createdAt: 1, updatedAt: 1 }]
  ].map(([path, data]) => {
    const buffer = Buffer.from(json(data))
    return { path, base64: buffer.toString('base64'), bytes: buffer.length, sha256: hash(buffer) }
  })
  const entriesSummary = files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }))
  const includedCategories = ['project-records','study-snapshots','project-knowledge','literature-metadata']
  const omissions = ['application-settings-and-credentials','other-projects-and-shared-knowledge','unowned-workspace-chat','knowledge-proposals','unselected-managed-files','project-chat','literature-attachments']
  const selectedFiles: string[] = []
  const revisionId = hash(json({ originProjectId, files:entriesSummary, categories:includedCategories, selectedFiles }))
  const manifest = { format:'strainforge-project-share',version:1,packageId: randomUUID(),originProjectId,revisionId,exportedAt:1,includedCategories,omissions,selectedFiles }
  const manifestSha256 = hash(json({...manifest,files:entriesSummary}))
  const raw = JSON.stringify({...manifest,manifestSha256,files})
  verifyProjectShare(raw)
  return raw
}

const folders: string[] = []
const databases: TeamDatabase[] = []
const membershipSeed: TeamMigration = {
  id: 'test-project-membership-schema',
  up(sqlite) {
    sqlite.exec(`
      INSERT INTO teams VALUES('team-a','Team A',1,'owner'),('team-b','Team B',1,'outsider');
      INSERT INTO team_projects VALUES('team-a','project-a','Project A',1,'owner'),('team-b','project-a','Other project',1,'outsider');
      INSERT INTO team_memberships VALUES('team-a','owner','owner'),('team-a','contributor','member'),('team-a','other','member'),('team-a','reviewer','member'),('team-a','viewer','member'),('team-b','outsider','owner');
      INSERT INTO project_memberships VALUES('team-a','project-a','owner','owner'),('team-a','project-a','contributor','contributor'),('team-a','project-a','other','contributor'),('team-a','project-a','reviewer','reviewer'),('team-a','project-a','viewer','viewer'),('team-b','project-a','outsider','owner');
    `)
  }
}
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'team-version-test-'))
  folders.push(dir)
  const db = new TeamDatabase(join(dir,'team.sqlite'), [teamAuthMigration, teamMembershipMigration, membershipSeed, teamVersionMigration])
  databases.push(db)
  provisionDevDevices(db, ['owner','contributor','other','reviewer','viewer','outsider'].map((userId,index) => ({
    userId, deviceId:'device-'+userId, token: ('test-device-'+index+'-').padEnd(64,'x')
  })))
  let time = 10
  const invoke = (method: string, suffix: string, userId: string, body?: unknown, ids: Record<string,string> = {}): TeamResponse => {
    const route = teamVersionRoutes.find(route => route.method === method && route.path.endsWith('/projects/:projectId' + suffix))
    if (!route) throw new Error('Missing route ' + suffix)
    const ctx: TeamContext = { db, user: { userId, deviceId: 'device-' + userId }, body,
      params: {teamId:'team-a',projectId:'project-a',...ids}, now: () => ++time }
    const result = route.handle(ctx)
    if (result instanceof Promise) throw new Error('Unexpected async route')
    return result
  }
  return {db,invoke}
}
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
  for (const dir of folders.splice(0)) rmSync(dir,{recursive:true,force:true})
})
type Obj = { draft?: {id:string; receipt:{sha256:string}; status:string}; revision?:{id:string; sequence:number; receipt:{sha256:string}}; package?:string; drafts?:unknown[]; revisions?:unknown[] }
const body = (response: TeamResponse) => response.body as Obj
const upload = (packageRaw:string, operationId:string, baseRevision:string|null=null) => ({package:packageRaw,operationId,baseRevision,reviewed:true})
function expectHttp(fn:()=>unknown,status:number,code?:string) {
  try { fn(); throw new Error('Expected rejection') } catch(error) {
    expect(error).toBeInstanceOf(TeamHttpError)
    expect(error).toMatchObject({status,...(code?{code}:{})})
  }
}

describe('private project version exchange',()=>{
  it('requires explicit approved roles, publishes only after review, returns exact bytes and denies guessing across tenants',()=>{
    const {invoke,db}=fixture()
    const raw=share()
    expectHttp(()=>invoke('POST','/drafts','viewer',upload(raw,'upload')),403)
    expectHttp(()=>invoke('POST','/drafts','outsider',upload(raw,'upload')),404)
    const result=invoke('POST','/drafts','contributor',upload(raw,'upload'))
    expect(result.status).toBe(201)
    const draft=body(result).draft!
    expect(body(invoke('GET','/drafts','contributor')).drafts).toHaveLength(1)
    expect(body(invoke('GET','/drafts','other')).drafts).toHaveLength(0)
    expectHttp(()=>invoke('GET','/drafts/:draftId/package','other',undefined,{draftId:draft.id}),404)
    expectHttp(()=>invoke('GET','/drafts/:draftId/package','viewer',undefined,{draftId:draft.id}),403)
    expect(body(invoke('GET','/drafts/:draftId/package','reviewer',undefined,{draftId:draft.id})).package).toBe(raw)
    expect(body(invoke('GET','/revisions','viewer')).revisions).toEqual([])
    const publish={baseRevision:null,operationId:'publish',expectedRevision:1,reviewed:true}
    expectHttp(()=>invoke('POST','/drafts/:draftId/publish','contributor',publish,{draftId:draft.id}),403)
    expectHttp(()=>invoke('POST','/drafts/:draftId/publish','reviewer',{...publish,reviewed:false},{draftId:draft.id}),400)
    const revision=body(invoke('POST','/drafts/:draftId/publish','reviewer',publish,{draftId:draft.id})).revision!
    expect(revision.sequence).toBe(1)
    expect(revision.receipt.sha256).toBe(createHash('sha256').update(raw).digest('hex'))
    expect(body(invoke('GET','/revisions/:revisionId/package','viewer',undefined,{revisionId:revision.id})).package).toBe(raw)
    expectHttp(()=>invoke('GET','/revisions/:revisionId/package','outsider',undefined,{teamId:'team-b',revisionId:revision.id}),404)
    expect(body(invoke('GET','/drafts','reviewer')).drafts).toEqual([])
    expect(()=>db.sqlite.prepare('UPDATE team_version_drafts SET package_bytes=? WHERE id=?').run(Buffer.from('replaced'),draft.id)).toThrow('Immutable')
    expect(()=>db.sqlite.prepare('DELETE FROM team_version_revisions WHERE id=?').run(revision.id)).toThrow('Immutable')
    expect(JSON.stringify(db.sqlite.prepare('SELECT * FROM team_version_audit').all())).not.toContain('Example')
  })

  it('supports idempotent exact operations and rejects divergent payloads, stale base and revoked actors',()=>{
    const {invoke,db}=fixture()
    const raw=share()
    const one=invoke('POST','/drafts','contributor',upload(raw,'upload'))
    expect(invoke('POST','/drafts','contributor',upload(raw,'upload'))).toEqual(one)
    expectHttp(()=>invoke('POST','/drafts','contributor',upload(share('Different'),'upload')),409,'operation-conflict')
    const other=body(invoke('POST','/drafts','contributor',upload(share('Second'),'second'))).draft!
    const publish={baseRevision:null,operationId:'publish',expectedRevision:1,reviewed:true}
    const result=invoke('POST','/drafts/:draftId/publish','owner',publish,{draftId:body(one).draft!.id})
    expect(invoke('POST','/drafts/:draftId/publish','owner',publish,{draftId:body(one).draft!.id})).toEqual(result)
    expectHttp(()=>invoke('POST','/drafts/:draftId/publish','reviewer',{...publish,operationId:'other'},{draftId:other.id}),409,'revision-conflict')
    expectHttp(()=>invoke('POST','/drafts','contributor',upload(raw,'stale')),409,'revision-conflict')
    const head=body(result).revision!.id
    expectHttp(()=>invoke('POST','/drafts','contributor',upload(share('Other','another-origin'),'wrong-origin',head)),409,'origin-conflict')
    const nextDraft = body(invoke('POST','/drafts','contributor',upload(share('Next'),'next',head))).draft!
    const nextRevision = body(invoke('POST','/drafts/:draftId/publish','reviewer',{baseRevision:head,operationId:'next-publish',expectedRevision:1,reviewed:true},{draftId:nextDraft.id})).revision!
    expect(nextRevision.sequence).toBe(2)
    const rows = body(invoke('GET','/revisions','viewer')).revisions as {id:string;parentRevisionId:string|null}[]
    expect(rows.map(row=>[row.id,row.parentRevisionId])).toEqual([[nextRevision.id,head],[head,null]])
    db.sqlite.prepare("DELETE FROM project_memberships WHERE team_id='team-a' AND user_id='contributor'").run()
    expectHttp(()=>invoke('POST','/drafts','contributor',upload(raw,'upload')),404)
    expectHttp(()=>invoke('GET','/revisions/:revisionId/package','contributor',undefined,{revisionId:head}),404)
    db.sqlite.prepare("INSERT INTO team_auth_devices(user_id,device_id,token_hash,revoked) VALUES('viewer','different-device',?,0)").run(createHash('sha256').update('synthetic other device').digest())
    db.sqlite.prepare("UPDATE team_auth_devices SET revoked=1 WHERE user_id='viewer' AND device_id='device-viewer'").run()
    expectHttp(()=>invoke('GET','/revisions/:revisionId/package','viewer',undefined,{revisionId:head}),401)
  })

  it('rejects tampered share before receipt creation and rolls back interrupted storage/publication',()=>{
    const {invoke,db}=fixture()
    const raw=share()
    expectHttp(()=>invoke('POST','/drafts','owner',upload(raw.replace('local-origin','altered'),'tamper')),400,'invalid-package')
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM team_version_drafts').get()).toEqual({n:0})
    db.sqlite.exec("CREATE TRIGGER simulate_failure BEFORE INSERT ON team_version_audit BEGIN SELECT RAISE(ABORT,'simulated storage interruption'); END")
    expect(()=>invoke('POST','/drafts','owner',upload(raw,'upload'))).toThrow('simulated storage interruption')
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM team_version_drafts').get()).toEqual({n:0})
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM team_version_operations').get()).toEqual({n:0})
    db.sqlite.exec('DROP TRIGGER simulate_failure')
    const draft=body(invoke('POST','/drafts','owner',upload(raw,'upload'))).draft!
    db.sqlite.exec("CREATE TRIGGER simulate_failure BEFORE INSERT ON team_version_audit BEGIN SELECT RAISE(ABORT,'simulated storage interruption'); END")
    const publish={baseRevision:null,operationId:'publish',expectedRevision:1,reviewed:true}
    expect(()=>invoke('POST','/drafts/:draftId/publish','owner',publish,{draftId:draft.id})).toThrow('simulated storage interruption')
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM team_version_revisions').get()).toEqual({n:0})
    expect(db.sqlite.prepare('SELECT status FROM team_version_drafts WHERE id=?').get(draft.id)).toEqual({status:'draft'})
    db.sqlite.exec('DROP TRIGGER simulate_failure')
    expect(invoke('POST','/drafts/:draftId/publish','owner',publish,{draftId:draft.id}).status).toBe(201)
  })
})
