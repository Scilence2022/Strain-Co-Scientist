import { z } from 'zod'

/** Team transport metadata only. Local execution, credentials and project paths are not part of this protocol. */
export const TEAM_API_PREFIX = '/api/v1'
export const TEAM_PROTOCOL_VERSION = 1 as const
/** Mirrors the offline share format's bounded JSON envelope. Actual UTF-8 bytes must also be checked by the server. */
export const MAX_TEAM_PACKAGE_BYTES = Math.ceil(100 * 1024 * 1024 * 4 / 3) + 4 * 1024 * 1024

export const TeamIdentifierSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/, 'Invalid identifier')
const name = z.string().trim().min(1).max(200)
const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const digest = z.string().regex(/^[a-f0-9]{64}$/, 'Invalid SHA-256 digest')

export const TeamRoleSchema = z.enum(['owner', 'admin', 'member'])
export const ProjectRoleSchema = z.enum(['owner', 'contributor', 'reviewer', 'viewer'])
export type TeamRole = z.infer<typeof TeamRoleSchema>
export type ProjectRole = z.infer<typeof ProjectRoleSchema>

/** Trusted authentication adapter result; never parsed from a caller-provided role or identity field. */
export const TeamActorSchema = z.strictObject({ userId: TeamIdentifierSchema, deviceId: TeamIdentifierSchema })
export type TeamActor = z.infer<typeof TeamActorSchema>

export const TeamSchema = z.strictObject({
  id: TeamIdentifierSchema, name, createdAt: timestamp, createdBy: TeamIdentifierSchema
})
export type Team = z.infer<typeof TeamSchema>
export const TeamMemberSchema = z.strictObject({ teamId: TeamIdentifierSchema, userId: TeamIdentifierSchema, role: TeamRoleSchema })
export type TeamMember = z.infer<typeof TeamMemberSchema>
/** The ID is allocated by the team service and is unrelated to the local package's origin ID. */
export const TeamProjectSchema = TeamSchema.extend({ teamId: TeamIdentifierSchema })
export type TeamProject = z.infer<typeof TeamProjectSchema>
export const ProjectMemberSchema = z.strictObject({
  teamId: TeamIdentifierSchema, projectId: TeamIdentifierSchema, userId: TeamIdentifierSchema, role: ProjectRoleSchema
})
export type ProjectMember = z.infer<typeof ProjectMemberSchema>

/** Caller can request a name or membership role only: never assign their own server ID, owner or timestamp. */
export const CreateTeamRequestSchema = z.strictObject({ name })
export const CreateProjectRequestSchema = z.strictObject({ name })
export const SetTeamMemberRequestSchema = z.strictObject({ role: TeamRoleSchema })
export const SetProjectMemberRequestSchema = z.strictObject({ role: ProjectRoleSchema })
export type CreateTeamRequest = z.infer<typeof CreateTeamRequestSchema>
export type CreateProjectRequest = z.infer<typeof CreateProjectRequestSchema>
export type SetTeamMemberRequest = z.infer<typeof SetTeamMemberRequestSchema>
export type SetProjectMemberRequest = z.infer<typeof SetProjectMemberRequestSchema>

/** A verified receipt, calculated by the server from the exact UTF-8 .sfproj bytes. */
export const PackageReceiptSchema = z.strictObject({
  packageId: z.uuid(), originProjectId: TeamIdentifierSchema,
  /** The offline package content digest, NOT the server revision ID. */
  revisionId: digest, sha256: digest, bytes: z.number().int().positive().max(MAX_TEAM_PACKAGE_BYTES)
})
export type PackageReceipt = z.infer<typeof PackageReceiptSchema>

export const ProjectDraftSchema = z.strictObject({
  id: TeamIdentifierSchema, teamId: TeamIdentifierSchema, projectId: TeamIdentifierSchema,
  /** Current published server revision ID at upload, or null before any publication. */
  baseRevision: TeamIdentifierSchema.nullable(),
  createdAt: timestamp, createdBy: TeamIdentifierSchema, operationId: TeamIdentifierSchema,
  receipt: PackageReceiptSchema, revision: z.literal(1),
  status: z.enum(['draft', 'published']), publishedRevisionId: TeamIdentifierSchema.nullable()
}).refine((draft) => (draft.status === 'published') === (draft.publishedRevisionId !== null), {
  path: ['publishedRevisionId'], message: 'Draft publication status and revision ID must agree'
})
export type ProjectDraft = z.infer<typeof ProjectDraftSchema>
export const ProjectRevisionSchema = z.strictObject({
  id: TeamIdentifierSchema, teamId: TeamIdentifierSchema, projectId: TeamIdentifierSchema,
  parentRevisionId: TeamIdentifierSchema.nullable(), sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  createdAt: timestamp, createdBy: TeamIdentifierSchema, operationId: TeamIdentifierSchema,
  receipt: PackageReceiptSchema
}).refine((revision) => (revision.sequence === 1) === (revision.parentRevisionId === null), {
  path: ['parentRevisionId'], message: 'Only the initial published revision has no parent'
})
export type ProjectRevision = z.infer<typeof ProjectRevisionSchema>

