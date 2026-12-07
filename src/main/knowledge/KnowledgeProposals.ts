import {
  knowledgeAppliesTo, type KnowledgeEntry, type KnowledgeEntryHost, type KnowledgeProposal,
  type KnowledgeProposalInput, type KnowledgeSource
} from '@shared/knowledge'
import type { Store } from '../memory/Store'
import { genId } from '../util/id'
import { readJson } from './KnowledgeEntries'

const FILE = 'proposals.json'

const normalize = (statement: string) => statement.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** Where a proposal came from: the review, the design it interpreted, its recorded results, and the host they were built in. */
export type KnowledgeProposalOrigin = {
  designId: string
  reviewId: string
  sources: KnowledgeSource[]
  host?: KnowledgeEntryHost
  hostName?: string
  pathwayId?: string
}

/**
 * Knowledge entries proposed by calibration reviews, waiting for the scientist
 * to confirm or dismiss them. Proposals live beside the entries but are never
 * indexed or injected into prompts; only a confirmed proposal becomes an entry.
 */
export class KnowledgeProposals {
  constructor(
    private readonly store: Store,
    private readonly entries: { list(projectId: string): Promise<Pick<KnowledgeEntry, 'statement' | 'host' | 'hostName' | 'pathwayId'>[]> }
  ) {}

  list(projectId: string): Promise<KnowledgeProposal[]> {
    return this.store.withKnowledgeDirectory(projectId, (directory) => readJson<KnowledgeProposal>(directory, FILE))
  }

  /**
   * Record new proposals, skipping ones whose statement an existing entry or a
   * pending proposal already carries, so repeated calibration reviews of the
   * same results do not pile up duplicates. Returns the proposals that were added.
   */
  async add(
    projectId: string, origin: KnowledgeProposalOrigin, proposals: KnowledgeProposalInput[]
  ): Promise<KnowledgeProposal[]> {
    const host = origin.host ? { preset: origin.host, customName: origin.hostName } : undefined
    const applies = (item: Pick<KnowledgeEntry, 'host' | 'hostName' | 'pathwayId'>) => knowledgeAppliesTo(item, host, origin.pathwayId)
    const known = new Set((await this.entries.list(projectId)).filter(applies).map(({ statement }) => normalize(statement)))
    return this.store.withKnowledgeDirectory(projectId, async (directory, write) => {
      const existing = await readJson<KnowledgeProposal>(directory, FILE)
      for (const proposal of existing.filter(applies)) known.add(normalize(proposal.statement))
      const added = proposals.flatMap(({ statement, kind, scope, notes }) => {
        const key = normalize(statement)
        if (!key || known.has(key)) return []
        known.add(key)
        return [{
          id: genId(12), createdAt: Date.now(), statement, kind,
          reviewId: origin.reviewId, designId: origin.designId, sources: origin.sources,
          host: origin.host, hostName: origin.host === 'custom' ? origin.hostName?.trim() || undefined : undefined,
          pathwayId: origin.pathwayId,
          scope: scope?.trim() || undefined, notes: notes?.trim() || undefined
        }]
      })
      if (added.length) await write(FILE, [...added, ...existing])
      return added
    })
  }

  async remove(projectId: string, proposalId: string): Promise<KnowledgeProposal[]> {
    return this.store.withKnowledgeDirectory(projectId, async (directory, write) => {
      const remaining = (await readJson<KnowledgeProposal>(directory, FILE)).filter(({ id }) => id !== proposalId)
      await write(FILE, remaining)
      return remaining
    })
  }
}
