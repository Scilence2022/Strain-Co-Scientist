import { OBJECTIVE_LABELS, RESEARCH_TYPE_LABELS, type Campaign, type EngineeringObjective,
  type QuantPrediction, type ResearchType } from './domain'

export const STUDY_OBJECTIVES: Record<ResearchType, readonly EngineeringObjective[]> = {
  strain: [
    'increase-titer', 'increase-rate', 'increase-yield', 'broaden-substrate', 'improve-tolerance',
    'reduce-byproduct', 'improve-stability', 'other'
  ],
  enzyme: [
    'reduce-feedback-inhibition', 'increase-enzyme-activity', 'improve-catalytic-efficiency',
    'improve-enzyme-stability', 'change-substrate-specificity', 'other'
  ],
  pathway: [
    'increase-pathway-flux', 'balance-pathway-steps', 'improve-cofactor-balance', 'reduce-byproduct', 'other'
  ],
  process: [
    'increase-titer', 'increase-rate', 'increase-yield', 'improve-process-robustness',
    'improve-product-recovery', 'reduce-process-cost', 'reduce-byproduct', 'other'
  ],
  assay: ['improve-assay-sensitivity', 'improve-assay-reproducibility', 'increase-screening-throughput', 'other'],
  exploratory: ['characterize-system', 'other']
}

const OBJECTIVE_METRICS: Partial<Record<EngineeringObjective, QuantPrediction['metric']>> = {
  'increase-titer': 'titer',
  'increase-rate': 'rate',
  'increase-yield': 'yield',
  'improve-tolerance': 'tolerance',
  'reduce-byproduct': 'titer',
  'reduce-feedback-inhibition': 'inhibition',
  'increase-enzyme-activity': 'activity',
  'improve-catalytic-efficiency': 'catalytic-efficiency',
  'improve-enzyme-stability': 'stability',
  'increase-pathway-flux': 'flux',
  'improve-product-recovery': 'recovery',
  'reduce-process-cost': 'cost',
  'improve-assay-sensitivity': 'detection-limit',
  'improve-assay-reproducibility': 'variability',
  'increase-screening-throughput': 'throughput'
}

export function objectiveMetric(objective: EngineeringObjective): QuantPrediction['metric'] {
  return OBJECTIVE_METRICS[objective] ?? 'other'
}

export function usesPathwayWorkflow(type: ResearchType = 'strain'): boolean {
  return type === 'strain' || type === 'pathway'
}

export function studyFocusLines(study: Pick<Campaign, 'researchType' | 'researchTarget' | 'objective'>): string[] {
  return [
    `Research type: ${RESEARCH_TYPE_LABELS[study.researchType ?? 'strain']}`,
    ...(study.researchTarget ? [`Study target: ${study.researchTarget}`] : []),
    `Objective: ${OBJECTIVE_LABELS[study.objective]}`
  ]
}
