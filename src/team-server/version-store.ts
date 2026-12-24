import { createHash, randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import type { TeamContext, TeamRoute, TeamResponse } from './service'
import { TeamHttpError } from './service'
import type { TeamMigration } from './database'
import { requireProjectRole } from './membership'
import { MAX_SHARE_JSON_BYTES, verifyProjectShare } from '../main/memory/ProjectShare'
import { UploadDraftRequestSchema, PublishRevisionRequestSchema, type ProjectRole, type PackageReceipt, type ProjectDraft, type ProjectRevision } from '../shared/teamWorkspace'

type Role = ProjectRole
type DraftStatus = ProjectDraft['status']
type Receipt = PackageReceipt
type Draft = ProjectDraft
type Revision = ProjectRevision
type DraftRow = { id: string; team_id: string; project_id: string; base_revision: string | null; operation_id: string; created_at: number; created_by: string; receipt: string; status: DraftStatus; published_revision_id: string | null; package_bytes?: Uint8Array }
type RevisionRow = { id: string; team_id: string; project_id: string; parent_revision_id: string | null; sequence: number; created_at: number; created_by: string; operation_id: string; receipt: string; draft_id: string }
type OperationRow = { fingerprint: string; response: string }

const digest = (raw: Buffer | string): string => createHash('sha256').update(raw).digest('hex')
const allRoles: Role[] = ['owner','contributor','reviewer','viewer']
const draftRoles: Role[] = ['owner','contributor','reviewer']
const uploadRoles: Role[] = ['owner','contributor']
const publishRoles: Role[] = ['owner','reviewer']
const MAX_DRAFTS = 50
const MAX_VERSIONS = 100
const MAX_PROJECT_BYTES = 512 * 1024 * 1024
const MAX_TEAM_BYTES = 1024 * 1024 * 1024

export const teamVersionMigration: TeamMigration = {
  id: 'team-project-versions-v1',
  up(sqlite) {
    sqlite.exec(`
      CREATE TABLE team_version_drafts (
        id TEXT NOT NULL,
        team_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        base_revision TEXT,
        operation_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        receipt TEXT NOT NULL,
        byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
        package_bytes BLOB NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('draft','published')),
        published_revision_id TEXT,
        PRIMARY KEY (team_id, project_id, id),
        FOREIGN KEY (team_id, project_id) REFERENCES team_projects(team_id, id)
      );
      CREATE TABLE team_version_revisions (
        id TEXT NOT NULL,
        team_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        parent_revision_id TEXT,
        sequence INTEGER NOT NULL CHECK (sequence > 0),
        created_at INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        draft_id TEXT NOT NULL,
        receipt TEXT NOT NULL,
        PRIMARY KEY (team_id, project_id, id),
        UNIQUE (team_id, project_id, sequence),
        UNIQUE (team_id, project_id, draft_id),
        FOREIGN KEY (team_id, project_id, draft_id) REFERENCES team_version_drafts(team_id, project_id, id)
      );
      CREATE TABLE team_version_operations (
        team_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        response TEXT NOT NULL,
        PRIMARY KEY (team_id, project_id, actor_id, operation_id)
      );
      CREATE TABLE team_version_audit (
        id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        action TEXT NOT NULL,
        object_id TEXT NOT NULL,
        at INTEGER NOT NULL
      );
      -- Defense in depth: a published version's data is its original draft BLOB.
      -- Neither bytes nor any identifying metadata can be replaced afterwards.
      CREATE TRIGGER team_version_draft_bytes_immutable BEFORE UPDATE OF
        id, team_id, project_id, base_revision, operation_id, created_at, created_by, receipt, byte_size, package_bytes
        ON team_version_drafts BEGIN SELECT RAISE(ABORT, 'Immutable package'); END;
      CREATE TRIGGER team_version_draft_publish_once BEFORE UPDATE OF status,published_revision_id ON team_version_drafts
        WHEN OLD.status != 'draft' OR NEW.status != 'published' OR NEW.published_revision_id IS NULL
        BEGIN SELECT RAISE(ABORT, 'Invalid immutable package transition'); END;
      CREATE TRIGGER team_version_draft_no_delete BEFORE DELETE ON team_version_drafts
        BEGIN SELECT RAISE(ABORT, 'Immutable package'); END;
      CREATE TRIGGER team_version_revision_no_update BEFORE UPDATE ON team_version_revisions
        BEGIN SELECT RAISE(ABORT, 'Immutable revision'); END;
      CREATE TRIGGER team_version_revision_no_delete BEFORE DELETE ON team_version_revisions
        BEGIN SELECT RAISE(ABORT, 'Immutable revision'); END;
    `)
  }
}

function fail(status: number, code: string, message: string): never {
  throw new TeamHttpError(status, code, message)
}
const invalid = () => fail(400, 'invalid-request', 'Invalid version operation')
const missing = () => fail(404, 'not_found', 'Resource not found')
const conflict = () => fail(409, 'revision-conflict', 'Project revision changed. Refresh and explicitly submit against the current base.')
function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
}
function binding(ctx: TeamContext): [string,string] {
  const { teamId, projectId } = ctx.params
  if (!validId(teamId) || !validId(projectId)) return missing()
  return [teamId, projectId]
}
function authorize(ctx: TeamContext, roles: readonly Role[]) {
  if (!ctx.db.sqlite.prepare('SELECT 1 FROM team_auth_devices WHERE user_id=? AND device_id=? AND revoked=0').get(ctx.user.userId,ctx.user.deviceId))
    return fail(401,'unauthorized','Authentication required')
  const [teamId, projectId] = binding(ctx)
  return requireProjectRole(ctx.db, ctx.user.userId, teamId, projectId, roles)
}
function draftMetadata(row: DraftRow): Draft {
  return { id: row.id, teamId: row.team_id, projectId: row.project_id, baseRevision: row.base_revision,
    operationId: row.operation_id, createdAt: row.created_at, createdBy: row.created_by, receipt: JSON.parse(row.receipt),
    revision: 1, status: row.status, publishedRevisionId: row.published_revision_id }
}
function revisionMetadata(row: RevisionRow): Revision {
  return { id: row.id, teamId: row.team_id, projectId: row.project_id, parentRevisionId: row.parent_revision_id,
    sequence: row.sequence, createdAt: row.created_at, createdBy: row.created_by, operationId: row.operation_id, receipt: JSON.parse(row.receipt) }
}
function getHead(ctx: TeamContext): RevisionRow | undefined {
  return ctx.db.sqlite.prepare('SELECT * FROM team_version_revisions WHERE team_id=? AND project_id=? ORDER BY sequence DESC LIMIT 1').get(...binding(ctx)) as RevisionRow | undefined
}
function getDraft(ctx: TeamContext, id: string, includeBytes = false): DraftRow {
  if (!validId(id)) return missing()
  const columns = includeBytes ? '*' : 'id,team_id,project_id,base_revision,operation_id,created_at,created_by,receipt,status,published_revision_id'
  const row = ctx.db.sqlite.prepare(`SELECT ${columns} FROM team_version_drafts WHERE team_id=? AND project_id=? AND id=?`).get(...binding(ctx), id) as DraftRow | undefined
  if (!row) return missing()
  return row
}
function getRevision(ctx: TeamContext): RevisionRow {
  const id = ctx.params.revisionId
  if (!validId(id)) return missing()
  const row = ctx.db.sqlite.prepare('SELECT * FROM team_version_revisions WHERE team_id=? AND project_id=? AND id=?').get(...binding(ctx), id) as RevisionRow | undefined
  if (!row) return missing()
  return row
}
function audit(ctx: TeamContext, action: string, objectId: string) {
  ctx.db.sqlite.prepare('INSERT INTO team_version_audit VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(), ...binding(ctx), ctx.user.userId, ctx.user.deviceId, action, objectId, ctx.now())
}
function replay(ctx: TeamContext, operationId: string, fingerprint: string): TeamResponse | null {
  const row = ctx.db.sqlite.prepare('SELECT fingerprint,response FROM team_version_operations WHERE team_id=? AND project_id=? AND actor_id=? AND operation_id=?')
    .get(...binding(ctx), ctx.user.userId, operationId) as OperationRow | undefined
  if (!row) return null
  if (row.fingerprint !== fingerprint) return fail(409, 'operation-conflict', 'Operation ID already used with different content')
  return JSON.parse(row.response) as TeamResponse
}
function recordOperation(ctx: TeamContext, operationId: string, fingerprint: string, response: TeamResponse): TeamResponse {
  ctx.db.sqlite.prepare('INSERT INTO team_version_operations VALUES(?,?,?,?,?,?)').run(...binding(ctx), ctx.user.userId, operationId, fingerprint, JSON.stringify(response))
  return response
}
function requireHead(ctx: TeamContext, expected: string | null): RevisionRow | undefined {
  const head = getHead(ctx)
  if ((head?.id ?? null) !== expected) return conflict()
  return head
}
function quota(ctx: TeamContext, bytes: number) {
  const [teamId, projectId] = binding(ctx)
  const project = ctx.db.sqlite.prepare('SELECT COUNT(*) AS count,COALESCE(SUM(byte_size),0) AS bytes FROM team_version_drafts WHERE team_id=? AND project_id=?').get(teamId, projectId) as { count: number; bytes: number }
  const pending = ctx.db.sqlite.prepare("SELECT COUNT(*) AS count FROM team_version_drafts WHERE team_id=? AND project_id=? AND status='draft'").get(teamId, projectId) as { count: number }
  const team = ctx.db.sqlite.prepare('SELECT COALESCE(SUM(byte_size),0) AS bytes FROM team_version_drafts WHERE team_id=?').get(teamId) as { bytes: number }
  if (pending.count >= MAX_DRAFTS || project.count >= MAX_DRAFTS + MAX_VERSIONS || project.bytes + bytes > MAX_PROJECT_BYTES || team.bytes + bytes > MAX_TEAM_BYTES)
    return fail(413, 'package-quota', 'Private project package storage limit reached')
}

function upload(ctx: TeamContext): TeamResponse {
  // Deny unauthorised access before parsing or inspecting any package.
  authorize(ctx, uploadRoles)
  const parsed = UploadDraftRequestSchema.safeParse(ctx.body)
  if (!parsed.success) return invalid()
  const body = parsed.data
  const base = body.baseRevision
  const op = body.operationId
  const bytes = Buffer.from(body.package, 'utf8')
  if (bytes.length > MAX_SHARE_JSON_BYTES || bytes.toString('utf8') !== body.package) return fail(413,'package-size','Invalid or oversized share package')
  const sha256 = digest(bytes)
  const fingerprint = digest(JSON.stringify(['upload',base,sha256,bytes.length]))
  // Re-authorize and check both the operation and base inside the write transaction.
  return ctx.db.transaction(() => {
    authorize(ctx, uploadRoles)
    const previous = replay(ctx, op, fingerprint)
    if (previous) return previous
    const head = requireHead(ctx, base)
    quota(ctx, bytes.length)
    let verified: ReturnType<typeof verifyProjectShare>
    try { verified = verifyProjectShare(body.package) } catch { return fail(400,'invalid-package','Share package integrity or scope verification failed') }
    const manifest = verified.manifest
    const receipt: Receipt = { packageId: manifest.packageId, originProjectId: manifest.originProjectId,
      revisionId: manifest.revisionId, sha256, bytes: bytes.length }
    if (head && (JSON.parse(head.receipt) as Receipt).originProjectId !== receipt.originProjectId)
      return fail(409, 'origin-conflict', 'The uploaded package belongs to a different project lineage')
    const id = randomUUID()
    const now = ctx.now()
    ctx.db.sqlite.prepare(`
      INSERT INTO team_version_drafts(id,team_id,project_id,base_revision,operation_id,created_at,created_by,receipt,byte_size,package_bytes,status,published_revision_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,'draft',NULL)
    `).run(id,...binding(ctx),base,op,now,ctx.user.userId,JSON.stringify(receipt),bytes.length,bytes)
    audit(ctx,'upload-draft',id)
    return recordOperation(ctx,op,fingerprint,{status:201,body:{draft:draftMetadata(getDraft(ctx,id))}})
  })
}

function publish(ctx: TeamContext): TeamResponse {
  authorize(ctx,publishRoles)
  const parsed = PublishRevisionRequestSchema.safeParse(ctx.body)
  if (!parsed.success) return invalid()
  const body = parsed.data
  const base = body.baseRevision
  const op = body.operationId
  const draftId = ctx.params.draftId
  if (!validId(draftId)) return invalid()
  const fingerprint = digest(JSON.stringify(['publish',draftId,base,1]))
  return ctx.db.transaction(() => {
    authorize(ctx,publishRoles)
    const previous = replay(ctx,op,fingerprint)
    if (previous) return previous
    const draft = getDraft(ctx,draftId,true)
    if (draft.status !== 'draft' || draft.base_revision !== base) return conflict()
    const head = requireHead(ctx,base)
    const sequence = (head?.sequence ?? 0) + 1
    if (sequence > MAX_VERSIONS) return fail(413,'package-quota','Project revision limit reached')
    // Verify immutable BLOB against its private receipt immediately before publication.
    packageContents(draft)
    const id = randomUUID()
    ctx.db.sqlite.prepare('INSERT INTO team_version_revisions VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(id,...binding(ctx),base,sequence,ctx.now(),ctx.user.userId,op,draftId,draft.receipt)
    const changed = ctx.db.sqlite.prepare("UPDATE team_version_drafts SET status='published',published_revision_id=? WHERE team_id=? AND project_id=? AND id=? AND status='draft'")
      .run(id,...binding(ctx),draftId)
    if (Number(changed.changes) !== 1) return conflict()
    const row = ctx.db.sqlite.prepare('SELECT * FROM team_version_revisions WHERE team_id=? AND project_id=? AND id=?').get(...binding(ctx),id) as RevisionRow
    audit(ctx,'publish-revision',id)
    return recordOperation(ctx,op,fingerprint,{status:201,body:{revision:revisionMetadata(row)}})
  })
}
function packageContents(row: DraftRow): string {
  const receipt = JSON.parse(row.receipt) as Receipt
  if (!row.package_bytes) return fail(500,'package-integrity','Stored package unavailable')
  const bytes = Buffer.from(row.package_bytes)
  if (bytes.length !== receipt.bytes || digest(bytes) !== receipt.sha256) return fail(500,'package-integrity','Stored package integrity check failed')
  return bytes.toString('utf8')
}
function listDrafts(ctx: TeamContext): TeamResponse {
  return ctx.db.transaction(() => {
    const member = authorize(ctx,draftRoles)
    const rows = ctx.db.sqlite.prepare(`
      SELECT id,team_id,project_id,base_revision,operation_id,created_at,created_by,receipt,status,published_revision_id
      FROM team_version_drafts WHERE team_id=? AND project_id=? AND status='draft'
      AND (? != 'contributor' OR created_by=?) ORDER BY created_at DESC,id DESC
    `).all(...binding(ctx),member.role,ctx.user.userId) as DraftRow[]
    return {status:200,body:{drafts:rows.map(draftMetadata)}}
  })
}
function readDraft(ctx: TeamContext, withPackage: boolean): TeamResponse {
  return ctx.db.transaction(() => {
    const member = authorize(ctx,draftRoles)
    const row = getDraft(ctx,ctx.params.draftId,withPackage)
    if (member.role === 'contributor' && row.created_by !== ctx.user.userId) return missing()
    const body = withPackage ? {draft:draftMetadata(row),package:packageContents(row)} : {draft:draftMetadata(row)}
    if (withPackage) audit(ctx,'retrieve-draft',row.id)
    return {status:200,body}
  })
}
function listRevisions(ctx: TeamContext): TeamResponse {
  return ctx.db.transaction(() => {
    authorize(ctx,allRoles)
    const rows = ctx.db.sqlite.prepare('SELECT * FROM team_version_revisions WHERE team_id=? AND project_id=? ORDER BY sequence DESC').all(...binding(ctx)) as RevisionRow[]
    return {status:200,body:{revisions:rows.map(revisionMetadata)}}
  })
}
function readRevision(ctx: TeamContext, withPackage: boolean): TeamResponse {
  return ctx.db.transaction(() => {
    authorize(ctx,allRoles)
    const row = getRevision(ctx)
    if (!withPackage) return {status:200,body:{revision:revisionMetadata(row)}}
    const draft = getDraft(ctx,row.draft_id,true)
    if (draft.published_revision_id !== row.id || draft.status !== 'published' || row.receipt !== draft.receipt)
      return fail(500,'package-integrity','Stored revision integrity check failed')
    const raw = packageContents(draft)
    audit(ctx,'retrieve-revision',row.id)
    return {status:200,body:{revision:revisionMetadata(row),package:raw}}
  })
}

const projectPath = '/api/v1/teams/:teamId/projects/:projectId'
export const teamVersionRoutes: TeamRoute[] = [
  {method:'POST',path:projectPath + '/drafts',maxBodyBytes:140 * 1024 * 1024,handle:upload},
  {method:'GET',path:projectPath + '/drafts',handle:listDrafts},
  {method:'GET',path:projectPath + '/drafts/:draftId',handle:ctx=>readDraft(ctx,false)},
  {method:'GET',path:projectPath + '/drafts/:draftId/package',handle:ctx=>readDraft(ctx,true)},
  {method:'POST',path:projectPath + '/drafts/:draftId/publish',handle:publish},
  {method:'GET',path:projectPath + '/revisions',handle:listRevisions},
  {method:'GET',path:projectPath + '/revisions/:revisionId',handle:ctx=>readRevision(ctx,false)},
  {method:'GET',path:projectPath + '/revisions/:revisionId/package',handle:ctx=>readRevision(ctx,true)}
]
