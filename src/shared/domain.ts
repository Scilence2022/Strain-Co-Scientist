import type { LiteratureResearchStatus } from './literature'
import type { EngineeringPlan, EngineeringScope, MetabolicTarget } from './engineering'

/**
 * Domain model for StrainForge AI.
 *
 * Adapts the Co-Scientist architecture (Gottweis et al., Nature 2026) from
 * biomedical hypothesis generation to the rational engineering of industrial
 * strains. A "research goal" becomes a strain-engineering Campaign; a
 * "hypothesis" becomes a StrainDesign (a concrete engineering strategy).
 *
 * These types are shared verbatim between the Electron main process (engine +
 * persistence) and the renderer (UI), so they are intentionally free of any
 * runtime dependency.
 */

// ---------------------------------------------------------------------------
// Hosts / chassis
// ---------------------------------------------------------------------------

/** Built-in chassis presets plus escape hatches for custom / host-agnostic. */
export type HostPresetId =
  | 'ecoli'
  | 'scerevisiae'
  | 'cglutamicum'
  | 'bsubtilis'
  | 'pputida'
  | 'ppastoris'
  | 'custom'
  | 'agnostic'

export interface HostPreset {
  id: HostPresetId
  /** Display name, e.g. "Escherichia coli". */
  name: string
  /** Short common name, e.g. "E. coli". */
  shortName: string
  /** Gram stain / domain note used to steer design idioms. */
  lineage: string
  /** Strengths the chassis is conventionally used for. */
  strengths: string
  /** Genetic-engineering idioms the agents should prefer for this host. */
  toolingNotes: string
}

/** The host context attached to a campaign. */
export interface HostContext {
  preset: HostPresetId
  /** Free-text organism name when preset === 'custom'. */
  customName?: string
  /** Strain background, e.g. "BL21(DE3)", "CEN.PK113-7D". */
  strainBackground?: string
  /** Any extra host context the scientist wants the agents to honour. */
  notes?: string
}

// ---------------------------------------------------------------------------
// Campaign (= research goal + research-plan configuration)
// ---------------------------------------------------------------------------

export const OBJECTIVE_LABELS = {
  'increase-titer': 'Increase product titer',
  'increase-rate': 'Increase production rate',
  'increase-yield': 'Increase product yield',
  'broaden-substrate': 'Broaden substrate scope',
  'improve-tolerance': 'Improve tolerance',
  'reduce-byproduct': 'Reduce byproduct',
  'improve-stability': 'Improve genetic stability',
  'reduce-feedback-inhibition': 'Reduce feedback inhibition',
  'increase-enzyme-activity': 'Increase enzyme activity',
  'improve-catalytic-efficiency': 'Improve catalytic efficiency',
  'improve-enzyme-stability': 'Improve enzyme stability',
  'change-substrate-specificity': 'Change substrate specificity',
  'increase-pathway-flux': 'Increase pathway flux',
  'balance-pathway-steps': 'Balance pathway steps',
  'improve-cofactor-balance': 'Improve cofactor balance',
  'improve-process-robustness': 'Improve process robustness',
  'improve-product-recovery': 'Improve product recovery',
  'reduce-process-cost': 'Reduce process cost',
  'improve-assay-sensitivity': 'Improve assay sensitivity',
  'improve-assay-reproducibility': 'Improve assay reproducibility',
  'increase-screening-throughput': 'Increase screening throughput',
  'characterize-system': 'Characterize a system or explain an observation',
  other: 'Other objective'
} as const

export type EngineeringObjective = keyof typeof OBJECTIVE_LABELS

export const RESEARCH_TYPE_LABELS = {
  strain: 'Strain engineering',
  enzyme: 'Enzyme engineering',
  pathway: 'Metabolic pathway',
  process: 'Fermentation and process development',
  assay: 'Assay and screening',
  exploratory: 'Exploratory research'
} as const

export type ResearchType = keyof typeof RESEARCH_TYPE_LABELS

export type BiosafetyLevel = 'BSL-1' | 'BSL-2' | 'unspecified'

/**
 * The evaluation criteria, adapted from the paper's defaults (alignment,
 * plausibility, novelty, testability, safety) to strain engineering, plus an
 * explicit `effectiveness` axis (how much the modification target is expected
 * to move the desired phenotype — distinct from feasibility/plausibility).
 *
 * These doubly serve as the per-campaign tournament judge weights: the Ranking
 * agent scores both designs in a match on each criterion and the higher
 * weighted total wins. See {@link TournamentConfig}.
 */
export interface CriteriaWeights {
  alignment: number
  effectiveness: number // predicted impact of the target on titer/rate/yield
  plausibility: number // metabolic / thermodynamic feasibility
  novelty: number
  testability: number // genetic tractability + assay availability
  hostCompatibility: number // burden, toxicity, genetic stability
  safety: number // biosafety / dual-use
}

/**
 * Default judge weights. `effectiveness` dominates (3×) because for a production
 * strain the impact of the modification target usually matters more than
 * novelty; every weight is tunable per campaign.
 */
export const DEFAULT_CRITERIA_WEIGHTS: CriteriaWeights = {
  alignment: 1,
  effectiveness: 3,
  plausibility: 1,
  novelty: 1,
  testability: 1,
  hostCompatibility: 1,
  safety: 1
}

export const CRITERIA_KEYS = [
  'alignment',
  'effectiveness',
  'plausibility',
  'novelty',
  'testability',
  'hostCompatibility',
  'safety'
] as const
export type CriterionKey = (typeof CRITERIA_KEYS)[number]

export const CRITERION_LABELS: Record<CriterionKey, string> = {
  alignment: 'Alignment',
  effectiveness: 'Effectiveness',
  plausibility: 'Plausibility',
  novelty: 'Novelty',
  testability: 'Testability',
  hostCompatibility: 'Host compatibility',
  safety: 'Safety'
}

