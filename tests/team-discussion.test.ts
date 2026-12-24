import { afterEach, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { TeamDatabase, type TeamMigration } from '../src/team-server/database'
import { teamAuthMigration, provisionDevDevices } from '../src/team-server/auth'
import { teamMembershipMigration } from '../src/team-server/membership'
import { type TeamContext, type TeamResponse, TeamHttpError } from '../src/team-server/service'
import { teamDiscussionMigration, teamDiscussionRoutes } from '../src/team-server/discussion'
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
  const db = new TeamDatabase(join(dir,'team.sqlite'), [teamAuthMigration, teamMembershipMigration, membershipSeed, teamVersionMigration, teamDiscussionMigration])
  databases.push(db)
  provisionDevDevices(db, ['owner','contributor','other','reviewer','viewer','outsider'].map((userId,index) => ({
    userId, deviceId:'device-'+userId, token: ('test-device-'+index+'-').padEnd(64,'x')
  })))
  let time = 10
  const invoke = (method: string, suffix: string, userId: string, body?: unknown, ids: Record<string,string> = {}): TeamResponse => {
    const route = [...teamVersionRoutes,...teamDiscussionRoutes].find(route => route.method === method && route.path.endsWith('/projects/:projectId' + suffix))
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


describe('human discussion records',()=>{
  it('scopes drafts, excludes viewers, verifies role and explicit confirmation, replays without duplicates',()=>{
    const {invoke,db}=fixture()
    const draft=body(invoke('POST','/drafts','contributor',upload(share(),'draft-op'))).draft!
    const ids={draftId:draft.id}
    const comment={operationId:'comment-a',text:'Generic note',confirmed:true}
    const review={operationId:'review-a',text:'Review complete',decision:'approve',expectedRevision:1,baseRevision:null,confirmed:true}
    expectHttp(()=>invoke('GET','/drafts/:draftId/discussion','viewer',undefined,ids),404)
    expectHttp(()=>invoke('POST','/drafts/:draftId/comments','other',comment,ids),404)
    expectHttp(()=>invoke('POST','/drafts/:draftId/comments','outsider',comment,ids),404)
    expectHttp(()=>invoke('POST','/drafts/:draftId/comments','contributor',{...comment,confirmed:false},ids),400)
    expectHttp(()=>invoke('POST','/drafts/:draftId/comments','contributor',{...comment,text:'x'.repeat(2001)},ids),400)
    expect(invoke('POST','/drafts/:draftId/comments','contributor',comment,ids).status).toBe(201)
    const first=invoke('POST','/drafts/:draftId/reviews','reviewer',review,ids)
    expect(first.status).toBe(201)
    expect(invoke('POST','/drafts/:draftId/reviews','reviewer',review,ids)).toEqual(first)
    expectHttp(()=>invoke('POST','/drafts/:draftId/reviews','reviewer',{...review,text:'different'},ids),409)
    expectHttp(()=>invoke('POST','/drafts/:draftId/reviews','contributor',review,ids),403)
    expectHttp(()=>invoke('POST','/drafts/:draftId/reviews','reviewer',{...review,operationId:'stale',baseRevision:'wrong'},ids),409)
    expect((invoke('GET','/drafts/:draftId/discussion','owner',undefined,ids).body as {entries:unknown[]}).entries).toHaveLength(2)
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM team_version_revisions').get()?.n).toBe(0)
    expect(JSON.stringify(db.sqlite.prepare('SELECT * FROM team_version_audit').all())).not.toContain('Generic note')
    expect(()=>db.sqlite.exec('DELETE FROM team_discussion')).toThrow()
    db.sqlite.prepare("DELETE FROM project_memberships WHERE user_id='contributor'").run()
    expectHttp(()=>invoke('POST','/drafts/:draftId/comments','contributor',comment,ids),404)
  })
  it('allows published revision comments but keeps viewers read only, rejects review on stale draft',()=>{
    const {invoke}=fixture()
    const draft=body(invoke('POST','/drafts','owner',upload(share(),'draft-op'))).draft!
    const revision=body(invoke('POST','/drafts/:draftId/publish','owner',{operationId:'pub',baseRevision:null,expectedRevision:1,reviewed:true},{draftId:draft.id})).revision!
    const ids={revisionId:revision.id}
    const comment={operationId:'rev-comment',text:'Published note',confirmed:true}
    expectHttp(()=>invoke('POST','/revisions/:revisionId/comments','viewer',comment,ids),403)
    expect(invoke('POST','/revisions/:revisionId/comments','owner',comment,ids).status).toBe(201)
    expect((invoke('GET','/revisions/:revisionId/discussion','viewer',undefined,ids).body as {entries:unknown[]}).entries).toHaveLength(1)
    expectHttp(()=>invoke('GET','/revisions/:revisionId/discussion','outsider',undefined,{...ids,teamId:'team-b'}),404)
    expectHttp(()=>invoke('POST','/drafts/:draftId/reviews','reviewer',{operationId:'late',text:'Reviewed',decision:'approve',baseRevision:null,expectedRevision:1,confirmed:true},{draftId:draft.id}),409)
  })
})
