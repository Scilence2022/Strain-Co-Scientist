import MiniSearch from 'minisearch'
import type { Campaign, CampaignSnapshot, ExperimentalResult, Review, StrainDesign } from '@shared/domain'
import {
  knowledgeScope,
  type KnowledgeEntry, type KnowledgeEntryKind, type KnowledgeEntryStatus, type KnowledgeEntryTier
} from '@shared/knowledge'
import type { GlobalSearchOptions } from '@shared/ipc'
import type { LiteratureFullTextResult, LiteraturePassageMatch, LiteratureRecord } from '@shared/literature'
import { excerptOf, passageTermsFor, prefixSearch, tokenize, type KnowledgeExcerpt } from '@shared/knowledgeText'
import type { Translate } from './i18n/locale'

export { excerptOf, tokenize }
export type { KnowledgeExcerpt }

export const knowledgeKinds = ['literature', 'design', 'result', 'roadmap', 'entry'] as const
export type KnowledgeKind = (typeof knowledgeKinds)[number]

/** The records of one study that the knowledge base searches. */
export type StudySource = Pick<CampaignSnapshot, 'campaign' | 'designs' | 'results' | 'reviews' | 'metaReviews'>

export type KnowledgeRecord = {
  sourceId: string
  title: string
  details: string
  /** Indexed record content, also the source of the passage shown for a match. */
  text: string
  date: number
  /** The study a project record belongs to; shown when the project has several. */
  study?: { id: string; title: string }
} & (
  { kind: 'literature' | 'roadmap' } |
  { kind: 'design'; status: StrainDesign['status']; evidence: StrainDesign['evidence'] } |
  { kind: 'result'; outcome: ExperimentalResult['outcome']; status: ExperimentalResult['status'] } |
  { kind: 'entry'; entryKind: KnowledgeEntryKind; status: KnowledgeEntryStatus; tier?: KnowledgeEntryTier }
)

/** A passage of an attached full text that matched, with its source file. */
export type KnowledgePassage = { fileId: string; fileName: string; excerpt: KnowledgeExcerpt }
export type KnowledgeMatch = KnowledgeRecord & { excerpt?: KnowledgeExcerpt; passages?: KnowledgePassage[] }

function lines(parts: (string | undefined)[]): string {
  return parts.filter((part): part is string => !!part?.trim()).join('\n')
}

export function knowledgeRecords(
  source: StudySource & { campaign: Pick<Campaign, 'id' | 'engineering'> },
  literature: readonly LiteratureRecord[],
  entries: readonly KnowledgeEntry[],
  t: Translate
): KnowledgeRecord[] {
  return [...assetRecords(source.campaign, literature, entries, [], t), ...studyRecords(source, t)]
}

/**
 * Project assets and applicable shared records. Each saved version stays
 * searchable with its own status, scope and source.
 */
export function assetRecords(
  project: Pick<Campaign, 'engineering'>,
  literature: readonly LiteratureRecord[],
  entries: readonly KnowledgeEntry[],
  inherited: readonly KnowledgeEntry[],
  t: Translate
): KnowledgeRecord[] {
  const records: KnowledgeRecord[] = []
  const pathwayTitles = new Map(project.engineering?.pathways.map(({ id, title }) => [id, title]))

  for (const paper of literature) {
    records.push({
      kind: 'literature', sourceId: paper.id, title: paper.title, date: paper.addedAt, text: '',
      details: [paper.firstAuthor, paper.year, paper.doi].filter(Boolean).join(' · ')
    })
  }

  for (const entry of [...entries, ...inherited]) {
    const pathway = entry.pathwayId ? pathwayTitles.get(entry.pathwayId) ?? t('knowledge.pathwayUnavailable') : undefined
    records.push({
      kind: 'entry', sourceId: entry.id, title: entry.statement, date: entry.updatedAt,
      details: [t(`knowledge.entryKind.${entry.kind}`), knowledgeScope(entry, pathway), entry.author].filter(Boolean).join(' · '),
      entryKind: entry.kind, status: entry.status,
      ...(entry.tier === 'chassis' || entry.tier === 'lab' ? { tier: entry.tier } : {}),
      text: lines([entry.hostName, entry.scope, entry.notes, entry.refutation, ...entry.sources.map(({ note }) => note)])
    })
  }
  return records
}

