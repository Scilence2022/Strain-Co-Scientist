import type {
  Campaign,
  CampaignSnapshot,
  EngineeringObjective,
  ExperimentalResult,
  LabContext,
  QuantPrediction,
  StrainDesign
} from './domain'
import { EVIDENCE_GRADE_LABELS, INTERVENTION_LABELS, RESULT_OUTCOME_LABELS } from './domain'
import { effectiveHost, formatHost, METABOLIC_TARGET_LABELS, PATHWAY_EVIDENCE_LABELS, resultScopeLabel } from './engineering'
import { objectiveMetric, studyFocusLines } from './studyResearch'

export const METRIC_LABELS = {
  titer: 'Titer',
  rate: 'Production rate',
  yield: 'Yield',
  tolerance: 'Tolerance',
  activity: 'Enzyme activity',
  'catalytic-efficiency': 'Catalytic efficiency',
  inhibition: 'Feedback inhibition sensitivity',
  stability: 'Enzyme stability',
  flux: 'Pathway flux',
  recovery: 'Product recovery',
  cost: 'Process cost',
  'detection-limit': 'Detection limit',
  variability: 'Measurement variability',
  throughput: 'Screening throughput',
  other: 'Other measurement'
} satisfies Record<QuantPrediction['metric'], string>
export const METRIC_UNITS = {
  titer: 'g/L',
  rate: 'g/L/h',
  yield: 'g/g substrate',
  tolerance: '',
  activity: '',
  'catalytic-efficiency': '',
  inhibition: '',
  stability: '',
  flux: '',
  recovery: '%',
  cost: '',
  'detection-limit': '',
  variability: '',
  throughput: '',
  other: ''
} satisfies Record<QuantPrediction['metric'], string>

export function defaultLabContext(objective: EngineeringObjective): LabContext {
  const metric = objectiveMetric(objective)
  return { metric, unit: METRIC_UNITS[metric] }
}

export function labContextEntries(lab?: LabContext) {
  if (!lab) return []
  const fields = [
    ['metric', lab.metric],
    ['baseline', lab.baselineValue],
    ['target', lab.targetValue],
    ['baselineStrain', lab.baselineStrain],
    ['referenceSample', lab.referenceSample],
    ['carbonSource', lab.carbonSource],
    ['cultureMode', lab.cultureMode],
    ['medium', lab.medium],
    ['conditions', lab.conditions],
    ['assay', lab.assay],
    ['bottlenecks', lab.bottlenecks]
  ] as const
  return fields.filter(([, value]) => value !== undefined && value !== '')
}

export function labContextLines(lab?: LabContext): string[] {
  const labels = {
    metric: 'Primary metric', baseline: 'Baseline', target: 'Success target',
    baselineStrain: 'Reference strain', referenceSample: 'Reference sample or control',
    carbonSource: 'Carbon source', cultureMode: 'Culture format',
    medium: 'Medium', conditions: 'Experimental conditions', assay: 'Assay',
    bottlenecks: 'Known bottlenecks / previous attempts'
  }
  return labContextEntries(lab).map(([key, value]) => {
    const display = key === 'metric' ? METRIC_LABELS[value]
      : typeof value === 'number' ? `${value} ${lab?.unit ?? ''}` : value
    return `${labels[key]}: ${display}`
  })
}

export function canShortlist(d: StrainDesign): boolean {
  return d.status === 'active' || d.status === 'flagged'
}

export function quantifiedPrediction(d: StrainDesign) {
  const p = d.quantPrediction
  if (!p || p.relativeChange === undefined) return undefined
  return { metric: p.metric, sign: p.direction === 'decrease' ? '−' : '+', percent: Math.round(Math.abs(p.relativeChange) * 100) }
}

export function predictionLabel(d: StrainDesign): string {
  const prediction = quantifiedPrediction(d)
  if (!prediction) return 'No quantified prediction'
  const { sign, percent, metric } = prediction
  return `${sign}${percent}% ${METRIC_LABELS[metric].toLowerCase()} (predicted)`
}

/** Recorded results with opposing conclusions must remain visible to the scientist. */
export function hasConflictingResults(results: ExperimentalResult[]): boolean {
  const recorded = results.filter((r) => r.status === 'recorded')
  const refutedScopes = new Set(recorded.filter((r) => r.outcome === 'refuted').map((r) => r.targetId))
  return recorded.some((r) =>
    (r.outcome === 'confirmed' || r.outcome === 'partial') && refutedScopes.has(r.targetId)
  )
}

