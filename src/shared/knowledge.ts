import { z } from 'zod'
import type { ExperimentalResult, HostContext, HostPresetId } from './domain'
import { hostDisplayName } from './hosts'

/**
 * A knowledge entry: a conclusion distilled from a project's results, designs,
 * syntheses or literature, kept as a short claim with the records it rests on.
 * Entries are maintained by the scientist and can be refuted or retired when
 * later evidence contradicts them, so the project remembers what was learned
 * without mistaking it for a measurement.
 */
export const knowledgeEntryKinds = ['finding', 'negative-result', 'constraint', 'lesson'] as const
export type KnowledgeEntryKind = (typeof knowledgeEntryKinds)[number]

export const knowledgeEntryStatuses = ['active', 'refuted', 'retired'] as const
export type KnowledgeEntryStatus = (typeof knowledgeEntryStatuses)[number]

/**
 * Three-tier knowledge scoping:
 * - `project`: scoped to the current campaign (and optionally a project pathway).
 * - `chassis`: shared across projects targeting the same microbial host.
 * - `lab`: lab-wide operational/tooling knowledge applicable across hosts and projects.
 */
export const knowledgeEntryTiers = ['project', 'chassis', 'lab'] as const
export type KnowledgeEntryTier = (typeof knowledgeEntryTiers)[number]

/**
 * The hosts an entry can be scoped to. A claim established in E. coli must not
 * steer a yeast design, so retrieval skips entries whose host differs from the
 * project's; an entry without a host is treated as host-independent.
 */
export const knowledgeEntryHosts = [
  'ecoli', 'scerevisiae', 'cglutamicum', 'bsubtilis', 'pputida', 'ppastoris', 'custom'
] as const satisfies readonly Exclude<HostPresetId, 'agnostic'>[]
export type KnowledgeEntryHost = (typeof knowledgeEntryHosts)[number]

/** The project records an entry can cite, each opening its own view. */
export const knowledgeSourceKinds = ['design', 'result', 'literature', 'roadmap'] as const
export type KnowledgeSourceKind = (typeof knowledgeSourceKinds)[number]
export type KnowledgeSource = { kind: KnowledgeSourceKind; id: string; note?: string }

const text = (max: number) => z.string().max(max)
const recordId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/, 'Invalid identifier')
const namedHost = (entry: { host?: KnowledgeEntryHost; hostName?: string }) =>
  entry.host !== 'custom' || !!entry.hostName?.trim()

export const knowledgeEntryInputSchema = z.object({
  statement: text(2000).trim().min(1),
  kind: z.enum(knowledgeEntryKinds),
  status: z.enum(knowledgeEntryStatuses),
  /** Storage & sharing tier; defaults to `project` when omitted. */
  tier: z.enum(knowledgeEntryTiers).optional(),
  /** Host the claim was established in; absent means any host. */
  host: z.enum(knowledgeEntryHosts).optional(),
  /** Name of the custom host, required when host is custom. */
  hostName: text(200).optional(),
  /** Project pathway the claim applies to; absent means any pathway. */
  pathwayId: recordId.optional(),
  /** Conditions or batch the claim holds for. */
  scope: text(500).optional(),
  sources: z.array(z.object({
    kind: z.enum(knowledgeSourceKinds), id: recordId, note: text(1000).optional()
  })).max(20),
  notes: text(4000).optional(),
  refutation: text(2000).optional(),
  /** Defaults to "Scientist" when omitted. */
  author: text(300).optional()
}).refine((entry) => entry.status === 'active' || !!entry.refutation?.trim(), {
  path: ['refutation'], message: 'Explain why this entry was refuted or retired'
}).refine(namedHost, { path: ['hostName'], message: 'Name the custom host' })
export type KnowledgeEntryInput = z.infer<typeof knowledgeEntryInputSchema>

export const knowledgeEntryRecordSchema = knowledgeEntryInputSchema.safeExtend({
  id: recordId,
  createdAt: z.number().nonnegative(),
  updatedAt: z.number().nonnegative(),
  author: text(300),
  originProjectTitle: z.string().optional(),
  // Persisted cross-references can predate the stricter input identifier rules.
  sources: z.array(z.object({
    kind: z.enum(knowledgeSourceKinds), id: z.string().min(1), note: z.string().optional()
  }))
})

