import type { Citation, CitationVerification, StrainDesign } from '@shared/domain'
import type { LiteratureRecord } from '@shared/literature'
import { lookupCitation } from './citationReview'

const MAX_CITATIONS_TO_VERIFY = 6
const LOOKUP_TIMEOUT_MS = 8_000
const DOI_PATTERN = /10\.\d{4,9}\/[^\s,;)>\]"']+/i

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'using', 'via',
  'in', 'of', 'to', 'by', 'on', 'at', 'as', 'an', 'a', 'is', 'are', 'of'
])

export function extractDoi(citation: Pick<Citation, 'title' | 'url' | 'note'>): string | undefined {
  for (const field of [citation.url, citation.title, citation.note]) {
    if (!field) continue
    const match = field.match(DOI_PATTERN)
    if (match) {
      return match[0].replace(/[.)]+$/, '').toLowerCase()
    }
  }
  return undefined
}

function titleTokens(text: string): Set<string> {
  const words = text
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? []
  return new Set(words.filter((w) => w.length >= 3 && !STOPWORDS.has(w)))
}

/** Symmetric overlap score (max of Jaccard and smaller-side containment) in [0, 1]. */
export function titleSimilarity(a: string, b: string): number {
  const ta = titleTokens(a)
  const tb = titleTokens(b)
  if (!ta.size || !tb.size) return 0
  let inter = 0
  for (const token of ta) if (tb.has(token)) inter++
  const union = ta.size + tb.size - inter
  const jaccard = union > 0 ? inter / union : 0
  const containment = inter / Math.min(ta.size, tb.size)
  return Math.max(jaccard, containment * 0.85)
}

interface SearchCandidate {
  doi?: string
  title: string
  venue?: string
  year?: number
  source: 'crossref' | 'europepmc'
}

async function searchCrossrefByTitle(title: string, signal?: AbortSignal): Promise<SearchCandidate[]> {
  try {
    const url = new URL('https://api.crossref.org/works')
    url.search = new URLSearchParams({
      'query.bibliographic': title.slice(0, 300),
      rows: '3',
      select: 'DOI,title,container-title,published,issued'
    }).toString()
    const timeout = AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const res = await fetch(url, { redirect: 'error', signal: combined, headers: { Accept: 'application/json' } })
    if (!res.ok) return []
    const json = (await res.json()) as { message?: { items?: any[] } }
    return (json.message?.items ?? [])
      .map((item): SearchCandidate | null => {
        const candidateTitle = Array.isArray(item?.title) ? String(item.title[0] ?? '').trim() : ''
        if (!candidateTitle) return null
        const year = item?.published?.['date-parts']?.[0]?.[0] ?? item?.issued?.['date-parts']?.[0]?.[0]
        return {
          doi: typeof item?.DOI === 'string' ? item.DOI.toLowerCase() : undefined,
          title: candidateTitle,
          venue: Array.isArray(item?.['container-title']) ? String(item['container-title'][0] ?? '').trim() || undefined : undefined,
          year: typeof year === 'number' && Number.isInteger(year) ? year : undefined,
          source: 'crossref'
        }
      })
      .filter((c): c is SearchCandidate => c !== null)
  } catch {
    return []
  }
}

async function searchEuropePmcByTitle(title: string, signal?: AbortSignal): Promise<SearchCandidate[]> {
  try {
    const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search')
    url.search = new URLSearchParams({
      query: `TITLE:"${title.replace(/["\\]/g, ' ').slice(0, 240)}"`,
      format: 'json',
      pageSize: '3'
    }).toString()
    const timeout = AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const res = await fetch(url, { redirect: 'error', signal: combined, headers: { Accept: 'application/json' } })
    if (!res.ok) return []
    const json = (await res.json()) as { resultList?: { result?: any[] } }
    return (json.resultList?.result ?? [])
      .map((item): SearchCandidate | null => {
        const candidateTitle = typeof item?.title === 'string' ? item.title.trim() : ''
        if (!candidateTitle) return null
        const year = Number(item?.pubYear)
        return {
          doi: typeof item?.doi === 'string' ? item.doi.toLowerCase() : undefined,
          title: candidateTitle,
          venue: typeof item?.journalTitle === 'string' ? item.journalTitle.trim() || undefined : undefined,
          year: Number.isInteger(year) && year >= 1900 && year <= 2100 ? year : undefined,
          source: 'europepmc'
        }
      })
      .filter((c): c is SearchCandidate => c !== null)
  } catch {
    return []
  }
}