/** An immutable upload, not publication. Replays must match identity, resource, base and bytes. */
export const UploadDraftRequestSchema = z.strictObject({
  baseRevision: TeamIdentifierSchema.nullable(), operationId: TeamIdentifierSchema,
  package: z.string().min(1).max(MAX_TEAM_PACKAGE_BYTES), reviewed: z.literal(true)
})
export type UploadDraftRequest = z.infer<typeof UploadDraftRequestSchema>
/** Compare-and-set both published head and immutable draft revision, after explicit reviewer/owner approval. */
export const PublishRevisionRequestSchema = z.strictObject({
  baseRevision: TeamIdentifierSchema.nullable(), operationId: TeamIdentifierSchema,
  expectedRevision: z.literal(1), reviewed: z.literal(true)
})
export type PublishRevisionRequest = z.infer<typeof PublishRevisionRequestSchema>

export const TeamListResponseSchema = z.strictObject({ teams: z.array(TeamSchema) })
export const TeamResponseSchema = z.strictObject({ team: TeamSchema })
export const TeamMembersResponseSchema = z.strictObject({ members: z.array(TeamMemberSchema) })
export const TeamMemberResponseSchema = z.strictObject({ member: TeamMemberSchema })
export const ProjectListResponseSchema = z.strictObject({ projects: z.array(TeamProjectSchema) })
export const ProjectResponseSchema = z.strictObject({ project: TeamProjectSchema })
export const ProjectMembersResponseSchema = z.strictObject({ members: z.array(ProjectMemberSchema) })
export const ProjectMemberResponseSchema = z.strictObject({ member: ProjectMemberSchema })
export const DraftListResponseSchema = z.strictObject({ drafts: z.array(ProjectDraftSchema) })
export const DraftResponseSchema = z.strictObject({ draft: ProjectDraftSchema })
export const RevisionListResponseSchema = z.strictObject({ revisions: z.array(ProjectRevisionSchema) })
export const RevisionResponseSchema = z.strictObject({ revision: ProjectRevisionSchema })
export const DraftPackageResponseSchema = z.strictObject({ draft: ProjectDraftSchema, package: z.string().min(1).max(MAX_TEAM_PACKAGE_BYTES) })
export const RevisionPackageResponseSchema = z.strictObject({ revision: ProjectRevisionSchema, package: z.string().min(1).max(MAX_TEAM_PACKAGE_BYTES) })

export type TeamAction = 'read' | 'createProject' | 'manageMembers'
export type ProjectAction = 'read' | 'readDraft' | 'uploadDraft' | 'review' | 'publish' | 'manageMembers'

/** Roles must be current, server-derived grants for the requested team. Unknown/absent roles or actions deny. */
export function canTeamAction(role: unknown, action: TeamAction): boolean {
  if (!TeamRoleSchema.safeParse(role).success) return false
  switch (action) {
    case 'read': return true
    case 'createProject':
    case 'manageMembers': return role === 'owner' || role === 'admin'
    default: return false
  }
}

/** A team owner/admin is NOT a project member by implication. Both grants must be current and resource-specific. */
export function canProjectAction(teamRole: unknown, projectRole: unknown, action: ProjectAction): boolean {
  if (!TeamRoleSchema.safeParse(teamRole).success || !ProjectRoleSchema.safeParse(projectRole).success) return false
  switch (action) {
    case 'read': return true
    case 'readDraft': return projectRole !== 'viewer'
    case 'uploadDraft': return projectRole === 'owner' || projectRole === 'contributor'
    case 'review':
    case 'publish': return projectRole === 'owner' || projectRole === 'reviewer'
    case 'manageMembers': return projectRole === 'owner'
    default: return false
  }
}

/** Call after the server has verified that the draft belongs to the requested team/project.
 * Contributors may see their own drafts, but not another contributor's unpublished content.
 */
export function canReadProjectDraft(teamRole: unknown, projectRole: unknown, actorId: unknown, draft: Pick<ProjectDraft, 'createdBy'>): boolean {
  if (!canProjectAction(teamRole, projectRole, 'readDraft') || !TeamIdentifierSchema.safeParse(actorId).success) return false
  return projectRole !== 'contributor' || draft.createdBy === actorId
}