export type KnowledgeEntry = {
  id: string
  createdAt: number
  updatedAt: number
  author: string
  /** The claim, in one or two sentences. */
  statement: string
  kind: KnowledgeEntryKind
  status: KnowledgeEntryStatus
  /** Sharing tier: project (default), cross-project chassis, or lab-global. */
  tier?: KnowledgeEntryTier
  /** Title of the source project when an entry was promoted into shared knowledge. */
  originProjectTitle?: string
  host?: KnowledgeEntryHost
  hostName?: string
  pathwayId?: string
  /** Conditions or batch the claim holds for. */
  scope?: string
  sources: KnowledgeSource[]
  /** Rationale and caveats. */
  notes?: string
  /** Why the entry no longer holds; present unless active. */
  refutation?: string
}

/** What a calibration review suggests the project should remember from its results. */
export const knowledgeProposalSchema = z.object({
  statement: text(2000).trim().min(1),
  kind: z.enum(knowledgeEntryKinds),
  scope: text(500).optional(),
  notes: text(4000).optional()
})
export type KnowledgeProposalInput = z.infer<typeof knowledgeProposalSchema>

/** A proposal awaiting the scientist's confirmation; it never reaches the index or the prompts. */
export type KnowledgeProposal = {
  id: string
  createdAt: number
  /** The calibration review that proposed it. */
  reviewId: string
  designId: string
  statement: string
  kind: KnowledgeEntryKind
  /** The host the reviewed design was built in, offered as the entry's scope. */
  host?: KnowledgeEntryHost
  hostName?: string
  /** The pathway recorded on the reviewed design. */
  pathwayId?: string
  scope?: string
  notes?: string
  /** The design and the recorded results the review was interpreting. */
  sources: KnowledgeSource[]
}

const normalized = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

const sameCustomHost = (entry: string | undefined, host: string | undefined) => {
  const a = normalized(entry ?? ''), b = normalized(host ?? '')
  return !!a && !!b && (a.includes(b) || b.includes(a))
}

/** Whether an entry's structured scope covers the selected host and pathway. */
export function knowledgeAppliesTo(
  entry: Pick<KnowledgeEntry, 'host' | 'hostName' | 'pathwayId'>, host: HostContext | undefined, pathwayId?: string
): boolean {
  if (entry.pathwayId && entry.pathwayId !== pathwayId) return false
  if (!entry.host || !host || host.preset === 'agnostic') return true
  if (entry.host !== host.preset) return false
  return entry.host !== 'custom' || sameCustomHost(entry.hostName, host.customName)
}

/** Display the host, pathway title and conditions as one scope line. */
export function knowledgeScope(entry: Pick<KnowledgeEntry, 'host' | 'hostName' | 'scope'>, pathwayTitle?: string): string | undefined {
  return [entry.host && hostDisplayName(entry.host, entry.hostName), pathwayTitle, entry.scope?.trim()]
    .filter(Boolean).join(' · ') || undefined
}

/** Count source links in saved entries, including entries retained for historical review. */
export function knowledgeCoverage(
  results: readonly ExperimentalResult[], entries: readonly KnowledgeEntry[]
) {
  const citedDesigns = new Set<string>()
  const citedResults = new Set<string>()
  for (const { sources } of entries) {
    for (const { kind, id } of sources) {
      if (kind === 'design') citedDesigns.add(id)
      if (kind === 'result') citedResults.add(id)
    }
  }

  const testedDesigns = new Set<string>()
  const coveredDesigns = new Set<string>()
  const uncitedResults: ExperimentalResult[] = []
  let coveredResults = 0
  for (const result of results) {
    if (result.status !== 'recorded') continue
    testedDesigns.add(result.designId)
    const cited = citedResults.has(result.id)
    if (cited || citedDesigns.has(result.designId)) coveredDesigns.add(result.designId)
    if (cited) coveredResults++
    else uncitedResults.push(result)
  }

  return {
    designs: { covered: coveredDesigns.size, total: testedDesigns.size },
    results: { covered: coveredResults, total: coveredResults + uncitedResults.length },
    uncitedResults
  }
}