export interface CitationVerifierDeps {
  lookupByDoi?: typeof lookupCitation
  searchCrossref?: typeof searchCrossrefByTitle
  searchEuropePmc?: typeof searchEuropePmcByTitle
  libraryRecords?: LiteratureRecord[]
  signal?: AbortSignal
}

/**
 * Verify a single citation against (1) the project's saved literature library,
 * (2) Crossref DOI lookup when a DOI is present, and (3) Crossref + Europe PMC
 * title search when no DOI is supplied. Never throws.
 */
export async function verifyCitation(
  citation: Citation,
  deps: CitationVerifierDeps = {}
): Promise<CitationVerification> {
  const checkedAt = Date.now()
  const doi = extractDoi(citation)
  const library = deps.libraryRecords ?? []

  // Explicit identifiers are authoritative: never substitute a title match
  // belonging to another identifier, including an earlier library record.
  const checked = (source: CitationVerification['source'], note: string): CitationVerification =>
    ({ status: 'unverified', checkedAt, resolvedDoi: doi, source, note })
  const normalizeDoi = (value?: string): string | undefined =>
    value?.trim().match(/^10\.\d{4,9}\/[^\s]+$/i)?.[0]?.toLowerCase()
  const allDois = new Set([citation.url, citation.title, citation.note].flatMap(field =>
    [...(field ?? '').matchAll(new RegExp(DOI_PATTERN.source, 'gi'))].map(match =>
      match[0].replace(/[.)]+$/, '').toLowerCase())))
  if (allDois.size > 1) return { ...checked('library', 'Conflicting DOIs supplied; bibliographic identity is ambiguous'), resolvedDoi: undefined }

  const matchIdentifier = (
    candidate: { doi?: string; title?: string; year?: number; venue?: string },
    source: CitationVerification['source']
  ): CitationVerification => {
    if (!doi || normalizeDoi(candidate.doi) !== doi) {
      return checked(source, 'Returned DOI differs from the supplied DOI; identity was not substituted')
    }
    const canonicalTitle = candidate.title?.trim()
    if (!canonicalTitle || titleTokens(canonicalTitle).size === 0) {
      return checked(source, 'Matching DOI lacks a bibliographic title; metadata cannot be verified')
    }
    const suppliedTitle = citation.title.replace(new RegExp(DOI_PATTERN.source, 'gi'), '')
      .replace(/https?:\/\/(?:dx\.)?doi\.org\//gi, '').replace(/\bdoi\b/gi, '')
    const titleIsJustDoi = Boolean(extractDoi({ title: citation.title })) && !/[\p{L}\p{N}]/u.test(suppliedTitle)
    const matches = titleIsJustDoi || titleSimilarity(suppliedTitle, canonicalTitle) >= 0.45
    return {
      status: matches ? 'verified' : 'metadata-mismatch',
      checkedAt,
      resolvedDoi: doi,
      canonicalTitle,
      year: candidate.year,
      venue: candidate.venue,
      source,
      note: matches ? 'Bibliographic record matches the supplied DOI' : 'DOI resolves to a different bibliographic title'
    }
  }

  if (doi) {
    const exact = library.filter(record => normalizeDoi(record.doi) === doi)
    if (exact.length) {
      const matches = exact.map(record => matchIdentifier(record, 'library'))
      if (matches.some(result => result.status === 'metadata-mismatch')) {
        return matches.find(result => result.status === 'metadata-mismatch')!
      }
      return matches.find(result => result.status === 'verified') ?? matches[0]
    }
    try {
      const result = await (deps.lookupByDoi ?? lookupCitation)(doi)
      if (typeof result === 'string') {
        return checked('crossref', result === 'not-found' ? 'DOI not found in Crossref' : 'Crossref lookup unavailable')
      }
      return matchIdentifier({ ...result, year: result.years?.[0] }, 'crossref')
    } catch {
      return checked('crossref', 'Crossref lookup unavailable')
    }
  }

  // A title-only match must identify one bibliographic record. Tied best
  // scores with different or missing DOIs are ambiguous, not verified.
  const matchTitle = (
    pool: readonly { doi?: string; title: string; year?: number; venue?: string }[],
    source: CitationVerification['source'],
    threshold: number
  ): CitationVerification | undefined => {
    const scored = pool.filter(candidate => candidate.title?.trim()).map(candidate => ({
      candidate, sim: titleSimilarity(citation.title, candidate.title)
    })).sort((a, b) => b.sim - a.sim)
    const best = scored[0]
    if (!best || best.sim < threshold) return undefined
    const tied = scored.filter(item => Math.abs(item.sim - best.sim) < 1e-9)
    const identifiers = new Set(tied.map(item => normalizeDoi(item.candidate.doi)))
    if (identifiers.size !== 1 || !normalizeDoi(best.candidate.doi)) {
      return checked(source, 'Title match does not establish a unique DOI; manual bibliographic review required')
    }
    return {
      status: 'verified',
      checkedAt,
      resolvedDoi: normalizeDoi(best.candidate.doi),
      canonicalTitle: best.candidate.title,
      venue: best.candidate.venue,
      year: best.candidate.year,
      source,
      note: 'Unique bibliographic DOI identified by title match'
    }
  }

  if (titleTokens(citation.title).size < 2) {
    return checked('crossref', 'Title is too short or generic to verify automatically')
  }
  const local = matchTitle(library, 'library', 0.72)
  if (local) return local
  try {
    const crossref = await (deps.searchCrossref ?? searchCrossrefByTitle)(citation.title, deps.signal)
    if (crossref.length) {
      return matchTitle(crossref, 'crossref', 0.65) ??
        checked('crossref', 'No matching bibliographic record found in Crossref')
    }
    const epmc = await (deps.searchEuropePmc ?? searchEuropePmcByTitle)(citation.title, deps.signal)
    return matchTitle(epmc, 'europepmc', 0.65) ??
      checked('europepmc', 'No matching bibliographic record found in Crossref or Europe PMC')
  } catch {
    return checked('crossref', 'Bibliographic lookup unavailable')
  }

}