export type CampaignStatus = 'draft' | 'running' | 'paused' | 'completed' | 'stopped' | 'error'

/** How aggressively to spend test-time compute (number of cycles + breadth). */
export interface ComputeBudget {
  /** Target number of distinct designs to generate before convergence. */
  targetDesigns: number
  /** Maximum supervisor cycles before forced termination. */
  maxCycles: number
  /** Designs to seed in the first generation pass. */
  initialGeneration: number
  /** Optional hard cap on total LLM tokens (input + output) for this campaign. */
  maxTotalTokens?: number
}

export const DEFAULT_COMPUTE_BUDGET: ComputeBudget = {
  targetDesigns: 24,
  maxCycles: 30,
  initialGeneration: 6
}

/**
 * Per-campaign tournament configuration. The Ranking agent scores BOTH designs
 * in a match across the weighted criteria; the winner is the higher weighted
 * total, so raising a criterion's weight makes the tournament — and therefore
 * the final ranking the scientist sees — prioritise that dimension.
 *
 * Weights are editable mid-campaign: re-weighting replays the Elo ladder from
 * the per-match sub-scores stored on each {@link Match}, with no LLM matches
 * re-run.
 */
export interface TournamentConfig {
  /** Per-criterion judge weights (0 = ignore this dimension entirely). */
  weights: CriteriaWeights
  /** Top-vs-top multi-turn debate matches scheduled per cycle. */
  topDebates: number
  /** Single-turn matches for the newest designs per cycle. */
  singleTurnMatches: number
  /** Hard cap on matches scheduled in a single cycle. */
  maxPairsPerCycle: number
  /** Present designs to the judge in randomised A/B order to cancel position bias. */
  randomizeOrder: boolean
  /** How to resolve an exact weighted-total tie. */
  tieHandling: 'higher-elo' | 'draw'
  /** Elo K-factor (rating volatility per match). */
  kFactor: number
  /** Single-call simulated debate (default) vs 3-stage separated-context multi-agent debate. */
  debateStyle?: 'single-call' | 'multi-agent'
}

export const DEFAULT_TOURNAMENT_CONFIG: TournamentConfig = {
  weights: { ...DEFAULT_CRITERIA_WEIGHTS },
  topDebates: 2,
  singleTurnMatches: 3,
  maxPairsPerCycle: 6,
  randomizeOrder: true,
  tieHandling: 'higher-elo',
  kFactor: 32,
  debateStyle: 'single-call'
}

// ---------------------------------------------------------------------------
// Project (top-level research container with dedicated folder & 1..N studies)
// ---------------------------------------------------------------------------

export interface Project {
  id: string
  createdAt: number
  updatedAt: number
  /** Project display title, e.g. "L-Lysine Industrial Strain Development". */
  title: string
  /** Core target product / phenotype shared across studies in this project. */
  productTarget: string
  /** High-level project background / long-term research goal. */
  description?: string
  /**
   * Absolute path to this project's dedicated folder on disk.
   * Contains `project.json`, shared `literature/`, `knowledge/`, `models/`,
   * `data/`, `exports/`, and `studies/<study-folder>/`.
   */
  folderPath: string
  /** A local project-share receipt is pending or invalid. Do not present it as a completed import. */
  shareImportIncomplete?: boolean
  /**
   * The host the project was briefed with, if any. Studies do not choose a host
   * of their own: each carries a copy of this plan (`Campaign.host`).
   */
  host?: HostContext
  /**
   * The project's engineering plan — candidate hosts and pathways and the
   * selection every study in the project shares. Chosen once per project and
   * edited only at project level; absent until the project has planned anything.
   */
  engineering?: EngineeringPlan
  /** Literature research progress per pathway id, done once for the whole project. */
  literatureResearchByPathway?: Record<string, LiteratureResearchStatus>
}

export interface Campaign {
  id: string
  /** Owning Project ID (a project contains 1..N studies/campaigns). */
  projectId?: string
  /**
   * The study this one builds on. Studies form a tree per project: a follow-up
   * (another round, a new host for the same route…) points at the study it was
   * derived from. Absent for a top-level study. See `shared/studyTree.ts`.
   */
  parentStudyId?: string
  /** Relative folder name under `<project.folderPath>/studies/`. */
  studyFolderName?: string
  createdAt: number
  updatedAt: number
  status: CampaignStatus

  /** The product / phenotype the scientist wants to engineer toward. */
  productTarget: string
  /** One-line title shown in lists. */
  title: string
  /**
   * Copy of the owning project's brief host (`Project.host`), kept current by
   * the Store. Never set it here: edit the project's plan.
   */
  host: HostContext
  objective: EngineeringObjective
  /** Older studies without a type use the strain-engineering workflow. */
  researchType?: ResearchType
  /** The study-specific enzyme, pathway, process, assay or question. */
  researchTarget?: string
  /** Full natural-language goal (may be long; mirrors the paper's free-form goal). */
  goal: string

  /** Scientist-supplied reference conditions; optional for existing campaigns. */
  labContext?: LabContext
  /**
   * Copy of the owning project's engineering plan (`Project.engineering`), kept
   * current by the Store so a study file stays self-contained. Studies share the
   * project's host and pathway; never edit this copy — edit the project's plan.
   */
  engineering?: EngineeringPlan
  /** Copy of the project's literature research progress per pathway id. */
  literatureResearchByPathway?: Record<string, LiteratureResearchStatus>

  /** Constraints the agents must honour. */
  constraints: {
    availableTools: string[] // e.g. ["CRISPR-Cas9", "lambda-Red", "plasmid overexpression"]
    forbiddenInterventions: string[]
    biosafety: BiosafetyLevel
    regulatoryNotes?: string
    onlyNovel: boolean // mirrors "exclusively propose novel hypotheses"
  }

