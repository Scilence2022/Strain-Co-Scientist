import { z } from 'zod'
import type { AttachProjectFolderResult } from './ipc'
import {
  TeamIdentifierSchema, TeamRoleSchema, ProjectRoleSchema, TeamActorSchema, TeamSchema, TeamProjectSchema,
  TeamMemberSchema, ProjectMemberSchema, PackageReceiptSchema, ProjectDraftSchema, ProjectRevisionSchema,
  type TeamActor, type Team, type TeamProject, type TeamMember, type ProjectMember,
  type ProjectDraft, type ProjectRevision, type PackageReceipt
} from './teamWorkspace'

/** Renderer IPC projection: only T0 protocol DTOs, no package or credential fields. */
export {
  TeamIdentifierSchema as TeamClientId, TeamRoleSchema as TeamClientRole, ProjectRoleSchema as ProjectClientRole,
  TeamActorSchema as TeamClientActorSchema, TeamSchema as TeamClientTeamSchema,
  TeamProjectSchema as TeamClientProjectSchema, TeamMemberSchema as TeamClientMemberSchema,
  ProjectMemberSchema as ProjectClientMemberSchema, PackageReceiptSchema as TeamClientReceiptSchema,
  ProjectDraftSchema as TeamClientDraftSchema, ProjectRevisionSchema as TeamClientRevisionSchema
}
export type TeamClientActor = TeamActor
export type TeamClientTeam = Team
export type TeamClientProject = TeamProject
export type TeamClientMember = TeamMember
export type ProjectClientMember = ProjectMember
export type TeamClientDraft = ProjectDraft
export type TeamClientRevision = ProjectRevision
export type TeamClientReceipt = PackageReceipt
export interface TeamClientConnection { origin: string; actor: TeamClientActor }
export interface TeamClientResult<T = undefined> {
  ok: boolean
  cancelled?: boolean
  value?: T
  /** Stable locally-produced error category, never an untrusted response body. */
  code?: string
}
export type TeamImportResult = AttachProjectFolderResult & { code?: string }
export const TeamConnectSchema = z.strictObject({
  url: z.string().max(80),
  // Header-safe token, supplied by user; never shared with the renderer after
  // connect. Main process additionally enforces the approved loopback origin.
  token: z.string().min(32).max(256).regex(/^[A-Za-z0-9_-]+$/)
})
