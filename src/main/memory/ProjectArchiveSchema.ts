import { z } from 'zod'
import {
  AGENT_LABELS, CALIBRATION_EXCLUSIONS, CRITERIA_KEYS, DEFAULT_COMPUTE_BUDGET, DEFAULT_TOURNAMENT_CONFIG, EVOLUTION_STRATEGY_LABELS,
  INTERVENTION_LABELS, QUANT_METRICS, RESULT_OUTCOME_LABELS, REVIEW_TYPE_LABELS
} from '@shared/domain'
import { PATHWAY_EVIDENCE, YIELD_KINDS } from '@shared/engineering'
import { knowledgeEntryRecordSchema } from '@shared/knowledge'
import { literatureMetadataSchema, literatureResearchStatusSchema } from '@shared/literature'
import { labContextSchema, metabolicTargetSchema, studyFocusSchema } from '@shared/validation'

export const ARCHIVE_FORMAT = 'strain-co-scientist-archive'
export const ARCHIVE_VERSION = 1

const text = z.string()
const id = text.regex(/^[a-zA-Z0-9_-]{1,128}$/)
const number = z.number()
const count = number.int().nonnegative()
const strings = z.array(text)
const scoreRecord = z.partialRecord(z.enum(CRITERIA_KEYS), number)
const agent = z.enum(Object.keys(AGENT_LABELS))
const designStatus = z.enum(['draft', 'reviewing', 'active', 'rejected', 'flagged'])
const modelOrScientist = z.enum(['model', 'scientist'])
const host = z.looseObject({
  preset: z.enum(['agnostic', 'ecoli', 'scerevisiae', 'cglutamicum', 'bsubtilis', 'pputida', 'ppastoris', 'custom']),
  customName: text.optional(), strainBackground: text.optional(), notes: text.optional()
})
const citation = z.looseObject({
  title: text, url: text.optional(), note: text.optional(),
  verification: z.looseObject({
    status: z.enum(['verified', 'metadata-mismatch', 'unverified', 'contradicted']),
    checkedAt: number, resolvedDoi: text.optional(), canonicalTitle: text.optional(), venue: text.optional(),
    year: number.optional(), source: z.enum(['crossref', 'europepmc', 'library']), note: text.optional()
  }).optional()
})
const pathway = z.looseObject({
  id, hostKey: text, source: modelOrScientist, title: text, summary: text, limitations: text,
  evidence: z.enum(PATHWAY_EVIDENCE), citations: z.array(citation).optional(),
  timeToValidation: z.looseObject({ days: number, basis: text }).optional(),
  yield: z.looseObject({ value: number, unit: text, basis: text, kind: z.enum(YIELD_KINDS) }).optional(),
  steps: z.looseObject({ count, basis: text }).optional()
})
const engineering = z.looseObject({
  hosts: z.array(z.looseObject({ id, host, source: modelOrScientist, rationale: text, limitations: text, citations: z.array(citation).optional() })),
  pathways: z.array(pathway.extend({
    reactions: z.array(z.looseObject({
      name: text, reactants: strings, products: strings, reversible: z.boolean(), reactionId: text.optional(),
      ecNumbers: strings.optional(), equation: text.optional(), definition: text.optional(),
      sourcePathwayId: text.optional(), notes: text.optional()
    })).optional()
  })),
  selectedHostId: id.optional(), selectedPathwayId: id.optional()
})
const campaign = studyFocusSchema.safeExtend({
  id, title: text.min(1), productTarget: text.min(1), goal: text.min(1),
  createdAt: number, updatedAt: number, status: z.enum(['draft', 'running', 'paused', 'completed', 'stopped', 'error']),
  host,
  constraints: z.looseObject({
    availableTools: strings, forbiddenInterventions: strings.default([]),
    biosafety: z.enum(['BSL-1', 'BSL-2', 'unspecified']).default('unspecified'),
    onlyNovel: z.boolean().default(false), regulatoryNotes: text.optional()
  }),
  preferences: text.default(''),
  computeBudget: z.looseObject({
    maxCycles: count, targetDesigns: count.default(DEFAULT_COMPUTE_BUDGET.targetDesigns),
    initialGeneration: count.default(DEFAULT_COMPUTE_BUDGET.initialGeneration), maxTotalTokens: count.optional()
  }),
  tournamentConfig: z.looseObject({
    kFactor: number,
    weights: z.record(z.enum(CRITERIA_KEYS), number).default(DEFAULT_TOURNAMENT_CONFIG.weights),
    topDebates: count.default(DEFAULT_TOURNAMENT_CONFIG.topDebates),
    singleTurnMatches: count.default(DEFAULT_TOURNAMENT_CONFIG.singleTurnMatches),
    maxPairsPerCycle: count.default(DEFAULT_TOURNAMENT_CONFIG.maxPairsPerCycle),
    randomizeOrder: z.boolean().default(DEFAULT_TOURNAMENT_CONFIG.randomizeOrder),
    tieHandling: z.enum(['higher-elo', 'draw']).default(DEFAULT_TOURNAMENT_CONFIG.tieHandling),
    debateStyle: z.enum(['single-call', 'multi-agent']).optional()
  }),
  engineering: engineering.optional(), labContext: labContextSchema.optional(),
  literatureResearchByPathway: z.record(text, literatureResearchStatusSchema).optional(),
  researchPlan: z.looseObject({
    restatedGoal: text, focusAreas: strings, derivedConstraints: strings, evaluationRubric: text,
    parsedAt: number, recommendedChassis: text.optional()
  }).optional(),
  researchRounds: z.array(z.looseObject({
    id, createdAt: number, fromScopeCycle: count, requestedCycles: count, focus: text.optional(),
    source: z.enum(['assistant', 'scientist']), engineeringScopeId: text.optional(), completedAt: number.optional()
  })).optional()
}).loose()

