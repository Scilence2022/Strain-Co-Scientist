import MiniSearch from 'minisearch'
import type { StudyRecords } from '@shared/ipc'
import type { KnowledgeEntry, KnowledgeEntryKind, KnowledgeSource } from '@shared/knowledge'
import { knowledgeScope } from '@shared/knowledge'
import { prefixSearch, tokenize } from '@shared/knowledgeText'
import { canonicalBioTerm, expandBioQueryTerms } from '@shared/bioSynonyms'
import { effectiveHost, hostKey, selectedPathway } from '@shared/engineering'
import { hostDisplayName } from '@shared/hosts'
import type { LiteraturePassageHit, LiteratureRecord } from '@shared/literature'
import { projectIdOf } from '@shared/studyTree'
import type { Store } from '../memory/Store'
import type { LiteratureFullText } from '../reference/LiteratureFullText'
import type { LiteratureLibrary } from '../reference/LiteratureLibrary'
import type { KnowledgeEntries } from './KnowledgeEntries'

const ENTRY_LIMIT = 5
const PASSAGE_LIMIT = 3
const RRF_K = 60
const COSINE_MIN_SCORE = 0.22
const KIND_LABELS: Record<KnowledgeEntryKind, string> = {
  finding: 'finding', 'negative-result': 'negative result', constraint: 'constraint', lesson: 'lesson'
}
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'not', 'are', 'was', 'were',
  'has', 'have', 'had', 'its', 'our', 'their', 'can', 'may', 'but', 'only', 'when', 'where',
  'under', 'over', 'high', 'low', 'strain', 'cell', 'cells', 'pathway', 'host', 'design'
])

export type KnowledgeContext = { text: string; entries: number; passages: number }

type IndexedDoc = KnowledgeEntry & { bioTokens: string; scopeLabels: string }
type EntryIndex = {
  signature: string
  strictIndex: MiniSearch<IndexedDoc>
  relaxedIndex: MiniSearch<IndexedDoc>
  vectors: Map<string, Map<string, number>>
  idf: Map<string, number>
}

function normalizedDocTokens(text: string): string[] {
  const raw = tokenize(text.toLowerCase())
  const out: string[] = []
  for (const token of raw) {
    if (token.length < 2 && !/\p{Script=Han}/u.test(token)) continue
    if (STOPWORDS.has(token)) continue
    out.push(token)
    const canonical = canonicalBioTerm(token)
    if (canonical && canonical !== token) out.push(canonical)
  }
  return out
}

function buildVectors(docs: IndexedDoc[]): { vectors: Map<string, Map<string, number>>; idf: Map<string, number> } {
  const df = new Map<string, number>()
  const docTfs = new Map<string, Map<string, number>>()
  for (const doc of docs) {
    const tokens = normalizedDocTokens(`${doc.statement} ${doc.scope ?? ''} ${doc.notes ?? ''}`)
    const tf = new Map<string, number>()
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1)
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1)
    docTfs.set(doc.id, tf)
  }
  const n = Math.max(1, docs.length)
  const idf = new Map<string, number>()
  for (const [term, count] of df) {
    idf.set(term, Math.log((n + 1) / (count + 1)) + 1)
  }
  const vectors = new Map<string, Map<string, number>>()
  for (const [id, tf] of docTfs) {
    const vec = new Map<string, number>()
    let normSq = 0
    for (const [term, freq] of tf) {
      const weight = (1 + Math.log(freq)) * (idf.get(term) ?? 1)
      vec.set(term, weight)
      normSq += weight * weight
    }
    const norm = Math.sqrt(normSq)
    if (norm > 0) {
      for (const [term, w] of vec) vec.set(term, w / norm)
    }
    vectors.set(id, vec)
  }
  return { vectors, idf }
}

function cosineRank(
  query: string,
  vectors: Map<string, Map<string, number>>,
  idf: Map<string, number>
): string[] {
  const expanded = [query, ...expandBioQueryTerms(query)].join(' ')
  const tokens = normalizedDocTokens(expanded)
  if (!tokens.length) return []
  const qTf = new Map<string, number>()
  for (const t of tokens) qTf.set(t, (qTf.get(t) ?? 0) + 1)
  const qVec = new Map<string, number>()
  let normSq = 0
  for (const [term, freq] of qTf) {
    const w = (1 + Math.log(freq)) * (idf.get(term) ?? 1)
    qVec.set(term, w)
    normSq += w * w
  }
  const qNorm = Math.sqrt(normSq)
  if (qNorm === 0) return []
  for (const [term, w] of qVec) qVec.set(term, w / qNorm)

  const scored: { id: string; score: number }[] = []
  for (const [id, dVec] of vectors) {
    let dot = 0
    for (const [term, qw] of qVec) {
      const dw = dVec.get(term)
      if (dw) dot += qw * dw
    }
    if (dot >= COSINE_MIN_SCORE) scored.push({ id, score: dot })
  }
  return scored.sort((a, b) => b.score - a.score).map(({ id }) => id)
}

