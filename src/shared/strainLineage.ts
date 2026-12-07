import type { ExperimentalResult, Intervention, StrainInstance } from './domain'

export interface SaveStrainInstanceInput {
  campaignId: string
  id?: string
  label: string
  parentStrainId?: string
  designId?: string
  appliedEdits: Intervention[]
  genotypeSummary?: string
  notes?: string
}

export interface LineageNode {
  strain: StrainInstance
  parentId?: string
  depth: number
  deltaEdits: Intervention[]
  results: ExperimentalResult[]
  meanMeasured?: number
  meanBaseline?: number
  relativeChange?: number
  children: LineageNode[]
}

export interface EditMarginalEffect {
  editKey: string
  type: Intervention['type']
  target: string
  samples: number
  meanRelativeChange: number
  directSingleEditEffect?: number
}

export interface EpistasisFinding {
  strainId: string
  strainLabel: string
  editKeys: string[]
  observedRelativeChange: number
  expectedAdditiveChange: number
  epistasisDelta: number
  interaction: 'synergistic' | 'antagonistic' | 'additive'
}

export interface LineageAnalysis {
  roots: LineageNode[]
  editEffects: EditMarginalEffect[]
  epistasis: EpistasisFinding[]
}

const PREFIX_BY_TYPE: Partial<Record<Intervention['type'], string>> = {
  knockout: 'Δ',
  knockdown: '↓',
  overexpression: '↑',
  'promoter-swap': 'P:',
  'rbs-tuning': 'RBS:',
  'heterologous-pathway': '+',
  'transporter-engineering': '⇄',
  'cofactor-balancing': '⚖',
  'dynamic-regulation': '⏱',
  'enzyme-engineering': '*',
  other: '·'
}

/** Produce a compact canonical genotype string from a strain's cumulative edits. */
export function formatGenotypeSummary(edits: Intervention[], fallback = 'WT / unmodified'): string {
  if (!edits.length) return fallback
  const parts: string[] = []
  for (const iv of edits) {
    const prefix = PREFIX_BY_TYPE[iv.type] ?? '·'
    const targets = iv.targets.map((t) => t.trim()).filter(Boolean)
    if (targets.length) {
      parts.push(...targets.map((target) => `${prefix}${target}`))
    } else if (iv.details.trim()) {
      parts.push(`${prefix}${iv.details.trim().slice(0, 32)}`)
    }
  }
  return parts.length ? parts.join(', ') : fallback
}

/** Canonical `type:target` keys for decomposing individual genetic edits across lineages. */
export function interventionKey(iv: Intervention): string[] {
  const targets = iv.targets.map((t) => t.trim().toLowerCase()).filter(Boolean)
  if (!targets.length) {
    const detail = iv.details.trim().toLowerCase().slice(0, 40)
    return detail ? [`${iv.type}:${detail}`] : []
  }
  return targets.map((t) => `${iv.type}:${t}`)
}

export function editKeysForStrain(strain: StrainInstance): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const iv of strain.appliedEdits) {
    for (const k of interventionKey(iv)) {
      if (!seen.has(k)) {
        seen.add(k)
        out.push(k)
      }
    }
  }
  return out
}

function resultsForStrain(strain: StrainInstance, results: ExperimentalResult[]): ExperimentalResult[] {
  const normLabel = strain.label.trim().toLowerCase()
  return results.filter((r) => {
    if (r.status !== 'recorded' || r.targetId) return false
    if (r.strainId) return r.strainId === strain.id
    if (r.strainLabel && r.strainLabel.trim().toLowerCase() === normLabel) return true
    return false
  })
}

function summarizePerformance(
  matchedResults: ExperimentalResult[],
  parentMean?: number
): { meanMeasured?: number; meanBaseline?: number; relativeChange?: number } {
  const measured = matchedResults
    .map((r) => r.measuredValue)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const baselines = matchedResults
    .map((r) => r.baselineValue)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v !== 0)
  if (!measured.length) return {}
  const meanMeasured = measured.reduce((a, b) => a + b, 0) / measured.length
  const meanBaseline = baselines.length
    ? baselines.reduce((a, b) => a + b, 0) / baselines.length
    : parentMean
  const relativeChange =
    meanBaseline !== undefined && meanBaseline !== 0
      ? (meanMeasured - meanBaseline) / meanBaseline
      : undefined
  return { meanMeasured, meanBaseline, relativeChange }
}

