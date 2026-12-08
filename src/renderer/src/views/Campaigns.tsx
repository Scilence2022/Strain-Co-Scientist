import { CULTURE_MODE_KEYS, cultureModeLabel, hostLabel } from '../i18n/display'
import { useI18n, type MessageKey } from '../i18n'
import { effectiveHost } from '@shared/engineering'
import { useState } from 'react'
import { useStore } from '../store/useStore'
import { CampaignStatusPill, Empty } from '../components/ui'
import { IconPlus, IconTrash, IconCampaigns, IconPlay } from '../components/Icons'
import {
  DEFAULT_TOURNAMENT_CONFIG,
  type ComputeBudget,
  type EngineeringObjective,
  type TournamentConfig,
  type LabContext
} from '@shared/domain'
import type { CreateCampaignInput } from '@shared/ipc'
import { TournamentConfigEditor } from '../components/TournamentConfigEditor'
import { Drawer } from '../components/Drawer'
import { METRIC_LABELS, METRIC_UNITS } from '@shared/workbench'
import { campaignInputSchema } from '@shared/validation'
import { useAiContext } from '../hooks/useAiContext'

const OBJECTIVES: { value: EngineeringObjective; label: MessageKey }[] = [
  { value: 'increase-titer', label: 'projects.increaseTiter' },
  { value: 'increase-rate', label: 'projects.increaseProductionRate' },
  { value: 'increase-yield', label: 'projects.increaseYield' },
  { value: 'broaden-substrate', label: 'projects.broadenSubstrateRange' },
  { value: 'improve-tolerance', label: 'projects.improveToleranceRobustness' },
  { value: 'reduce-byproduct', label: 'projects.reduceByproduct' },
  { value: 'improve-stability', label: 'projects.improveStability' },
  { value: 'other', label: 'projects.other' }
]

