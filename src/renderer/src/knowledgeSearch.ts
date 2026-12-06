import MiniSearch from 'minisearch'
import type { CampaignSnapshot, ExperimentalResult, StrainDesign } from '@shared/domain'
import type { LiteratureRecord } from '@shared/literature'
import type { Translate } from './i18n/locale'

export const knowledgeKinds = ['literature', 'design', 'result', 'roadmap'] as const
export type KnowledgeKind = (typeof knowledgeKinds)[number]

export type KnowledgeEntry = {
  sourceId: string
  title: string
  details: string
  date: number
} & (
  { kind: 'literature' | 'roadmap' } |
  { kind: 'design'; status: StrainDesign['status']; evidence: StrainDesign['evidence'] } |
  { kind: 'result'; outcome: ExperimentalResult['outcome']; status: ExperimentalResult['status'] }
)

export function knowledgeEntries(
  { campaign, designs, results, metaReviews }: Pick<CampaignSnapshot, 'campaign' | 'designs' | 'results' | 'metaReviews'>,
  literature: readonly LiteratureRecord[],
  t: Translate
): KnowledgeEntry[] {
  const entries: KnowledgeEntry[] = []
  const designTitles = new Map<string, string>()

  for (const paper of literature) {
    entries.push({
      kind: 'literature', sourceId: paper.id, title: paper.title, date: paper.addedAt,
      details: [paper.firstAuthor, paper.year, paper.doi].filter(Boolean).join(' · ')
    })
  }

  for (const design of designs) {
    if (design.campaignId !== campaign.id) continue
    designTitles.set(design.id, design.title)
    entries.push({
      kind: 'design', sourceId: design.id, title: design.title, date: design.createdAt,
      details: [design.chassis, design.engineeringScope?.pathway?.title].filter(Boolean).join(' · '),
      status: design.status, evidence: design.evidence
    })
  }

  for (const result of results) {
    if (result.campaignId !== campaign.id) continue
    entries.push({
      kind: 'result', sourceId: result.id, title: result.runLabel || t('notebook.record', { id: result.id }),
      date: result.createdAt, details: [designTitles.get(result.designId), result.author].filter(Boolean).join(' · '),
      outcome: result.outcome, status: result.status
    })
  }

  for (const meta of metaReviews) {
    if (meta.campaignId !== campaign.id || !(meta.overview.summary.trim() || meta.overview.areas.length)) continue
    entries.push({
      kind: 'roadmap', sourceId: meta.id, title: t('knowledge.roadmapCycle', { cycle: meta.cycle }),
      date: meta.createdAt, details: meta.overview.areas.map(({ title }) => title).join(' · ')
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

export function createKnowledgeSearch(entries: KnowledgeEntry[]) {
  const sorted = [...entries].sort((a, b) => b.date - a.date || a.title.localeCompare(b.title))
  const byId = new Map(sorted.map((entry) => [`${entry.kind}:${entry.sourceId}`, entry]))
  const index = new MiniSearch({
    fields: ['title', 'details', 'sourceId'],
    storeFields: ['kind'],
    tokenize,
    searchOptions: {
      boost: { title: 3, sourceId: 2 },
      combineWith: 'AND',
      prefix: (term, index, terms) => index === terms.length - 1 && term.length >= 2 && !/^\p{Script=Han}/u.test(term)
    }
  })
  index.addAll(Array.from(byId, ([id, entry]) => ({ ...entry, id })))

  return (query: string, kind: KnowledgeKind | ''): KnowledgeEntry[] => {
    if (!query.trim()) return kind ? sorted.filter((entry) => entry.kind === kind) : sorted
    return index.search(query, { filter: (hit) => !kind || hit.kind === kind }).map(({ id }) => byId.get(id)!)
  }
}
