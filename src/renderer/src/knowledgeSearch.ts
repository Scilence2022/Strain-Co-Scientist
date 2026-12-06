import MiniSearch from 'minisearch'
import type { CampaignSnapshot, ExperimentalResult, Review, StrainDesign } from '@shared/domain'
import type { LiteratureFullTextResult, LiteraturePassageMatch, LiteratureRecord } from '@shared/literature'
import { excerptOf, prefixSearch, tokenize, type KnowledgeExcerpt } from '@shared/knowledgeText'
import type { Translate } from './i18n/locale'

export { excerptOf, tokenize }
export type { KnowledgeExcerpt }

export const knowledgeKinds = ['literature', 'design', 'result', 'roadmap'] as const
export type KnowledgeKind = (typeof knowledgeKinds)[number]

export type KnowledgeEntry = {
  sourceId: string
  title: string
  details: string
  /** Indexed record content, also the source of the passage shown for a match. */
  text: string
  date: number
} & (
  { kind: 'literature' | 'roadmap' } |
  { kind: 'design'; status: StrainDesign['status']; evidence: StrainDesign['evidence'] } |
  { kind: 'result'; outcome: ExperimentalResult['outcome']; status: ExperimentalResult['status'] }
)

/** A passage of an attached full text that matched, with its source file. */
export type KnowledgePassage = { fileId: string; fileName: string; excerpt: KnowledgeExcerpt }
export type KnowledgeMatch = KnowledgeEntry & { excerpt?: KnowledgeExcerpt; passages?: KnowledgePassage[] }

function lines(parts: (string | undefined)[]): string {
  return parts.filter((part): part is string => !!part?.trim()).join('\n')
}

export function knowledgeEntries(
  { campaign, designs, results, reviews, metaReviews }: Pick<CampaignSnapshot,
    'campaign' | 'designs' | 'results' | 'reviews' | 'metaReviews'>,
  literature: readonly LiteratureRecord[],
  t: Translate
): KnowledgeEntry[] {
  const entries: KnowledgeEntry[] = []
  const designTitles = new Map<string, string>()
  const reviewsByDesign = new Map<string, Review[]>()
  for (const review of reviews) {
    if (review.campaignId !== campaign.id) continue
    const group = reviewsByDesign.get(review.designId)
    if (group) group.push(review)
    else reviewsByDesign.set(review.designId, [review])
  }

  for (const paper of literature) {
    entries.push({
      kind: 'literature', sourceId: paper.id, title: paper.title, date: paper.addedAt, text: '',
      details: [paper.firstAuthor, paper.year, paper.doi].filter(Boolean).join(' · ')
    })
  }

  for (const design of designs) {
    if (design.campaignId !== campaign.id) continue
    designTitles.set(design.id, design.title)
    entries.push({
      kind: 'design', sourceId: design.id, title: design.title, date: design.createdAt,
      details: [design.chassis, design.engineeringScope?.pathway?.title].filter(Boolean).join(' · '),
      status: design.status, evidence: design.evidence,
      text: lines([
        design.summary, design.mechanism, design.predictedEffect,
        ...design.experimentalPlan.map(({ description }) => description),
        ...design.constructSuggestions.flatMap(({ label, detail }) => [label, detail]),
        ...design.interventions.flatMap(({ targets, details }) => [...targets, details]),
        ...(design.metabolicTargets ?? []).flatMap(({ name, hypothesis, readout, limitation }) => [name, hypothesis, readout, limitation]),
        ...design.risks,
        ...design.citations.flatMap(({ title, note }) => [title, note]),
        ...(reviewsByDesign.get(design.id) ?? []).flatMap(({ narrative, evidence }) => [narrative, ...evidence])
      ])
    })
  }

  for (const result of results) {
    if (result.campaignId !== campaign.id) continue
    entries.push({
      kind: 'result', sourceId: result.id, title: result.runLabel || t('notebook.record', { id: result.id }),
      date: result.createdAt, details: [designTitles.get(result.designId), result.author].filter(Boolean).join(' · '),
      outcome: result.outcome, status: result.status,
      text: lines([
        result.observations, result.conditions, result.assay, result.samplingPoint,
        result.strainLabel, result.controlStrain
      ])
    })
  }

  for (const meta of metaReviews) {
    if (meta.campaignId !== campaign.id) continue
    const { summary, areas } = meta.overview
    if (!(summary.trim() || areas.length || meta.critiquePatterns.length)) continue
    entries.push({
      kind: 'roadmap', sourceId: meta.id, title: t('knowledge.roadmapCycle', { cycle: meta.cycle }),
      date: meta.createdAt, details: areas.map(({ title }) => title).join(' · '),
      text: lines([
        summary, ...meta.critiquePatterns,
        ...areas.flatMap(({ justification, exampleExperiments }) => [justification, ...exampleExperiments]),
        ...meta.suggestedExperts.flatMap(({ name, expertise, rationale }) => [name, expertise, rationale])
      ])
    })
  }

  return entries
}