/**
 * Verify all unverified citations on a design (capped at 6 per pass) and return
 * the updated citation array plus a concise summary block for ReflectionAgent.
 */
export async function verifyCitationsForDesign(
  design: StrainDesign,
  deps: CitationVerifierDeps = {}
): Promise<{ citations: Citation[]; updated: boolean; summary?: string }> {
  if (!design.citations.length) return { citations: design.citations, updated: false }
  let updated = false
  const next = [...design.citations]
  const indices: number[] = []
  for (let i = 0; i < next.length && indices.length < MAX_CITATIONS_TO_VERIFY; i++) {
    if (!next[i].verification) indices.push(i)
  }
  if (indices.length) {
    const results = await Promise.all(indices.map((idx) => verifyCitation(next[idx], deps)))
    results.forEach((verification, pos) => {
      const idx = indices[pos]
      next[idx] = { ...next[idx], verification }
      updated = true
    })
  }
  return {
    citations: next,
    updated,
    summary: formatCitationVerificationSummary(next)
  }
}

export function formatCitationVerificationSummary(citations: readonly Citation[]): string | undefined {
  const checked = citations.filter((c) => c.verification)
  if (!checked.length) return undefined
  return checked.map((c) => {
    const v = c.verification!
    const extra = [
      v.resolvedDoi ? `DOI ${v.resolvedDoi}` : undefined,
      v.canonicalTitle && v.canonicalTitle !== c.title ? `canonical: "${v.canonicalTitle}"` : undefined,
      v.note
    ].filter(Boolean).join('; ')
    return `- [${v.status}] "${c.title}"${extra ? ` (${extra})` : ''}`
  }).join('\n')
}
