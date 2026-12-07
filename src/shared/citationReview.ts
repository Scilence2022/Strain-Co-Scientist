import { z } from 'zod'
import { PROVIDER_IDS } from './providers'

export const CITATION_REVIEWER_LIMIT = 8
export const CITATION_REVIEW_FIELDS = ['title', 'firstAuthor', 'year'] as const
export const CITATION_VERDICTS = ['match', 'different', 'uncertain'] as const

export const citationReviewersSchema = z.array(z.object({
  model: z.object({
    provider: z.enum(PROVIDER_IDS as [(typeof PROVIDER_IDS)[number], ...(typeof PROVIDER_IDS)[number][]]),
    profileId: z.string().uuid().optional(),
    model: z.string().trim().min(1).max(300)
  }),
  weight: z.number().finite().min(0.1).max(100)
})).max(CITATION_REVIEWER_LIMIT)

export const doiSchema = z.string().trim().max(300)
  .transform((doi) => doi.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, ''))
  .pipe(z.string().regex(/^10\.\d{4,9}\/\S+$/i))

export const citationReviewInputSchema = z.object({
  citation: z.object({
    doi: doiSchema,
    title: z.string().trim().min(1).max(1000),
    firstAuthor: z.string().trim().min(1).max(300).optional(),
    year: z.number().int().min(1000).max(9999).optional()
  }),
  reviewers: citationReviewersSchema.min(1)
})

export const citationJudgmentsSchema = z.object({
  title: z.enum(CITATION_VERDICTS),
  firstAuthor: z.enum(CITATION_VERDICTS),
  year: z.enum(CITATION_VERDICTS)
})

export type CitationReviewInput = z.infer<typeof citationReviewInputSchema>
export type CitationReviewer = z.infer<typeof citationReviewersSchema>[number]
export type CitationReviewField = typeof CITATION_REVIEW_FIELDS[number]
export type CitationVerdict = typeof CITATION_VERDICTS[number]
export type CitationJudgments = z.infer<typeof citationJudgmentsSchema>

export type CitationSource = {
  doi: string
  title?: string
  firstAuthor?: string
  years: number[]
  venue?: string
  publicationType?: string
}

export type CitationReviewOutcome = CitationReviewer & (
  { judgments: CitationJudgments } |
  { error: 'provider-disabled' | 'invalid-response' | 'request-failed' }
)

export type CitationReviewResult =
  | { status: 'not-found' | 'lookup-failed' }
  | {
    status: 'reviewed'
    citation: CitationReviewInput['citation']
    source: CitationSource
    outcomes: CitationReviewOutcome[]
    weights: Record<CitationReviewField, Record<CitationVerdict, number>>
    completedWeight: number
    totalWeight: number
  }