  preferences: string // free-text desirable attributes
  tournamentConfig: TournamentConfig
  computeBudget: ComputeBudget

  /** Derived by the Supervisor at parse time (research-plan configuration). */
  researchPlan?: ResearchPlanConfig

  /**
   * Explicit continuation rounds ("run N more cycles, focusing on X"). The
   * last entry without `completedAt` is the active round: the Supervisor runs
   * exactly its requested cycles (no early plateau stop), injects its focus
   * into every agent prompt, and guarantees new designs are explored.
   */
  researchRounds?: ResearchRound[]
}

/** One scientist-approved continuation of an existing study. */
export interface ResearchRound {
  id: string
  createdAt: number
  /** Scoped cycles already completed when the round was scheduled. */
  fromScopeCycle: number
  /** Cycles this round should run. */
  requestedCycles: number
  /** Optional research focus / directive for this round. */
  focus?: string
  /** Who scheduled the round. */
  source: 'assistant' | 'scientist'
  /** Engineering scope the round applies to. */
  engineeringScopeId?: string
  completedAt?: number
}

export interface LabContext {
  metric: QuantPrediction['metric']
  baselineValue?: number
  targetValue?: number
  unit?: string
  baselineStrain?: string
  referenceSample?: string
  carbonSource?: string
  cultureMode?: string
  medium?: string
  conditions?: string
  assay?: string
  bottlenecks?: string
}

/**
 * The Supervisor parses the goal into this structured plan, mirroring the
 * paper's "research plan configuration".
 */
export interface ResearchPlanConfig {
  restatedGoal: string
  focusAreas: string[]
  derivedConstraints: string[]
  evaluationRubric: string
  recommendedChassis?: string // populated for host-agnostic campaigns
  parsedAt: number
}

// ---------------------------------------------------------------------------
// StrainDesign (= hypothesis / research proposal)
// ---------------------------------------------------------------------------

export type InterventionType =
  | 'knockout'
  | 'overexpression'
  | 'knockdown'
  | 'promoter-swap'
  | 'rbs-tuning'
  | 'heterologous-pathway'
  | 'transporter-engineering'
  | 'cofactor-balancing'
  | 'dynamic-regulation'
  | 'enzyme-engineering'
  | 'other'

export const INTERVENTION_LABELS: Record<InterventionType, string> = {
  knockout: 'Knockout',
  overexpression: 'Overexpression',
  knockdown: 'Knockdown',
  'promoter-swap': 'Promoter swap',
  'rbs-tuning': 'RBS tuning',
  'heterologous-pathway': 'Heterologous pathway',
  'transporter-engineering': 'Transporter engineering',
  'cofactor-balancing': 'Cofactor balancing',
  'dynamic-regulation': 'Dynamic regulation',
  'enzyme-engineering': 'Enzyme engineering',
  other: 'Other'
}

export interface Intervention {
  type: InterventionType
  /** Target gene(s)/operon(s); free-text, e.g. "ldhA", "MVA pathway (mvaE,mvaS)". */
  targets: string[]
  /** What is done and why, at the molecular level. */
  details: string
}

/** A single Design→Build→Test→Learn step (from Robin's DBTL loop). */
export interface DBTLStep {
  phase: 'design' | 'build' | 'test' | 'learn'
  description: string
}

export const QUANT_METRICS = [
  'titer', 'rate', 'yield', 'tolerance', 'activity', 'catalytic-efficiency', 'inhibition',
  'stability', 'flux', 'recovery', 'cost', 'detection-limit', 'variability', 'throughput', 'other'
] as const

/**
 * A structured, comparable prediction the design commits to, so a measured
 * outcome can be scored against it (prediction calibration). Authored by the
 * Generation/Evolution agents alongside the free-text `predictedEffect`; fully
 * optional so a parse miss never blocks design creation.
 */
export interface QuantPrediction {
  /** What the prediction measures. */
  metric: (typeof QUANT_METRICS)[number]
  /** Direction of the expected change vs the unmodified baseline. */
  direction: 'increase' | 'decrease'
  /** Predicted relative change vs baseline as a fraction, e.g. 0.3 = ±30%. */
  relativeChange?: number
  /** 0-1 self-assessed confidence in the prediction (used for Brier calibration). */
  confidence?: number
  /** What the change is measured against, e.g. "wild-type BL21 in shake flask". */
  baselineNote?: string
}

export interface ConstructSuggestion {
  label: string // e.g. "Forward primer for ldhA deletion cassette"
  detail: string
  /** Sequence if CodeXomics produced one. */
  sequence?: string
  source: 'codexomics' | 'model'
}

export type CitationVerificationStatus = 'verified' | 'metadata-mismatch' | 'unverified' | 'contradicted'

export interface CitationVerification {
  status: CitationVerificationStatus
  checkedAt: number
  resolvedDoi?: string
  canonicalTitle?: string
  venue?: string
  year?: number
  source: 'crossref' | 'europepmc' | 'library'
  note?: string
}

export interface Citation {
  title: string
  url?: string
  note?: string
  verification?: CitationVerification
}

export type DesignOrigin = 'generated' | 'evolved' | 'expert'

export type DesignStatus =
  | 'draft' // freshly generated, not yet reviewed
  | 'reviewing'
  | 'active' // in the tournament
  | 'rejected' // failed initial review
  | 'flagged' // marked by the scientist for wet-lab

/**
 * Outcome of building + testing a design in the wet lab (the DBTL "Test"/
 * "Learn" step). `build-failed`/`inconclusive` alone represent insufficient
 * evidence, distinct from the absence of any recorded result.
 */
export type ResultOutcome =
  | 'confirmed' // measured improvement met or beat the prediction
  | 'partial' // some improvement, below the prediction
  | 'refuted' // no improvement, or worse than baseline
  | 'inconclusive' // assay failed or too noisy to call
  | 'build-failed' // the strain could not be constructed

