import { DataFactory, Store } from 'n3'
import type { Citation, ExperimentalResult, StrainDesign } from './domain'

const { namedNode, literal } = DataFactory
const ns = 'urn:strain-co-scientist:'
const parent = namedNode(ns + 'parent')
const cites = namedNode(ns + 'cites')
const mentions = namedNode(ns + 'mentionsTargetName')
const hasTarget = namedNode(ns + 'hasTarget')
const hasResult = namedNode(ns + 'hasResult')

function resource(kind: string, ...ids: string[]) {
  return namedNode(ns + kind + ':' + ids.map(encodeURIComponent).join(':'))
}

/** Only a shared, navigable source identifier establishes a citation link. */
function sourceUrl(value?: string): string | undefined {
  if (!value) return
  try {
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
    if (['doi.org', 'dx.doi.org'].includes(url.hostname) && /^\/10\.\d{4,9}\/.+/i.test(url.pathname))
      return 'https://doi.org' + url.pathname.toLowerCase()
    return url.href
  } catch {
    return
  }
}

export interface RelatedEvidence {
  design: StrainDesign
  lineage: ('Parent design' | 'Derived design')[]
  sharedSources: Citation[]
  matchingNames: string[]
  results: ExperimentalResult[]
}

/** A read-only, campaign-local RDF projection. The snapshot owns all original records. */
export function buildEvidenceGraph(campaignId: string, designs: StrainDesign[], results: ExperimentalResult[]) {
  const store = new Store()
  const designNode = (id: string) => resource('design', campaignId, id)
  const targetNode = (id: string, target: string) => resource('target', campaignId, id, target)
  const byDesign = new Map<string, StrainDesign>()
  const byResult = new Map<string, ExperimentalResult>()
  const sourcesByDesign = new Map<string, Map<string, Citation>>()

  for (const design of designs) {
    if (design.campaignId !== campaignId) continue
    const node = designNode(design.id)
    byDesign.set(node.value, design)
    for (const id of design.lineage?.parentIds ?? [])
      store.addQuad(node, parent, designNode(id))

    const sources = new Map<string, Citation>()
    for (const citation of design.citations ?? []) {
      const url = sourceUrl(citation.url)
      if (!url || sources.has(url)) continue
      sources.set(url, citation)
      store.addQuad(node, cites, namedNode(url))
    }
    sourcesByDesign.set(node.value, sources)

    const targets = design.metabolicTargets ?? []
    for (const target of targets)
      store.addQuad(node, hasTarget, targetNode(design.id, target.id))
    const names = [...targets.map(t => t.name), ...(design.interventions ?? []).flatMap(i => i.targets)]
    for (const name of names) {
      const label = name.trim().replace(/\s+/g, ' ')
      if (label) store.addQuad(node, mentions, literal(label))
    }
  }
  for (const result of results) {
    const owner = designNode(result.designId)
    if (result.campaignId !== campaignId || !byDesign.has(owner.value)) continue
    const scope = result.targetId ? targetNode(result.designId, result.targetId) : owner
    if (result.targetId) store.addQuad(owner, hasTarget, scope)
    const node = resource('result', campaignId, result.id)
    store.addQuad(scope, hasResult, node)
    byResult.set(node.value, result)
  }

  function relatedTo(id: string): RelatedEvidence[] {
    const focus = designNode(id)
    if (!byDesign.has(focus.value)) return []
    const matches = new Map<string, RelatedEvidence>()
    function match(key: string) {
      const design = byDesign.get(key)
      if (!design || key === focus.value) return
      let entry = matches.get(key)
      if (!entry) {
        entry = { design, lineage: [], sharedSources: [], matchingNames: [], results: [] }
        matches.set(key, entry)
      }
      return entry
    }

    for (const node of store.getObjects(focus, parent, null)) match(node.value)?.lineage.push('Parent design')
    for (const node of store.getSubjects(parent, focus, null)) match(node.value)?.lineage.push('Derived design')
    for (const [url, citation] of sourcesByDesign.get(focus.value) ?? []) {
      for (const node of store.getSubjects(cites, namedNode(url), null))
        match(node.value)?.sharedSources.push(citation)
    }
    for (const label of store.getObjects(focus, mentions, null)) {
      for (const node of store.getSubjects(mentions, label, null))
        match(node.value)?.matchingNames.push(label.value)
    }
    for (const [key, entry] of matches) {
      const node = namedNode(key)
      for (const scope of [node, ...store.getObjects(node, hasTarget, null)]) {
        for (const record of store.getObjects(scope, hasResult, null))
          entry.results.push(byResult.get(record.value)!)
      }
    }
    return [...matches.values()].sort((a, b) => a.design.title.localeCompare(b.design.title) || a.design.id.localeCompare(b.design.id))
  }
  return { relatedTo }
}