export function designGapKeys(d: StrainDesign, results: ExperimentalResult[]) {
  const checks = [
    ['review', !canShortlist(d)],
    ['targetHypothesis', d.engineeringScope && !d.metabolicTargets?.length],
    ['references', !d.citations.length],
    ['testPlan', !d.experimentalPlan.some((s) => s.phase === 'test')],
    ['baseline', !d.quantPrediction?.baselineNote],
    ['conflict', hasConflictingResults(results)]
  ] as const
  return checks.filter(([, applies]) => applies).map(([key]) => key)
}

export function designGaps(d: StrainDesign, results: ExperimentalResult[]): string[] {
  const labels = {
    review: 'Review required before shortlisting',
    targetHypothesis: 'No metabolic target hypothesis specified',
    references: 'No references supplied',
    testPlan: 'Test plan not specified',
    baseline: 'Prediction baseline not specified',
    conflict: 'Conflicting results — compare conditions and replicates'
  }
  return designGapKeys(d, results).map((key) => labels[key])
}

/** Export actual proposal and recorded evidence, without inventing a lab protocol. */
export function experimentBrief(snapshot: CampaignSnapshot, designs: StrainDesign[]): string {
  const c = snapshot.campaign
  const lines = [
    `# Experiment brief — ${c.title}`,
    '',
    `Current project host: ${formatHost(effectiveHost(c))}`,
    `Product: ${c.productTarget}`,
    ...studyFocusLines(c),
    `Goal: ${c.goal}`,
    '',
    '## Reference conditions (scientist supplied)',
    ...labContextLines(c.labContext).map((s) => `- ${s}`),
    ...(c.labContext ? [] : ['Not specified.']),
    '',
    `Available tools: ${c.constraints.availableTools.join(', ') || 'Not specified'}`,
    `Excluded interventions: ${c.constraints.forbiddenInterventions.join(', ') || 'None specified'}`,
    `Preferences: ${c.preferences || 'None specified'}`,
    '',
    'Planning aid: verify strain identity, constructs, reference conditions and controls before building. Predictions and listed references require scientific review.',
    ''
  ]
  for (const d of designs) {
    const results = snapshot.results.filter((r) => r.designId === d.id)
    lines.push(
      `## ${d.title}`,
      `Design ID: ${d.id}`,
      `Chassis: ${d.chassis || 'Not specified'}`,
      `Pathway: ${d.engineeringScope?.pathway?.title ?? 'Unspecified'}`,
      ...(d.engineeringScope?.pathway ? [
        `Pathway evidence: ${PATHWAY_EVIDENCE_LABELS[d.engineeringScope.pathway.evidence]} (${d.engineeringScope.pathway.source} supplied)`,
        d.engineeringScope.pathway.summary,
        d.engineeringScope.pathway.limitations,
        ...(d.engineeringScope.pathway.citations ?? []).map((r) => `- ${r.title}${r.url ? ` (${r.url})` : ''}${r.note ? ` — ${r.note}` : ''}`)
      ] : []),
      `Evidence: ${EVIDENCE_GRADE_LABELS[d.evidence ?? 'predicted-only']}`,
      '',
      d.summary,
      '',
      '### Proposed changes',
      ...d.interventions.map(
        (iv) => `- ${INTERVENTION_LABELS[iv.type]} — ${iv.targets.join(', ')}: ${iv.details}`
      ),
      '',
      ...(d.engineeringScope?.labContext ? [
        '### Reference recorded with the design',
        ...labContextLines(d.engineeringScope.labContext).map((s) => `- ${s}`),
        ''
      ] : []),
      '### Mechanism and prediction',
      d.mechanism,
      d.predictedEffect,
      predictionLabel(d),
      `Prediction reference: ${d.quantPrediction?.baselineNote || 'Not specified'}`,
      '',
      ...(d.simulation ? [
        '### Deterministic metabolic & thermodynamic verification',
        `- Solver: ${d.simulation.backend} (${d.simulation.modelId}) · Verdict: ${d.simulation.verdict}`,
        ...(typeof d.simulation.growthRatio === 'number' ? [`- FBA growth ratio (mutant/WT): ${(d.simulation.growthRatio * 100).toFixed(1)}%`] : []),
        ...(d.simulation.theoreticalYield ? [`- Theoretical yield ceiling (${d.simulation.theoreticalYield.carbonSource}): ${d.simulation.theoreticalYield.maxYieldGPerG} g/g${d.simulation.theoreticalYield.exceedsThermodynamicLimit ? ' [EXCEEDS LIMIT]' : ''}`] : []),
        ...(d.simulation.cofactorBalance ? [`- Cofactor balance: ${d.simulation.cofactorBalance.summary}`] : []),
        ...(typeof d.simulation.mdfKjMol === 'number' ? [`- Thermodynamic MDF: ${d.simulation.mdfKjMol.toFixed(2)} kJ/mol`] : []),
        ...d.simulation.essentialityAlerts.map((a) => `- Essentiality alert: ${a}`),
        ''
      ] : []),
      ...(d.metabolicTargets?.length ? [
        '### Metabolic target hypotheses',
        ...d.metabolicTargets.map((target) => {
          const feedback = results.filter((r) => r.targetId === target.id)
          return `- ${target.name} (${METABOLIC_TARGET_LABELS[target.category]}${target.cofactors?.length ? `; ${target.cofactors.join(', ')}` : ''}): ${target.hypothesis} Readout: ${target.readout} Limitation: ${target.limitation}${hasConflictingResults(feedback) ? ' Conflicting observations recorded.' : ''}`
        }),
        ''
      ] : []),
      '### Proposed DBTL plan',
      ...(d.experimentalPlan.length
        ? d.experimentalPlan.map((s) => `- ${s.phase}: ${s.description}`)
        : ['Not specified.']),
      '',
      '### Risks and evidence gaps',
      ...d.risks.map((r) => `- ${r}`),
      ...designGaps(d, results).map((r) => `- ${r}`),
      '',
      '### Reviews',
      ...snapshot.reviews
        .filter((r) => r.designId === d.id)
        .map(
          (r) =>
            `- ${r.author} (${r.verdict}): ${r.narrative}\n${r.evidence.map((e) => `  - ${e}`).join('\n')}`
        ),
      '',
      '### Recorded results',
      ...(results.length
        ? results.map(
            (r) =>
              `- [${r.status}] ${RESULT_OUTCOME_LABELS[r.outcome]} · ${resultScopeLabel(r, d)}; ${r.metric ?? 'metric unspecified'}; measured ${r.measuredValue ?? '—'} vs reference ${r.baselineValue ?? '—'} ${r.unit ?? ''}; n=${r.replicates ?? 'unspecified'}; run=${r.runLabel ?? 'unspecified'}; strain=${r.strainLabel ?? 'unspecified'}; control strain=${r.controlStrain ?? 'unspecified'}; assay=${r.assay ?? 'unspecified'}; sampling point=${r.samplingPoint ?? 'unspecified'}; conditions=${r.conditions ?? 'unspecified'}. ${r.observations}`
          )
        : ['No measurements recorded.']),
      '',
      '### References supplied with proposal',
      'Bibliographic match only; claim support not assessed. Human review of the cited evidence is separate.',
      ...d.citations.map((r) => {
        const tag = r.verification ? ` [${r.verification.status}]` : ''
        const doi = r.verification?.resolvedDoi
          ? ` [DOI: ${r.verification.resolvedDoi}]`
          : ''
        const metadata = r.verification ? ` [Source: ${r.verification.source}; checked: ${new Date(r.verification.checkedAt).toISOString()}]` : ''
        return `- ${r.title}${r.url ? ` (${r.url})` : ''}${tag}${doi}${metadata}${r.note ? ` — ${r.note}` : ''}`
      }),
      ''
    )
  }
  return lines.join('\n')
}

