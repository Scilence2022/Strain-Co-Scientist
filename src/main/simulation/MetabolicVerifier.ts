import type { AppSettings, Campaign, SimulationEvidence, StrainDesign } from '@shared/domain'
import { effectiveHost, selectedPathway, type PathwayReaction } from '@shared/engineering'
import { canonicalBioTerm } from '@shared/bioSynonyms'
import { HOST_CORE_MODELS, PRODUCT_CHEM, SUBSTRATE_CHEM, type CoreReaction, type HostCoreModel } from './CoreModels'
import { solveLP, type ConstraintSense } from './LpSolver'
import { runGemSidecar, type GemSidecarOptions } from './GemSidecar'

const RT_KJ_MOL = 2.479 // 8.314e-3 * 298.15 K
const LN_CONC_MIN = Math.log(1e-6)
const LN_CONC_MAX = Math.log(1e-2)

function normalizeGene(raw: string): string {
  return raw.normalize('NFKC').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

function geneMatches(a: string, b: string): boolean {
  const na = normalizeGene(a)
  const nb = normalizeGene(b)
  if (!na || !nb) return false
  if (na === nb) return true
  const ca = canonicalBioTerm(a)
  const cb = canonicalBioTerm(b)
  return !!ca && ca === cb
}

function solveCoreFba(
  model: HostCoreModel,
  boundOverrides: Map<string, { lb: number; ub: number }>
): { status: string; growth: number; fluxes: number[] } {
  const nRxns = model.reactions.length
  const nMets = model.internalMetabolites.length
  const metIdx = new Map(model.internalMetabolites.map((m, i) => [m, i]))

  const A: number[][] = Array.from({ length: nMets }, () => new Array<number>(nRxns).fill(0))
  const b = new Array<number>(nMets).fill(0)
  const sense = new Array<ConstraintSense>(nMets).fill('=')
  const c = new Array<number>(nRxns).fill(0)
  const lb = new Array<number>(nRxns).fill(0)
  const ub = new Array<number>(nRxns).fill(0)

  model.reactions.forEach((rxn, j) => {
    if (rxn.id === model.biomassReactionId) c[j] = 1
    const ov = boundOverrides.get(rxn.id)
    lb[j] = ov ? ov.lb : rxn.lb
    ub[j] = ov ? ov.ub : rxn.ub
    for (const [met, coeff] of Object.entries(rxn.stoich)) {
      const i = metIdx.get(met)
      if (i !== undefined) A[i][j] = coeff
    }
  })

  const sol = solveLP({ c, A, b, sense, lb, ub })
  return {
    status: sol.status,
    growth: sol.status === 'optimal' ? Math.max(0, sol.objective) : 0,
    fluxes: sol.x
  }
}

/**
 * Compute Max-min Driving Force (MDF, kJ/mol) over matched central-carbon
 * reactions and/or curated pathway reactions using physiological metabolite bounds.
 */
function computeMdf(
  reactions: Array<{ name: string; stoich: Record<string, number>; deltaG0: number }>
): { mdfKjMol?: number; bottlenecks: string[] } {
  if (!reactions.length) return { bottlenecks: [] }
  const mets = [...new Set(reactions.flatMap((r) => Object.keys(r.stoich)))]
  const metIndex = new Map(mets.map((m, i) => [m, i]))
  const nVars = mets.length + 1 // [x_0..x_{p-1}, B]
  const bCol = mets.length

  const c = new Array<number>(nVars).fill(0)
  c[bCol] = 1
  const lb = new Array<number>(nVars).fill(LN_CONC_MIN)
  const ub = new Array<number>(nVars).fill(LN_CONC_MAX)
  lb[bCol] = -200
  ub[bCol] = 200

  const A: number[][] = []
  const b: number[] = []
  const sense: ConstraintSense[] = []

  for (const rxn of reactions) {
    const row = new Array<number>(nVars).fill(0)
    for (const [met, coeff] of Object.entries(rxn.stoich)) {
      const idx = metIndex.get(met)
      if (idx !== undefined) row[idx] = RT_KJ_MOL * coeff
    }
    row[bCol] = 1
    A.push(row)
    b.push(-rxn.deltaG0)
    sense.push('<=')
  }

  const sol = solveLP({ c, A, b, sense, lb, ub })
  if (sol.status !== 'optimal') return { bottlenecks: [] }

  const mdf = Math.round(sol.objective * 100) / 100
  const bottlenecks: string[] = []
  for (const rxn of reactions) {
    let dg = rxn.deltaG0
    for (const [met, coeff] of Object.entries(rxn.stoich)) {
      const idx = metIndex.get(met)
      if (idx !== undefined) dg += RT_KJ_MOL * coeff * sol.x[idx]
    }
    if (-dg <= Math.max(0.5, mdf + 0.25) && dg > -1.0) {
      bottlenecks.push(`${rxn.name} (ΔG'=${dg.toFixed(1)} kJ/mol)`)
    }
  }
  return { mdfKjMol: mdf, bottlenecks: bottlenecks.slice(0, 4) }
}

function estimateStandardDeltaG(reaction: PathwayReaction): number {
  const lhs = reaction.reactants.map((s) => s.toLowerCase())
  const rhs = reaction.products.map((s) => s.toLowerCase())
  if (reaction.reversible) return 0
  if (lhs.some((s) => s.includes('atp')) && rhs.some((s) => s.includes('adp') || s.includes('amp'))) return -18
  if (lhs.some((s) => s.includes('nadph') || s.includes('nadh'))) return -12
  if (rhs.some((s) => s.includes('co2') || s.includes('co₂'))) return -22
  return -6
}

function lookupCompound(
  query: string | undefined,
  table: readonly { names: string[]; mw: number; electrons: number }[]
) {
  if (!query) return undefined
  const q = query.toLowerCase()
  return table.find((entry) => entry.names.some((name) => q.includes(name)))
}

function computeCofactorBalance(
  design: StrainDesign,
  reactions: PathwayReaction[] | undefined
): { nadhNet: number; nadphNet: number; atpNet: number; summary: string } | undefined {
  let nadhNet = 0
  let nadphNet = 0
  let atpNet = 0
  let touched = false

  if (reactions?.length) {
    touched = true
    const countSpecies = (list: string[], needle: RegExp) =>
      list.reduce((sum, item) => sum + (needle.test(item) ? 1 : 0), 0)
    for (const r of reactions) {
      nadhNet += countSpecies(r.products, /\bnadh\b/i) - countSpecies(r.reactants, /\bnadh\b/i)
      nadphNet += countSpecies(r.products, /\bnadph\b/i) - countSpecies(r.reactants, /\bnadph\b/i)
      atpNet += countSpecies(r.products, /\batp\b/i) - countSpecies(r.reactants, /\batp\b/i)
    }
  }

  for (const t of design.metabolicTargets ?? []) {
    if (!t.cofactors?.length) continue
    touched = true
    for (const cof of t.cofactors) {
      if (cof === 'NADH') nadhNet += 1
      if (cof === 'NADPH') nadphNet += 1
    }
  }

  if (!touched) return undefined
  const fmt = (n: number) => `${n >= 0 ? '+' : ''}${n}`
  return {
    nadhNet,
    nadphNet,
    atpNet,
    summary: `NADH ${fmt(nadhNet)}, NADPH ${fmt(nadphNet)}, ATP ${fmt(atpNet)} per pathway cycle`
  }
}

/**
 * Deterministic TypeScript core metabolic/thermodynamic verification (`core-ts`).
 * Evaluates gene essentiality, synthetic lethality, FBA growth ratio, theoretical
 * yield conservation bounds, cofactor balance, and pathway MDF.
 */
export function verifyDesignStoichiometry(campaign: Campaign, design: StrainDesign): SimulationEvidence {
  const host = effectiveHost(campaign)
  const model = HOST_CORE_MODELS[host.preset] ?? HOST_CORE_MODELS.custom
  const notes: string[] = []
  const essentialityAlerts: string[] = []

  const knockouts = design.interventions
    .filter((iv) => iv.type === 'knockout')
    .flatMap((iv) => iv.targets)
    .map((t) => t.trim())
    .filter(Boolean)
  const knockdowns = design.interventions
    .filter((iv) => iv.type === 'knockdown')
    .flatMap((iv) => iv.targets)
    .map((t) => t.trim())
    .filter(Boolean)

  // 1) Essentiality & synthetic lethality check
  for (const ko of knockouts) {
    if (model.essentialGenes.some((eg) => geneMatches(ko, eg))) {
      essentialityAlerts.push(`Essential gene knockout detected: ${ko} (${model.modelId})`)
    }
  }
  for (const [gA, gB] of model.syntheticLethalPairs) {
    const hasA = knockouts.some((ko) => geneMatches(ko, gA))
    const hasB = knockouts.some((ko) => geneMatches(ko, gB))
    if (hasA && hasB) {
      essentialityAlerts.push(`Synthetic lethal knockout pair: ${gA} + ${gB} (${model.modelId})`)
    }
  }

  // 2) Core FBA WT vs Mutant
  const wt = solveCoreFba(model, new Map())
  const overrides = new Map<string, { lb: number; ub: number }>()
  for (const rxn of model.reactions) {
    if (!rxn.genes.length) continue
    const koHits = rxn.genes.filter((g) => knockouts.some((ko) => geneMatches(ko, g)))
    const kdHits = rxn.genes.filter((g) => knockdowns.some((kd) => geneMatches(kd, g)))
    const isIsozymeGroup = model.syntheticLethalPairs.some(
      ([a, b]) => rxn.genes.some((g) => geneMatches(g, a)) && rxn.genes.some((g) => geneMatches(g, b))
    )
    if (koHits.length > 0) {
      if (!isIsozymeGroup || koHits.length >= rxn.genes.length) {
        overrides.set(rxn.id, { lb: 0, ub: 0 })
      } else {
        // Single isozyme knocked out: halve upper capacity.
        overrides.set(rxn.id, { lb: rxn.lb * 0.5, ub: rxn.ub * 0.5 })
      }
    } else if (kdHits.length > 0) {
      const idx = model.reactions.indexOf(rxn)
      const wtFlux = Math.abs(wt.fluxes[idx] ?? 0)
      const cap = Math.max(0.05, (wtFlux > 0.1 ? wtFlux : rxn.ub) * 0.2)
      overrides.set(rxn.id, { lb: rxn.lb < 0 ? Math.max(rxn.lb, -cap) : 0, ub: Math.min(rxn.ub, cap) })
    }
  }

  const mut = solveCoreFba(model, overrides)
  const rawRatio = wt.growth > 1e-6 ? mut.growth / wt.growth : 0
  const growthRatio = essentialityAlerts.length > 0
    ? 0
    : Math.round(Math.max(0, Math.min(2, rawRatio)) * 1000) / 1000

  notes.push(`Core FBA (${model.modelId}): mutant/WT growth ratio = ${(growthRatio * 100).toFixed(1)}% (WT=${wt.growth.toFixed(3)}, mut=${mut.growth.toFixed(3)}).`)

  // 3) Stoichiometric / electron-balance theoretical yield check
  const substrateName = campaign.labContext?.carbonSource?.trim() || 'glucose'
  const substrate = lookupCompound(substrateName, SUBSTRATE_CHEM)
  const product = lookupCompound(campaign.productTarget, PRODUCT_CHEM)
  let theoreticalYield: SimulationEvidence['theoreticalYield']
  if (substrate && product) {
    const maxYieldGPerG = Math.round(((substrate.electrons / product.electrons) * (product.mw / substrate.mw)) * 1000) / 1000
    let exceedsThermodynamicLimit = false
    const unit = campaign.labContext?.unit?.toLowerCase() ?? ''
    const targetVal = campaign.labContext?.targetValue
    if (typeof targetVal === 'number' && /g\s*\/\s*g/.test(unit) && targetVal > maxYieldGPerG * 1.001) {
      exceedsThermodynamicLimit = true
    }
    if (
      campaign.labContext?.metric === 'yield' &&
      typeof campaign.labContext.baselineValue === 'number' &&
      /g\s*\/\s*g/.test(unit) &&
      design.quantPrediction?.metric === 'yield' &&
      typeof design.quantPrediction.relativeChange === 'number' &&
      design.quantPrediction.direction === 'increase'
    ) {
      const predictedYield = campaign.labContext.baselineValue * (1 + design.quantPrediction.relativeChange)
      if (predictedYield > maxYieldGPerG * 1.001) {
        exceedsThermodynamicLimit = true
        notes.push(`Predicted yield (${predictedYield.toFixed(3)} g/g) exceeds degree-of-reduction ceiling (${maxYieldGPerG} g/g on ${substrateName}).`)
      }
    }
    theoreticalYield = {
      maxYieldGPerG,
      carbonSource: substrateName,
      ...(exceedsThermodynamicLimit ? { exceedsThermodynamicLimit: true } : {}),
      note: `Electron-balance ceiling: ${maxYieldGPerG} g ${campaign.productTarget} / g ${substrateName}`
    }
  }

  // 4) Cofactor balance & MDF thermodynamics
  const pathway = selectedPathway(campaign)
  const cofactorBalance = computeCofactorBalance(design, pathway?.reactions)
  const mdfInput: Array<{ name: string; stoich: Record<string, number>; deltaG0: number }> = []
  if (pathway?.reactions?.length) {
    for (const r of pathway.reactions) {
      const stoich: Record<string, number> = {}
      for (const reactant of r.reactants) stoich[reactant.toLowerCase()] = (stoich[reactant.toLowerCase()] ?? 0) - 1
      for (const prod of r.products) stoich[prod.toLowerCase()] = (stoich[prod.toLowerCase()] ?? 0) + 1
      mdfInput.push({ name: r.name, stoich, deltaG0: estimateStandardDeltaG(r) })
    }
  } else {
    // Evaluate MDF on matched core reactions touched by the design's interventions.
    const touchedGenes = design.interventions.flatMap((iv) => iv.targets)
    const matchedCore = model.reactions.filter(
      (rxn): rxn is CoreReaction & { deltaG0KjMol: number } =>
        typeof rxn.deltaG0KjMol === 'number' &&
        rxn.genes.some((g) => touchedGenes.some((t) => geneMatches(t, g)))
    )
    for (const rxn of matchedCore) {
      mdfInput.push({ name: rxn.id, stoich: rxn.stoich, deltaG0: rxn.deltaG0KjMol })
    }
  }
  const { mdfKjMol, bottlenecks } = computeMdf(mdfInput)
  if (typeof mdfKjMol === 'number') {
    notes.push(`Thermodynamic MDF = ${mdfKjMol.toFixed(2)} kJ/mol${bottlenecks.length ? ` (bottlenecks: ${bottlenecks.join('; ')})` : ''}.`)
  }
  if (cofactorBalance && (cofactorBalance.nadhNet < -1 || cofactorBalance.nadphNet < -1 || cofactorBalance.atpNet < -1)) {
    notes.push(`Cofactor deficit detected (${cofactorBalance.summary}); verify regeneration module.`)
  }

  let verdict: SimulationEvidence['verdict'] = 'feasible'
  if (essentialityAlerts.length > 0 || growthRatio < 0.05 || theoreticalYield?.exceedsThermodynamicLimit) {
    verdict = 'infeasible'
  } else if (
    growthRatio < 0.5 ||
    (typeof mdfKjMol === 'number' && mdfKjMol < 0) ||
    (cofactorBalance && (cofactorBalance.nadphNet < -1 || cofactorBalance.atpNet < -1))
  ) {
    verdict = 'caution'
  }

  return {
    backend: 'core-ts',
    modelId: model.modelId,
    computedAt: Date.now(),
    verdict,
    growthRatio,
    essentialityAlerts,
    ...(theoreticalYield ? { theoreticalYield } : {}),
    ...(cofactorBalance ? { cofactorBalance } : {}),
    ...(typeof mdfKjMol === 'number' ? { mdfKjMol } : {}),
    ...(bottlenecks.length ? { bottleneckReactions: bottlenecks } : {}),
    notes
  }
}

/**
 * Dual-layer verifier: tries configured Python COBRApy/GEM sidecar first,
 * falling back seamlessly to `core-ts` when unconfigured or unavailable.
 */
export async function verifyDesignWithFallback(
  campaign: Campaign,
  design: StrainDesign,
  simConfig?: AppSettings['simulation'],
  signal?: AbortSignal,
  sidecarOpts?: GemSidecarOptions
): Promise<SimulationEvidence> {
  const host = effectiveHost(campaign)
  const pathway = selectedPathway(campaign)
  const knockouts = design.interventions.filter((iv) => iv.type === 'knockout').flatMap((iv) => iv.targets)
  const knockdowns = design.interventions.filter((iv) => iv.type === 'knockdown').flatMap((iv) => iv.targets)
  const overexpressions = design.interventions.filter((iv) => iv.type === 'overexpression').flatMap((iv) => iv.targets)

  const sidecarResult = await runGemSidecar(
    simConfig,
    {
      host: host.preset,
      knockouts,
      knockdowns,
      overexpressions,
      carbonSource: campaign.labContext?.carbonSource,
      productTarget: campaign.productTarget,
      reactions: pathway?.reactions
    },
    signal,
    sidecarOpts
  )
  if (sidecarResult) {
    const core = verifyDesignStoichiometry(campaign, design)
    const theoreticalYield = sidecarResult.theoreticalYield ?? core.theoreticalYield
    const cofactorBalance = sidecarResult.cofactorBalance ?? core.cofactorBalance
    const mdfKjMol = sidecarResult.mdfKjMol ?? core.mdfKjMol
    const bottleneckReactions = sidecarResult.bottleneckReactions ?? core.bottleneckReactions
    let verdict = sidecarResult.verdict
    if (theoreticalYield?.exceedsThermodynamicLimit) {
      verdict = 'infeasible'
    } else if (
      verdict === 'feasible' &&
      ((typeof mdfKjMol === 'number' && mdfKjMol < 0) ||
        (cofactorBalance && (cofactorBalance.nadphNet < -1 || cofactorBalance.atpNet < -1)))
    ) {
      verdict = 'caution'
    }
    return {
      ...sidecarResult,
      verdict,
      ...(theoreticalYield ? { theoreticalYield } : {}),
      ...(cofactorBalance ? { cofactorBalance } : {}),
      ...(typeof mdfKjMol === 'number' ? { mdfKjMol } : {}),
      ...(bottleneckReactions?.length ? { bottleneckReactions } : {})
    }
  }
  return verifyDesignStoichiometry(campaign, design)
}

export function formatSimulationEvidence(sim: SimulationEvidence | undefined): string | undefined {
  if (!sim) return undefined
  const lines = [
    `Solver: ${sim.backend} (${sim.modelId}) · Verdict: ${sim.verdict.toUpperCase()}`,
    ...(typeof sim.growthRatio === 'number' ? [`FBA mutant/WT growth ratio: ${(sim.growthRatio * 100).toFixed(1)}%`] : []),
    ...sim.essentialityAlerts.map((a) => `ALERT: ${a}`),
    ...(sim.theoreticalYield ? [`Theoretical yield ceiling (${sim.theoreticalYield.carbonSource}): ${sim.theoreticalYield.maxYieldGPerG} g/g${sim.theoreticalYield.exceedsThermodynamicLimit ? ' [EXCEEDED]' : ''}`] : []),
    ...(sim.cofactorBalance ? [`Cofactor balance: ${sim.cofactorBalance.summary}`] : []),
    ...(typeof sim.mdfKjMol === 'number' ? [`Pathway MDF: ${sim.mdfKjMol.toFixed(2)} kJ/mol`] : []),
    ...(sim.bottleneckReactions?.length ? [`Thermodynamic bottlenecks: ${sim.bottleneckReactions.join('; ')}`] : []),
    ...sim.notes
  ]
  return lines.join('\n')
}
