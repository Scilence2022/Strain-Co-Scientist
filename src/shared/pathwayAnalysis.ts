import { MAX_PATHWAY_REACTIONS, type PathwayReaction } from './engineering'
import type { ReferenceReaction } from './metabolicReference'

const CURRENCY_METABOLITES = new Set([
  'water', 'h2o', 'atp', 'adp', 'amp', 'gtp', 'gdp', 'gmp', 'ctp', 'cdp', 'utp', 'udp',
  'nad', 'nad+', 'nadh', 'nadp', 'nadp+', 'nadph', 'fad', 'fadh2', 'fmn', 'fmnh2',
  'coa', 'coenzyme a', 'co2', 'o2', 'oxygen', 'h+', 'h', 'proton', 'nh3', 'nh4+', 'ammonia',
  'phosphate', 'orthophosphate', 'pi', 'diphosphate', 'pyrophosphate', 'ppi',
  'quinone', 'hydroquinone', 'ubiquinone', 'ubiquinol',
  'sam', 's-adenosyl-l-methionine', 's-adenosyl-l-homocysteine', 'sah',
  'acceptor', 'reduced acceptor', 'donor', 'oxidized donor'
])

function normalizeMetabolite(name: string): string {
  return name
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[⁺]/g, '+')
    .replace(/[⁻]/g, '-')
    .replace(/[₂]/g, '2')
    .replace(/[₃]/g, '3')
    .replace(/[₄]/g, '4')
    .replace(/\s+/g, ' ')
}

export function isCurrencyMetabolite(name: string): boolean {
  return CURRENCY_METABOLITES.has(normalizeMetabolite(name))
}

export interface PathwayTopologySummary {
  stepCount: number
  entryMetabolites: string[]
  terminalMetabolites: string[]
  intermediates: string[]
  cofactors: string[]
  ecNumbers: string[]
  componentCount: number
  disconnected: boolean
  suggestedBasis: string
}

/**
 * Summarize precursors, intermediates, terminal products, cofactors, and connectivity
 * for a scientist-assembled reaction list.
 */
export function analyzePathwayReactions(reactions: PathwayReaction[]): PathwayTopologySummary {
  if (!reactions.length) {
    return {
      stepCount: 0,
      entryMetabolites: [],
      terminalMetabolites: [],
      intermediates: [],
      cofactors: [],
      ecNumbers: [],
      componentCount: 0,
      disconnected: false,
      suggestedBasis: ''
    }
  }

  const displayName = new Map<string, string>()
  const asReactant = new Set<string>()
  const asProduct = new Set<string>()
  const cofactorSet = new Map<string, string>()
  const ecSet = new Set<string>()

  const register = (raw: string, bucket: Set<string>) => {
    const trimmed = raw.trim()
    if (!trimmed) return
    const norm = normalizeMetabolite(trimmed)
    if (!displayName.has(norm)) displayName.set(norm, trimmed)
    if (isCurrencyMetabolite(trimmed)) {
      if (!cofactorSet.has(norm)) cofactorSet.set(norm, trimmed)
    } else {
      bucket.add(norm)
    }
  }

  // Track which reaction indices touch each non-currency metabolite to compute connected components.
  const metaboliteToReactions = new Map<string, number[]>()

  reactions.forEach((reaction, idx) => {
    const touched = new Set<string>()
    for (const r of reaction.reactants) {
      register(r, asReactant)
      const norm = normalizeMetabolite(r)
      if (!isCurrencyMetabolite(r)) touched.add(norm)
    }
    for (const p of reaction.products) {
      register(p, asProduct)
      const norm = normalizeMetabolite(p)
      if (!isCurrencyMetabolite(p)) touched.add(norm)
    }
    for (const norm of touched) {
      const list = metaboliteToReactions.get(norm)
      if (list) list.push(idx)
      else metaboliteToReactions.set(norm, [idx])
    }
    for (const ec of reaction.ecNumbers ?? []) {
      if (ec.trim()) ecSet.add(ec.trim())
    }
  })

  const entryMetabolites = [...asReactant]
    .filter((m) => !asProduct.has(m))
    .map((m) => displayName.get(m)!)
  const terminalMetabolites = [...asProduct]
    .filter((m) => !asReactant.has(m))
    .map((m) => displayName.get(m)!)
  const intermediates = [...asReactant]
    .filter((m) => asProduct.has(m))
    .map((m) => displayName.get(m)!)

  // Union-Find over reaction indices sharing a non-currency metabolite
  const parent = reactions.map((_, i) => i)
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])))
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[ra] = rb
  }
  for (const indices of metaboliteToReactions.values()) {
    for (let i = 1; i < indices.length; i++) union(indices[0], indices[i])
  }
  const componentCount = new Set(reactions.map((_, i) => find(i))).size

  const startLabel = entryMetabolites.slice(0, 2).join(' + ')
  const endLabel = terminalMetabolites.slice(0, 2).join(' + ')
  const suggestedBasis = startLabel && endLabel ? `${startLabel} → ${endLabel}` : ''

  return {
    stepCount: reactions.length,
    entryMetabolites,
    terminalMetabolites,
    intermediates,
    cofactors: [...cofactorSet.values()],
    ecNumbers: [...ecSet],
    componentCount,
    disconnected: reactions.length > 1 && componentCount > 1,
    suggestedBasis
  }
}

export function flipReactionDirection(reaction: PathwayReaction): PathwayReaction {
  return {
    ...reaction,
    reactants: [...reaction.products],
    products: [...reaction.reactants]
  }
}

export function referenceReactionToPathwayReaction(
  reaction: ReferenceReaction,
  sourcePathwayId?: string
): PathwayReaction {
  const baseName = reaction.name && reaction.name.toLowerCase() !== reaction.id.toLowerCase()
    ? `${reaction.id} · ${reaction.name}`
    : reaction.id
  const name = baseName.length > 150 ? `${baseName.slice(0, 147)}...` : baseName
  return {
    ...reaction.networkReaction,
    name,
    reactionId: reaction.id,
    ...(reaction.ecNumbers.length ? { ecNumbers: [...reaction.ecNumbers] } : {}),
    equation: reaction.equation,
    definition: reaction.definition,
    ...(sourcePathwayId ? { sourcePathwayId } : {})
  }
}

function reactionIdentityKey(reaction: PathwayReaction): string {
  if (reaction.reactionId?.trim()) return `id:${reaction.reactionId.trim().toUpperCase()}`
  const left = reaction.reactants.map(normalizeMetabolite).sort().join('|')
  const right = reaction.products.map(normalizeMetabolite).sort().join('|')
  return `eq:${normalizeMetabolite(reaction.name)}:${left}:${right}`
}

export function reactionMatchesKey(a: PathwayReaction, b: PathwayReaction): boolean {
  return reactionIdentityKey(a) === reactionIdentityKey(b)
}

export function mergeUniqueReactions(
  existing: PathwayReaction[],
  incoming: PathwayReaction[],
  maxCount = MAX_PATHWAY_REACTIONS
): { reactions: PathwayReaction[]; added: number; skippedDuplicates: number; truncated: number } {
  const seen = new Set(existing.map(reactionIdentityKey))
  const next = [...existing]
  let added = 0
  let skippedDuplicates = 0
  let truncated = 0

  for (const reaction of incoming) {
    const key = reactionIdentityKey(reaction)
    if (seen.has(key)) {
      skippedDuplicates++
      continue
    }
    if (next.length >= maxCount) {
      truncated++
      continue
    }
    seen.add(key)
    next.push(reaction)
    added++
  }

  return { reactions: next, added, skippedDuplicates, truncated }
}
