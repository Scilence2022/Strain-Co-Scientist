import { describe, expect, it } from 'vitest'
import {
  canReadProjectDraft, canProjectAction, canTeamAction, CreateTeamRequestSchema, CreateProjectRequestSchema,
  ProjectMemberSchema, TeamActorSchema, ProjectDraftSchema, ProjectRevisionSchema, UploadDraftRequestSchema,
  PublishRevisionRequestSchema, PackageReceiptSchema, SetProjectMemberRequestSchema, SetTeamMemberRequestSchema,
  MAX_TEAM_PACKAGE_BYTES, type ProjectAction, type ProjectRole, type TeamAction, type TeamRole
} from '../src/shared/teamWorkspace'

const receipt = {
  packageId: 'ca6be28d-aeb5-4457-bb7d-66de4523cd7e', originProjectId: 'source-fixture',
  revisionId: 'a'.repeat(64), sha256: 'b'.repeat(64), bytes: 42
}
const draft = { id: 'draft-fixture', teamId: 'team-fixture', projectId: 'project-fixture',
  baseRevision: null, createdAt: 1, createdBy: 'contributor-fixture', operationId: 'operation-fixture',
  receipt, revision: 1, status: 'draft', publishedRevisionId: null }
const revision = { id: 'revision-fixture', teamId: draft.teamId, projectId: draft.projectId,
  parentRevisionId: null, sequence: 1, createdAt: 2, createdBy: 'reviewer-fixture', operationId: 'publish-fixture', receipt }

const teams: TeamRole[] = ['owner', 'admin', 'member']
const actions: ProjectAction[] = ['read', 'readDraft', 'uploadDraft', 'review', 'publish', 'manageMembers']
const allowed: Record<ProjectRole, ProjectAction[]> = {
  owner: actions, contributor: ['read', 'readDraft', 'uploadDraft'], reviewer: ['read', 'readDraft', 'review', 'publish'], viewer: ['read']
}

describe('Team Workspace role contract', () => {
  it('requires both active grants, with no implicit team-admin access to a private project', () => {
    for (const role of teams) {
      for (const action of actions) expect(canProjectAction(role, null, action)).toBe(false)
      for (const [projectRole, granted] of Object.entries(allowed)) {
        for (const action of actions) expect(canProjectAction(role, projectRole, action)).toBe(granted.includes(action))
      }
    }
    for (const action of actions) {
      expect(canProjectAction(null, 'owner', action)).toBe(false)
      expect(canProjectAction('revoked', 'owner', action)).toBe(false)
      expect(canProjectAction('owner', 'admin', action)).toBe(false)
    }
    expect(canProjectAction('owner', 'owner', 'remoteExecute' as ProjectAction)).toBe(false)
  })
  it('separates team management and project membership', () => {
    for (const role of teams) expect(canTeamAction(role, 'read')).toBe(true)
    for (const action of ['manageMembers', 'createProject'] as TeamAction[]) {
      expect(canTeamAction('owner', action)).toBe(true)
      expect(canTeamAction('admin', action)).toBe(true)
      expect(canTeamAction('member', action)).toBe(false)
      expect(canTeamAction(undefined, action)).toBe(false)
    }
    expect(canTeamAction('owner', 'unrecognized' as TeamAction)).toBe(false)
  })
  it('does not allow one contributor to read another draft or publish their own draft', () => {
    expect(canReadProjectDraft('member', 'contributor', draft.createdBy, draft)).toBe(true)
    expect(canReadProjectDraft('member', 'contributor', 'another-person', draft)).toBe(false)
    expect(canReadProjectDraft('member', 'reviewer', 'reviewer-fixture', draft)).toBe(true)
    expect(canReadProjectDraft('owner', 'owner', 'owner-fixture', draft)).toBe(true)
    expect(canReadProjectDraft('owner', 'viewer', draft.createdBy, draft)).toBe(false)
    expect(canReadProjectDraft(null, 'owner', 'owner-fixture', draft)).toBe(false)
    expect(canReadProjectDraft('owner', 'owner', '', draft)).toBe(false)
    expect(canProjectAction('owner', 'contributor', 'publish')).toBe(false)
  })
})

