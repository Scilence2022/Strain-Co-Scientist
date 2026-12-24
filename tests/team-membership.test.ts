import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createTeamService } from '../src/team-server/service'
import { getAuthorizedProject, requireProjectRole, teamMembershipMigration, teamMembershipRoutes } from '../src/team-server/membership'
import { TeamResponseSchema, TeamListResponseSchema, TeamMembersResponseSchema, TeamMemberResponseSchema,
  ProjectResponseSchema, ProjectListResponseSchema, ProjectMembersResponseSchema, ProjectMemberResponseSchema,
  type TeamRole, type ProjectRole } from '../src/shared/teamWorkspace'

const users = ['alice', 'bob', 'carol', 'dan', 'erin'] as const
type User = (typeof users)[number]
const devDevices = users.map(userId => ({ userId, deviceId: `${userId}-fixture-device`, token: `${userId}-fixture-`.padEnd(48, userId[0]) }))
const resources: { root: string; service: ReturnType<typeof createTeamService> }[] = []
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'strain-team-members-'))
  const service = createTeamService({ databasePath: join(root, 'workspace.sqlite'), devDevices,
    migrations: [teamMembershipMigration], routes: teamMembershipRoutes })
  resources.push({ root, service })
  const { port } = await service.listen()
  async function call(user: User | null, method: string, path: string, body?: unknown) {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method, headers: { ...(user ? { Authorization: `Bearer ${devDevices.find(d => d.userId === user)!.token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
    return { status: res.status, body: await res.json() }
  }
  async function createTeam(actor: User, name = 'Fixture team') {
    const res = await call(actor, 'POST', '/teams', { name })
    expect(res.status).toBe(201)
    return TeamResponseSchema.parse(res.body).team
  }
  async function createProject(actor: User, teamId: string, name = 'Private sample project') {
    const res = await call(actor, 'POST', `/teams/${teamId}/projects`, { name })
    expect(res.status).toBe(201)
    return ProjectResponseSchema.parse(res.body).project
  }
  const setTeam = (actor: User, teamId: string, userId: string, role: TeamRole) => call(actor, 'PUT', `/teams/${teamId}/members/${userId}`, { role })
  const setProject = (actor: User, teamId: string, projectId: string, userId: string, role: ProjectRole) => call(actor, 'PUT', `/teams/${teamId}/projects/${projectId}/members/${userId}`, { role })
  const revokeTeam = (actor: User, teamId: string, userId: string) => call(actor, 'DELETE', `/teams/${teamId}/members/${userId}`)
  const revokeProject = (actor: User, teamId: string, projectId: string, userId: string) => call(actor, 'DELETE', `/teams/${teamId}/projects/${projectId}/members/${userId}`)
  return { service, call, createTeam, createProject, setTeam, setProject, revokeTeam, revokeProject }
}
afterEach(async () => { for (const { root, service } of resources.splice(0)) { await service.close(); await rm(root, { recursive: true, force: true }) } })

const private404 = { error: { code: 'not_found', message: 'Resource not found' } }

describe('team membership, project grants and tenant authorization', () => {
  it('derives the actor from authentication and gives no automatic private-project access to team administrators', async () => {
    const ws = await workspace()
    expect((await ws.call(null, 'GET', '/teams')).status).toBe(401)
    expect((await ws.call('alice', 'POST', '/teams', { name: 'Invalid', userId: 'bob', role: 'owner' })).status).toBe(400)
    const team = await ws.createTeam('alice')
    expect(team.createdBy).toBe('alice')
    const project = await ws.createProject('alice', team.id)
    expect(project.teamId).toBe(team.id)
    expect(ProjectMemberResponseSchema.parse((await ws.setProject('alice', team.id, project.id, 'alice', 'owner')).body).member.role).toBe('owner')
    expect(TeamMemberResponseSchema.parse((await ws.setTeam('alice', team.id, 'bob', 'admin')).body).member.role).toBe('admin')
    expect((await ws.setTeam('bob', team.id, 'carol', 'member')).status).toBe(200)
    expect(TeamListResponseSchema.parse((await ws.call('carol', 'GET', '/teams')).body).teams).toEqual([team])
    expect(TeamMembersResponseSchema.parse((await ws.call('carol', 'GET', `/teams/${team.id}/members`)).body).members).toHaveLength(3)
    expect((await ws.call('carol', 'POST', `/teams/${team.id}/projects`, { name: 'Denied' })).status).toBe(403)
    expect(ProjectListResponseSchema.parse((await ws.call('bob', 'GET', `/teams/${team.id}/projects`)).body).projects).toEqual([])
    const inaccessible = await ws.call('bob', 'GET', `/teams/${team.id}/projects/${project.id}`)
    expect(inaccessible).toEqual({ status: 404, body: private404 })
    expect(await ws.setProject('bob', team.id, project.id, 'bob', 'owner')).toEqual({ status: 404, body: private404 })
    expect(await ws.call('bob', 'GET', `/teams/${team.id}/projects/${project.id}/members`)).toEqual({ status: 404, body: private404 })
    const adminProject = await ws.createProject('bob', team.id, 'Admin owned project')
    expect(ProjectListResponseSchema.parse((await ws.call('bob', 'GET', `/teams/${team.id}/projects`)).body).projects).toEqual([adminProject])
    // Even the owner of the team has no implicit access to other members' private project.
    expect(await ws.call('alice', 'GET', `/teams/${team.id}/projects/${adminProject.id}`)).toEqual({ status: 404, body: private404 })
    expect(await ws.setTeam('bob', team.id, 'bob', 'owner')).toMatchObject({ status: 403 })
    expect(await ws.setTeam('bob', team.id, 'alice', 'member')).toMatchObject({ status: 403 })
  })

  it('denies guessed team/project IDs and indirect access through another team', async () => {
    const ws = await workspace()
    const a = await ws.createTeam('alice', 'Team A'), b = await ws.createTeam('bob', 'Team B')
    const pa = await ws.createProject('alice', a.id), pb = await ws.createProject('bob', b.id)
    expect(await ws.call('bob', 'GET', `/teams/${a.id}/members`)).toEqual({ status: 404, body: private404 })
    expect(await ws.call('bob', 'GET', `/teams/${a.id}/projects`)).toEqual({ status: 404, body: private404 })
    expect(await ws.call('alice', 'GET', `/teams/${a.id}/projects/${pb.id}`)).toEqual({ status: 404, body: private404 })
    expect(await ws.setProject('alice', a.id, pa.id, 'bob', 'viewer')).toEqual({ status: 404, body: private404 })
    await ws.setTeam('alice', a.id, 'bob', 'member')
    await ws.setTeam('bob', b.id, 'alice', 'member')
    await ws.setProject('alice', a.id, pa.id, 'bob', 'viewer')
    expect(await ws.call('bob', 'GET', `/teams/${b.id}/projects/${pa.id}`)).toEqual({ status: 404, body: private404 })
    expect(await ws.revokeProject('bob', b.id, pa.id, 'alice')).toEqual({ status: 404, body: private404 })
    expect(await ws.call('bob', 'GET', `/teams/${a.id}/projects/${pa.id}`)).toMatchObject({ status: 200, body: { project: pa } })
    expect(() => requireProjectRole(ws.service.db, 'bob', b.id, pa.id, ['viewer'])).toThrow('Resource not found')
    expect(() => getAuthorizedProject(ws.service.db, 'alice', a.id, pb.id)).toThrow('Resource not found')
  })

  it('enforces all four project roles independently and checks changes/revocations immediately', async () => {
    const ws = await workspace()
    const team = await ws.createTeam('alice'), project = await ws.createProject('alice', team.id)
    for (const [userId, role] of [['bob', 'contributor'], ['carol', 'reviewer'], ['dan', 'viewer']] as const) {
      expect((await ws.setTeam('alice', team.id, userId, 'member')).status).toBe(200)
      expect(ProjectMemberResponseSchema.parse((await ws.setProject('alice', team.id, project.id, userId, role)).body).member.role).toBe(role)
      expect(requireProjectRole(ws.service.db, userId, team.id, project.id, ['owner','contributor','reviewer','viewer']).role).toBe(role)
      expect(await ws.setProject(userId, team.id, project.id, userId, 'owner')).toMatchObject({ status: 403 })
    }
    expect(ProjectMembersResponseSchema.parse((await ws.call('dan','GET',`/teams/${team.id}/projects/${project.id}/members`)).body).members).toHaveLength(4)
    expect(requireProjectRole(ws.service.db, 'bob', team.id, project.id, ['owner','contributor']).role).toBe('contributor')
    expect(() => requireProjectRole(ws.service.db, 'carol', team.id, project.id, ['owner','contributor'])).toThrow('permission')
    expect(() => requireProjectRole(ws.service.db, 'bob', team.id, project.id, ['owner','reviewer'])).toThrow('permission')
    expect(requireProjectRole(ws.service.db, 'carol', team.id, project.id, ['owner','reviewer']).role).toBe('reviewer')
    expect((await ws.setProject('alice', team.id, project.id, 'bob', 'viewer')).status).toBe(200)
    expect(() => requireProjectRole(ws.service.db, 'bob', team.id, project.id, ['contributor'])).toThrow('permission')
    expect((await ws.revokeProject('alice', team.id, project.id, 'bob')).status).toBe(200)
    expect(await ws.call('bob', 'GET', `/teams/${team.id}/projects/${project.id}`)).toEqual({ status: 404, body: private404 })
    expect(ProjectListResponseSchema.parse((await ws.call('bob','GET',`/teams/${team.id}/projects`)).body).projects).toEqual([])
    expect(TeamListResponseSchema.parse((await ws.call('bob', 'GET', '/teams')).body).teams).toEqual([team])
    expect((await ws.setProject('alice', team.id, project.id, 'bob', 'reviewer')).status).toBe(200)
    expect((await ws.revokeTeam('alice', team.id, 'bob')).status).toBe(200)
    expect(ws.service.db.sqlite.prepare('SELECT 1 FROM project_memberships WHERE team_id=? AND project_id=? AND user_id=?').get(team.id, project.id, 'bob')).toBeUndefined()
    expect(await ws.call('bob', 'GET', `/teams/${team.id}/projects/${project.id}`)).toEqual({ status: 404, body: private404 })
    // Reinstating a team membership does not silently reinstate revoked project grants.
    expect((await ws.setTeam('alice', team.id, 'bob', 'member')).status).toBe(200)
    expect(await ws.call('bob', 'GET', `/teams/${team.id}/projects/${project.id}`)).toEqual({ status: 404, body: private404 })
  })

  it('protects the last active owner at team and project scope and does not leak a private project in conflicts', async () => {
    const ws = await workspace()
    const team = await ws.createTeam('alice'), project = await ws.createProject('alice', team.id, 'Secret name fixture')
    expect(await ws.setTeam('alice', team.id, 'alice', 'member')).toMatchObject({ status: 409, body: { error: { code: 'last_owner' } } })
    expect(await ws.revokeProject('alice', team.id, project.id, 'alice')).toMatchObject({ status: 409 })
    await ws.setTeam('alice', team.id, 'bob', 'owner')
    const blocked = await ws.revokeTeam('bob', team.id, 'alice')
    expect(blocked).toMatchObject({ status: 409, body: { error: { code: 'last_owner' } } })
    expect(JSON.stringify(blocked.body)).not.toContain(project.name)
    expect(JSON.stringify(blocked.body)).not.toContain(project.id)
    expect(getAuthorizedProject(ws.service.db, 'alice', team.id, project.id)).toEqual(project)
    await ws.setProject('alice', team.id, project.id, 'bob', 'owner')
    // Both cannot relinquish ownership concurrently.
    const results = await Promise.all([ws.revokeProject('alice', team.id, project.id, 'alice'), ws.revokeProject('bob', team.id, project.id, 'bob')])
    expect(results.map(r => r.status).sort()).toEqual([200, 409])
    const remaining = ws.service.db.sqlite.prepare("SELECT user_id FROM project_memberships WHERE team_id=? AND project_id=? AND role='owner'").all(team.id, project.id)
    expect(remaining).toHaveLength(1)
    const survivor = remaining[0].user_id as 'bob' | 'alice'
    const other = survivor === 'alice' ? 'bob' : 'alice'
    expect((await ws.revokeTeam(survivor, team.id, other)).status).toBe(200)
    expect((await ws.revokeTeam(survivor, team.id, survivor)).status).toBe(409)
    expect(getAuthorizedProject(ws.service.db, survivor, team.id, project.id)).toEqual(project)
  })

  it('does not count an inactive identity as an active remaining owner or grant access to unprovisioned identities', async () => {
    const ws = await workspace()
    const team = await ws.createTeam('alice'), project = await ws.createProject('alice', team.id)
    expect((await ws.setTeam('alice', team.id, 'unknown-fixture', 'member')).status).toBe(400)
    await ws.setTeam('alice', team.id, 'bob', 'owner')
    await ws.setProject('alice', team.id, project.id, 'bob', 'owner')
    ws.service.db.sqlite.prepare('UPDATE team_auth_devices SET revoked=1 WHERE user_id=?').run('bob')
    expect((await ws.call('bob','GET','/teams')).status).toBe(401)
    expect(await ws.revokeTeam('alice', team.id, 'alice')).toMatchObject({ status: 409 })
    expect(await ws.revokeProject('alice', team.id, project.id, 'alice')).toMatchObject({ status: 409 })
    expect(() => requireProjectRole(ws.service.db, 'bob', team.id, project.id, ['owner'])).toThrow('Resource not found')
    expect(await ws.setProject('alice', team.id, project.id, 'bob', 'contributor')).toMatchObject({ status: 404 })
  })

  it('commits membership and metadata-only audit atomically, with idempotent same-role grants', async () => {
    const ws = await workspace()
    const team = await ws.createTeam('alice', 'Sensitive team name fixture')
    const project = await ws.createProject('alice', team.id, 'Sensitive project title fixture')
    await ws.setTeam('alice', team.id, 'bob', 'member')
    await ws.setProject('alice', team.id, project.id, 'bob', 'viewer')
    const auditBefore = ws.service.db.sqlite.prepare('SELECT * FROM membership_audit').all()
    expect(auditBefore).toHaveLength(4)
    expect(JSON.stringify(auditBefore)).not.toContain(team.name)
    expect(JSON.stringify(auditBefore)).not.toContain(project.name)
    expect(JSON.stringify(auditBefore)).not.toContain(devDevices[0].token)
    expect(auditBefore.map(row => row.event)).toEqual(['team-created','project-created','team-role-granted','project-role-granted'])
    // Exact same role is idempotent; a denied request cannot append a success audit.
    expect((await ws.setProject('alice', team.id, project.id, 'bob', 'viewer')).status).toBe(200)
    expect((await ws.setProject('bob', team.id, project.id, 'bob', 'owner')).status).toBe(403)
    expect(ws.service.db.sqlite.prepare('SELECT * FROM membership_audit').all()).toHaveLength(4)
    // A failed audit insert cannot leave an unaudited role change committed.
    ws.service.db.sqlite.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON membership_audit BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;")
    const failed = await ws.setProject('alice', team.id, project.id, 'bob', 'reviewer')
    expect(failed).toMatchObject({ status: 500 })
    expect(requireProjectRole(ws.service.db, 'bob', team.id, project.id, ['viewer']).role).toBe('viewer')
    expect(ws.service.db.sqlite.prepare('SELECT * FROM membership_audit').all()).toHaveLength(4)
    ws.service.db.sqlite.exec('DROP TRIGGER fail_audit')
    expect(await ws.revokeTeam('alice', team.id, 'bob')).toMatchObject({ status: 200 })
    const auditAfter = ws.service.db.sqlite.prepare('SELECT event,project_id,subject_user_id FROM membership_audit').all()
    expect(auditAfter.slice(-2)).toEqual([{ event: 'project-role-revoked', project_id: project.id, subject_user_id: 'bob' }, { event: 'team-role-revoked', project_id: null, subject_user_id: 'bob' }])
  })
})
