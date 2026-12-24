import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  TeamIdentifierSchema, CreateTeamRequestSchema, CreateProjectRequestSchema, SetTeamMemberRequestSchema, SetProjectMemberRequestSchema, canTeamAction, type Team, type TeamRole, type TeamMember,
  type TeamProject, type ProjectRole, type ProjectMember
} from '../shared/teamWorkspace'
import type { TeamDatabase, TeamMigration } from './database'
import { TeamHttpError, type TeamContext, type TeamRoute } from './service'

/** Team and project grants are independent. Composite keys make the project
 * tenant boundary part of every lookup and constrain the authorization data. */
export const teamMembershipMigration: TeamMigration = {
  id: 'team-membership-v1',
  up(sqlite) {
    sqlite.exec(`
      CREATE TABLE teams (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        created_by TEXT NOT NULL
      ) STRICT;
      CREATE TABLE team_memberships (
        team_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
        PRIMARY KEY (team_id, user_id),
        FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE RESTRICT
      ) STRICT;
      CREATE INDEX team_memberships_by_user ON team_memberships(user_id, team_id);
      CREATE TABLE team_projects (
        team_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        PRIMARY KEY (team_id, id),
        FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE project_memberships (
        team_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'contributor', 'reviewer', 'viewer')),
        PRIMARY KEY (team_id, project_id, user_id),
        FOREIGN KEY (team_id, project_id) REFERENCES team_projects(team_id, id) ON DELETE RESTRICT,
        FOREIGN KEY (team_id, user_id) REFERENCES team_memberships(team_id, user_id) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX project_memberships_by_user ON project_memberships(team_id, user_id, project_id);
      CREATE TABLE membership_audit (
        id TEXT PRIMARY KEY NOT NULL,
        occurred_at INTEGER NOT NULL,
        actor_user_id TEXT NOT NULL,
        actor_device_id TEXT NOT NULL,
        team_id TEXT NOT NULL,
        project_id TEXT,
        subject_user_id TEXT,
        event TEXT NOT NULL CHECK (event IN ('team-created', 'project-created', 'team-role-granted', 'team-role-changed', 'team-role-revoked', 'project-role-granted', 'project-role-changed', 'project-role-revoked')),
        previous_role TEXT,
        resulting_role TEXT
      ) STRICT;
    `)
  }
}

const unreadable = () => new TeamHttpError(404, 'not_found', 'Resource not found')
const forbidden = () => new TeamHttpError(403, 'forbidden', 'You do not have permission to perform this operation')
const invalid = () => new TeamHttpError(400, 'invalid_request', 'Invalid membership request')
function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw)
  if (!result.success) throw invalid()
  return result.data
}
function parameter(ctx: TeamContext, field: string): string { return parse(TeamIdentifierSchema, ctx.params[field]) }

function activeIdentity(db: TeamDatabase, userId: string): boolean {
  return !!db.sqlite.prepare('SELECT 1 FROM team_auth_devices WHERE user_id=? AND revoked=0 LIMIT 1').get(userId)
}
function teamRole(db: TeamDatabase, teamId: string, userId: string): TeamRole | undefined {
  const row = db.sqlite.prepare(`SELECT m.role FROM team_memberships m
    WHERE m.team_id=? AND m.user_id=? AND EXISTS (
      SELECT 1 FROM team_auth_devices a WHERE a.user_id=m.user_id AND a.revoked=0
    )`).get(teamId, userId) as { role?: TeamRole } | undefined
  return row?.role
}
/** A missing grant and a nonexistent/other tenant resource deliberately produce identical errors. */
function requireTeamRole(db: TeamDatabase, actorUserId: string, teamId: string): TeamRole {
  const role = teamRole(db, teamId, actorUserId)
  if (!role) throw unreadable()
  return role
}
function projectMember(db: TeamDatabase, teamId: string, projectId: string, userId: string): ProjectMember | undefined {
  const row = db.sqlite.prepare(`SELECT p.role FROM project_memberships p
    JOIN team_memberships t ON t.team_id=p.team_id AND t.user_id=p.user_id
    JOIN team_projects q ON q.team_id=p.team_id AND q.id=p.project_id
    WHERE p.team_id=? AND p.project_id=? AND p.user_id=? AND EXISTS (
      SELECT 1 FROM team_auth_devices a WHERE a.user_id=p.user_id AND a.revoked=0
    )`).get(teamId, projectId, userId) as { role?: ProjectRole } | undefined
  return row?.role ? { teamId, projectId, userId, role: row.role } : undefined
}

