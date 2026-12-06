import { afterEach, describe, expect, it, vi } from 'vitest'
import { citationReviewInputSchema, type CitationReviewInput, type CitationReviewer } from '@shared/citationReview'
import { DEFAULT_SETTINGS, type AppSettings, type LLMProvider } from '@shared/domain'
import { LlmRouter } from '@main/llm'
import { runCitationReview } from '@main/reference/citationReview'

const doi = '10.5555/12345678'
const citation = { doi, title: 'How readers interpret graphs', firstAuthor: 'Chen', year: 2020 }
const reviewer = (provider: LLMProvider, model: string, weight: number): CitationReviewer => ({ model: { provider, model }, weight })
const response = (text: string) => ({ text, model: 'review-model', usage: { inputTokens: 10, outputTokens: 10 } })

function settingsWithProviders(): AppSettings {
  const settings = structuredClone(DEFAULT_SETTINGS)
  settings.llm.providers.anthropic = { enabled: true, apiKey: 'test' }
  settings.llm.providers.openai = { enabled: true, apiKey: 'test' }
  settings.llm.providers.local = { enabled: false, apiKey: '' }
  return settings
}

function crossref(message: Record<string, unknown>) {
  const fetchMock = vi.fn(async () => Response.json({ message: { DOI: doi, ...message } }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => vi.unstubAllGlobals())

describe('citation review', () => {
  it('routes each worker to its configured provider and retains disagreement and failed review weight', async () => {
    const fetchMock = crossref({
      title: [citation.title], author: [{ family: 'Chen' }],
      published: { 'date-parts': [[2021]] }, 'published-online': { 'date-parts': [[2020]] },
      type: 'journal-article', 'container-title': ['Graph Research'], abstract: 'Excluded from the worker inputs'
    })
    const complete = vi.spyOn(LlmRouter.prototype, 'completeWithModel')
      .mockResolvedValueOnce(response('{"title":"match","firstAuthor":"match","year":"match"}'))
      .mockResolvedValueOnce(response('{"title":"different","firstAuthor":"uncertain","year":"match"}'))
      .mockResolvedValueOnce(response('{"title":"match"}'))
      .mockRejectedValueOnce(new Error('Network failure'))
    const reviewers = [
      reviewer('anthropic', 'worker-a', 2), reviewer('openai', 'worker-b', 1), reviewer('openai', 'worker-c', 3),
      reviewer('openai', 'worker-d', 4), reviewer('local', 'worker-e', 5)
    ]

    const result = await runCitationReview({ citation, reviewers }, settingsWithProviders())

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledWith(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, expect.anything())
    expect(complete.mock.calls.map(([model]) => model)).toEqual(reviewers.slice(0, 4).map((entry) => entry.model))
    expect(complete.mock.calls[0][1].prompt).not.toContain('Excluded from the worker inputs')
    expect(result).toMatchObject({
      status: 'reviewed', completedWeight: 3, totalWeight: 15,
      source: { years: [2020, 2021], venue: 'Graph Research', publicationType: 'journal-article' },
      weights: {
        title: { match: 2, different: 1, uncertain: 0 },
        firstAuthor: { match: 2, different: 0, uncertain: 1 },
        year: { match: 3, different: 0, uncertain: 0 }
      },
      outcomes: [
        { ...reviewers[0], judgments: { title: 'match', firstAuthor: 'match', year: 'match' } },
        { ...reviewers[1], judgments: { title: 'different', firstAuthor: 'uncertain', year: 'match' } },
        { ...reviewers[2], error: 'invalid-response' }, { ...reviewers[3], error: 'request-failed' },
        { ...reviewers[4], error: 'provider-disabled' }
      ]
    })
  })

  it('records missing source metadata as uncertain even when a model claims a match', async () => {
    crossref({ title: [citation.title] })
    vi.spyOn(LlmRouter.prototype, 'completeWithModel')
      .mockResolvedValue(response('{"title":"match","firstAuthor":"match","year":"match"}'))
    const input = { citation, reviewers: [reviewer('openai', 'worker', 1)] }

    expect(await runCitationReview(input, settingsWithProviders())).toMatchObject({
      status: 'reviewed', weights: { firstAuthor: { uncertain: 1 }, year: { uncertain: 1 } }
    })
  })

  it('skips all model calls when Crossref cannot verify the DOI record', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
    const complete = vi.spyOn(LlmRouter.prototype, 'completeWithModel')
    const input = { citation, reviewers: [reviewer('anthropic', 'worker', 1)] }

    expect(await runCitationReview(input, settingsWithProviders())).toEqual({ status: 'not-found' })
    crossref({ DOI: '10.5555/incorrect' })
    expect(await runCitationReview(input, settingsWithProviders())).toEqual({ status: 'lookup-failed' })
    expect(complete).not.toHaveBeenCalled()
  })

  it('accepts DOI resolver input and rejects an empty roster, invalid DOI, or invalid weights', () => {
    const input: CitationReviewInput = {
      citation: { ...citation, doi: `https://doi.org/${doi}` }, reviewers: [reviewer('openai', 'worker', 0.5)]
    }
    expect(citationReviewInputSchema.parse(input).citation.doi).toBe(doi)
    expect(citationReviewInputSchema.safeParse({ ...input, reviewers: [] }).success).toBe(false)
    expect(citationReviewInputSchema.safeParse({ ...input, citation: { ...citation, doi: 'https://example.com' } }).success).toBe(false)
    expect(citationReviewInputSchema.safeParse({ ...input, reviewers: [reviewer('openai', 'worker', 0)] }).success).toBe(false)
  })
})