export const RESULT_OUTCOME_LABELS: Record<ResultOutcome, string> = {
  confirmed: 'Confirmed',
  partial: 'Partial',
  refuted: 'Refuted',
  inconclusive: 'Inconclusive',
  'build-failed': 'Build failed'
}

/**
 * The authoritative empirical standing of a design, derived purely from its
 * {@link ExperimentalResult}s. This is the top-level ordering key — a
 * measured-confirmed design always sorts above a predicted-only one regardless
 * of Elo, and a refuted design sinks below everything. See {@link compareDesigns}.
 */
export type EvidenceGrade =
  | 'measured-confirmed'
  | 'measured-partial'
  | 'predicted-only' // the default for every design with no wet-lab data
  | 'measured-refuted'
  | 'measured-conflicted'
  | 'measured-insufficient'

export const EVIDENCE_GRADE_LABELS: Record<EvidenceGrade, string> = {
  'measured-confirmed': 'Confirmed in lab',
  'measured-partial': 'Partially supported',
  'predicted-only': 'Predicted only',
  'measured-refuted': 'Refuted in lab',
  'measured-conflicted': 'Conflicting recorded outcomes',
  'measured-insufficient': 'Inconclusive recorded outcomes'
}

/** Sort rank for evidence grades; higher = more authoritative. */
export const EVIDENCE_RANK: Record<EvidenceGrade, number> = {
  'measured-confirmed': 3,
  'measured-partial': 2,
  'predicted-only': 1,
  'measured-refuted': 0,
  'measured-conflicted': 1,
  'measured-insufficient': 1
}

export interface EloSnapshot {
  cycle: number
  at: number
  elo: number
}

export interface DesignLineage {
  parentIds: string[]
  /** Which Evolution strategy produced this design, if evolved. */
  strategy?: EvolutionStrategy
}

export type SimulationBackend = 'core-ts' | 'cobrapy-gem'
export type SimulationVerdict = 'feasible' | 'caution' | 'infeasible'

export interface SimulationEvidence {
  backend: SimulationBackend
  modelId: string
  computedAt: number
  verdict: SimulationVerdict
  /** Mutant / wild-type FBA max growth ratio (0..1+). */
  growthRatio?: number
  /** Detected essential single knockouts or synthetic lethal pairs. */
  essentialityAlerts: string[]
  /** Carbon/electron-balance theoretical maximum yield estimate. */
  theoreticalYield?: {
    maxYieldGPerG: number
    carbonSource: string
    exceedsThermodynamicLimit?: boolean
    note?: string
  }
  /** Net cofactor balance across curated pathway reactions / target annotations. */
  cofactorBalance?: {
    nadhNet: number
    nadphNet: number
    atpNet: number
    summary: string
  }
  /** Max-min Driving Force (kJ/mol) from thermodynamic LP when pathway reactions exist. */
  mdfKjMol?: number
  bottleneckReactions?: string[]
  notes: string[]
}

export interface StrainDesign {
  id: string
  campaignId: string
  createdAt: number
  updatedAt: number

  title: string
  /** One-paragraph summary categorising the core idea (paper: agent summarises each). */
  summary: string
  chassis: string

  interventions: Intervention[]
  engineeringScope?: EngineeringScope
  metabolicTargets?: MetabolicTarget[]
  mechanism: string
  /** Qualitative predicted effect on titer/rate/yield + rationale. */
  predictedEffect: string
  /** Structured, calibratable prediction (optional; complements predictedEffect). */
  quantPrediction?: QuantPrediction
  experimentalPlan: DBTLStep[]
  constructSuggestions: ConstructSuggestion[]
  risks: string[]
  citations: Citation[]

  /** 0-10 self/assessed novelty, refined by Reflection with literature search. */
  novelty: number

  origin: DesignOrigin
  status: DesignStatus
  /**
   * Cached evidence grade derived from this design's {@link ExperimentalResult}s.
   * Kept in sync by the engine whenever a result is recorded/disputed and
   * recomputed on store load, so comparators can read it without re-aggregating.
   * Absent (treated as `predicted-only`) on legacy designs and designs with no
   * wet-lab data.
   */
  evidence?: EvidenceGrade
  lineage: DesignLineage

  // Tournament state
  elo: number
  eloHistory: EloSnapshot[]
  wins: number
  losses: number
  reviewCount: number

  /** Proximity clustering assignment (set by Proximity agent). */
  clusterId?: number

  /** Deterministic metabolic/thermodynamic verification evidence (P2.1). */
  simulation?: SimulationEvidence
}

// ---------------------------------------------------------------------------
// Experimental results (DBTL "Test"/"Learn" — closes the feedback loop)
// ---------------------------------------------------------------------------

/**
 * A wet-lab (or external dataset) measurement returned for a design. This is the
 * ground-truth signal that closes the Design-Build-Test-Learn loop: results are
 * authoritative over the model's predicted merit. A design may accrue several
 * results (replicate batches, re-tests); the evidence grade is derived from the
 * aggregate of its `recorded` results.
 */
export interface ExperimentalResult {
  id: string
  campaignId: string
  designId: string
  createdAt: number
  /** Last dispute/restore time, used to revisit previously learned evidence. */
  updatedAt?: number
  outcome: ResultOutcome
  /** When present, the conclusion concerns a single hypothesis within the design. */
  targetId?: string
  /** Which phenotype was measured (for calibration against the prediction). */
  metric?: QuantPrediction['metric']
  /** Measured value and its baseline (same unit) — enables a calibration delta. */
  measuredValue?: number
  baselineValue?: number
  unit?: string
  /** Replicate count, so a single noisy point isn't over-trusted. */
  replicates?: number
  /** Observations — especially failure modes, the high-value negative signal. */
  observations: string
  /** Who reported it + provenance (lab, dataset, paper). */
  author: string
  /** Traceability and comparability of the measured batch. */
  strainId?: string
  runLabel?: string
  strainLabel?: string
  controlStrain?: string
  assay?: string
  samplingPoint?: string
  conditions?: string
  /**
   * An expert can dispute a result; `disputed`/`superseded` results drop out of
   * the authoritative evidence grade and calibration until resolved.
   */
  status: 'recorded' | 'disputed' | 'superseded'
}