// Ownership is assigned by the importer. Validate the records it preserves and the collections readers traverse.
const record = z.looseObject({ id })
const timed = record.extend({ createdAt: number })
const intervention = z.looseObject({ type: z.enum(Object.keys(INTERVENTION_LABELS)), targets: strings, details: text })
const metric = z.enum(QUANT_METRICS)
const design = timed.extend({
  updatedAt: number, title: text, summary: text, chassis: text, interventions: z.array(intervention),
  mechanism: text, predictedEffect: text, risks: strings, citations: z.array(citation),
  engineeringScope: z.looseObject({ id, host, pathway: pathway.optional(), labContext: labContextSchema.optional() }).optional(),
  metabolicTargets: z.array(metabolicTargetSchema.extend({ id })).optional(),
  quantPrediction: z.looseObject({
    metric, direction: z.enum(['increase', 'decrease']), relativeChange: number.optional(),
    confidence: number.optional(), baselineNote: text.optional()
  }).optional(),
  experimentalPlan: z.array(z.looseObject({ phase: z.enum(['design', 'build', 'test', 'learn']), description: text })),
  constructSuggestions: z.array(z.looseObject({ label: text, detail: text, sequence: text.optional(), source: z.enum(['codexomics', 'model']) })),
  novelty: number, origin: z.enum(['generated', 'evolved', 'expert']), status: designStatus,
  lineage: z.looseObject({ parentIds: z.array(id), strategy: z.enum(Object.keys(EVOLUTION_STRATEGY_LABELS)).optional() }),
  elo: number, eloHistory: z.array(z.looseObject({ at: number, cycle: count, elo: number })),
  wins: count, losses: count, reviewCount: count, clusterId: number.optional(),
  simulation: z.looseObject({
    backend: z.enum(['core-ts', 'cobrapy-gem']), modelId: text, computedAt: number,
    verdict: z.enum(['feasible', 'caution', 'infeasible']), growthRatio: number.optional(),
    essentialityAlerts: strings, mdfKjMol: number.optional(), bottleneckReactions: strings.optional(), notes: strings,
    theoreticalYield: z.looseObject({
      maxYieldGPerG: number, carbonSource: text, exceedsThermodynamicLimit: z.boolean().optional(), note: text.optional()
    }).optional(),
    cofactorBalance: z.looseObject({ nadhNet: number, nadphNet: number, atpNet: number, summary: text }).optional()
  }).optional()
})
const usageCounter = z.object({ calls: count, inputTokens: count, outputTokens: count, cacheReadTokens: count, cacheCreationTokens: count })

