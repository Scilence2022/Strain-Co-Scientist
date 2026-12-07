import { doiSchema } from '@shared/citationReview'
import { literatureCandidateSchema, type LiteratureCandidate } from '@shared/literature'

const PUBMED_CENTRAL = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils'
const PMC_ARCHIVE = 'https://pmc-oa-opendata.s3.amazonaws.com'
const CROSSREF = 'https://api.crossref.org/works'
const DEFAULT_RESULTS_PER_SOURCE = 15
export const MAX_LITERATURE_FILE_BYTES = 30 * 1024 * 1024

const safeDoi = (value: unknown) => {
  const result = doiSchema.safeParse(value)
  return result.success ? result.data.toLowerCase() : undefined
}

export function doiUrl(doi: string): string {
  return `https://doi.org/${doi.split('/').map(encodeURIComponent).join('/')}`
}

function publicationYear(value: unknown): number | undefined {
  const year = Number(value)
  return Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : undefined
}

async function getJson(url: string | URL, signal = AbortSignal.timeout(12_000)): Promise<unknown> {
  const response = await fetch(url, { redirect: 'error', signal })
  if (!response.ok) throw new Error(`Literature source returned HTTP ${response.status}`)
  return response.json()
}

type PmcSummary = {
  title?: string
  pubdate?: string
  authors?: Array<{ name?: string }>
  articleids?: Array<{ idtype: string; value: string }>
}

async function searchPubMedCentral(query: string, limit: number): Promise<LiteratureCandidate[]> {
  const search = new URL(`${PUBMED_CENTRAL}/esearch.fcgi`)
  const doi = safeDoi(query)
  const terms = doi ? `"${doi.replace(/["\\]/g, ' ')}"[Article Identifier]` : `(${query})`
  search.search = new URLSearchParams({
    db: 'pmc', term: `${terms} AND "open access"[filter]`,
    retmode: 'json', retmax: String(limit), sort: 'relevance'
  }).toString()
  const hit = await getJson(search) as { esearchresult?: { idlist?: string[] } }
  const ids = (hit.esearchresult?.idlist ?? []).filter((id) => /^\d{1,15}$/.test(id))
  if (!ids.length) return []

  const summary = new URL(`${PUBMED_CENTRAL}/esummary.fcgi`)
  summary.search = new URLSearchParams({ db: 'pmc', id: ids.join(','), retmode: 'json' }).toString()
  const data = await getJson(summary) as { result?: Record<string, PmcSummary> }
  return ids.flatMap((id) => {
    const item = data.result?.[id]
    if (!item) return []
    const articleDoi = safeDoi(item.articleids?.find(({ idtype }) => idtype === 'doi')?.value)
    if (doi && doi !== articleDoi) return []
    const fullTextId = `PMC${id}`
    const candidate = literatureCandidateSchema.safeParse({
      key: fullTextId, fullTextId, title: item.title, doi: articleDoi,
      firstAuthor: item.authors?.[0]?.name || undefined,
      year: publicationYear(item.pubdate?.slice(0, 4)),
      url: `https://pmc.ncbi.nlm.nih.gov/articles/${fullTextId}/`
    })
    return candidate.success ? [candidate.data] : []
  })
}

type CrossrefItem = {
  DOI?: string
  title?: string[]
  author?: Array<{ name?: string; given?: string; family?: string }>
  published?: { 'date-parts'?: number[][] }
  issued?: { 'date-parts'?: number[][] }
}

async function searchCrossref(query: string, limit: number): Promise<LiteratureCandidate[]> {
  const doi = safeDoi(query)
  const url = new URL(doi ? `${CROSSREF}/${encodeURIComponent(doi)}` : CROSSREF)
  if (!doi) url.search = new URLSearchParams({
    'query.bibliographic': query, rows: String(limit), select: 'DOI,title,author,published,issued'
  }).toString()
  const data = await getJson(url) as { message?: CrossrefItem & { items?: CrossrefItem[] } }
  const items = doi && data.message ? [data.message] : data.message?.items ?? []
  return items.flatMap((item) => {
    const id = safeDoi(item.DOI)
    if (!id) return []
    const author = item.author?.[0]
    const candidate = literatureCandidateSchema.safeParse({
      key: `doi:${id}`,
      doi: id,
      title: item.title?.[0],
      firstAuthor: author?.name || [author?.given, author?.family].filter(Boolean).join(' ') || undefined,
      year: publicationYear(item.published?.['date-parts']?.[0]?.[0] ?? item.issued?.['date-parts']?.[0]?.[0]),
      url: doiUrl(id)
    })
    return candidate.success ? [candidate.data] : []
  })
}