/**
 * Per-cycle prediction-calibration snapshot: how well the campaign's structured
 * predictions matched what the lab measured. The whole point of the feedback
 * loop is that these numbers improve over time — the system learns to predict
 * better. Computed purely from designs + their results.
 */
export const CALIBRATION_EXCLUSIONS = [
  'inactive', 'target-only', 'no-prediction', 'metric-mismatch', 'nondecisive',
  'invalid-values', 'missing-context', 'baseline-mismatch', 'context-conflict', 'not-latest'
] as const
export type CalibrationExclusion = (typeof CALIBRATION_EXCLUSIONS)[number]

export interface CalibrationProfile {
  campaignId: string
  cycle: number
  at: number
  /** Number of (prediction, measurement) pairs the profile is computed from. */
  nPairs: number
  /** Mean signed error (predicted − measured relative change). >0 = over-optimism. */
  signedBias: number | null
  /** Mean absolute error of the predicted relative change. */
  meanAbsError: number | null
  /** Spearman rank correlation between predicted and measured effect (−1..1). */
  spearman: number | null
  /** Versioned selection diagnostics; absent on historical profiles. */
  comparisonVersion?: 1
  excluded?: Partial<Record<CalibrationExclusion, number>>
  /** Brier score on the predicted-direction hit, when confidences are present (0..1, lower better). */
  brier?: number
  /** Mean signed error broken down by intervention type, to expose class-specific bias. */
  biasByInterventionType: Partial<Record<InterventionType, number>>
}

// ---------------------------------------------------------------------------
// Reviews (Reflection agent) — the six review modes from the paper
// ---------------------------------------------------------------------------

export type ReviewType =
  | 'initial'
  | 'full'
  | 'deep-verification'
  | 'observation'
  | 'simulation'
  | 'tournament'
  | 'expert'
  | 'calibration'

export const REVIEW_TYPE_LABELS: Record<ReviewType, string> = {
  initial: 'Initial review',
  full: 'Full review',
  'deep-verification': 'Deep verification',
  observation: 'Observation review',
  simulation: 'Simulation review',
  tournament: 'Tournament review',
  expert: 'Expert review',
  calibration: 'Calibration review'
}

export interface Review {
  /** Identifies the exact set of result states visible to a calibration review. */
  resultFingerprint?: string
  id: string
  designId: string
  campaignId: string
  type: ReviewType
  createdAt: number
  /** Per-criterion 0-10 scores (subset present depending on review type). */
  scores: Partial<Record<CriterionKey, number>>
  /** Overall recommendation. */
  verdict: 'pass' | 'revise' | 'reject'
  narrative: string
  /** Evidence gathered from tools (literature / genomic), for grounding. */
  evidence: string[]
  /** Who produced it: an agent or a named expert. */
  author: string
}

// ---------------------------------------------------------------------------
// Tournament (Ranking agent)
// ---------------------------------------------------------------------------

export interface Match {
  id: string
  campaignId: string
  cycle: number
  createdAt: number
  designAId: string
  designBId: string
  /** Null for a draw; legacy decisive matches store the winning design id. */
  winnerId: string | null
  /** Multi-turn debate for top designs, single-turn for lower-ranked. */
  mode: 'debate' | 'single-turn'
  transcript: string
  rationale: string
  eloDelta: number
  /**
   * Per-criterion 0-10 judge scores for each design. Persisted so the Elo
   * ladder can be deterministically replayed under new weights without
   * re-running the match. Absent on legacy matches (pre multi-dimensional
   * scoring) — replay falls back to the stored winnerId for those.
   */
  scoresA?: Partial<Record<CriterionKey, number>>
  scoresB?: Partial<Record<CriterionKey, number>>
  /** Weighted totals that decided the winner, for audit in the UI. */
  weightedTotalA?: number
  weightedTotalB?: number
}

// ---------------------------------------------------------------------------
// Evolution agent
// ---------------------------------------------------------------------------

export type EvolutionStrategy =
  | 'grounding-enhancement'
  | 'feasibility'
  | 'inspiration'
  | 'combination'
  | 'simplification'
  | 'out-of-box'
  | 'empirical-refinement'

export const EVOLUTION_STRATEGY_LABELS: Record<EvolutionStrategy, string> = {
  'grounding-enhancement': 'Enhancement through grounding',
  feasibility: 'Coherence & feasibility',
  inspiration: 'Inspiration from top designs',
  combination: 'Combination',
  simplification: 'Simplification',
  'out-of-box': 'Out-of-box thinking',
  'empirical-refinement': 'Empirical refinement (from results)'
}

// ---------------------------------------------------------------------------
// Meta-review agent
// ---------------------------------------------------------------------------

export type RoadmapStageKind = 'baseline' | 'sequential' | 'parallel' | 'contingency'

export interface ResearchOverviewArea {
  /** Short stage identifier, e.g. "Phase 0", "Phase 1", "Contingency". */
  phaseLabel?: string
  /** Execution role in the DBTL roadmap. */
  stageKind?: RoadmapStageKind
  title: string
  justification: string
  /** Prerequisite phases or conditions before entering this stage. */
  dependsOn?: string[]
  /** Explicit Go / No-Go gate criterion tied to quantitative readouts. */
  decisionRule?: string
  /** Key phenotypic or analytical readouts for this stage. */
  readouts?: string[]
  exampleExperiments: string[]
  relatedDesignIds: string[]
}