export function createKnowledgeSearch(entries: KnowledgeEntry[]) {
  const sorted = [...entries].sort((a, b) => b.date - a.date || a.title.localeCompare(b.title))
  const byId = new Map(sorted.map((entry) => [`${entry.kind}:${entry.sourceId}`, entry]))
  const index = new MiniSearch({
    fields: ['title', 'details', 'text', 'sourceId'],
    storeFields: ['kind'],
    tokenize,
    searchOptions: { boost: { title: 3, sourceId: 2 }, combineWith: 'AND', prefix: prefixSearch }
  })
  index.addAll(Array.from(byId, ([id, entry]) => ({ ...entry, id })))

  return (query: string, kind: KnowledgeKind | ''): KnowledgeMatch[] => {
    if (!query.trim()) return kind ? sorted.filter((entry) => entry.kind === kind) : sorted
    return index.search(query, { filter: (hit) => !kind || hit.kind === kind })
      .map(({ id, terms }) => {
        const entry = byId.get(id)!
        return { ...entry, excerpt: excerptOf(entry.text, terms) }
      })
  }
}

const passagesOf = (match: LiteraturePassageMatch): KnowledgePassage[] => match.hits.flatMap(({ fileId, name, passage, terms }) => {
  const excerpt = excerptOf(passage, terms)
  return excerpt ? [{ fileId, fileName: name, excerpt }] : []
})

/**
 * Attach full-text hits from the main-process index to the record matches:
 * literature already matched by metadata gains its passages, records that only
 * match inside an attachment follow the record matches in relevance order.
 */
export function withFullText(
  matches: KnowledgeMatch[],
  literature: readonly LiteratureRecord[],
  fullText: LiteratureFullTextResult | null,
  query: string,
  kind: KnowledgeKind | ''
): KnowledgeMatch[] {
  if (!fullText || !query.trim() || (kind && kind !== 'literature')) return matches
  const hits = new Map(fullText.matches.map((match) => [match.recordId, match]))
  const attached = matches.map((entry) => {
    const match = entry.kind === 'literature' ? hits.get(entry.sourceId) : undefined
    return match ? { ...entry, passages: passagesOf(match) } : entry
  })
  const listed = new Set(attached.filter((entry) => entry.kind === 'literature').map((entry) => entry.sourceId))
  const added = fullText.matches.flatMap(({ recordId, ...match }) => {
    if (listed.has(recordId)) return []
    const record = literature.find(({ id }) => id === recordId)
    if (!record) return []
    return [{
      kind: 'literature' as const, sourceId: record.id, title: record.title, date: record.addedAt, text: '',
      details: [record.firstAuthor, record.year, record.doi].filter(Boolean).join(' · '),
      passages: passagesOf({ recordId, ...match })
    }]
  })
  return [...attached, ...added]
}
