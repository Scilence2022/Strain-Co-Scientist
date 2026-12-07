import type { Campaign, StrainDesign } from '@shared/domain'
import { canonicalBioTerm } from '@shared/bioSynonyms'
import { inEngineeringScope } from '@shared/engineering'
import type { EngineContext } from '../context'

/**
 * Proximity agent. Computes hybrid biological entity + TF-IDF cosine similarity
 * over designs (cheaply and deterministically) to support de-duplication,
 * information-gain tournament pairing, and cluster mapping in the UI.
 */
export class ProximityAgent {
  constructor(private ctx: EngineContext) {}

  /** Normalized biological entity features (intervention types, canonical targets, categories). */
  private bioFeatures(d: StrainDesign): Set<string> {
    const tokens = new Set<string>()
    for (const iv of d.interventions) {
      tokens.add(`type:${iv.type}`)
      for (const t of iv.targets) {
        const canon = canonicalBioTerm(t)
        if (canon) tokens.add(`bio:${canon}`)
        for (const part of t.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 2)) {
          tokens.add(`tgt:${part}`)
        }
      }
    }
    for (const mt of d.metabolicTargets ?? []) {
      tokens.add(`cat:${mt.category}`)
      const canon = canonicalBioTerm(mt.name)
      if (canon) tokens.add(`bio:${canon}`)
    }
    return tokens
  }

  /** Weighted narrative tokens for cosine similarity. */
  private textTerms(d: StrainDesign): Map<string, number> {
    const tf = new Map<string, number>()
    const corpus = `${d.title} ${d.summary} ${d.mechanism}`
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((x) => x.length > 3)
    for (const word of corpus) {
      const term = canonicalBioTerm(word) || word
      tf.set(term, (tf.get(term) ?? 0) + 1)
    }
    return tf
  }

  private textCosine(a: StrainDesign, b: StrainDesign): number {
    const ta = this.textTerms(a)
    const tb = this.textTerms(b)
    if (!ta.size || !tb.size) return 0
    let dot = 0
    let normA = 0
    let normB = 0
    for (const [k, va] of ta) {
      normA += va * va
      const vb = tb.get(k)
      if (vb) dot += va * vb
    }
    for (const vb of tb.values()) normB += vb * vb
    const den = Math.sqrt(normA) * Math.sqrt(normB)
    return den === 0 ? 0 : dot / den
  }

  similarity(a: StrainDesign, b: StrainDesign): number {
    const fa = this.bioFeatures(a)
    const fb = this.bioFeatures(b)
    let inter = 0
    for (const t of fa) if (fb.has(t)) inter++
    const union = fa.size + fb.size - inter
    const bioJaccard = union === 0 ? 0 : inter / union
    const cosine = this.textCosine(a, b)
    if (union === 0) return cosine
    return Math.round((0.55 * bioJaccard + 0.45 * cosine) * 1000) / 1000
  }

  /** Find the closest existing non-rejected design to `candidate` for duplicate screening. */
  mostSimilarExisting(
    campaign: Campaign,
    candidate: StrainDesign
  ): { design: StrainDesign; similarity: number } | null {
    const existing = this.ctx.store
      .getDesigns(campaign.id)
      .filter((d) => inEngineeringScope(campaign, d) && d.id !== candidate.id && d.status !== 'rejected')
    let best: { design: StrainDesign; similarity: number } | null = null
    for (const other of existing) {
      const sim = this.similarity(candidate, other)
      if (!best || sim > best.similarity) best = { design: other, similarity: sim }
    }
    return best
  }

  /** Greedy threshold clustering; writes clusterId onto each design. */
  recluster(campaign: Campaign, threshold = 0.22): number {
    const designs = this.ctx.store
      .getDesigns(campaign.id)
      .filter((d) => inEngineeringScope(campaign, d) && (d.status === 'active' || d.status === 'flagged'))
    const clusters: StrainDesign[][] = []
    for (const d of designs) {
      let placed = false
      for (const cluster of clusters) {
        if (this.similarity(d, cluster[0]) >= threshold) {
          cluster.push(d)
          placed = true
          break
        }
      }
      if (!placed) clusters.push([d])
    }
    clusters.forEach((cluster, idx) => {
      for (const d of cluster) {
        if (d.clusterId !== idx) {
          d.clusterId = idx
          this.ctx.upsertDesign(d)
        }
      }
    })
    this.ctx.log(
      campaign.id,
      'proximity',
      'info',
      `Reclustered ${designs.length} designs into ${clusters.length} groups`
    )
    return clusters.length
  }

  /**
   * Pick the most-similar partner for a design (for a tournament match),
   * preferring an unmatched-but-close design.
   */
  closest(campaign: Campaign, design: StrainDesign, exclude: Set<string>): StrainDesign | null {
    const others = this.ctx.store
      .getDesigns(campaign.id)
      .filter((d) => inEngineeringScope(campaign, d) && d.id !== design.id && !exclude.has(d.id) && (d.status === 'active' || d.status === 'flagged'))
    let best: StrainDesign | null = null
    let bestSim = -1
    for (const o of others) {
      const sim = this.similarity(design, o)
      if (sim > bestSim) {
        bestSim = sim
        best = o
      }
    }
    return best
  }
}
