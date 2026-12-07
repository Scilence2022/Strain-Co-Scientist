import MiniSearch from 'minisearch'
import type { CampaignSnapshot } from '@shared/domain'
import type { KnowledgeEntry, KnowledgeEntryKind, KnowledgeSource } from '@shared/knowledge'
import { knowledgeAppliesTo, knowledgeScope } from '@shared/knowledge'
import { prefixSearch, tokenize } from '@shared/knowledgeText'
import { effectiveHost, selectedPathway } from '@shared/engineering'
import type { LiteraturePassageHit, LiteratureRecord } from '@shared/literature'
import type { Store } from '../memory/Store'
import type { LiteratureFullText } from '../reference/LiteratureFullText'
import type { LiteratureLibrary } from '../reference/LiteratureLibrary'
import type { KnowledgeEntries } from './KnowledgeEntries'

const ENTRY_LIMIT = 5
const PASSAGE_LIMIT = 3
const KIND_LABELS: Record<KnowledgeEntryKind, string> = {
  finding: 'finding', 'negative-result': 'negative result', constraint: 'constraint', lesson: 'lesson'
}

export type KnowledgeContext = { text: string; entries: number; passages: number }

type EntryIndex = { signature: string; index: MiniSearch<KnowledgeEntry> }

/**
 * Retrieves the project knowledge relevant to an agent's task — active knowledge
 * entries and passages from attached literature — and renders it as a prompt
 * block. Queries are tried most specific first; every query term must match, so
 * a design's gene targets surface a recorded negative result about that gene
 * while the product and host keep broader entries reachable.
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
    const snapshot = this.store.getSnapshot(campaignId)
    if (!snapshot) return
    // A conclusion established in another host must not steer this project's designs.
    const host = effectiveHost(snapshot.campaign)
    const pathway = selectedPathway(snapshot.campaign)
    const active = (await this.entries.list(campaignId)).filter((entry) =>
      entry.status === 'active' && knowledgeAppliesTo(entry, host, pathway?.id))
    const index = this.indexFor(campaignId, active)
    const byId = new Map(active.map((entry) => [entry.id, entry]))
    const literature = await this.library.list(campaignId)

    const found = new Map<string, KnowledgeEntry>()
    const passages: { record: LiteratureRecord; hit: LiteraturePassageHit }[] = []
    for (const query of terms) {
      for (const { id } of index.search(query)) {
        if (found.size >= ENTRY_LIMIT) break
        const entry = byId.get(id)
        if (entry) found.set(id, entry)
      }
      if (passages.length >= PASSAGE_LIMIT) continue
      for (const match of (await this.fullText.search(campaignId, query)).matches) {
        const record = literature.find(({ id }) => id === match.recordId)
        if (record && !passages.some(({ record: listed }) => listed.id === record.id)) {
          passages.push({ record, hit: match.hits[0] })
          if (passages.length >= PASSAGE_LIMIT) break
        }
      }
    }
    if (!found.size && !passages.length) return

    const lines: string[] = []
    if (found.size) {
      const limited = host.preset === 'agnostic' ? '' : ' Host-scoped entries are limited to this project’s host.'
      lines.push(`Recorded conclusions (priors with a stated scope, not measurements of the design at hand; rely on them within scope and cite the sources).${limited}`)
      for (const entry of found.values()) {
        const scopeLine = knowledgeScope(entry, entry.pathwayId ? pathway?.title : undefined)
        lines.push(`- [${KIND_LABELS[entry.kind]}] ${entry.statement}${scopeLine ? ` (scope: ${scopeLine})` : ''}` +
          `${entry.notes ? ` Notes: ${entry.notes}` : ''}${sourcesLine(entry.sources, snapshot, literature)}`)
      }
    }
    if (passages.length) {
      lines.push("Passages from the project's attached literature (check the paper and its conditions before relying on them):")
      for (const { record, hit } of passages) {
        lines.push(`- ${record.title}${record.firstAuthor ? ` (${record.firstAuthor}${record.year ? `, ${record.year}` : ''})` : ''}, ${hit.name}): ${hit.passage}`)
      }
    }
    return { text: lines.join('\n'), entries: found.size, passages: passages.length }
  }

  private indexFor(campaignId: string, active: KnowledgeEntry[]): MiniSearch<KnowledgeEntry> {
    const signature = active.map(({ id, updatedAt }) => `${id}:${updatedAt}`).join('|')
    const existing = this.indexes.get(campaignId)
    if (existing?.signature === signature) return existing.index
    const index = new MiniSearch<KnowledgeEntry>({
      fields: ['statement', 'scope', 'notes'], tokenize,
      searchOptions: { boost: { statement: 3 }, combineWith: 'AND', prefix: prefixSearch }
    })
    index.addAll(active.map((entry) => ({ ...entry, id: entry.id })))
    this.indexes.set(campaignId, { signature, index })
    return index
  }
}

function sourcesLine(sources: KnowledgeSource[], snapshot: CampaignSnapshot, literature: LiteratureRecord[]): string {
  const labels = sources.flatMap((source) => {
    const title = sourceTitle(source, snapshot, literature)
    return title === undefined ? [] : [`${source.kind} "${title}"${source.note ? ` (${source.note})` : ''}`]
  })
  return labels.length ? ` Sources: ${labels.join('; ')}` : ''
}

function sourceTitle({ kind, id }: KnowledgeSource, snapshot: CampaignSnapshot, literature: LiteratureRecord[]): string | undefined {
  switch (kind) {
    case 'design': return snapshot.designs.find(({ id: designId }) => designId === id)?.title
    case 'result': {
      const result = snapshot.results.find(({ id: resultId }) => resultId === id)
      return result ? [result.runLabel, result.observations.slice(0, 120)].filter(Boolean).join(': ') || undefined : undefined
    }
    case 'literature': return literature.find(({ id: paperId }) => paperId === id)?.title
    case 'roadmap': {
      const meta = snapshot.metaReviews.find(({ id: metaId }) => metaId === id)
      return meta ? `cycle ${meta.cycle} roadmap` : undefined
    }
  }
}