export function Campaigns(): JSX.Element {
  const { t, timeAgo } = useI18n()
  const { campaigns, refreshCampaigns, selectCampaign, setView } = useStore()
  const [creating, setCreating] = useState(false)
  useAiContext({
    subView: creating ? 'new-project' : 'list',
    summary: `${campaigns.length} project(s)`
  })

  const onDelete = async (id: string, title: string) => {
    if (!confirm(t('projects.deleteCampaignThisRemovesAllIts', { project: title }))) return
    await window.api.deleteCampaign(id)
    await refreshCampaigns()
    await selectCampaign(useStore.getState().campaigns[0]?.id ?? null)
  }

  const onImportArchive = async () => {
    const res = await window.api.importProjectArchive()
    if (res.ok && res.campaign) {
      await refreshCampaigns()
      await selectCampaign(res.campaign.id)
      setView('dashboard')
    } else if (!res.cancelled && res.message) {
      useStore.getState().reportError(res.message)
    }
  }

  const onExportArchive = async (id: string) => {
    const res = await window.api.exportProjectArchive(id)
    if (!res.ok && !res.cancelled && res.message) {
      useStore.getState().reportError(res.message)
    }
  }

  return (
    <div className="page">
      <div className="row gap-sm" style={{ marginBottom: 18 }}>
        <h2 style={{ fontSize: 'var(--fs-xl)' }}>{t('common.researchProjects')}</h2>
        <span className="spacer" />
        <button className="btn" onClick={onImportArchive}>{t('projects.importArchive')}</button>
        <button className="btn btn-primary" onClick={() => setCreating(true)}>
          <IconPlus size={15} />{' '}{t('projects.newProject')}</button>
      </div>

      {campaigns.length === 0 ? (
        <Empty
          icon={<IconCampaigns size={36} />}
          title={t('projects.startWithAProductionProblem')}
          hint={t('projects.defineYourProductStrainBackgroundCurrent')}
        />
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <table className="table">
            <thead>
              <tr>
                <th>{t('projects.campaign')}</th>
                <th>{t('common.host')}</th>
                <th>{t('projects.objective')}</th>
                <th>{t('projects.referenceTarget')}</th>
                <th>{t('projects.status')}</th>
                <th>{t('projects.updated')}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => (
                <tr
                  key={c.id}
                  className="clickable"
                  onClick={async () => {
                    await selectCampaign(c.id)
                    setView('dashboard')
                  }}
                >
                  <td>
                    <div style={{ fontWeight: 600 }}>{c.title}</div>
                    <div className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
                      {c.productTarget}
                    </div>
                  </td>
                  <td className="muted">{hostLabel(t, effectiveHost(c))}</td>
                  <td className="muted">
                    {t(OBJECTIVES.find((o) => o.value === c.objective)?.label ?? 'projects.other')}
                  </td>
                  <td>
                    {c.labContext ? (
                      `${c.labContext.baselineValue ?? '?'} → ${c.labContext.targetValue ?? '?'} ${c.labContext.unit ?? ''}`
                    ) : (
                      <span className="faint">{t('common.notSpecified')}</span>
                    )}
                  </td>
                  <td>
                    <CampaignStatusPill status={c.status} />
                  </td>
                  <td className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
                    {timeAgo(c.updatedAt)}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <div className="row gap-sm">
                      {c.status !== 'running' && (
                        <button
                          className="btn btn-icon btn-ghost"
                          title={t('projects.openResearchProject')}
                          onClick={async () => {
                            await selectCampaign(c.id)
                            setView('dashboard')
                          }}
                        >
                          <IconPlay size={14} />
                        </button>
                      )}
                      <button
                        className="btn btn-sm btn-ghost"
                        title={t('projects.exportArchive')}
                        onClick={() => onExportArchive(c.id)}
                      >
                        .scs
                      </button>
                      <button
                        className="btn btn-icon btn-ghost"
                        title={t('projects.delete')}
                        onClick={() => onDelete(c.id, c.title)}
                      >
                        <IconTrash size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating && <CampaignForm onClose={() => setCreating(false)} />}
    </div>
  )
}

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

function CampaignForm({ onClose }: { onClose: () => void }): JSX.Element {
  const { t } = useI18n()
  const { refreshCampaigns, selectCampaign, setView } = useStore()
  const [step, setStep] = useState(0)
  const [productTarget, setProductTarget] = useState('')
  const [title, setTitle] = useState('')
  const [objective, setObjective] = useState<EngineeringObjective>('increase-titer')
  const [goal, setGoal] = useState('')
  const [tools, setTools] = useState('')
  const [forbidden, setForbidden] = useState('')
  const [biosafety, setBiosafety] = useState<'BSL-1' | 'BSL-2' | 'unspecified'>('unspecified')
  const [onlyNovel, setOnlyNovel] = useState(false)
  const [preferences, setPreferences] = useState('')
  const [lab, setLab] = useState<LabContext>({ metric: 'titer', unit: 'g/L' })
  const [baseline, setBaseline] = useState('')
  const [target, setTarget] = useState('')
  const [depth, setDepth] = useState(1)
  const [budget, setBudget] = useState<Pick<ComputeBudget, 'initialGeneration' | 'targetDesigns' | 'maxCycles'>>(DEPTHS[1].budget)
  const [maxTotalTokensInput, setMaxTotalTokensInput] = useState('')
  const [tournamentConfig, setTournamentConfig] =
    useState<TournamentConfig>(DEFAULT_TOURNAMENT_CONFIG)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const setContext = (key: keyof LabContext, value: string) =>
    setLab((l) => ({ ...l, [key]: value }))
  const validGoal = !!productTarget.trim() && !!goal.trim()
  const validReference =
    (!baseline.trim() || Number.isFinite(Number(baseline))) &&
    (!target.trim() || Number.isFinite(Number(target))) &&
    (!(baseline.trim() || target.trim()) || !!lab.unit?.trim())

  const submit = async () => {
    if (!validGoal || !validReference || submitting) return
    const trimmedTokens = maxTotalTokensInput.trim()
    let parsedMaxTokens: number | undefined
    if (trimmedTokens !== '') {
      const num = Number(trimmedTokens)
      if (!Number.isInteger(num) || num < 1_000 || num > 100_000_000) {
        setError(t('projects.maxTotalTokensRangeError'))
        return
      }
      parsedMaxTokens = num
    }
    const input: CreateCampaignInput = {
      title: title.trim() || productTarget.trim(),
      productTarget: productTarget.trim(),
      objective,
      goal: goal.trim(),
      host: { preset: 'agnostic' },
      labContext: {
        ...lab,
        baselineValue: baseline.trim() ? Number(baseline) : undefined,
        targetValue: target.trim() ? Number(target) : undefined
      },
      constraints: {
        availableTools: splitList(tools),
        forbiddenInterventions: splitList(forbidden),
        biosafety,
        onlyNovel
      },
      preferences: preferences.trim(),
      tournamentConfig,
      computeBudget: {
        ...budget,
        ...(parsedMaxTokens !== undefined ? { maxTotalTokens: parsedMaxTokens } : {})
      }
    }
    const validation = campaignInputSchema.safeParse(input)
    if (!validation.success) {
      setError(validation.error.issues.map((i) => i.message).join('. '))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const campaign = await window.api.createCampaign(input)
      await refreshCampaigns()
      await selectCampaign(campaign.id)
      setView('hosts')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <Drawer
      title={t('projects.defineAResearchProject')}
      subtitle={t('projects.formSubtitle')}
      onClose={() => {
        if (!submitting) onClose()
      }}
    >
      <div className="wizard-steps">
        {[t('projects.researchGoal'), t('projects.experimentalReference'), t('projects.labConstraints')].map((label, i) => (
          <button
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
              <p>{t('projects.describeTheProductionProblemInYour')}</p>
            </div>
            <div className="field">
              <label htmlFor="project-product">{t('projects.productOrPhenotype')}</label>
              <input
                id="project-product"
                value={productTarget}
                onChange={(e) => setProductTarget(e.target.value)}
                placeholder={t('projects.productExamples')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-objective">{t('projects.mainImprovement')}</label>
              <select
                id="project-objective"
                value={objective}
                onChange={(e) => {
                  const value = e.target.value as EngineeringObjective
                  const metric: LabContext['metric'] =
                    value === 'increase-yield'
                      ? 'yield'
                      : value === 'increase-rate'
                        ? 'rate'
                        : value === 'improve-tolerance'
                          ? 'tolerance'
                          : value === 'increase-titer' || value === 'reduce-byproduct'
                            ? 'titer'
                            : 'other'
                  setObjective(value)
                  setLab((l) => ({ ...l, metric, unit: METRIC_UNITS[metric] }))
                  setBaseline('')
                  setTarget('')
                }}
              >
                {OBJECTIVES.map((o) => (
                  <option key={o.value} value={o.value}>
                    {t(o.label)}
                  </option>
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
                placeholder={t('projects.whatLimitsProductionTodayWhatImprovement')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-title">{t('projects.projectNameOptional')}</label>
              <input
                id="project-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('projects.defaultsToTheProductOrPhenotype')}
              />
            </div>
          </div>
        )}
        {step === 1 && (
          <div className="col gap-md">
            <div className="section-intro">
              <h3>{t('projects.whatIsTheComparisonBasedOn')}</h3>
              <p>{t('projects.keepBaselineAndTargetInThe')}</p>
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="project-metric">{t('projects.primaryMeasurement')}</label>
                <select
                  id="project-metric"
                  value={lab.metric}
                  onChange={(e) => {
                    const metric = e.target.value as LabContext['metric']
                    setLab((l) => ({ ...l, metric, unit: METRIC_UNITS[metric] }))
                    setBaseline('')
                    setTarget('')
                  }}
                >
                  {(Object.keys(METRIC_LABELS) as LabContext['metric'][]).map((v) => (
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
                  placeholder={t('projects.unitExamples')}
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
            <div className="field">
              <label htmlFor="project-conditions">{t('projects.cultureConditions')}</label>
              <input
                id="project-conditions"
                value={lab.conditions ?? ''}
                onChange={(e) => setContext('conditions', e.target.value)}
                placeholder={t('projects.temperaturePhAerationInductionSamplingTime')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-assay">{t('projects.availableMeasurements')}</label>
              <input
                id="project-assay"
                value={lab.assay ?? ''}
                onChange={(e) => setContext('assay', e.target.value)}
                placeholder={t('projects.productAssaySubstrateConsumptionGrowthByproducts')}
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
              <label htmlFor="project-tools">{t('projects.availableEngineeringMethods')}</label>
              <input
                id="project-tools"
                value={tools}
                onChange={(e) => setTools(e.target.value)}
                placeholder={t('projects.methodExamples')}
              />
              <span className="hint">{t('projects.separateMethodsWithCommasLeaveBlank')}</span>
            </div>
            <div className="field">
              <label htmlFor="project-forbidden">{t('projects.excludeFromProposals')}</label>
              <input
                id="project-forbidden"
                value={forbidden}
                onChange={(e) => setForbidden(e.target.value)}
                placeholder={t('projects.exclusionExamples')}
              />
            </div>
            <div className="field">
              <label htmlFor="project-preferences">{t('projects.practicalRequirements')}</label>
              <textarea
                id="project-preferences"
                rows={2}
                value={preferences}
                onChange={(e) => setPreferences(e.target.value)}
                placeholder={t('projects.maxEditsPerStrainAvailableScreening')}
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
                  key={d.label}
                  aria-pressed={depth === i}
                  className={`depth-option ${depth === i ? 'selected' : ''}`}
                  onClick={() => {
                    setDepth(i)
                    setBudget(d.budget)
                  }}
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
                      max={key === 'initialGeneration' ? 20 : 120}
                      value={budget[key]}
                      onChange={(e) => {
                        setDepth(-1)
                        setBudget((b) => ({ ...b, [key]: Number(e.target.value) }))
                      }}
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
                  max={100000000}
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
              <b>{title.trim() || productTarget.trim()}</b>
              <p>{goal}</p>
              <span className="muted">{t('projects.referenceTargetSummary', { baseline: baseline || t('common.unspecified'), target: target || t('common.unspecified'), culture: lab.unit })}{' '}
                · {lab.cultureMode ? cultureModeLabel(t, lab.cultureMode) : t('projects.cultureFormatUnspecified')}
              </span>
            </div>
          </div>
        )}
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className="drawer-footer">
        <span className="hint">{t('projects.stepOf3', { step: step + 1 })}</span>
        <span className="spacer" />
        {step > 0 && (
          <button className="btn" disabled={submitting} onClick={() => setStep(step - 1)}>{t('projects.back')}</button>
        )}
        {step < 2 ? (
          <button
            className="btn btn-primary"
            disabled={step === 0 ? !validGoal : !validReference}
            onClick={() => setStep(step + 1)}
          >{t('projects.continue')}</button>
        ) : (
          <button
            className="btn btn-primary"
            disabled={!validGoal || !validReference || submitting}
            onClick={() => void submit()}
          >
            {submitting ? t('common.saving') : t('projects.saveAndChooseHost')}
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
