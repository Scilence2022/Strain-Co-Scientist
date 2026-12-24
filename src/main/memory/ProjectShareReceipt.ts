import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

// A local-only receipt. It is never part of an incoming share payload.
export const SHARE_RECEIPT_PATH = 'data/.sfproj-origin.json'
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const identifier = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/)
export const shareReceiptSchema = z.object({
  originProjectId: identifier, revisionId: identifier, packageId: identifier,
  manifestSha256: digest,
  status: z.enum(['pending', 'complete']), importedAt: z.number().finite().nonnegative(),
  includedCategories: z.array(z.string().max(100)).max(20).optional(),
  omissions: z.array(z.string().max(100)).max(20).optional(),
  selectedFileCount: z.number().int().nonnegative().optional(),
  omissionCounts: z.object({
    conversations: z.number().int().nonnegative(), messages: z.number().int().nonnegative(),
    literatureAttachments: z.number().int().nonnegative(), managedFiles: z.number().int().nonnegative().nullable()
  }).optional(),
  historicalProposalsDiscarded: z.number().int().nonnegative().optional(),
  unavailableSelections: z.number().int().nonnegative().optional()
})
export type ProjectShareReceipt = z.infer<typeof shareReceiptSchema>

/** Absence is normal for pre-share projects; a damaged receipt is incomplete. */
export function readProjectShareReceipt(directory: string): ProjectShareReceipt | null | 'invalid' {
  const path = join(directory, SHARE_RECEIPT_PATH)
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 || realpathSync(path) !== path) return 'invalid'
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size) return 'invalid'
      const bytes = Buffer.alloc(4097)
      const count = readSync(fd, bytes, 0, bytes.length, 0)
      if (count !== opened.size || fstatSync(fd).size !== opened.size) return 'invalid'
      const parsed = shareReceiptSchema.safeParse(JSON.parse(bytes.subarray(0, count).toString('utf8')))
      return parsed.success ? parsed.data : 'invalid'
    } finally { closeSync(fd) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    return 'invalid'
  }
}