/** Build the strain lineage forest, attaching matched wet-lab outcomes and parent-to-child deltas. */
export function buildLineageTree(
  strains: StrainInstance[],
  results: ExperimentalResult[]
): LineageNode[] {
  const byId = new Map(strains.map((s) => [s.id, s]))
  const childrenByParent = new Map<string, StrainInstance[]>()
  const roots: StrainInstance[] = []

  for (const s of strains) {
    if (s.parentStrainId && s.parentStrainId !== s.id && byId.has(s.parentStrainId)) {
      const list = childrenByParent.get(s.parentStrainId) ?? []
      list.push(s)
      childrenByParent.set(s.parentStrainId, list)
    } else {
      roots.push(s)
    }
  }

  const visited = new Set<string>()
  const buildNode = (strain: StrainInstance, depth: number, parent?: StrainInstance, parentMean?: number): LineageNode => {
    visited.add(strain.id)
    const matched = resultsForStrain(strain, results)
    const perf = summarizePerformance(matched, parentMean)
    const parentKeys = new Set(parent ? editKeysForStrain(parent) : [])
    const deltaEdits = strain.appliedEdits.filter((iv) =>
      interventionKey(iv).some((k) => !parentKeys.has(k))
    )
    const childList = (childrenByParent.get(strain.id) ?? []).filter((c) => !visited.has(c.id))
    return {
      strain,
      parentId: parent?.id,
      depth,
      deltaEdits,
      results: matched,
      ...perf,
      children: childList.map((child) => buildNode(child, depth + 1, strain, perf.meanMeasured))
    }
  }

  const forest = roots.map((root) => buildNode(root, 0))
  // Rescue disconnected cycles so nothing disappears silently.
  for (const s of strains) {
    if (!visited.has(s.id)) {
      forest.push(buildNode(s, 0))
    }
  }
  return forest
}

/**
 * Decompose single-edit marginal effects and flag synergistic vs antagonistic
 * epistasis across multi-edit strains in the lineage.
 */
export function analyzeLineageEffects(
  strains: StrainInstance[],
  results: ExperimentalResult[]
): LineageAnalysis {
  const roots = buildLineageTree(strains, results)
  const nodes = new Map<string, LineageNode>()
  const collect = (node: LineageNode) => {
    nodes.set(node.strain.id, node)
    node.children.forEach(collect)
  }
  roots.forEach(collect)

  // Estimate marginal effect per individual edit, prioritizing isolated single-edit strains
  // so multi-edit epistatic steps do not pollute the additive baseline expectation.
  const isolatedEditObs = new Map<string, number[]>()
  const singleEditObs = new Map<string, number[]>()
  const allEditObs = new Map<string, { type: Intervention['type']; target: string; values: number[] }>()

  for (const node of nodes.values()) {
    const keys = editKeysForStrain(node.strain)
    const rel = node.relativeChange
    if (rel === undefined) continue

    for (const key of keys) {
      const sep = key.indexOf(':')
      const type = key.slice(0, sep) as Intervention['type']
      const target = key.slice(sep + 1)
      const entry = allEditObs.get(key) ?? { type, target, values: [] }
      entry.values.push(rel)
      allEditObs.set(key, entry)
    }

    if (keys.length === 1) {
      const list = isolatedEditObs.get(keys[0]) ?? []
      list.push(rel)
      isolatedEditObs.set(keys[0], list)
    }

    // Direct step delta if this strain adds exactly one new edit beyond its parent.
    const parentNode = node.parentId ? nodes.get(node.parentId) : undefined
    const parentKeys = new Set(parentNode ? editKeysForStrain(parentNode.strain) : [])
    const addedKeys = keys.filter((k) => !parentKeys.has(k))

    if (addedKeys.length === 1) {
      let stepDelta = rel
      if (parentNode?.meanMeasured && node.meanMeasured !== undefined && parentNode.meanMeasured !== 0) {
        stepDelta = (node.meanMeasured - parentNode.meanMeasured) / parentNode.meanMeasured
      }
      const list = singleEditObs.get(addedKeys[0]) ?? []
      list.push(stepDelta)
      singleEditObs.set(addedKeys[0], list)
    }
  }

  const editEffects: EditMarginalEffect[] = []
  const expectedByKey = new Map<string, number>()

  for (const [key, entry] of allEditObs) {
    const meanRel = entry.values.reduce((a, b) => a + b, 0) / entry.values.length
    const baselineObs = isolatedEditObs.get(key) ?? singleEditObs.get(key)
    const directMean = baselineObs?.length
      ? baselineObs.reduce((a, b) => a + b, 0) / baselineObs.length
      : undefined
    expectedByKey.set(key, directMean ?? meanRel)
    editEffects.push({
      editKey: key,
      type: entry.type,
      target: entry.target,
      samples: entry.values.length,
      meanRelativeChange: meanRel,
      directSingleEditEffect: directMean
    })
  }
  editEffects.sort((a, b) => Math.abs(b.meanRelativeChange) - Math.abs(a.meanRelativeChange))

  const epistasis: EpistasisFinding[] = []
  for (const node of nodes.values()) {
    const keys = editKeysForStrain(node.strain)
    if (keys.length < 2 || node.relativeChange === undefined) continue
    // Require at least two constituent edits to have independent direct single-edit estimates.
    const constituent = keys.map((k) => singleEditObs.get(k))
    const directValues = constituent
      .filter((obs): obs is number[] => Boolean(obs && obs.length))
      .map((obs) => obs.reduce((a, b) => a + b, 0) / obs.length)
    if (directValues.length < 2) continue

    const expectedAdditive = keys.reduce((sum, k) => sum + (expectedByKey.get(k) ?? 0), 0)
    const epistasisDelta = node.relativeChange - expectedAdditive
    const threshold = Math.max(0.08, Math.abs(expectedAdditive) * 0.15)
    let interaction: EpistasisFinding['interaction'] = 'additive'
    if (epistasisDelta > threshold) interaction = 'synergistic'
    else if (epistasisDelta < -threshold) interaction = 'antagonistic'

    epistasis.push({
      strainId: node.strain.id,
      strainLabel: node.strain.label,
      editKeys: keys,
      observedRelativeChange: node.relativeChange,
      expectedAdditiveChange: expectedAdditive,
      epistasisDelta,
      interaction
    })
  }

  return { roots, editEffects, epistasis }
}