/**
 * Hybrid retrieval across all three knowledge tiers (`project`, `chassis`,
 * `lab`) and attached project literature. Combines strict BM25, biological
 * synonym expansion, and TF-IDF cosine similarity via Reciprocal Rank Fusion
 * (RRF), so queries using gene symbols retrieve entries phrased with full
 * enzyme or pathway names without leaking unrelated entries.
 */
export class KnowledgeRetrieval {
  private indexes = new Map<string, EntryIndex>()

  constructor(
    private readonly store: Store,
    private readonly entries: KnowledgeEntries,
    private readonly fullText: LiteratureFullText,
    private readonly library: LiteratureLibrary
  ) {}

  async context(campaignId: string, queries: string[]): Promise<KnowledgeContext | undefined> {
    const terms = [...new Set(queries.map((query) => query.trim()).filter(Boolean))]
    if (!terms.length) return
    const campaign = this.store.getCampaign(campaignId)
    if (!campaign) return
    const host = effectiveHost(campaign)
    const pathway = selectedPathway(campaign)
    const active = await this.entries.listEffective(campaignId, host, pathway?.id)
    const bundle = this.indexFor(campaignId, active, { hostKey: hostKey(host), pathwayTitle: pathway?.title })
    const byId = new Map(active.map((entry) => [entry.id, entry]))
    const literature = await this.library.list(campaignId)

    // Fuse rankings across strict lexical BM25, synonym-expanded search, and
    // normalized token TF-IDF cosine similarity with Reciprocal Rank Fusion.
    const scores = new Map<string, number>()
    const addRankList = (ids: string[], weight: number) => {
      ids.forEach((id, rank) => {
        const entry = byId.get(id)
        if (!entry) return
        const tierBoost = entry.tier === 'chassis' ? 1.0 : entry.tier === 'lab' ? 0.92 : 1.15
        scores.set(id, (scores.get(id) ?? 0) + (weight * tierBoost) / (RRF_K + rank + 1))
      })
    }

    const passages: { record: LiteratureRecord; hit: LiteraturePassageHit }[] = []
    for (let qIdx = 0; qIdx < terms.length; qIdx++) {
      const query = terms[qIdx]
      // Earlier queries are more specific (target + product); preserve specificity priority.
      const queryWeight = 1 / (1 + qIdx * 0.15)
      const strictHits = bundle.strictIndex.search(query).map(({ id }) => id)
      addRankList(strictHits, 2.0 * queryWeight)

      // Biological synonym expansion: only search with curated aliases so
      // `pfkA` finds `phosphofructokinase` and `MVA` finds `mevalonate`.
      const synonyms = expandBioQueryTerms(query)
      for (const alias of synonyms) {
        const aliasHits = bundle.relaxedIndex.search(alias).map(({ id }) => id)
        if (aliasHits.length) addRankList(aliasHits, 1.1 * queryWeight)
      }

      // Vector similarity fallback (requires meaningful non-stopword overlap).
      const vectorHits = cosineRank(query, bundle.vectors, bundle.idf)
      if (vectorHits.length) addRankList(vectorHits, 0.9 * queryWeight)

      if (passages.length >= PASSAGE_LIMIT) continue
      for (const match of (await this.fullText.search(campaignId, query)).matches) {
        const record = literature.find(({ id }) => id === match.recordId)
        if (record && !passages.some(({ record: listed }) => listed.id === record.id)) {
          passages.push({ record, hit: match.hits[0] })
          if (passages.length >= PASSAGE_LIMIT) break
        }
      }
    }

    const found = [...scores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, ENTRY_LIMIT)
      .map(([id]) => byId.get(id)!)
      .filter(Boolean)

    if (!found.length && !passages.length) return

    const lines: string[] = []
    if (found.length) {
      const studies = found.some(({ sources }) => sources.some(({ kind }) => kind !== 'literature'))
        ? this.store.listStudyRecords(projectIdOf(campaign)) : []
      const limited = host.preset === 'agnostic' ? '' : ' Host-scoped entries are limited to this project’s host.'
      lines.push(`Recorded conclusions (priors with a stated scope, not measurements of the design at hand; rely on them within scope and cite the sources).${limited}`)
      for (const entry of found) {
        const tierPrefix = entry.tier === 'chassis' ? 'chassis · ' : entry.tier === 'lab' ? 'lab · ' : ''
        const scopeLine = knowledgeScope(entry, entry.pathwayId ? pathway?.title : undefined)
        const originNote = entry.originProjectTitle ? ` [from "${entry.originProjectTitle}"]` : ''
        lines.push(`- [${tierPrefix}${KIND_LABELS[entry.kind]}] ${entry.statement}${scopeLine ? ` (scope: ${scopeLine})` : ''}${originNote}` +
          `${entry.notes ? ` Notes: ${entry.notes}` : ''}${sourcesLine(entry.sources, studies, literature)}`)
      }
    }
    if (passages.length) {
      lines.push("Passages from the project's attached literature (check the paper and its conditions before relying on them):")
      for (const { record, hit } of passages) {
        const origin = [record.firstAuthor, record.year].filter(Boolean).join(', ')
        lines.push(`- ${record.title}${origin ? ` (${origin})` : ''} [${hit.name}]: ${hit.passage}`)
      }
    }
    return { text: lines.join('\n'), entries: found.length, passages: passages.length }
  }

