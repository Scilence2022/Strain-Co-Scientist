import { createHash, randomUUID } from 'node:crypto'
import { TeamCommentRequestSchema, TeamReviewRequestSchema, TeamDiscussionEntrySchema, type TeamDiscussionEntry } from '../shared/teamReview'
import type { TeamMigration } from './database'
import { requireProjectRole } from './membership'
import { TeamHttpError, type TeamContext, type TeamRoute, type TeamResponse } from './service'
import type { ProjectRole } from '../shared/teamWorkspace'

export const teamDiscussionMigration: TeamMigration = {
  id: 'team-discussion-v1',
  up(sqlite) {
    sqlite.exec(`
      CREATE TABLE team_discussion (
        team_id TEXT NOT NULL, project_id TEXT NOT NULL, id TEXT NOT NULL,
        actor_id TEXT NOT NULL, operation_id TEXT NOT NULL,
        target_type TEXT NOT NULL CHECK(target_type IN ('draft','revision')), target_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL, entry TEXT NOT NULL,
        PRIMARY KEY(team_id,project_id,id),
        UNIQUE(team_id,project_id,actor_id,operation_id),
        FOREIGN KEY(team_id,project_id) REFERENCES team_projects(team_id,id)
      ) STRICT;
      CREATE INDEX team_discussion_target ON team_discussion(team_id,project_id,target_type,target_id);
      CREATE TRIGGER team_discussion_no_update BEFORE UPDATE ON team_discussion BEGIN SELECT RAISE(ABORT,'Immutable discussion entry'); END;
      CREATE TRIGGER team_discussion_no_delete BEFORE DELETE ON team_discussion BEGIN SELECT RAISE(ABORT,'Immutable discussion entry'); END;
    `)
  }
}
const roles: ProjectRole[] = ['owner','contributor','reviewer','viewer']
const failure = (status: number, code: string, message: string): never => { throw new TeamHttpError(status,code,message) }
const missing = () => failure(404,'not_found','Resource not found')
const invalid = () => failure(400,'invalid-request','Invalid discussion operation')
const conflict = () => failure(409,'revision-conflict','Draft or published base changed. Refresh before recording review.')
type TargetType = 'draft' | 'revision'
type DraftMetadata = {created_by:string; status:string; base_revision:string|null}
function scope(ctx:TeamContext, type:TargetType, allowed:readonly ProjectRole[]) {
  const {teamId,projectId} = ctx.params
  const targetId = ctx.params[type==='draft'?'draftId':'revisionId']
  if (![teamId,projectId,targetId].every(x=>typeof x==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(x))) return missing()
  if (!ctx.db.sqlite.prepare('SELECT 1 FROM team_auth_devices WHERE user_id=? AND device_id=? AND revoked=0').get(ctx.user.userId,ctx.user.deviceId)) return failure(401,'unauthorized','Authentication required')
  const member = requireProjectRole(ctx.db,ctx.user.userId,teamId,projectId,allowed)
  const draft = type==='draft' ? ctx.db.sqlite.prepare('SELECT created_by,status,base_revision FROM team_version_drafts WHERE team_id=? AND project_id=? AND id=?').get(teamId,projectId,targetId) as DraftMetadata|undefined : undefined
  if (type==='draft') {
    if (!draft || member.role==='viewer' || (member.role==='contributor' && draft.created_by!==ctx.user.userId)) return missing()
  } else if (!ctx.db.sqlite.prepare('SELECT 1 FROM team_version_revisions WHERE team_id=? AND project_id=? AND id=?').get(teamId,projectId,targetId)) return missing()
  return { teamId,projectId,targetId,draft }
}
function list(ctx:TeamContext,type:TargetType):TeamResponse {
  return ctx.db.transaction(()=>{
    const {teamId,projectId,targetId}=scope(ctx,type,roles)
    const rows=ctx.db.sqlite.prepare('SELECT entry FROM team_discussion WHERE team_id=? AND project_id=? AND target_type=? AND target_id=? ORDER BY rowid').all(teamId,projectId,type,targetId)
    return {status:200,body:{entries:rows.map(row=>TeamDiscussionEntrySchema.parse(JSON.parse(String(row.entry))))}}
  })
}
function append(ctx:TeamContext,type:TargetType,review:boolean):TeamResponse {
  return ctx.db.transaction(()=>{
    const allowed:ProjectRole[]=review?['owner','reviewer']:['owner','contributor','reviewer']
    const {teamId,projectId,targetId,draft}=scope(ctx,type,allowed)
    const parsed=review?TeamReviewRequestSchema.safeParse(ctx.body):TeamCommentRequestSchema.safeParse(ctx.body)
    if (!parsed.success) return invalid()
    const body=parsed.data
    const fingerprint=createHash('sha256').update(JSON.stringify([type,targetId,review,body])).digest('hex')
    const prior=ctx.db.sqlite.prepare('SELECT fingerprint,entry FROM team_discussion WHERE team_id=? AND project_id=? AND actor_id=? AND operation_id=?').get(teamId,projectId,ctx.user.userId,body.operationId)
    if (prior) {
      if (prior.fingerprint!==fingerprint) return failure(409,'operation-conflict','Operation ID already used with different content')
      return {status:201,body:{entry:TeamDiscussionEntrySchema.parse(JSON.parse(String(prior.entry)))}}
    }
    const reviewBody=review?TeamReviewRequestSchema.parse(body):null
    const decision=reviewBody?.decision??null
    const baseRevision=reviewBody?.baseRevision??null
    if (review) {
      const head=ctx.db.sqlite.prepare('SELECT id FROM team_version_revisions WHERE team_id=? AND project_id=? ORDER BY sequence DESC LIMIT 1').get(teamId,projectId)
      if (!draft || draft.status!=='draft' || draft.base_revision!==baseRevision || (head?.id??null)!==baseRevision) return conflict()
    }
    const count=ctx.db.sqlite.prepare('SELECT COUNT(*) AS n FROM team_discussion WHERE team_id=? AND project_id=? AND target_type=? AND target_id=?').get(teamId,projectId,type,targetId)
    if (Number(count?.n)>=200) return failure(413,'discussion-quota','Discussion limit reached')
    const entry:TeamDiscussionEntry={id:randomUUID(),teamId,projectId,targetType:type,targetId,createdBy:ctx.user.userId,createdAt:ctx.now(),operationId:body.operationId,text:body.text,kind:review?'review':'comment',decision,baseRevision}
    ctx.db.sqlite.prepare('INSERT INTO team_discussion VALUES(?,?,?,?,?,?,?,?,?)').run(teamId,projectId,entry.id,ctx.user.userId,body.operationId,type,targetId,fingerprint,JSON.stringify(entry))
    ctx.db.sqlite.prepare('INSERT INTO team_version_audit VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),teamId,projectId,ctx.user.userId,ctx.user.deviceId,review?'record-review':'append-comment',entry.id,ctx.now())
    return {status:201,body:{entry}}
  })
}
const root='/api/v1/teams/:teamId/projects/:projectId'
export const teamDiscussionRoutes:TeamRoute[]=[
  {method:'GET',path:root+'/drafts/:draftId/discussion',handle:ctx=>list(ctx,'draft')},
  {method:'POST',path:root+'/drafts/:draftId/comments',handle:ctx=>append(ctx,'draft',false)},
  {method:'POST',path:root+'/drafts/:draftId/reviews',handle:ctx=>append(ctx,'draft',true)},
  {method:'GET',path:root+'/revisions/:revisionId/discussion',handle:ctx=>list(ctx,'revision')},
  {method:'POST',path:root+'/revisions/:revisionId/comments',handle:ctx=>append(ctx,'revision',false)}
]