/** Server-side resource/access check for every content route, called inside the
 * same transaction as protected writes. Actor identity comes from T1 auth only. */
export function requireProjectRole(db: TeamDatabase, actorUserId: string, teamId: string, projectId: string, allowedRoles: readonly ProjectRole[]): ProjectMember {
  const membership = projectMember(db, teamId, projectId, actorUserId)
  if (!membership) throw unreadable()
  if (!allowedRoles.includes(membership.role)) throw forbidden()
  return membership
}
const allProjectRoles: readonly ProjectRole[] = ['owner', 'contributor', 'reviewer', 'viewer']

type TeamRow = { id: string; name: string; created_at: number; created_by: string }
type ProjectRow = TeamRow & { team_id: string }
function toTeam(row: TeamRow): Team { return { id: row.id, name: row.name, createdAt: row.created_at, createdBy: row.created_by } }
function toProject(row: ProjectRow): TeamProject { return { ...toTeam(row), teamId: row.team_id } }
export function getAuthorizedProject(db: TeamDatabase, actorUserId: string, teamId: string, projectId: string): TeamProject {
  const row = db.sqlite.prepare(`SELECT p.id,p.name,p.team_id,p.created_at,p.created_by FROM team_projects p
    JOIN project_memberships m ON m.team_id=p.team_id AND m.project_id=p.id
    JOIN team_memberships t ON t.team_id=m.team_id AND t.user_id=m.user_id
    WHERE p.team_id=? AND p.id=? AND m.user_id=? AND EXISTS (
      SELECT 1 FROM team_auth_devices a WHERE a.user_id=m.user_id AND a.revoked=0
    )`).get(teamId, projectId, actorUserId) as ProjectRow | undefined
  if (!row) throw unreadable()
  return toProject(row)
}