export function resultsCsv(snapshot: CampaignSnapshot, records = snapshot.results): string {
  const cell = (value: unknown): string => {
    const raw = String(value ?? '')
    // Keep free text inert when opened in spreadsheet applications.
    const safe = /^[\s]*[=+@-]/.test(raw) && typeof value !== 'number' ? `'${raw}` : raw
    return `"${safe.replace(/"/g, '""')}"`
  }
  const header = [
    'Campaign',
    'Design ID',
    'Design',
    'Run',
    'Strain',
    'Recorded at',
    'Outcome',
    'Status',
    'Metric',
    'Measured',
    'Reference',
    'Unit',
    'Replicates',
    'Conditions',
    'Observations',
    'Author',
    'Design host',
    'Pathway',
    'Target ID',
    'Result scope',
    'Control strain',
    'Assay',
    'Sampling point',
    'Record ID'
  ]
  const designs = new Map(snapshot.designs.map((d) => [d.id, d]))
  const rows = records.map((r) => {
    const design = designs.get(r.designId)
    return [
      snapshot.campaign.title,
      r.designId,
      design?.title,
      r.runLabel,
      r.strainLabel,
      new Date(r.createdAt).toISOString(),
      r.outcome,
      r.status,
      r.metric,
      r.measuredValue,
      r.baselineValue,
      r.unit,
      r.replicates,
      r.conditions,
      r.observations,
      r.author,
      design?.chassis,
      design?.engineeringScope?.pathway?.title,
      r.targetId,
      resultScopeLabel(r, design),
      r.controlStrain,
      r.assay,
      r.samplingPoint,
      r.id
    ]
  })
  return [header, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')
}

export function exportName(campaign: Campaign, suffix: string): string {
  return `${campaign.title.replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, '-').slice(0, 70) || 'strain-project'}-${suffix}`
}
