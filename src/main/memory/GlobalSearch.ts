import type { CampaignSnapshot } from '@shared/domain'
import { hostDisplayName } from '@shared/hosts'
import type { GlobalSearchHit, GlobalSearchOptions } from '@shared/ipc'
import type { KnowledgeEntry, KnowledgeEntryTier } from '@shared/knowledge'
import { excerptOf, ftsPrefix, ftsQueryTokens, leadOf, markedExcerpt, wordsOf } from '@shared/knowledgeText'
import type { LiteratureRecord } from '@shared/literature'

export type SearchDocument = Pick<GlobalSearchHit,
  'recordId' | 'kind' | 'campaignId' | 'campaignTitle' | 'title' | 'knowledgeStatus' | 'knowledgeTier'
> & { body: string; updatedAt: number }

export type SearchOptions = GlobalSearchOptions & { projectId?: string }

export function searchWindow({ limit = 30, offset = 0 }: SearchOptions) {
  return {
    limit: Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.trunc(limit))) : 30,
    offset: Number.isSafeInteger(offset) && offset > 0 ? offset : 0
  }
}

/** Use the same searchable fields and ownership for both storage backends. */
export function* studyDocuments(snap: CampaignSnapshot): Generator<SearchDocument> {
  const owner = { campaignId: snap.campaign.id, campaignTitle: snap.campaign.title }
  for (const d of snap.designs ?? []) {
    const body = [
      d.summary, d.mechanism, d.predictedEffect,
      ...(d.interventions ?? []).map((iv) => `${iv.type} ${iv.targets.join(' ')} ${iv.details}`),
      ...(d.metabolicTargets ?? []).map((t) => `${t.name} ${t.hypothesis} ${t.readout}`),
      ...(d.risks ?? []),
      ...(d.citations ?? []).map((c) => `${c.title} ${c.note ?? ''}`)
    ].filter(Boolean).join('\n')
    yield { ...owner, recordId: d.id, kind: 'design', title: d.title, body, updatedAt: d.createdAt }
  }
  for (const r of snap.reviews ?? []) {
    yield {
      ...owner, recordId: r.id, kind: 'review', title: `${r.type} review (${r.verdict})`,
      body: [r.narrative, ...r.evidence].join('\n'), updatedAt: r.createdAt
    }
  }
  for (const res of snap.results ?? []) {
    const title = [res.runLabel, res.strainLabel, res.outcome].filter(Boolean).join(' · ') || res.outcome
    const body = [res.observations, res.conditions, res.assay, res.controlStrain].filter(Boolean).join('\n')
    yield { ...owner, recordId: res.id, kind: 'result', title, body, updatedAt: res.createdAt }
  }
  for (const meta of snap.metaReviews ?? []) {
    const body = [
      meta.overview.summary, ...(meta.overview.openGaps ?? []), ...meta.critiquePatterns,
      ...meta.overview.areas.map((a) => [
        a.phaseLabel, a.title, a.justification, ...(a.dependsOn ?? []), a.decisionRule,
        ...(a.readouts ?? []), ...a.exampleExperiments
      ].filter(Boolean).join(' '))
    ].filter(Boolean).join('\n')
    yield { ...owner, recordId: meta.id, kind: 'roadmap', title: `Cycle ${meta.cycle} roadmap`, body, updatedAt: meta.createdAt }
  }
}

export function knowledgeDocument(
  entry: KnowledgeEntry, campaignId: string, title: string, tier: KnowledgeEntryTier
): SearchDocument {
  const body = [
    entry.notes, entry.refutation, entry.scope, entry.host && hostDisplayName(entry.host, entry.hostName),
    ...entry.sources.map(({ note }) => note), entry.originProjectTitle
  ].filter(Boolean).join('\n')
  return {
    campaignId, campaignTitle: tier === 'project' ? title : tier === 'lab' ? 'Lab knowledge' : 'Chassis knowledge',
    recordId: entry.id, kind: 'knowledge', title: entry.statement, body, updatedAt: entry.updatedAt,
    knowledgeStatus: entry.status, knowledgeTier: tier
  }
}

export function literatureDocument(record: LiteratureRecord, campaignId: string, campaignTitle: string): SearchDocument {
  const body = [[record.firstAuthor, record.year, record.doi].filter(Boolean).join(' · '), record.url]
    .filter(Boolean).join('\n')
  return { campaignId, campaignTitle, recordId: record.id, kind: 'literature', title: record.title, body, updatedAt: record.addedAt }
}

export function searchHit(doc: SearchDocument, terms: string[], score: number): GlobalSearchHit {
  const { body, updatedAt, ...hit } = doc
  const id = doc.campaignId
  const owner: GlobalSearchHit['owner'] = doc.kind !== 'knowledge' && doc.kind !== 'literature'
    ? { kind: 'study', id }
    : id === '__shared__' ? { kind: 'shared' } : { kind: 'project', id }
  const excerpt = terms.length ? excerptOf(body, terms) ?? excerptOf(doc.title, terms) : undefined
  return {
    ...hit, owner, score, date: updatedAt,
    snippet: excerpt ? markedExcerpt(excerpt) : leadOf(body) || doc.title,
    ...(excerpt && { snippetParts: excerpt.parts })
  }
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

/** JSON-only workspaces scan the in-memory records. Rank title hits above body hits. */
export function searchDocuments(docs: Iterable<SearchDocument>, query: string, opts: SearchOptions): GlobalSearchHit[] {
  const terms = ftsQueryTokens(query)
  if (query.trim() && !terms.length) return []
  const { limit, offset } = searchWindow(opts)
  const matches = terms.map((term) => {
    if (/^\p{Script=Han}/u.test(term)) return (word: string) => word.includes(term)
    return ftsPrefix(term) ? (word: string) => word.startsWith(term) : (word: string) => word === term
  })
  const found: { doc: SearchDocument; score: number }[] = []
  for (const doc of docs) {
    if (opts.campaignId && !(doc.kind === 'knowledge' && doc.campaignId === '__shared__')) {
      const asset = doc.kind === 'knowledge' || doc.kind === 'literature'
      if (doc.campaignId !== (asset ? opts.projectId ?? opts.campaignId : opts.campaignId)) continue
    }
    if (opts.kind ? opts.kind !== doc.kind : !terms.length && doc.kind === 'review') continue
    if (opts.knowledgeStatus && doc.knowledgeStatus !== opts.knowledgeStatus) continue
    if (opts.knowledgeTier && doc.knowledgeTier !== opts.knowledgeTier) continue
    let score = 0
    if (terms.length) {
      const title = wordsOf(`${doc.title}\n${doc.recordId}`.normalize('NFKC').toLowerCase())
      const body = wordsOf(doc.body.normalize('NFKC').toLowerCase())
      if (!matches.every((match) => {
        const weight = title.some(match) ? 2 : body.some(match) ? 1 : 0
        score += weight
        return weight > 0
      })) continue
    }
    found.push({ doc, score })
  }
  return found.sort((a, b) =>
    (terms.length ? b.score - a.score : b.doc.updatedAt - a.doc.updatedAt) ||
    compare(a.doc.campaignId, b.doc.campaignId) || compare(a.doc.kind, b.doc.kind) || compare(a.doc.recordId, b.doc.recordId)
  ).slice(offset, offset + limit).map(({ doc, score }) => searchHit(doc, terms, score))
}
