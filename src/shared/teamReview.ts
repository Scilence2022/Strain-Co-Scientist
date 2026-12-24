import { z } from 'zod'
import { TeamIdentifierSchema } from './teamWorkspace'

const text = z.string().trim().min(1).max(2000).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
export const TeamCommentRequestSchema = z.strictObject({ operationId: TeamIdentifierSchema, text, confirmed: z.literal(true) })
export const TeamReviewRequestSchema = z.strictObject({
  operationId: TeamIdentifierSchema, text,
  decision: z.enum(['approve', 'request-changes', 'note']),
  expectedRevision: z.literal(1), baseRevision: TeamIdentifierSchema.nullable(), confirmed: z.literal(true)
})
export const TeamDiscussionEntrySchema = z.strictObject({
  id: TeamIdentifierSchema, teamId: TeamIdentifierSchema, projectId: TeamIdentifierSchema,
  targetType: z.enum(['draft','revision']), targetId: TeamIdentifierSchema,
  createdBy: TeamIdentifierSchema, createdAt: z.number().int().nonnegative(),
  operationId: TeamIdentifierSchema, text,
  kind: z.enum(['comment','review']), decision: z.enum(['approve','request-changes','note']).nullable(),
  baseRevision: TeamIdentifierSchema.nullable()
})
export type TeamDiscussionEntry = z.infer<typeof TeamDiscussionEntrySchema>
