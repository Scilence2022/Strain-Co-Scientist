import MiniSearch from 'minisearch'
import type { CampaignSnapshot, ExperimentalResult, Review, StrainDesign } from '@shared/domain'
import type { LiteratureRecord } from '@shared/literature'
import type { Translate } from './i18n/locale'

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

export type KnowledgeExcerpt = { parts: { text: string; match: boolean }[] }
export type KnowledgeMatch = KnowledgeEntry & { excerpt?: KnowledgeExcerpt }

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

function tokenize(text: string): string[] {
  const words = text.normalize('NFKC').match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}\p{M}])+/gu) ?? []
  return words.flatMap((word) => {
    if (!/^\p{Script=Han}/u.test(word)) return [word]
    const characters = Array.from(word)
    // Keep single-character queries and use adjacent pairs for longer matches.
    const pairs = characters.slice(1).map((character, index) => characters[index] + character)
    return [...characters, ...pairs]
  })
}

const EXCERPT_BEFORE = 60
const EXCERPT_AFTER = 120
const EXCERPT_TRIM = 20

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The passage of `text` around the densest cluster of matched terms, kept within
 * the line (record field) that contains it, with every matched term marked.
 */
function excerptOf(text: string, terms: string[]): KnowledgeExcerpt | undefined {
  const body = text.normalize('NFKC')
  const pattern = [...new Set(terms)].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')
  if (!body || !pattern) return
  const matches = [...body.matchAll(new RegExp(pattern, 'giu'))]
    .map(({ 0: value, index }) => ({ value, index, term: value.toLowerCase() }))
  if (!matches.length) return

  const window = (match: typeof matches[number]) => [match.index - EXCERPT_BEFORE, match.index + match.value.length + EXCERPT_AFTER] as const
  const depth = (match: typeof matches[number]) =>
    new Set(matches.filter((other) => {
      const [from, to] = window(match)
      return other.index >= from && other.index + other.value.length <= to
    }).map(({ term }) => term)).size
  let anchor = matches[0]
  for (const match of matches) {
    const ranking = depth(match) - depth(anchor) || match.value.length - anchor.value.length
    if (ranking > 0) anchor = match
  }

  const lineStart = body.lastIndexOf('\n', anchor.index - 1) + 1
  const lineEnd = body.indexOf('\n', anchor.index)
  const lineLimit = lineEnd === -1 ? body.length : lineEnd
  let start = Math.max(lineStart, anchor.index - EXCERPT_BEFORE)
  let end = Math.min(lineLimit, anchor.index + anchor.value.length + EXCERPT_AFTER)
  if (start > lineStart) {
    const space = body.indexOf(' ', start)
    if (space !== -1 && space - start <= EXCERPT_TRIM) start = space + 1
  }
  if (end < lineLimit) {
    const space = body.lastIndexOf(' ', end)
    if (space >= anchor.index + anchor.value.length && end - space <= EXCERPT_TRIM) end = space
  }

  const parts: KnowledgeExcerpt['parts'] = []
  if (start > lineStart) parts.push({ text: '…', match: false })
  let cursor = start
  for (const match of matches) {
    if (match.index < start || match.index + match.value.length > end) continue
    if (match.index > cursor) parts.push({ text: body.slice(cursor, match.index), match: false })
    parts.push({ text: match.value, match: true })
    cursor = match.index + match.value.length
  }
  if (cursor < end) parts.push({ text: body.slice(cursor, end), match: false })
  if (end < lineLimit) parts.push({ text: '…', match: false })
  return {
    parts: parts.map((part) => part.match ? part : { ...part, text: part.text.replace(/\s+/g, ' ') })
      .filter((part) => part.text)
  }
}

export function createKnowledgeSearch(entries: KnowledgeEntry[]) {
  const sorted = [...entries].sort((a, b) => b.date - a.date || a.title.localeCompare(b.title))
  const byId = new Map(sorted.map((entry) => [`${entry.kind}:${entry.sourceId}`, entry]))
  const index = new MiniSearch({
    fields: ['title', 'details', 'text', 'sourceId'],
    storeFields: ['kind'],
    tokenize,
    searchOptions: {
      boost: { title: 3, sourceId: 2 },
      combineWith: 'AND',
      prefix: (term, index, terms) => index === terms.length - 1 && term.length >= 2 && !/^\p{Script=Han}/u.test(term)
    }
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
