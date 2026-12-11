import { useState } from 'react'
import {
  DEFAULT_TOURNAMENT_CONFIG,
  QUANT_METRICS,
  RESEARCH_TYPE_LABELS,
  type Campaign,
  type ComputeBudget,
  type EngineeringObjective,
  type LabContext,
  type Project,
  type ResearchType,
  type TournamentConfig
} from '@shared/domain'
import type { StudyParameters } from '@shared/ipc'
import { campaignInputSchema, studyParametersSchema } from '@shared/validation'
import { defaultLabContext, METRIC_UNITS } from '@shared/workbench'
import { STUDY_OBJECTIVES, usesPathwayWorkflow } from '@shared/studyResearch'
import { useI18n } from '../i18n'
import { CULTURE_MODE_KEYS, cultureModeLabel } from '../i18n/display'
import { useStore } from '../store/useStore'
import { Drawer } from './Drawer'
import { TournamentConfigEditor } from './TournamentConfigEditor'

const RESEARCH_TYPES = Object.keys(RESEARCH_TYPE_LABELS) as ResearchType[]

const DEPTHS = [
  {
    label: 'projects.focusedScreen',
    hint: 'projects.aSmallSetOfDistinctStrategies',
    budget: { initialGeneration: 3, targetDesigns: 8, maxCycles: 6 }
  },
  {
    label: 'projects.balancedExploration',
    hint: 'projects.broaderStrategyCoverageWithIterativeReview',
    budget: { initialGeneration: 6, targetDesigns: 24, maxCycles: 30 }
  },
  {
    label: 'projects.extendedExploration',
    hint: 'projects.moreAlternativesAndRefinementUsesMore',
    budget: { initialGeneration: 8, targetDesigns: 48, maxCycles: 60 }
  }
] as const

const referenceValue = (value: number | undefined): string => (value === undefined ? '' : String(value))

