import type {
  CalibrationProfile,
  CalibrationExclusion,
  CampaignSnapshot,
  ExperimentalResult,
  InterventionType,
  QuantPrediction,
  StrainDesign
} from './domain'

/**
 * Retrospective reporting on stored predictions and recorded measurements.
 * Selection is intentionally conservative: a shared label does not certify
 * scientific equivalence, and unverified or incompatible labels are excluded.
 */
/** A matched (predicted, measured) pair for one design. */
export interface Pair {
  result: ExperimentalResult
  design: StrainDesign
  predicted: number // signed relative change vs baseline
  measured: number // signed relative change vs baseline
  confidence?: number
  /** Whether the measured change went in the predicted direction (for Brier). */
  hit: number
}

/** Direction-signed predicted relative change, or undefined if not quantified. */
export function signedPrediction(p: QuantPrediction | undefined): number | undefined {
  if (!p || typeof p.relativeChange !== 'number' || !Number.isFinite(p.relativeChange)) return undefined
  const mag = Math.abs(p.relativeChange)
  return p.direction === 'decrease' ? -mag : mag
}

/** Signed measured relative change vs baseline, or undefined if not computable. */
export function signedMeasured(r: ExperimentalResult): number | undefined {
  if (
    typeof r.measuredValue !== 'number' ||
    typeof r.baselineValue !== 'number' ||
    !Number.isFinite(r.measuredValue) ||
    !Number.isFinite(r.baselineValue) ||
    r.baselineValue === 0
  ) {
    return undefined
  }
  const relative = (r.measuredValue - r.baselineValue) / r.baselineValue
  return Number.isFinite(relative) ? relative : undefined
}

/** Context fields are literal labels, not unit conversions or biological equivalence claims. */
function label(value: string | undefined): string {
  return value?.trim().replace(/\s+/g, ' ') ?? ''
}
function context(r: ExperimentalResult): string[] {
  return [label(r.unit), label(r.controlStrain), label(r.conditions), label(r.assay), label(r.samplingPoint)]
}

/** Shared by statistics and scatter plot: each excluded record has exactly one reason. */
export function selectCalibrationPairs(designs: StrainDesign[], results: ExperimentalResult[]) {
  const pairs: Pair[] = []
  const excluded: Partial<Record<CalibrationExclusion, number>> = {}
  const exclude = (reason: CalibrationExclusion, count = 1): void => {
    excluded[reason] = (excluded[reason] ?? 0) + count
  }
  const byId = new Map(designs.map((d) => [d.id, d]))
  const candidates = new Map<string, ExperimentalResult[]>()
  for (const r of results) {
    const p = byId.get(r.designId)?.quantPrediction
    if (r.status !== 'recorded') { exclude('inactive'); continue }
    if (r.targetId) { exclude('target-only'); continue }
    if (!p || signedPrediction(p) === undefined) { exclude('no-prediction'); continue }
    if (!r.metric || p.metric !== r.metric) { exclude('metric-mismatch'); continue }
    if (r.outcome === 'build-failed' || r.outcome === 'inconclusive') { exclude('nondecisive'); continue }
    if (signedMeasured(r) === undefined || !Number.isFinite(signedPrediction(p)! - signedMeasured(r)!)) { exclude('invalid-values'); continue }
    const scope = context(r)
    if (scope.some((v) => !v) || !label(p.baselineNote)) { exclude('missing-context'); continue }
    // A free-text prediction baseline is not structured metadata. Only an exact
    // declared match to the control + condition labels is accepted; never infer it.
    if (label(p.baselineNote) !== scope.slice(1, 3).join(' | ')) { exclude('baseline-mismatch'); continue }
    const list = candidates.get(r.designId) ?? []
    list.push(r); candidates.set(r.designId, list)
  }
  for (const [id, list] of candidates) {
    const design = byId.get(id)!
    // Do not silently pick whichever incomparable context happens to be latest.
    if (new Set(list.map((r) => JSON.stringify(context(r)))).size !== 1 ||
      (list.some((r) => r.outcome === 'refuted') && list.some((r) => r.outcome !== 'refuted'))) {
      exclude('context-conflict', list.length)
      continue
    }
    const ordered = [...list].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    const r = ordered[0]
    if (ordered.length > 1) exclude('not-latest', ordered.length - 1)
    const predicted = signedPrediction(design.quantPrediction)!
    const measured = signedMeasured(r)!
    const sameDirection = Math.sign(predicted) === Math.sign(measured) && measured !== 0
    pairs.push({
      result: r, design, predicted, measured, confidence: design.quantPrediction?.confidence,
      hit: sameDirection && (r.outcome === 'confirmed' || r.outcome === 'partial') ? 1 : 0
    })
  }
  // Pooled statistics need a single metric and recorded context. Different
  // strata are preserved as records rather than compared in one aggregate.
  if (new Set(pairs.map(({ result }) => JSON.stringify([result.metric, context(result)]))).size > 1) {
    exclude('context-conflict', pairs.length)
    return { pairs: [], excluded }
  }
  return { pairs, excluded }
}

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b / xs.length, 0) : 0
}

