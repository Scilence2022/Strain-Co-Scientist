import { z } from 'zod'
import { doiSchema } from './citationReview'
import type { Campaign, CampaignSnapshot, HostContext } from './domain'
import { effectiveHost, inEngineeringScope, selectedPathway, type PathwayOption, type PlanSource } from './engineering'
import { hostDisplayName } from './hosts'
import { usesPathwayWorkflow } from './studyResearch'

export const literatureResearchStatusSchema = z.enum(['completed', 'deferred'])
export type LiteratureResearchStatus = z.infer<typeof literatureResearchStatusSchema>

export type LiteratureResearchScope = {
  status: LiteratureResearchStatus | 'pending'
  host: HostContext
  pathway: PathwayOption
  query: string
}

/** A study, or the project whose selected pathway its studies share. */
type ResearchSource = PlanSource & Pick<Campaign, 'productTarget' | 'literatureResearchByPathway'>

export function literatureResearch(source: ResearchSource): LiteratureResearchScope | { status: 'needs-host' | 'needs-pathway' } {
  const host = effectiveHost(source)
  if (host.preset === 'agnostic') return { status: 'needs-host' }
  const pathway = selectedPathway(source)
  if (!pathway) return { status: 'needs-pathway' }
  const projectStatus = source.literatureResearchByPathway?.[pathway.id]
  const status = projectStatus === 'completed' || projectStatus === 'deferred' ? projectStatus : 'pending'
  const query = [source.productTarget, hostDisplayName(host.preset, host.customName), pathway.title]
    .map((term) => term.trim()).filter(Boolean).join(' ').slice(0, 300)
  return { status, host, pathway, query }
}

export function shouldReviewLiterature({ campaign, designs }: CampaignSnapshot): boolean {
  return usesPathwayWorkflow(campaign.researchType) && campaign.status !== 'running' && literatureResearch(campaign).status === 'pending' &&
    (campaign.status === 'draft' || !designs.some((design) => inEngineeringScope(campaign, design)))
}

export const literatureQuerySchema = z.string().trim().min(1).max(300)
export const DEFAULT_LITERATURE_COLLECTION_LIMIT = 30
export const MAX_LITERATURE_COLLECTION_LIMIT = 100
export const LITERATURE_COLLECTION_LIMITS = [10, DEFAULT_LITERATURE_COLLECTION_LIMIT, 50, MAX_LITERATURE_COLLECTION_LIMIT] as const
export const literatureMetadataSchema = z.object({
  title: z.string().trim().min(1).max(1000),
  doi: doiSchema.optional(),
  firstAuthor: z.string().trim().min(1).max(300).optional(),
  year: z.number().int().min(1000).max(9999).optional(),
  url: z.string().trim().max(4096).refine((value) => {
    try {
      const url = new URL(value)
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
    } catch { return false }
  }, 'Enter an HTTP or HTTPS link').optional()
})
export const literatureEditSchema = literatureMetadataSchema.extend({
  fullText: z.string().trim().min(1).max(2_000_000).optional()
})
export const literatureCandidateSchema = literatureMetadataSchema.extend({
  key: z.string().min(1).max(304),
  fullTextId: z.string().regex(/^PMC\d{1,15}$/).optional()
})

export const literatureFormats = ['pdf', 'xml', 'txt', 'md'] as const
export type LiteratureFormat = typeof literatureFormats[number]
export type LiteratureMetadata = z.infer<typeof literatureMetadataSchema>
export type LiteratureEdit = z.infer<typeof literatureEditSchema>
export type LiteratureCandidate = z.infer<typeof literatureCandidateSchema>
export type LiteratureAttachment = {
  id: string
  name: string
  format: LiteratureFormat
}
export type LiteratureRecord = LiteratureMetadata & {
  id: string
  addedAt: number
  attachments: LiteratureAttachment[]
}
export type LiteratureCollection = {
  records: LiteratureRecord[]
  saved: number
  downloadFailed: number
}
export type LiteratureImport = {
  records: LiteratureRecord[]
  added: number
  updated: number
  duplicates: number
  unrecognized: number
  failed: number
}
export type LiteratureImportResult = LiteratureImport & { fullText: LiteratureFullTextStatus }
export type LiteraturePreview = { text: string; format: Exclude<LiteratureFormat, 'pdf'>; truncated: boolean }

/** A passage of an attached full text that matched a query, with the terms to highlight. */
export type LiteraturePassageHit = { fileId: string; name: string; passage: string; terms: string[] }
/** The best passages of one literature record for a full-text query. */
export type LiteraturePassageMatch = { recordId: string; hits: LiteraturePassageHit[] }
/** How many of a project's attachments carry searchable text. */
export type LiteratureFullTextStatus = { total: number; indexed: number; unreadable: number }
export type LiteratureFullTextResult = { matches: LiteraturePassageMatch[]; status: LiteratureFullTextStatus }