export interface SuggestedExpert {
  name: string
  expertise: string
  rationale: string
}

export interface MetaReview {
  engineeringScopeId?: string
  id: string
  campaignId: string
  cycle: number
  createdAt: number
  /** Recurring critique patterns synthesised from all reviews + debates. */
  critiquePatterns: string[]
  /** Feedback strings appended to each agent's prompt next cycle (no backprop). */
  agentFeedback: Partial<Record<AgentRole, string>>
  /** The synthesised engineering-campaign roadmap. */
  overview: {
    summary: string
    areas: ResearchOverviewArea[]
    /** Missing baselines, unverified assumptions, or assay/condition gaps. */
    openGaps?: string[]
  }
  suggestedExperts: SuggestedExpert[]
}

// ---------------------------------------------------------------------------
// Agents / tasks / statistics (asynchronous task framework)
// ---------------------------------------------------------------------------

export type AgentRole =
  | 'supervisor'
  | 'generation'
  | 'reflection'
  | 'ranking'
  | 'proximity'
  | 'evolution'
  | 'meta-review'

export const AGENT_LABELS: Record<AgentRole, string> = {
  supervisor: 'Supervisor',
  generation: 'Generation',
  reflection: 'Reflection',
  ranking: 'Ranking',
  proximity: 'Proximity',
  evolution: 'Evolution',
  'meta-review': 'Meta-review'
}

export type TaskState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface TaskRecord {
  id: string
  campaignId: string
  agent: AgentRole
  /** Human-readable description of the unit of work. */
  label: string
  state: TaskState
  cycle: number
  createdAt: number
  startedAt?: number
  finishedAt?: number
  error?: string
  /** IDs of designs this task produced or acted on. */
  resultDesignIds?: string[]
}

/** Periodic snapshot computed by the Supervisor and written to context memory. */
export interface SystemStatistics {
  engineeringScopeId?: string
  campaignId: string
  cycle: number
  at: number
  designsTotal: number
  designsByStatus: Record<DesignStatus, number>
  reviewsTotal: number
  matchesTotal: number
  topEloAvg10: number // average Elo of top-10 designs (paper's key metric)
  bestElo: number
  queueDepth: number
  /** Adaptive sampling weights the Supervisor assigns to each worker agent. */
  agentWeights: Partial<Record<AgentRole, number>>
  /** Effectiveness signal: generation vs evolution win contribution. */
  generationWinRate: number
  evolutionWinRate: number
  terminalProgress: number // 0..1 toward terminal state
}

// ---------------------------------------------------------------------------
// Activity events (live monitoring feed)
// ---------------------------------------------------------------------------

export type ActivitySeverity = 'info' | 'success' | 'warning' | 'error'