/** Fractional (tie-averaged) ranks, 1-based. */
function ranks(xs: number[]): number[] {
  const order = xs.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v)
  const out = new Array<number>(xs.length).fill(0)
  let i = 0
  while (i < order.length) {
    let j = i
    while (j + 1 < order.length && order[j + 1].v === order[i].v) j++
    const avg = (i + j) / 2 + 1
    for (let k = i; k <= j; k++) out[order[k].i] = avg
    i = j + 1
  }
  return out
}

function pearson(x: number[], y: number[]): number | null {
  const n = x.length
  if (n < 2) return null
  const mx = mean(x)
  const my = mean(y)
  let num = 0
  let dx = 0
  let dy = 0
  for (let i = 0; i < n; i++) {
    num += (x[i] - mx) * (y[i] - my)
    dx += (x[i] - mx) ** 2
    dy += (y[i] - my) ** 2
  }
  const den = Math.sqrt(dx * dy)
  return den === 0 ? null : num / den
}

function round(n: number, dp = 3): number {
  const f = 10 ** dp
  return Math.abs(n) > Number.MAX_SAFE_INTEGER / f ? n : Math.round(n * f) / f
}

/**
 * Compute the calibration profile for a campaign. Returns null only if no
 * records exist; records with no comparable pair still produce exclusion diagnostics.
 */
export function computeCalibration(
  campaignId: string,
  cycle: number,
  at: number,
  designs: StrainDesign[],
  results: ExperimentalResult[]
): CalibrationProfile | null {
  if (!results.length) return null
  const { pairs, excluded } = selectCalibrationPairs(designs, results)

  const errors = pairs.map((p) => p.predicted - p.measured)
  const signedBias = mean(errors)
  const meanAbsError = mean(errors.map(Math.abs))
  const spearman = pearson(
    ranks(pairs.map((p) => p.predicted)),
    ranks(pairs.map((p) => p.measured))
  )

  const withConf = pairs.filter((p) => typeof p.confidence === 'number' && Number.isFinite(p.confidence) && p.confidence >= 0 && p.confidence <= 1)
  const brier = withConf.length
    ? mean(withConf.map((p) => ((p.confidence as number) - p.hit) ** 2))
    : undefined

  // Per-intervention-type bias: attribute each design's error to every
  // intervention type it uses, then average within each type.
  const byType = new Map<InterventionType, number[]>()
  for (const p of pairs) {
    const err = p.predicted - p.measured
    const types = new Set(p.design.interventions.map((iv) => iv.type))
    for (const t of types) {
      const arr = byType.get(t) ?? []
      arr.push(err)
      byType.set(t, arr)
    }
  }
  const biasByInterventionType: Partial<Record<InterventionType, number>> = {}
  for (const [t, errs] of byType) biasByInterventionType[t] = round(mean(errs))

  return {
    campaignId,
    cycle,
    at,
    nPairs: pairs.length,
    signedBias: pairs.length ? round(signedBias) : null,
    meanAbsError: pairs.length ? round(meanAbsError) : null,
    spearman: spearman === null ? null : round(spearman),
    comparisonVersion: 1,
    excluded,
    brier: brier === undefined ? undefined : round(brier),
    biasByInterventionType
  }
}

// Historical profiles without selection diagnostics are retained in storage,
// but the current report is recomputed from the original records.
export function currentCalibration(snapshot: CampaignSnapshot): CalibrationProfile | null {
  const latest = snapshot.calibration.at(-1)
  return computeCalibration(snapshot.campaign.id, latest?.cycle ?? 0, latest?.at ?? 0, snapshot.designs, snapshot.results)
}

export function formatCalibration(profile: CalibrationProfile): string {
  const fmt = (n: number | null) => n === null ? 'not estimable' : n.toFixed(3)
  return `Current calibration: nPairs=${profile.nPairs}, signedBias=${fmt(profile.signedBias)}, MAE=${fmt(profile.meanAbsError)}, Spearman=${fmt(profile.spearman)}; excluded=${JSON.stringify(profile.excluded ?? {})}`
}