describe('Team Workspace transport contract', () => {
  it('rejects caller-controlled identity, timestamps and roles on strict create/publish DTOs', () => {
    expect(CreateTeamRequestSchema.parse({ name: ' Example ' })).toEqual({ name: 'Example' })
    expect(CreateProjectRequestSchema.safeParse({ name: 'Example', id: 'sender-local-id' }).success).toBe(false)
    expect(CreateTeamRequestSchema.safeParse({ name: 'Example', createdBy: 'other-user' }).success).toBe(false)
    expect(TeamActorSchema.safeParse({ userId: 'actor', deviceId: 'device', role: 'owner' }).success).toBe(false)
    expect(ProjectMemberSchema.safeParse({ teamId: 't', projectId: '../p', userId: 'u', role: 'owner' }).success).toBe(false)
    expect(SetTeamMemberRequestSchema.safeParse({ role: 'reviewer' }).success).toBe(false)
    expect(SetProjectMemberRequestSchema.safeParse({ role: 'admin' }).success).toBe(false)
    const validPublish = { baseRevision: null, operationId: 'publish-fixture', expectedRevision: 1, reviewed: true }
    expect(PublishRevisionRequestSchema.safeParse(validPublish).success).toBe(true)
    expect(PublishRevisionRequestSchema.safeParse({ ...validPublish, createdBy: 'owner' }).success).toBe(false)
    expect(PublishRevisionRequestSchema.safeParse({ ...validPublish, reviewed: false }).success).toBe(false)
    expect(PublishRevisionRequestSchema.safeParse({ ...validPublish, expectedRevision: 2 }).success).toBe(false)
  })
  it('requires explicit reviewed upload, immutable operation identity, and bounded receipts', () => {
    const upload = { baseRevision: null, operationId: 'upload-fixture', package: 'opaque archived bytes', reviewed: true }
    expect(UploadDraftRequestSchema.safeParse(upload).success).toBe(true)
    expect(UploadDraftRequestSchema.safeParse({ ...upload, reviewed: false }).success).toBe(false)
    expect(UploadDraftRequestSchema.safeParse({ ...upload, operationId: '' }).success).toBe(false)
    expect(UploadDraftRequestSchema.safeParse({ ...upload, baseRevision: '../../invalid' }).success).toBe(false)
    expect(UploadDraftRequestSchema.safeParse({ ...upload, receipt }).success).toBe(false)
    expect(PackageReceiptSchema.safeParse(receipt).success).toBe(true)
    expect(PackageReceiptSchema.safeParse({ ...receipt, sha256: 'not-digest' }).success).toBe(false)
    expect(PackageReceiptSchema.safeParse({ ...receipt, bytes: MAX_TEAM_PACKAGE_BYTES + 1 }).success).toBe(false)
  })
  it('validates the separate immutable draft and published revision contracts', () => {
    expect(ProjectDraftSchema.safeParse(draft).success).toBe(true)
    expect(ProjectDraftSchema.safeParse({ ...draft, status: 'published' }).success).toBe(false)
    expect(ProjectDraftSchema.safeParse({ ...draft, status: 'published', publishedRevisionId: revision.id }).success).toBe(true)
    expect(ProjectDraftSchema.safeParse({ ...draft, publishedRevisionId: revision.id }).success).toBe(false)
    expect(ProjectRevisionSchema.safeParse(revision).success).toBe(true)
    expect(ProjectRevisionSchema.safeParse({ ...revision, sequence: 2, parentRevisionId: null }).success).toBe(false)
    expect(ProjectRevisionSchema.safeParse({ ...revision, sequence: 2, parentRevisionId: 'previous' }).success).toBe(true)
    expect(ProjectRevisionSchema.safeParse({ ...revision, folderPath: '/local/private' }).success).toBe(false)
  })
})