/** Concise empirical lineage & epistasis block injected into agent generation prompts. */
export function lineageSummaryForPrompts(
  strains: StrainInstance[],
  results: ExperimentalResult[]
): string {
  if (!strains.length) return ''
  const analysis = analyzeLineageEffects(strains, results)
  const lines: string[] = []

  const bestStrains = Array.from(
    (function flatten(nodes: LineageNode[]): LineageNode[] {
      return nodes.flatMap((n) => [n, ...flatten(n.children)])
    })(analysis.roots)
  )
    .filter((n) => n.relativeChange !== undefined)
    .sort((a, b) => (b.relativeChange ?? 0) - (a.relativeChange ?? 0))
    .slice(0, 4)

  if (bestStrains.length) {
    lines.push(
      'Constructed strain lineage performance: ' +
        bestStrains
          .map(
            (n) =>
              `${n.strain.label} [${n.strain.genotypeSummary}] ${n.relativeChange! >= 0 ? '+' : ''}${Math.round(n.relativeChange! * 100)}% vs baseline`
          )
          .join('; ')
    )
  }

  const topEdits = analysis.editEffects
    .filter((e) => e.directSingleEditEffect !== undefined)
    .slice(0, 4)
  if (topEdits.length) {
    lines.push(
      'Single-edit marginal effects: ' +
        topEdits
          .map(
            (e) =>
              `${e.target} (${e.type}) ${e.directSingleEditEffect! >= 0 ? '+' : ''}${Math.round(e.directSingleEditEffect! * 100)}%`
          )
          .join('; ')
    )
  }

  const notableEpistasis = analysis.epistasis.filter((e) => e.interaction !== 'additive').slice(0, 3)
  if (notableEpistasis.length) {
    lines.push(
      'Observed epistasis: ' +
        notableEpistasis
          .map(
            (e) =>
              `${e.strainLabel} is ${e.interaction} (observed ${Math.round(e.observedRelativeChange * 100)}% vs additive ${Math.round(e.expectedAdditiveChange * 100)}%)`
          )
          .join('; ')
    )
  }

  return lines.join('\n')
}