export async function searchLiterature(query: string, limitPerSource = DEFAULT_RESULTS_PER_SOURCE): Promise<LiteratureCandidate[]> {
  const sources = await Promise.allSettled([searchPubMedCentral(query, limitPerSource), searchCrossref(query, limitPerSource)])
  if (sources.every(({ status }) => status === 'rejected')) throw new Error('Literature search services are unavailable')
  const found = new Map<string, LiteratureCandidate>()
  for (const source of sources) {
    if (source.status !== 'fulfilled') continue
    for (const candidate of source.value) {
      const key = candidate.doi ?? candidate.key
      const prior = found.get(key)
      if (!prior || (!prior.fullTextId && candidate.fullTextId)) found.set(key, candidate)
    }
  }
  return [...found.values()].slice(0, limitPerSource * 2)
}

type PmcArchiveMetadata = {
  pmcid?: string
  doi?: string | null
  is_pmc_openaccess?: boolean
  is_manuscript?: boolean
  pdf_url?: string | null
  xml_url?: string | null
}

export async function readOpenFullText(id: string, doi?: string): Promise<{ data: Buffer; name: string; format: 'pdf' | 'xml' }> {
  if (!/^PMC\d{1,15}$/.test(id)) throw new Error('Invalid PubMed Central identifier')
  const signal = AbortSignal.timeout(18_000)
  const listing = new URL(PMC_ARCHIVE)
  listing.search = new URLSearchParams({ 'list-type': '2', prefix: `${id}.`, delimiter: '/', 'max-keys': '30' }).toString()
  const response = await fetch(listing, { redirect: 'error', signal })
  if (!response.ok) throw new Error('PubMed Central archive is unavailable')
  const xml = await response.text()
  const versions = [...xml.matchAll(new RegExp(`<Prefix>(${id}\\.(\\d+))/</Prefix>`, 'g'))]
    .sort((a, b) => Number(b[2]) - Number(a[2]))
    .slice(0, 5)
  const metadata = await Promise.allSettled(versions.map(async ([, version]) => {
    const url = `${PMC_ARCHIVE}/${version}/${version}.json`
    return { version, entry: await getJson(url, signal) as PmcArchiveMetadata }
  }))
  const candidates = metadata.flatMap((item) => {
    if (item.status !== 'fulfilled') return []
    const { version, entry } = item.value
    if (entry.pmcid !== id || !entry.is_pmc_openaccess || (doi && entry.doi && safeDoi(entry.doi) !== doi.toLowerCase())) return []
    return [{ version, entry }]
  }).sort((a, b) => Number(!!a.entry.is_manuscript) - Number(!!b.entry.is_manuscript))
  for (const { version, entry } of candidates) {
    for (const format of ['pdf', 'xml'] as const) {
      if (!(format === 'pdf' ? entry.pdf_url : entry.xml_url)) continue
      const name = `${version}.${format}`
      try {
        const data = await downloadArchiveAsset(`${PMC_ARCHIVE}/${version}/${name}`, signal)
        const header = data.subarray(0, 8192).toString('utf8')
        if (format === 'pdf' ? header.includes('%PDF-') : /<article[\s>]/i.test(header)) return { data, name, format }
      } catch (error) {
        if (signal.aborted) throw error
      }
    }
  }
  throw new Error('No downloadable open-access copy was available')
}

async function downloadArchiveAsset(url: string, signal: AbortSignal): Promise<Buffer> {
  const response = await fetch(url, { redirect: 'error', signal })
  if (!response.ok || !response.body) throw new Error('Open full text could not be downloaded')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > MAX_LITERATURE_FILE_BYTES) throw new Error('Full text exceeds the attachment limit')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks, length)
}