export interface ActivityEvent {
  id: string
  campaignId: string
  at: number
  agent: AgentRole | 'system' | 'expert'
  severity: ActivitySeverity
  message: string
  /** Optional structured payload (design id, match id, etc.). */
  meta?: Record<string, unknown>
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/**
 * LLM provider identifier. Must stay in sync with the catalogue in
 * `shared/providers.ts` (PROVIDER_IDS) and the runtime `createLLMClient`
 * selector.
 */
export type LLMProvider =
  | 'anthropic'
  | 'openai'
  | 'deepseek'
  | 'openrouter'
  | 'siliconflow'
  | 'zhongkeyu'
  | 'minimax-cn'
  | 'minimax-global'
  | 'google'
  | 'glm'
  | 'kimi'
  | 'local'
  | 'openai-compatible'

/**
 * A model selection that names both the provider that serves it and the model
 * id. Tier defaults and per-agent overrides are ModelRefs, so different agents
 * can be routed to models hosted by different providers.
 */
export interface ModelRef {
  /** Which configured provider serves this model. */
  provider: LLMProvider
  /** Which API key configuration to use. Omitted for the default key. */
  profileId?: string
  /** Model id, e.g. "claude-opus-4-8" or "deepseek-chat". */
  model: string
}

export interface ModelTierConfig {
  /** Model used for quality-critical agents (generation/reflection/meta-review). */
  highTier: ModelRef
  /** Model used for high-volume agents (ranking/proximity/evolution). */
  fastTier: ModelRef
}

const HIGH_TIER_AGENTS: ReadonlySet<AgentRole> = new Set(['generation', 'reflection', 'meta-review', 'supervisor'])

export function modelTierForAgent(agent: AgentRole): keyof ModelTierConfig {
  return HIGH_TIER_AGENTS.has(agent) ? 'highTier' : 'fastTier'
}

export const RESEARCH_STEPS = ['generation', 'reflection', 'ranking', 'proximity', 'evolution', 'meta-review'] as const
export type ResearchStep = (typeof RESEARCH_STEPS)[number]
export const MAX_WORKER_CONCURRENCY = 32

export interface StepWorkerConfig {
  id: string
  model: ModelRef
  /** Optional positive review weight (used for reflection, ranking, meta-review). */
  weight?: number
}

/** Optional per-agent model override; absent agents fall back to tier defaults. */
export type AgentModelOverrides = Partial<Record<AgentRole, ModelRef>>

/** Connection and model catalogue for one API key. */
export interface ProviderProfileConfig {
  /** API key / token. May be empty for keyless local servers. */
  apiKey: string
  /** Base URL override; falls back to the catalogue default when empty. */
  baseUrl?: string
  /** Completion deadline override for OpenAI-compatible providers, in seconds. */
  timeoutSeconds?: number
  /** Full model-id list discovered via the Providers-tab "Refresh models" button. */
  fetchedModels?: string[]
  /**
   * Curated subset of {@link fetchedModels} the user enabled for selection on
   * the Providers tab. These models are offered in the settings model pickers.
   * An undefined selection uses the discovered list or catalogue presets.
   * An empty array means the shortlist was explicitly cleared.
   */
  selectedModels?: string[]
}

/** The default connection and any additional named API key configurations. */
export interface ProviderAccountConfig extends ProviderProfileConfig {
  enabled: boolean
  profiles?: Record<string, ProviderProfileConfig & { name: string }>
}

export interface McpServerConfig {
  enabled: boolean
  url: string
  /** Optional bearer token (deep-research ACCESS_PASSWORD). */
  accessToken?: string
}

export interface McpExposureSettings {
  enabled: boolean
  /** Loopback TCP port for the Streamable HTTP endpoint. */
  port: number
  /** Bearer token required by every MCP request. Generated when first enabled. */
  accessToken?: string
  /** Expose tools that create or mutate research data and start model-backed work. */
  allowWrite: boolean
}

export type McpTransportKind = 'streamable-http' | 'stdio'

/**
 * Generic user-configured MCP server entry in the extensible tool registry.
 * Supports both remote Streamable HTTP servers and local stdio subprocesses,
 * with explicit per-agent and per-tool allowlists for controlled Tool-Use.
 */
export interface McpRegistryServerConfig {
  id: string
  name: string
  enabled: boolean
  transport: McpTransportKind
  /** Required when transport === 'streamable-http'. */
  url?: string
  /** Optional bearer token for HTTP servers (encrypted via safeStorage). */
  accessToken?: string
  /** Executable path or command when transport === 'stdio'. */
  command?: string
  /** CLI arguments for stdio servers. */
  args?: string[]
  /** Extra environment variables for stdio servers. */
  env?: Record<string, string>
  /** Which agents may discover and call tools on this server (defaults to generation/reflection/evolution). */
  allowedAgents?: AgentRole[]
  /** Optional explicit tool-name allowlist; omitted allows all discovered tools on this server. */
  allowedTools?: string[]
}

export type AssistantEffort = 'low' | 'medium' | 'high' | 'max'
export type AssistantPlannerMode = 'fast-tier' | 'same-as-chat' | 'custom'
export type AssistantResponseStyle = 'balanced' | 'concise' | 'deep-scientific'

export interface AssistantSettings {
  /** Primary reply model (defaults to llm.tiers.highTier when unset). */
  model?: ModelRef
  /** Saved favorite models for one-click switching in the global assistant header. */
  modelPresets?: ModelRef[]
  /** Which model plans autonomous tool calls ('fast-tier' | 'same-as-chat' | 'custom'). */
  toolPlannerMode: AssistantPlannerMode
  /** Explicit tool-planning model when toolPlannerMode === 'custom'. */
  toolPlannerModel?: ModelRef
  /** Default reasoning effort for assistant replies. */
  effort: AssistantEffort
  /** Enable adaptive thinking when supported by the model/provider. */
  think: boolean
  /** Output token limit for assistant replies (0 = auto-use detected model ceiling). */
  maxTokens: number
  /** Enable autonomous workspace/database/literature tool lookups by default. */
  enableTools: boolean
  /** Maximum iterative tool-planning rounds per turn (1..5). */
  maxToolSteps: number
  /** Built-in tool names explicitly disabled by the user. */
  disabledTools?: string[]
  /** Allow calling enabled external MCP tools (built-in & registry). */
  allowMcpTools: boolean
  /** Automatically verify DOIs cited in assistant replies. */
  autoVerifyCitations: boolean
  /** Allow emitting human-in-the-loop mutation proposal cards. */
  enableActionProposals: boolean
  /** Number of prior messages retained in conversation history (4..40). */
  maxHistoryMessages: number
  /** Reply verbosity & technical depth preset. */
  responseStyle: AssistantResponseStyle
  /** Persistent scientist preferences appended to the assistant system prompt. */
  customInstructions: string
}

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
  toolPlannerMode: 'fast-tier',
  effort: 'medium',
  think: false,
  maxTokens: 0,
  enableTools: true,
  maxToolSteps: 3,
  allowMcpTools: true,
  autoVerifyCitations: true,
  enableActionProposals: true,
  maxHistoryMessages: 16,
  responseStyle: 'balanced',
  customInstructions: ''
}

export interface AppSettings {
  llm: {
    /** Default/active provider — seeds new model selections in the UI. */
    provider: LLMProvider
    /** Per-provider credentials & discovered models (the Providers tab). */
    providers: Partial<Record<LLMProvider, ProviderAccountConfig>>
    tiers: ModelTierConfig
    overrides: AgentModelOverrides
    /** Legacy optional dedicated model for the AI research chat assistant (migrated into assistant.model). */
    chatModel?: ModelRef
    /** Saved provider/model pairs. Only overrides and tier defaults drive routing. */
    modelPresets?: Partial<Record<AgentRole, ModelRef[]>>
    /** Temperature for generation/evolution (exploration). */
    temperature: number
    maxTokens: number
  }
  /** Independent settings for the global context-aware AI Research Assistant. */
  assistant?: AssistantSettings
  mcp: {
    deepResearch: McpServerConfig
    codexomics: McpServerConfig
    /** Extensible registry of additional HTTP/stdio MCP servers for agent tool-use. */
    servers?: McpRegistryServerConfig[]
  }
  /** Expose this application's own research workspace as a local MCP server. */
  mcpServer: McpExposureSettings
  run: {
    /** Global upper limit on simultaneous worker tasks across all steps (1..32). */
    concurrency: number
    /** Optional per-step concurrent worker limit (each 1..32; capped by global concurrency at runtime). */
    stepConcurrency?: Partial<Record<ResearchStep, number>>
    /** Per-step configured workers persisted with settings. */
    stepWorkers?: Partial<Record<ResearchStep, StepWorkerConfig[]>>
  }
  safety: {
    /** Hard gate: reject designs that fail the safety criterion. */
    enforceBiosafety: boolean
  }
  simulation?: {
    /** Enable optional local Python COBRApy/eQuilibrator GEM sidecar when configured. */
    enabled: boolean
    pythonCommand?: string
    sidecarScriptPath?: string
    modelPaths?: Partial<Record<HostPresetId, string>>
  }
  storage?: {
    /** Default root directory where newly created project folders are placed. */
    workspaceRoot?: string
  }
  ui: {
    /** Colour theme for the interface. */
    theme: UiTheme
    /** Saved interface language; absent in settings files written before language selection was persisted. */
    locale?: UiLocale
  }
}