/** The designs with their reviews, recorded results and roadmaps of one study. */
export function studyRecords(source: StudySource, t: Translate): KnowledgeRecord[] {
  const { campaign, designs, results, reviews, metaReviews } = source
  const records: KnowledgeRecord[] = []
  const study = { id: campaign.id, title: campaign.title }
  const designTitles = new Map<string, string>()
  const reviewsByDesign = new Map<string, Review[]>()
  for (const review of reviews) {
    if (review.campaignId !== campaign.id) continue
    const group = reviewsByDesign.get(review.designId)
    if (group) group.push(review)
    else reviewsByDesign.set(review.designId, [review])
  }

  for (const design of designs) {
    if (design.campaignId !== campaign.id) continue
    designTitles.set(design.id, design.title)
    records.push({
      kind: 'design', sourceId: design.id, title: design.title, date: design.createdAt, study,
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
    records.push({
      kind: 'result', sourceId: result.id, title: result.runLabel || t('notebook.record', { id: result.id }),
      date: result.createdAt, study, details: [designTitles.get(result.designId), result.author].filter(Boolean).join(' · '),
      outcome: result.outcome, status: result.status,
      text: lines([
        result.observations, result.conditions, result.assay, result.samplingPoint,
        result.strainLabel, result.controlStrain
      ])
    })
  }

  for (const meta of metaReviews) {
    if (meta.campaignId !== campaign.id) continue
    const { summary, areas, openGaps } = meta.overview
    if (!(summary.trim() || areas.length || meta.critiquePatterns.length || openGaps?.length)) continue
    records.push({
      kind: 'roadmap', sourceId: meta.id, title: t('knowledge.roadmapCycle', { cycle: meta.cycle }),
      date: meta.createdAt, study,
      details: areas.map(({ phaseLabel, title }) => phaseLabel ? `${phaseLabel}: ${title}` : title).join(' · '),
      text: lines([
        summary, ...(openGaps ?? []), ...meta.critiquePatterns,
        ...areas.flatMap(({ phaseLabel, justification, dependsOn, decisionRule, readouts, exampleExperiments }) => [
          phaseLabel, justification, ...(dependsOn ?? []), decisionRule, ...(readouts ?? []), ...exampleExperiments
        ]),
        ...meta.suggestedExperts.flatMap(({ name, expertise, rationale }) => [name, expertise, rationale])
      ])
    })
  }

  return records
}

export function createKnowledgeSearch(records: KnowledgeRecord[]) {
  const sorted = [...records].sort((a, b) => b.date - a.date || a.title.localeCompare(b.title))
  const byId = new Map(sorted.map((record) => [
    `${record.study?.id ?? (record.kind === 'entry' ? record.tier ?? 'project' : 'project')}:${record.kind}:${record.sourceId}`, record
  ]))
  const index = new MiniSearch({
    fields: ['title', 'details', 'text', 'sourceId'],
    tokenize,
    searchOptions: { boost: { title: 3, sourceId: 2 }, combineWith: 'AND', prefix: prefixSearch }
  })
  index.addAll(Array.from(byId, ([id, record]) => ({ ...record, id })))

  return (query: string, kind: KnowledgeKind | '', filters: Pick<GlobalSearchOptions, 'knowledgeStatus' | 'knowledgeTier'> = {}): KnowledgeMatch[] => {
    const accepts = (record: KnowledgeRecord) => {
      if (kind && record.kind !== kind) return false
      if (!filters.knowledgeStatus && !filters.knowledgeTier) return true
      return record.kind === 'entry' &&
        (!filters.knowledgeStatus || record.status === filters.knowledgeStatus) &&
        (!filters.knowledgeTier || (record.tier ?? 'project') === filters.knowledgeTier)
    }
    if (!query.trim()) return sorted.filter(accepts)
    const passageTerms = passageTermsFor(query)
    return index.search(query, { filter: ({ id }) => accepts(byId.get(id)!) })
      .flatMap(({ id, match }) => {
        const record = byId.get(id)!
        const terms = passageTerms(record.text, [record.title, record.details, record.sourceId], match)
        return terms ? [{ ...record, excerpt: excerptOf(record.text, terms) }] : []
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
  const attached = matches.map((record) => {
    const match = record.kind === 'literature' ? hits.get(record.sourceId) : undefined
    return match ? { ...record, passages: passagesOf(match) } : record
  })
  const listed = new Set(attached.filter((record) => record.kind === 'literature').map((record) => record.sourceId))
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