  private indexFor(
    campaignId: string, active: KnowledgeEntry[], scope: { hostKey: string; pathwayTitle?: string }
  ): EntryIndex {
    const signature = `${scope.hostKey}\n${scope.pathwayTitle ?? ''}\n` +
      active.map(({ id, updatedAt, tier }) => `${tier ?? 'project'}:${id}:${updatedAt}`).join('|')
    const existing = this.indexes.get(campaignId)
    if (existing?.signature === signature) return existing

    const docs: IndexedDoc[] = active.map((entry) => ({
      ...entry,
      // A structured scope is searched like a written one, so an entry bound
      // to E. coli answers a query for the product in E. coli.
      scopeLabels: [
        entry.host ? hostDisplayName(entry.host, entry.hostName) : '',
        entry.pathwayId ? scope.pathwayTitle : undefined
      ].filter(Boolean).join(' '),
      bioTokens: expandBioQueryTerms(`${entry.statement} ${entry.scope ?? ''} ${entry.notes ?? ''}`, 16).join(' ')
    }))
    const strictIndex = new MiniSearch<IndexedDoc>({
      fields: ['statement', 'scope', 'notes', 'scopeLabels'],
      tokenize,
      searchOptions: { boost: { statement: 3 }, combineWith: 'AND', prefix: prefixSearch }
    })
    strictIndex.addAll(docs)

    const relaxedIndex = new MiniSearch<IndexedDoc>({
      fields: ['statement', 'scope', 'notes', 'scopeLabels', 'bioTokens'],
      tokenize,
      searchOptions: { boost: { statement: 3, bioTokens: 2 }, combineWith: 'AND', prefix: prefixSearch }
    })
    relaxedIndex.addAll(docs)

    const { vectors, idf } = buildVectors(docs)
    const bundle: EntryIndex = { signature, strictIndex, relaxedIndex, vectors, idf }
    this.indexes.set(campaignId, bundle)
    return bundle
  }
}

function sourcesLine(sources: KnowledgeSource[], studies: StudyRecords[], literature: LiteratureRecord[]): string {
  const labels = sources.flatMap((source) => {
    const title = sourceTitle(source, studies, literature)
    return title === undefined ? [] : [`${source.kind} "${title}"${source.note ? ` (${source.note})` : ''}`]
  })
  return labels.length ? ` Sources: ${labels.join('; ')}` : ''
}

function sourceTitle({ kind, id }: KnowledgeSource, studies: StudyRecords[], literature: LiteratureRecord[]): string | undefined {
  switch (kind) {
    case 'design': return studies.flatMap(({ designs }) => designs).find(({ id: designId }) => designId === id)?.title
    case 'result': {
      const result = studies.flatMap(({ results }) => results).find(({ id: resultId }) => resultId === id)
      return result ? [result.runLabel, result.observations.slice(0, 120)].filter(Boolean).join(': ') || undefined : undefined
    }
    case 'literature': return literature.find(({ id: paperId }) => paperId === id)?.title
    case 'roadmap': {
      const meta = studies.flatMap(({ metaReviews }) => metaReviews).find(({ id: metaId }) => metaId === id)
      return meta ? `cycle ${meta.cycle} roadmap` : undefined
    }
  }
}