export const archiveEnvelopeSchema = z.object({
  format: z.literal(ARCHIVE_FORMAT),
  version: z.literal(ARCHIVE_VERSION),
  exportedAt: number,
  snapshot: z.object({
    campaign,
    designs: z.array(design).default([]),
    reviews: z.array(timed.extend({
      designId: id, type: z.enum(Object.keys(REVIEW_TYPE_LABELS)), scores: scoreRecord, verdict: z.enum(['pass', 'revise', 'reject']),
      narrative: text, evidence: strings, author: text, resultFingerprint: text.optional()
    })).default([]),
    matches: z.array(timed.extend({
      cycle: count, designAId: id, designBId: id, winnerId: id.nullable(), mode: z.enum(['debate', 'single-turn']),
      transcript: text, rationale: text, eloDelta: number, scoresA: scoreRecord.optional(), scoresB: scoreRecord.optional(),
      weightedTotalA: number.optional(), weightedTotalB: number.optional()
    })).default([]),
    metaReviews: z.array(timed.extend({
      cycle: count, critiquePatterns: strings, agentFeedback: z.partialRecord(agent, text),
      overview: z.looseObject({ summary: text, openGaps: strings.optional(), areas: z.array(z.looseObject({
        title: text, justification: text, exampleExperiments: strings, relatedDesignIds: z.array(id),
        phaseLabel: text.optional(), stageKind: z.enum(['baseline', 'sequential', 'parallel', 'contingency']).optional(),
        dependsOn: strings.optional(), decisionRule: text.optional(), readouts: strings.optional()
      })) }),
      suggestedExperts: z.array(z.looseObject({ name: text, expertise: text, rationale: text }))
    })).default([]),
    statistics: z.array(z.looseObject({
      cycle: count, at: number, designsTotal: count, designsByStatus: z.record(designStatus, count),
      reviewsTotal: count, matchesTotal: count, topEloAvg10: number, bestElo: number, queueDepth: count,
      agentWeights: z.partialRecord(agent, number), generationWinRate: number, evolutionWinRate: number, terminalProgress: number
    })).default([]),
    tasks: z.array(timed.extend({
      agent, label: text, state: z.enum(['queued', 'running', 'done', 'failed', 'cancelled']), cycle: count,
      startedAt: number.optional(), finishedAt: number.optional(), error: text.optional(), resultDesignIds: z.array(id).optional()
    })).default([]),
    events: z.array(record.extend({
      at: number, agent: z.union([agent, z.enum(['system', 'expert'])]), severity: z.enum(['info', 'success', 'warning', 'error']),
      message: text, meta: z.record(text, z.unknown()).optional()
    })).default([]),
    results: z.array(timed.extend({
      designId: id, outcome: z.enum(Object.keys(RESULT_OUTCOME_LABELS)), observations: text, author: text,
      status: z.enum(['recorded', 'disputed', 'superseded']), updatedAt: number.optional(), targetId: id.optional(),
      metric: metric.optional(), measuredValue: number.optional(), baselineValue: number.optional(), unit: text.optional(),
      replicates: count.optional(), strainId: id.optional(), runLabel: text.optional(), strainLabel: text.optional(),
      controlStrain: text.optional(), assay: text.optional(), samplingPoint: text.optional(), conditions: text.optional()
    })).default([]),
    strains: z.array(timed.extend({
      label: text, parentStrainId: id.optional(), designId: id.optional(),
      appliedEdits: z.array(intervention), genotypeSummary: text, notes: text.optional()
    })).default([]),
    calibration: z.array(z.looseObject({
      at: number, cycle: count, nPairs: count, signedBias: number.nullable(), meanAbsError: number.nullable(), spearman: number.nullable(),
      comparisonVersion: z.literal(1).optional(), excluded: z.partialRecord(z.enum(CALIBRATION_EXCLUSIONS), count).optional(),
      brier: number.optional(), biasByInterventionType: z.partialRecord(z.enum(Object.keys(INTERVENTION_LABELS)), number)
    })).default([]),
    usage: usageCounter.partial().required({ calls: true }).extend({
      budgetTokens: count.optional(),
      byAgent: z.record(text, usageCounter).optional()
    }).optional()
  }),
  knowledgeEntries: z.array(knowledgeEntryRecordSchema).default([]),
  literature: z.array(literatureMetadataSchema.extend({ id, addedAt: number })).default([])
})