type AuditEvent = 'team-created' | 'project-created' | 'team-role-granted' | 'team-role-changed' | 'team-role-revoked' | 'project-role-granted' | 'project-role-changed' | 'project-role-revoked'
function audit(ctx: TeamContext, event: AuditEvent, teamId: string, projectId?: string, subject?: string, previous?: TeamRole | ProjectRole, resulting?: TeamRole | ProjectRole): void {
  // Deliberately no project names, request bodies, bearer tokens, or content.
  ctx.db.sqlite.prepare(`INSERT INTO membership_audit (id,occurred_at,actor_user_id,actor_device_id,team_id,project_id,subject_user_id,event,previous_role,resulting_role)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), ctx.now(), ctx.user.userId, ctx.user.deviceId, teamId, projectId ?? null, subject ?? null, event, previous ?? null, resulting ?? null)
}
function rawTeamRole(db: TeamDatabase, teamId: string, userId: string): TeamRole | undefined {
  return (db.sqlite.prepare('SELECT role FROM team_memberships WHERE team_id=? AND user_id=?').get(teamId, userId) as { role?: TeamRole } | undefined)?.role
}
function rawProjectRole(db: TeamDatabase, teamId: string, projectId: string, userId: string): ProjectRole | undefined {
  return (db.sqlite.prepare('SELECT role FROM project_memberships WHERE team_id=? AND project_id=? AND user_id=?').get(teamId, projectId, userId) as { role?: ProjectRole } | undefined)?.role
}
function hasOtherTeamOwner(db: TeamDatabase, teamId: string, userId: string): boolean {
  return !!db.sqlite.prepare(`SELECT 1 FROM team_memberships t WHERE t.team_id=? AND t.user_id<>? AND t.role='owner'
    AND EXISTS (SELECT 1 FROM team_auth_devices a WHERE a.user_id=t.user_id AND a.revoked=0) LIMIT 1`).get(teamId, userId)
}
function hasOtherProjectOwner(db: TeamDatabase, teamId: string, projectId: string, userId: string): boolean {
  return !!db.sqlite.prepare(`SELECT 1 FROM project_memberships p JOIN team_memberships t ON t.team_id=p.team_id AND t.user_id=p.user_id
    WHERE p.team_id=? AND p.project_id=? AND p.user_id<>? AND p.role='owner'
    AND EXISTS (SELECT 1 FROM team_auth_devices a WHERE a.user_id=p.user_id AND a.revoked=0) LIMIT 1`).get(teamId, projectId, userId)
}
function guardTeamOwnerRemoval(db: TeamDatabase, teamId: string, userId: string, previous: TeamRole | undefined, next?: TeamRole): void {
  if (previous === 'owner' && next !== 'owner' && !hasOtherTeamOwner(db, teamId, userId)) {
    throw new TeamHttpError(409, 'last_owner', 'At least one active team owner must remain')
  }
}
function guardProjectOwnerRemoval(db: TeamDatabase, teamId: string, projectId: string, userId: string, previous: ProjectRole | undefined, next?: ProjectRole): void {
  if (previous === 'owner' && next !== 'owner' && !hasOtherProjectOwner(db, teamId, projectId, userId)) {
    throw new TeamHttpError(409, 'last_owner', 'At least one active project owner must remain')
  }
}
function manageTeamGrant(ctx: TeamContext, removing: boolean) {
  const teamId = parameter(ctx, 'teamId'), userId = parameter(ctx, 'userId')
  const next = removing ? undefined : parse(SetTeamMemberRequestSchema, ctx.body).role
  if (removing && ctx.body !== undefined && ctx.body !== null) throw invalid()
  return ctx.db.transaction(() => {
    const actorRole = requireTeamRole(ctx.db, ctx.user.userId, teamId)
    if (!canTeamAction(actorRole, 'manageMembers')) throw forbidden()
    const previous = rawTeamRole(ctx.db, teamId, userId)
    if (removing && !previous) throw unreadable()
    // An admin may manage ordinary grants, but may neither remove/demote an
    // owner nor grant owner to anyone (including themself).
    if ((previous === 'owner' || next === 'owner') && actorRole !== 'owner') throw forbidden()
    guardTeamOwnerRemoval(ctx.db, teamId, userId, previous, next)
    if (removing) {
      // Cascading project revocation is safe only if no private project loses
      // its last active owner. An admin sees just a generic conflict, never the
      // IDs or titles of projects to which they do not have access.
      const grants = ctx.db.sqlite.prepare('SELECT project_id, role FROM project_memberships WHERE team_id=? AND user_id=?').all(teamId, userId) as unknown as { project_id: string; role: ProjectRole }[]
      if (grants.some(grant => grant.role === 'owner' && !hasOtherProjectOwner(ctx.db, teamId, grant.project_id, userId))) {
        throw new TeamHttpError(409, 'last_owner', 'Membership cannot be removed safely; resolve ownership constraints first')
      }
      // Explicit removal events are retained even though FK cascade removes grants.
      for (const grant of grants) audit(ctx, 'project-role-revoked', teamId, grant.project_id, userId, grant.role)
      ctx.db.sqlite.prepare('DELETE FROM team_memberships WHERE team_id=? AND user_id=?').run(teamId, userId)
      audit(ctx, 'team-role-revoked', teamId, undefined, userId, previous)
      return { status: 200, body: { removed: true } }
    }
    // Provision only known, active server-side test identities. No email or external invitation.
    if (!activeIdentity(ctx.db, userId)) throw new TeamHttpError(400, 'invalid_member', 'Membership target is not an active provisioned user')
    if (previous !== next) {
      ctx.db.sqlite.prepare(`INSERT INTO team_memberships (team_id,user_id,role) VALUES (?,?,?)
        ON CONFLICT(team_id,user_id) DO UPDATE SET role=excluded.role`).run(teamId, userId, next!)
      audit(ctx, previous ? 'team-role-changed' : 'team-role-granted', teamId, undefined, userId, previous, next)
    }
    const member: TeamMember = { teamId, userId, role: next! }
    return { status: 200, body: { member } }
  })
}
function manageProjectGrant(ctx: TeamContext, removing: boolean) {
  const teamId = parameter(ctx, 'teamId'), projectId = parameter(ctx, 'projectId'), userId = parameter(ctx, 'userId')
  const next = removing ? undefined : parse(SetProjectMemberRequestSchema, ctx.body).role
  if (removing && ctx.body !== undefined && ctx.body !== null) throw invalid()
  return ctx.db.transaction(() => {
    requireProjectRole(ctx.db, ctx.user.userId, teamId, projectId, ['owner'])
    const previous = rawProjectRole(ctx.db, teamId, projectId, userId)
    if (removing && !previous) throw unreadable()
    guardProjectOwnerRemoval(ctx.db, teamId, projectId, userId, previous, next)
    if (removing) {
      ctx.db.sqlite.prepare('DELETE FROM project_memberships WHERE team_id=? AND project_id=? AND user_id=?').run(teamId, projectId, userId)
      audit(ctx, 'project-role-revoked', teamId, projectId, userId, previous)
      return { status: 200, body: { removed: true } }
    }
    if (!teamRole(ctx.db, teamId, userId)) throw unreadable()
    if (previous !== next) {
      ctx.db.sqlite.prepare(`INSERT INTO project_memberships (team_id,project_id,user_id,role) VALUES (?,?,?,?)
        ON CONFLICT(team_id,project_id,user_id) DO UPDATE SET role=excluded.role`).run(teamId, projectId, userId, next!)
      audit(ctx, previous ? 'project-role-changed' : 'project-role-granted', teamId, projectId, userId, previous, next)
    }
    const member: ProjectMember = { teamId, projectId, userId, role: next! }
    return { status: 200, body: { member } }
  })
}

/** Endpoint dispatch uses identity returned from the trusted auth adapter, never a body actor field. */
export const teamMembershipRoutes: TeamRoute[] = [
  { method: 'GET', path: '/api/v1/teams', handle(ctx) {
    const rows = ctx.db.sqlite.prepare(`SELECT t.id,t.name,t.created_at,t.created_by FROM teams t JOIN team_memberships m ON m.team_id=t.id
      WHERE m.user_id=? AND EXISTS (SELECT 1 FROM team_auth_devices a WHERE a.user_id=m.user_id AND a.revoked=0)
      ORDER BY t.created_at DESC,t.id`).all(ctx.user.userId) as unknown as TeamRow[]
    return { status: 200, body: { teams: rows.map(toTeam) } }
  } },
  { method: 'POST', path: '/api/v1/teams', handle(ctx) {
    const { name } = parse(CreateTeamRequestSchema, ctx.body)
    return ctx.db.transaction(() => {
      if (!activeIdentity(ctx.db, ctx.user.userId)) throw forbidden()
      const team: Team = { id: randomUUID(), name, createdAt: ctx.now(), createdBy: ctx.user.userId }
      ctx.db.sqlite.prepare('INSERT INTO teams (id,name,created_at,created_by) VALUES (?,?,?,?)').run(team.id, team.name, team.createdAt, team.createdBy)
      ctx.db.sqlite.prepare("INSERT INTO team_memberships (team_id,user_id,role) VALUES (?,?,'owner')").run(team.id, ctx.user.userId)
      audit(ctx, 'team-created', team.id, undefined, ctx.user.userId, undefined, 'owner')
      return { status: 201, body: { team } }
    })
  } },
  { method: 'GET', path: '/api/v1/teams/:teamId/members', handle(ctx) {
    const teamId = parameter(ctx, 'teamId')
    return ctx.db.transaction(() => {
      requireTeamRole(ctx.db, ctx.user.userId, teamId)
      const rows = ctx.db.sqlite.prepare('SELECT user_id,role FROM team_memberships WHERE team_id=? ORDER BY user_id').all(teamId) as unknown as { user_id: string; role: TeamRole }[]
      const members: TeamMember[] = rows.map(row => ({ teamId, userId: row.user_id, role: row.role }))
      return { status: 200, body: { members } }
    })
  } },
  { method: 'PUT', path: '/api/v1/teams/:teamId/members/:userId', handle: ctx => manageTeamGrant(ctx, false) },
  { method: 'DELETE', path: '/api/v1/teams/:teamId/members/:userId', handle: ctx => manageTeamGrant(ctx, true) },
  { method: 'GET', path: '/api/v1/teams/:teamId/projects', handle(ctx) {
    const teamId = parameter(ctx, 'teamId')
    return ctx.db.transaction(() => {
      requireTeamRole(ctx.db, ctx.user.userId, teamId)
      const rows = ctx.db.sqlite.prepare(`SELECT p.id,p.name,p.team_id,p.created_at,p.created_by FROM team_projects p
        JOIN project_memberships m ON m.team_id=p.team_id AND m.project_id=p.id
        WHERE p.team_id=? AND m.user_id=? ORDER BY p.created_at DESC,p.id`).all(teamId, ctx.user.userId) as unknown as ProjectRow[]
      return { status: 200, body: { projects: rows.map(toProject) } }
    })
  } },
  { method: 'POST', path: '/api/v1/teams/:teamId/projects', handle(ctx) {
    const teamId = parameter(ctx, 'teamId'), { name } = parse(CreateProjectRequestSchema, ctx.body)
    return ctx.db.transaction(() => {
      const role = requireTeamRole(ctx.db, ctx.user.userId, teamId)
      if (!canTeamAction(role, 'createProject')) throw forbidden()
      const project: TeamProject = { id: randomUUID(), teamId, name, createdAt: ctx.now(), createdBy: ctx.user.userId }
      ctx.db.sqlite.prepare('INSERT INTO team_projects (team_id,id,name,created_at,created_by) VALUES (?,?,?,?,?)').run(teamId, project.id, name, project.createdAt, project.createdBy)
      ctx.db.sqlite.prepare("INSERT INTO project_memberships (team_id,project_id,user_id,role) VALUES (?,?,?,'owner')").run(teamId, project.id, ctx.user.userId)
      audit(ctx, 'project-created', teamId, project.id, ctx.user.userId, undefined, 'owner')
      return { status: 201, body: { project } }
    })
  } },
  { method: 'GET', path: '/api/v1/teams/:teamId/projects/:projectId', handle(ctx) {
    const teamId = parameter(ctx, 'teamId'), projectId = parameter(ctx, 'projectId')
    return { status: 200, body: { project: getAuthorizedProject(ctx.db, ctx.user.userId, teamId, projectId) } }
  } },
  { method: 'GET', path: '/api/v1/teams/:teamId/projects/:projectId/members', handle(ctx) {
    const teamId = parameter(ctx, 'teamId'), projectId = parameter(ctx, 'projectId')
    return ctx.db.transaction(() => {
      requireProjectRole(ctx.db, ctx.user.userId, teamId, projectId, allProjectRoles)
      const rows = ctx.db.sqlite.prepare('SELECT user_id,role FROM project_memberships WHERE team_id=? AND project_id=? ORDER BY user_id').all(teamId, projectId) as unknown as { user_id: string; role: ProjectRole }[]
      const members: ProjectMember[] = rows.map(row => ({ teamId, projectId, userId: row.user_id, role: row.role }))
      return { status: 200, body: { members } }
    })
  } },
  { method: 'PUT', path: '/api/v1/teams/:teamId/projects/:projectId/members/:userId', handle: ctx => manageProjectGrant(ctx, false) },
  { method: 'DELETE', path: '/api/v1/teams/:teamId/projects/:projectId/members/:userId', handle: ctx => manageProjectGrant(ctx, true) }
]