export function StudyForm({
  project,
  parent,
  study,
  onClose
}: {
  project: Project
  parent?: Campaign
  study?: Campaign
  onClose: () => void
}): JSX.Element {
  const { t } = useI18n()
  const { refreshProjects, selectCampaign, setView } = useStore()
  const [step, setStep] = useState(0)
  const initial = study ?? parent
  const [researchType, setResearchType] = useState<ResearchType>(initial?.researchType ?? 'strain')
  const [researchTargets, setResearchTargets] = useState<Partial<Record<ResearchType, string>>>(() =>
    initial?.researchTarget ? { [initial.researchType ?? 'strain']: initial.researchTarget } : {}
  )
  const researchTarget = researchTargets[researchType] ?? ''
  const strainStudy = researchType === 'strain'
  const [productTarget, setProductTarget] = useState(initial?.productTarget ?? project.productTarget)
  const [title, setTitle] = useState(study?.title ?? '')
  const [objective, setObjective] = useState<EngineeringObjective>(initial?.objective ?? 'increase-titer')
  const [goal, setGoal] = useState(study?.goal ?? '')
  const [tools, setTools] = useState(initial?.constraints.availableTools.join(', ') ?? '')
  const [forbidden, setForbidden] = useState(initial?.constraints.forbiddenInterventions.join(', ') ?? '')
  const [biosafety, setBiosafety] = useState<Campaign['constraints']['biosafety']>(initial?.constraints.biosafety ?? 'unspecified')
  const [onlyNovel, setOnlyNovel] = useState(initial?.constraints.onlyNovel ?? false)
  const [preferences, setPreferences] = useState(initial?.preferences ?? '')
  const [initialLab] = useState(() => initial?.labContext ?? defaultLabContext(objective))
  const [lab, setLab] = useState(initialLab)
  const cultureStudy = usesPathwayWorkflow(researchType) || researchType === 'process'
  const showCultureReference = cultureStudy || !!(lab.baselineStrain || lab.cultureMode || lab.carbonSource || lab.medium)
  const [baseline, setBaseline] = useState(referenceValue(initial?.labContext?.baselineValue))
  const [target, setTarget] = useState(referenceValue(initial?.labContext?.targetValue))
  const [budget, setBudget] = useState<Pick<ComputeBudget, 'initialGeneration' | 'targetDesigns' | 'maxCycles'>>(
    initial?.computeBudget ?? DEPTHS[1].budget
  )
  const depth = DEPTHS.findIndex((d) =>
    d.budget.maxCycles === budget.maxCycles &&
    d.budget.targetDesigns === budget.targetDesigns &&
    d.budget.initialGeneration === budget.initialGeneration
  )
  const [maxTotalTokensInput, setMaxTotalTokensInput] = useState(referenceValue(study?.computeBudget.maxTotalTokens))
  const [tournamentConfig, setTournamentConfig] =
    useState<TournamentConfig>(initial?.tournamentConfig ?? DEFAULT_TOURNAMENT_CONFIG)
  const [inheritParent, setInheritParent] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const setContext = (key: keyof LabContext, value: string) =>
    setLab((l) => ({ ...l, [key]: value }))
  const subject = strainStudy ? productTarget.trim() : researchTarget.trim()
  const validGoal = !!productTarget.trim() && !!subject && !!goal.trim()
  const validReference =
    (!baseline.trim() || Number.isFinite(Number(baseline))) &&
    (!target.trim() || Number.isFinite(Number(target))) &&
    (!(baseline.trim() || target.trim()) || !!lab.unit?.trim())
  const running = study?.status === 'running'

  const changeMetric = (metric: LabContext['metric']) => {
    setLab((l) => ({ ...l, metric, unit: METRIC_UNITS[metric] }))
    setBaseline('')
    setTarget('')
  }

  const changeResearchType = (value: ResearchType) => {
    const objectives = STUDY_OBJECTIVES[value]
    const nextObjective = objectives.includes(objective) && objective !== 'other' ? objective : objectives[0]
    setResearchType(value)
    setObjective(nextObjective)
    changeMetric(defaultLabContext(nextObjective).metric)
    // Organism and culture data can be reused, but this is a different comparison.
    setLab((l) => ({ ...l, referenceSample: undefined }))
  }

  const submit = async () => {
    if (!validGoal || !validReference || submitting || running) return
    const trimmedTokens = maxTotalTokensInput.trim()
    let parsedMaxTokens: number | undefined
    if (trimmedTokens !== '') {
      const num = Number(trimmedTokens)
      if (!Number.isSafeInteger(num) || num < 1_000 || (!study && num > 100_000_000)) {
        setError(t(study ? 'studies.tokenBudgetError' : 'projects.maxTotalTokensRangeError'))
        return
      }
      parsedMaxTokens = num
    }
    const parameters: StudyParameters = {
      title: title.trim() || subject,
      productTarget: productTarget.trim(),
      objective,
      researchType: strainStudy && study && !study.researchType ? undefined : researchType,
      researchTarget: strainStudy ? undefined : subject,
      goal: goal.trim(),
      labContext: study && !study.labContext && lab === initialLab && !baseline.trim() && !target.trim() ? undefined : {
        ...lab,
        baselineValue: baseline.trim() ? Number(baseline) : undefined,
        targetValue: target.trim() ? Number(target) : undefined
      },
      constraints: {
        ...study?.constraints,
        availableTools: tools === study?.constraints.availableTools.join(', ') ? study.constraints.availableTools : splitList(tools),
        forbiddenInterventions: forbidden === study?.constraints.forbiddenInterventions.join(', ')
          ? study.constraints.forbiddenInterventions : splitList(forbidden),
        biosafety,
        onlyNovel
      },
      preferences: preferences.trim(),
      tournamentConfig,
      computeBudget: {
        initialGeneration: budget.initialGeneration,
        targetDesigns: budget.targetDesigns,
        maxCycles: budget.maxCycles,
        ...(parsedMaxTokens !== undefined ? { maxTotalTokens: parsedMaxTokens } : {})
      }
    }
    const input = {
      ...parameters,
      projectId: project.id,
      ...(parent ? { parentStudyId: parent.id, inheritParentContext: inheritParent } : {})
    }
    const validation = study ? studyParametersSchema.safeParse(parameters) : campaignInputSchema.safeParse(input)
    if (!validation.success) {
      setError(validation.error.issues.map((i) => i.message).join('. '))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      if (study) {
        await window.api.updateStudyParameters(study.id, parameters)
      } else {
        const campaign = await window.api.createCampaign(input)
        await refreshProjects()
        await selectCampaign(campaign.id)
        setView('dashboard')
      }
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <Drawer
      title={t(study ? 'studies.editParameters' : parent ? 'projects.newSubStudyTitle' : 'projects.newStudyTitle')}
      subtitle={study ? study.title :
        parent
          ? t('projects.newSubStudySubtitle', { project: project.title, study: parent.title })
          : t('projects.newStudySubtitle', { project: project.title })
      }
      onClose={() => {
        if (!submitting) onClose()
      }}
    >
      <div className="wizard-steps">
        {[t('projects.researchGoal'), t('projects.experimentalReference'), t('projects.labConstraints')].map((label, i) => (
          <button
            type="button"
            key={label}
            aria-current={step === i ? 'step' : undefined}
            disabled={submitting || (i > 0 && !validGoal) || (i > 1 && !validReference)}
            onClick={() => setStep(i)}
            className={step === i ? 'current' : ''}
          >
            <span>{i + 1}</span>
            {label}
          </button>
        ))}
      </div>
      <div className="drawer-body">
        {step === 0 && (
          <div className="col gap-md">
            <div className="section-intro">
              <h3>{t('projects.whatDoYouWantToImprove')}</h3>
              <p>{t('projects.describeResearchGoal')}</p>
            </div>
            <div className="field">
              <label htmlFor="study-type">{t('projects.researchType')}</label>
              <select id="study-type" value={researchType} onChange={(e) => changeResearchType(e.target.value as ResearchType)}>
                {RESEARCH_TYPES.map((type) => <option key={type} value={type}>{t(`researchType.${type}`)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="project-title">{t('projects.studyNameOptional')}</label>
              <input
                id="project-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={subject || t('projects.studyNamePlaceholder')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-product">{t(strainStudy ? 'projects.productOrPhenotype' : 'projects.associatedProduct')}</label>
              <input
                id="project-product"
                value={productTarget}
                onChange={(e) => setProductTarget(e.target.value)}
                placeholder={t('projects.productExamples')}
              />
            </div>
            {!strainStudy && (
              <div className="field">
                <label htmlFor="study-target">{t(`researchTarget.${researchType}`)}</label>
                <input
                  id="study-target"
                  value={researchTarget}
                  maxLength={1000}
                  onChange={(e) => setResearchTargets({ ...researchTargets, [researchType]: e.target.value })}
                  placeholder={t(`researchTargetExample.${researchType}`)}
                  required
                />
              </div>
            )}
            <div className="field">
              <label htmlFor="project-objective">{t('projects.mainImprovement')}</label>
              <select
                id="project-objective"
                value={objective}
                onChange={(e) => {
                  const value = e.target.value as EngineeringObjective
                  setObjective(value)
                  changeMetric(defaultLabContext(value).metric)
                }}
              >
                {STUDY_OBJECTIVES[researchType].map((o) => (
                  <option key={o} value={o}>{t(`objective.${o}`)}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="project-goal">{t('projects.requiredResearchGoal')}</label>
              <textarea
                id="project-goal"
                rows={4}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder={t(`researchGoalExample.${researchType}`)}
              />
            </div>
            {parent && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={inheritParent}
                  onChange={(e) => setInheritParent(e.target.checked)}
                />{' '}
                {t('projects.inheritParentContext')}
              </label>
            )}
          </div>
        )}
        {step === 1 && (
          <div className="col gap-md">
            <div className="section-intro">
              <h3>{t('projects.whatIsTheComparisonBasedOn')}</h3>
              <p>{t('projects.comparableMeasurements')}</p>
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="project-metric">{t('projects.primaryMeasurement')}</label>
                <select
                  id="project-metric"
                  value={lab.metric}
                  onChange={(e) => changeMetric(e.target.value as LabContext['metric'])}
                >
                  {QUANT_METRICS.map((v) => (
                    <option value={v} key={v}>
                      {t(`metric.${v}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="project-unit">{t('projects.measurementUnit', { required: baseline || target ? ' *' : '' })}</label>
                <input
                  id="project-unit"
                  value={lab.unit ?? ''}
                  onChange={(e) => setContext('unit', e.target.value)}
                  placeholder={t(strainStudy ? 'projects.unitExamples' : 'projects.researchUnitExamples')}
                />
              </div>
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="project-baseline">{t('projects.currentBaseline')}</label>
                <input
                  id="project-baseline"
                  type="number"
                  step="any"
                  value={baseline}
                  onChange={(e) => setBaseline(e.target.value)}
                  placeholder={t('projects.unknownIsOk')}
                />
              </div>
              <div className="field">
                <label htmlFor="project-target">{t('projects.successTarget')}</label>
                <input
                  id="project-target"
                  type="number"
                  step="any"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  placeholder={t('projects.yourExperimentalDecisionThreshold')}
                />
              </div>
            </div>
            {!strainStudy && (
              <div className="field">
                <label htmlFor="reference-sample">{t('reference.field.referenceSample')}</label>
                <input id="reference-sample" value={lab.referenceSample ?? ''}
                  onChange={(e) => setContext('referenceSample', e.target.value)}
                  placeholder={t('projects.referenceSampleExample')}
                />
              </div>
            )}
            {showCultureReference && <>
              <div className="field">
                <label htmlFor="project-reference">{t('projects.referenceParentalStrain')}</label>
                <input
                  id="project-reference"
                  value={lab.baselineStrain ?? ''}
                  onChange={(e) => setContext('baselineStrain', e.target.value)}
                  placeholder={t('projects.whichStrainProducedTheBaseline')}
                />
              </div>
              <div className="grid grid-2">
                <div className="field">
                  <label htmlFor="project-carbon">{t('projects.carbonSource')}</label>
                  <input
                    id="project-carbon"
                    value={lab.carbonSource ?? ''}
                    onChange={(e) => setContext('carbonSource', e.target.value)}
                    placeholder={t('projects.substrateAndConcentrationIfKnown')}
                  />
                </div>
                <div className="field">
                  <label htmlFor="project-culture">{t('projects.cultureFormat')}</label>
                  <select
                    id="project-culture"
                    value={lab.cultureMode ?? ''}
                    onChange={(e) => setContext('cultureMode', e.target.value)}
                  >
                    <option value="">{t('common.notSpecified')}</option>
                    {lab.cultureMode && !Object.hasOwn(CULTURE_MODE_KEYS, lab.cultureMode) && (
                      <option value={lab.cultureMode}>{lab.cultureMode}</option>
                    )}
                    {Object.entries(CULTURE_MODE_KEYS).map(([value, key]) => (
                      <option key={value} value={value}>{t(key)}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="project-medium">{t('projects.medium')}</label>
                <input
                  id="project-medium"
                  value={lab.medium ?? ''}
                  onChange={(e) => setContext('medium', e.target.value)}
                  placeholder={t('projects.definedComplexMediumKeySupplements')}
                />
              </div>
            </>}
            <div className="field">
              <label htmlFor="project-conditions">{t(cultureStudy ? 'projects.cultureConditions' : 'reference.field.conditions')}</label>
              <input
                id="project-conditions"
                value={lab.conditions ?? ''}
                onChange={(e) => setContext('conditions', e.target.value)}
                placeholder={t(cultureStudy ? 'projects.temperaturePhAerationInductionSamplingTime' : 'projects.experimentalConditionsExample')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-assay">{t('projects.availableMeasurements')}</label>
              <input
                id="project-assay"
                value={lab.assay ?? ''}
                onChange={(e) => setContext('assay', e.target.value)}
                placeholder={t(strainStudy ? 'projects.productAssaySubstrateConsumptionGrowthByproducts' : 'projects.researchMeasurementExample')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-bottlenecks">{t('projects.knownBottlenecksPreviousAttempts')}</label>
              <textarea
                id="project-bottlenecks"
                rows={3}
                value={lab.bottlenecks ?? ''}
                onChange={(e) => setContext('bottlenecks', e.target.value)}
                placeholder={t('projects.whatHasAlreadyWorkedOrFailed')}
              />
            </div>
          </div>
        )}
        {step === 2 && (
          <div className="col gap-md">
            <div className="section-intro">
              <h3>{t('projects.fitTheProposalsToYourLab')}</h3>
              <p>{t('projects.theseConstraintsSteerTheResearchSaving')}</p>
            </div>
            <div className="field">
              <label htmlFor="project-tools">{t(strainStudy ? 'projects.availableEngineeringMethods' : 'projects.availableResearchMethods')}</label>
              <input
                id="project-tools"
                value={tools}
                onChange={(e) => setTools(e.target.value)}
                placeholder={t(strainStudy ? 'projects.methodExamples' : 'projects.researchMethodExamples')}
              />
              <span className="hint">{t('projects.separateMethodsWithCommasLeaveBlank')}</span>
            </div>
            <div className="field">
              <label htmlFor="project-forbidden">{t('projects.excludeFromProposals')}</label>
              <input
                id="project-forbidden"
                value={forbidden}
                onChange={(e) => setForbidden(e.target.value)}
                placeholder={t(strainStudy ? 'projects.exclusionExamples' : 'projects.researchExclusionExamples')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-preferences">{t('projects.practicalRequirements')}</label>
              <textarea
                id="project-preferences"
                rows={2}
                value={preferences}
                onChange={(e) => setPreferences(e.target.value)}
                placeholder={t(strainStudy ? 'projects.maxEditsPerStrainAvailableScreening' : 'projects.researchRequirementsExample')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-biosafety">{t('projects.labBiosafetyContext')}</label>
              <select
                id="project-biosafety"
                value={biosafety}
                onChange={(e) => setBiosafety(e.target.value as typeof biosafety)}
              >
                <option value="unspecified">{t('common.notSpecified')}</option>
                <option value="BSL-1">BSL-1</option>
                <option value="BSL-2">BSL-2</option>
              </select>
            </div>
            <div className="section-title">{t('projects.howBroadlyShouldResearchExplore')}</div>
            <div className="col gap-sm">
              {DEPTHS.map((d, i) => (
                <button
                  type="button"
                  key={d.label}
                  aria-pressed={depth === i}
                  className={`depth-option ${depth === i ? 'selected' : ''}`}
                  onClick={() => setBudget(d.budget)}
                >
                  <b>{t(d.label)}</b>
                  <span>{t(d.hint)}</span>
                  <small>{t('projects.upToDesignsResearchRounds', { designs: d.budget.targetDesigns, rounds: d.budget.maxCycles })}</small>
                </button>
              ))}
            </div>
            <details className="advanced">
              <summary>{t('projects.advancedResearchComparisonSettings')}</summary>
              <div className="grid grid-3">
                {(['initialGeneration', 'targetDesigns', 'maxCycles'] as const).map((key, i) => (
                  <div className="field" key={key}>
                    <label htmlFor={`budget-${key}`}>
                      {[t('projects.initialProposals'), t('projects.targetDesigns'), t('projects.maxRounds')][i]}
                    </label>
                    <input
                      id={`budget-${key}`}
                      type="number"
                      min={1}
                      max={key === 'initialGeneration' ? 20 : key === 'maxCycles' && study ? undefined : 120}
                      value={budget[key]}
                      onChange={(e) => setBudget((b) => ({ ...b, [key]: Number(e.target.value) }))}
                    />
                  </div>
                ))}
              </div>
              <div className="field" style={{ marginTop: 10 }}>
                <label htmlFor="budget-maxTotalTokens">{t('projects.maxTotalTokens')}</label>
                <input
                  id="budget-maxTotalTokens"
                  type="number"
                  inputMode="numeric"
                  min={1000}
                  max={study ? undefined : 100000000}
                  step={1000}
                  value={maxTotalTokensInput}
                  placeholder={t('projects.maxTotalTokensPlaceholder')}
                  onChange={(e) => {
                    setMaxTotalTokensInput(e.target.value)
                    if (error) setError(null)
                  }}
                />
                <span className="hint">{t('projects.maxTotalTokensHint')}</span>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={onlyNovel}
                  onChange={(e) => setOnlyNovel(e.target.checked)}
                />{' '}{t('projects.restrictProposalsToNovelStrategies')}</label>
              <TournamentConfigEditor value={tournamentConfig} onChange={setTournamentConfig} />
            </details>
            <div className="brief-summary">
              <b>{title.trim() || subject}</b>
              <div className="muted">{t(`researchType.${researchType}`)} · {t(`objective.${objective}`)}</div>
              <p>{goal}</p>
              <span className="muted">{t('projects.referenceTargetSummary', { baseline: baseline || t('common.unspecified'), target: target || t('common.unspecified'), culture: lab.unit })}{' '}
                · {lab.cultureMode ? cultureModeLabel(t, lab.cultureMode) : t('projects.cultureFormatUnspecified')}
              </span>
            </div>
          </div>
        )}
        {(error || running) && (
          <div className="form-error" role="alert">
            {error ?? t('studies.pauseToEdit')}
          </div>
        )}
      </div>
      <div className="drawer-footer">
        <span className="hint">{t('projects.stepOf3', { step: step + 1 })}</span>
        <span className="spacer" />
        <button type="button" className="btn btn-ghost" disabled={submitting} onClick={onClose}>
          {t('common.cancel')}
        </button>
        {step > 0 && (
          <button type="button" className="btn" disabled={submitting} onClick={() => setStep(step - 1)}>{t('projects.back')}</button>
        )}
        {step < 2 && !study ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={step === 0 ? !validGoal : !validReference}
            onClick={() => setStep(step + 1)}
          >{t('projects.continue')}</button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!validGoal || !validReference || submitting || running}
            onClick={() => void submit()}
          >
            {submitting ? t('common.saving') : t(study ? 'common.save' : 'projects.saveStudy')}
          </button>
        )}
      </div>
    </Drawer>
  )
}

function splitList(s: string): string[] {
  return s
    .split(/[,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
}