export type UiTheme = 'dark' | 'light' | 'nord' | 'midnight' | 'sepia'
export type UiLocale = 'en' | 'zh-CN'

/** Electron's nativeTheme only understands dark/light; map each theme onto its brightness. */
export function nativeThemeSource(theme: UiTheme): 'dark' | 'light' {
  return theme === 'light' || theme === 'sepia' ? 'light' : 'dark'
}

export const DEFAULT_SETTINGS: AppSettings = {
  llm: {
    provider: 'anthropic',
    providers: {
      anthropic: { enabled: true, apiKey: '' }
    },
    tiers: {
      highTier: { provider: 'anthropic', model: 'claude-opus-4-8' },
      fastTier: { provider: 'anthropic', model: 'claude-sonnet-4-6' }
    },
    overrides: {},
    temperature: 0.9,
    maxTokens: 0
  },
  mcp: {
    deepResearch: { enabled: false, url: 'http://127.0.0.1:3000/api/mcp' },
    codexomics: { enabled: false, url: 'http://localhost:3002' }
  },
  mcpServer: {
    enabled: false,
    port: 3927,
    allowWrite: false
  },
  run: {
    concurrency: 3
  },
  safety: {
    enforceBiosafety: true
  },
  assistant: structuredClone(DEFAULT_ASSISTANT_SETTINGS),
  ui: {
    theme: 'dark'
  }
}

// ---------------------------------------------------------------------------
// LLM token usage accounting (campaign-level observability)
// ---------------------------------------------------------------------------

export interface UsageCounter {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  calls: number
}

export interface UsageTotals extends UsageCounter {
  /** Conservative budget debits, including unresolved/estimated requests; not provider billing. */
  budgetTokens?: number
  byAgent: Partial<Record<AgentRole, UsageCounter>>
}

export function budgetTokenTotal(usage: UsageTotals): number {
  return usage.budgetTokens ?? (usage.inputTokens + usage.outputTokens)
}

export function emptyUsageCounter(): UsageCounter {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, calls: 0 }
}

export function emptyUsageTotals(): UsageTotals {
  return { ...emptyUsageCounter(), byAgent: {} }
}

export interface StrainInstance {
  id: string
  campaignId: string
  label: string
  parentStrainId?: string
  designId?: string
  appliedEdits: Intervention[]
  genotypeSummary: string
  notes?: string
  createdAt: number
}

// ---------------------------------------------------------------------------
// Aggregate snapshot delivered to the renderer
// ---------------------------------------------------------------------------

/** Everything the UI needs to render a campaign in detail. */
export interface CampaignSnapshot {
  /** Revision of the complete study, including changes outside campaign metadata. */
  revision?: number
  campaign: Campaign
  designs: StrainDesign[]
  reviews: Review[]
  matches: Match[]
  metaReviews: MetaReview[]
  statistics: SystemStatistics[]
  tasks: TaskRecord[]
  events: ActivityEvent[]
  /** Wet-lab results recorded against designs (DBTL "Learn"). */
  results: ExperimentalResult[]
  /** Constructed strain lineage instances (parent->child genotype tracking, P2.3). */
  strains?: StrainInstance[]
  /** Per-cycle prediction-calibration snapshots. */
  calibration: CalibrationProfile[]
  /** Cumulative LLM token usage across the campaign. */
  usage?: UsageTotals
}

// ---------------------------------------------------------------------------
// Evidence & ranking helpers (pure — shared by the engine and the renderer)
// ---------------------------------------------------------------------------

/**
 * Derive a design's authoritative evidence grade from its results. Only
 * `recorded` results count (disputed/superseded are ignored). Opposing
 * recorded outcomes stay visible, and inconclusive records are not
 * equivalent to the absence of a measurement.
 */
export function evidenceGradeFor(results: ExperimentalResult[], targetId?: string): EvidenceGrade {
  const recorded = results.filter((r) => r.status === 'recorded' && r.targetId === targetId)
  const supports = recorded.some((r) => r.outcome === 'confirmed' || r.outcome === 'partial')
  const refutes = recorded.some((r) => r.outcome === 'refuted')
  if (supports && refutes) return 'measured-conflicted'
  if (recorded.some((r) => r.outcome === 'confirmed')) return 'measured-confirmed'
  if (recorded.some((r) => r.outcome === 'partial')) return 'measured-partial'
  if (refutes) return 'measured-refuted'
  return recorded.length ? 'measured-insufficient' : 'predicted-only'
}

/** The numeric evidence rank for a design (defaulting absent → predicted-only). */
export function evidenceRankOf(design: Pick<StrainDesign, 'evidence'>): number {
  return EVIDENCE_RANK[design.evidence ?? 'predicted-only']
}

/**
 * Authoritative "best first" comparator: evidence grade dominates, Elo breaks
 * ties within a grade. Measured ground truth therefore always outranks a purely
 * predicted design, while the speculative Elo ladder still orders the frontier.
 * Use everywhere designs are sorted for selection or display.
 */
export function compareDesigns(a: StrainDesign, b: StrainDesign): number {
  const byEvidence = evidenceRankOf(b) - evidenceRankOf(a)
  return byEvidence !== 0 ? byEvidence : b.elo - a.elo
}
