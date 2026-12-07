import { useId, useState } from 'react'
import { modelTierForAgent, type AgentRole, type AppSettings, type ModelRef } from '@shared/domain'
import type { LlmPingResult } from '@shared/ipc'
import { PROVIDERS_ORDERED, getProviderProfile } from '@shared/providers'
import { ModelRefField } from '../components/ModelRefField'
import { IconPlus, IconRefresh } from '../components/Icons'
import { useI18n } from '../i18n'
import { modelProviderLabel } from '../i18n/display'
import {
  RESEARCH_STEPS,
  ResearchWorkerDraft,
  effectiveStepConcurrency,
  type ResearchStep
} from './ResearchWorkerDraft'

const TIER_LABEL = { highTier: 'providers.highTier', fastTier: 'providers.fastTier' } as const

type SettingsEditor = {
  draft: AppSettings
  patch: (update: (settings: AppSettings) => void) => void
}

const sameModel = (a: ModelRef, b: ModelRef) => a.provider === b.provider && a.profileId === b.profileId && a.model === b.model

function modelChoices(llm: AppSettings['llm'], step: AgentRole): ModelRef[] {
  const presets = llm.modelPresets?.[step] ?? []
  const override = llm.overrides[step]
  // Older installations may have an override that predates saved presets.
  return override && !presets.some((ref) => sameModel(ref, override)) ? [...presets, override] : presets
}

export function ResearchStepsSection({ draft, patch, step, onSelectStep, onOpenProviders }: SettingsEditor & {
  step: ResearchStep
  onSelectStep: (role: ResearchStep) => void
  onOpenProviders: () => void
}): JSX.Element {
  const { t } = useI18n()
  const { llm } = draft
  const [editingDraft, setEditingDraft] = useState(true)
  const activeModel = llm.overrides[step] ?? llm.tiers[modelTierForAgent(step)]

  return (
    <section className="research-models col gap-md" aria-labelledby="settings-research-steps-title">
      <header className="col gap-sm">
        <div className="row wrap gap-sm">
          <h2 id="settings-research-steps-title" className="card-title">{t('settings.researchSteps')}</h2>
          <span className="spacer" />
          <button type="button" className="btn btn-sm" onClick={onOpenProviders}>{t('settings.manageProviders')}</button>
        </div>
        <div className="row wrap gap-sm" role="group" aria-label={t('settings.researchSteps')}>
          <button type="button" className={`btn btn-sm${editingDraft ? ' btn-primary' : ''}`}
            aria-pressed={editingDraft} onClick={() => setEditingDraft(true)}>{t('settings.workerDraft.label')}</button>
          <button type="button" className={`btn btn-sm${editingDraft ? '' : ' btn-primary'}`}
            aria-pressed={!editingDraft} onClick={() => setEditingDraft(false)}>{t('settings.workerDraft.currentModel')}</button>
        </div>
        <p className="hint">{t(editingDraft ? 'settings.workerDraft.scope' : 'settings.chooseOneModelPerStep')}</p>
      </header>
      <div className="research-model-workspace">
        <nav className="card research-step-list" aria-label={t('settings.researchSteps')}>
          {RESEARCH_STEPS.map((role) => {
            const override = llm.overrides[role]
            const active = override ?? llm.tiers[modelTierForAgent(role)]
            const enabled = llm.providers[active.provider]?.enabled
            return (
              <button key={role} className="research-step" type="button"
                aria-current={step === role ? 'true' : undefined} onClick={() => onSelectStep(role)}>
                <strong>{t(`agent.${role}`)}</strong>
                {editingDraft ? <span className="research-step-provider">
                  {t('settings.workerDraft.count', { count: draft.run.stepWorkers?.[role]?.length ?? 0 })}
                  {' · '}
                  {t('settings.workerDraft.concurrencyBadge', { count: effectiveStepConcurrency(draft.run, role) })}
                </span> : <>
                  <span className="research-step-model">{active.model}</span>
                  <span className="research-step-provider">
                    {modelProviderLabel(t, active, llm.providers[active.provider])}
                    {!enabled && <> · {t('providers.disabled')}</>}
                  </span>
                </>}
              </button>
            )
          })}
        </nav>
        {editingDraft ? (
          <ResearchWorkerDraft
            key={step}
            step={step}
            workers={draft.run.stepWorkers?.[step] ?? []}
            stepConcurrency={draft.run.stepConcurrency?.[step]}
            globalConcurrency={draft.run.concurrency}
            activeModel={activeModel}
            accounts={llm.providers}
            onWorkersChange={(workers) => patch((settings) => {
              if (workers.length > 0) {
                (settings.run.stepWorkers ??= {})[step] = workers
              } else if (settings.run.stepWorkers) {
                delete settings.run.stepWorkers[step]
                if (Object.keys(settings.run.stepWorkers).length === 0) delete settings.run.stepWorkers
              }
            })}
            onStepConcurrencyChange={(value) => patch((settings) => {
              (settings.run.stepConcurrency ??= {})[step] = value
            })}
          />
        ) : <StepModels key={step} step={step} draft={draft} patch={patch} />}
      </div>
    </section>
  )
}

function StepModels({ step, draft, patch }: SettingsEditor & { step: AgentRole }): JSX.Element {
  const { t } = useI18n()
  const groupId = useId()
  const [candidate, setCandidate] = useState<ModelRef>()
  const { llm } = draft
  const tier = modelTierForAgent(step)
  const tierModel = llm.tiers[tier]
  const override = llm.overrides[step]
  const choices = modelChoices(llm, step)
  const enabled = PROVIDERS_ORDERED.filter(({ id }) => llm.providers[id]?.enabled)
  const defaultProvider = enabled.find(({ id }) => id === (override ?? tierModel).provider) ?? enabled[0]
  const proposed = candidate && { ...candidate, model: candidate.model.trim() }
  const duplicate = proposed && choices.some((ref) => sameModel(ref, proposed))
  const candidateAccount = proposed && llm.providers[proposed.provider]
  const canAdd = Boolean(proposed?.model && !duplicate && candidateAccount?.enabled && getProviderProfile(candidateAccount, proposed.profileId))

  const updatePresets = (update: (current: ModelRef[]) => ModelRef[]) => {
    patch((settings) => {
      const models = (settings.llm.modelPresets ??= {})
      const next = update(modelChoices(settings.llm, step))
      if (next.length) models[step] = next
      else delete models[step]
      if (!Object.keys(models).length) delete settings.llm.modelPresets
    })
  }

  const select = (ref?: ModelRef) => {
    patch((settings) => {
      // Keep the existing selection available when switching away from a legacy override.
      const available = modelChoices(settings.llm, step)
      if (available.length) (settings.llm.modelPresets ??= {})[step] = available
      if (ref) settings.llm.overrides[step] = ref
      else delete settings.llm.overrides[step]
    })
  }

  return (
    <section className="card research-step-detail col gap-md" aria-labelledby={`${groupId}-step`}>
      <header className="row wrap gap-sm">
        <h3 id={`${groupId}-step`}>{t(`agent.${step}`)}</h3>
        <span className="spacer" />
        {!candidate && defaultProvider && (
          <button type="button" className="btn btn-sm" onClick={() => setCandidate({ provider: defaultProvider.id, model: '' })}>
            <IconPlus size={14} /> {t('settings.addModelOption')}
          </button>
        )}
      </header>
      {!defaultProvider && <p className="hint">{t('settings.noProvidersEnabledEnableOneOn')}</p>}
      <fieldset className="research-model-options">
        <legend className="visually-hidden">{t('settings.activeModel')}</legend>
        <ModelOption groupId={groupId} label={t('settings.useNamedTierDefault', { tier: t(TIER_LABEL[tier]) })}
          providerName={modelProviderLabel(t, tierModel, llm.providers[tierModel.provider])}
          refValue={tierModel} active={!override} providerEnabled={Boolean(llm.providers[tierModel.provider]?.enabled)}
          onSelect={() => select()} />
        {choices.map((ref) => {
          const active = Boolean(override && sameModel(ref, override))
          const account = llm.providers[ref.provider]
          const providerEnabled = Boolean(account?.enabled)
          const available = providerEnabled && Boolean(getProviderProfile(account, ref.profileId))
          return (
            <ModelOption key={JSON.stringify([ref.provider, ref.profileId, ref.model])} groupId={groupId} refValue={ref}
              providerName={modelProviderLabel(t, ref, account)}
              active={active} providerEnabled={providerEnabled} disabled={!available && !active}
              onSelect={() => select(ref)}
              onRemove={active ? undefined : () => updatePresets((current) => current.filter((item) => !sameModel(item, ref)))} />
          )
        })}
      </fieldset>
      {candidate && (
        <form className="research-model-form col gap-sm" onSubmit={(event) => {
          event.preventDefault()
          if (!proposed || !canAdd) return
          updatePresets((current) => [...current, proposed])
          setCandidate(undefined)
        }}>
          <ModelRefField value={candidate} selectable={enabled} accounts={llm.providers} onChange={setCandidate} focusProvider />
          {duplicate && <p className="hint" role="status">{t('settings.modelOptionAlreadySaved')}</p>}
          <div className="row wrap gap-sm">
            <button type="submit" className="btn btn-primary btn-sm" disabled={!canAdd}>
              {t('settings.addModelOption')}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setCandidate(undefined)}>{t('common.cancel')}</button>
          </div>
        </form>
      )}
    </section>
  )
}

function ModelOption({ groupId, label, providerName, refValue, active, providerEnabled, disabled, onSelect, onRemove }: {
  groupId: string
  label?: string
  providerName: string
  refValue: ModelRef
  active: boolean
  providerEnabled: boolean
  disabled?: boolean
  onSelect: () => void
  onRemove?: () => void
}): JSX.Element {
  const { t } = useI18n()
  const { model } = refValue
  return (
    <div className="research-model-option" data-active={active}>
      <label>
        <input type="radio" name={groupId} checked={active} disabled={disabled} onChange={onSelect} />
        <span className="research-model-label">
          <strong>{label ?? model}</strong>
          <span>{providerName}{label && <> · {model}</>}</span>
        </span>
      </label>
      <div className="row wrap gap-sm research-model-status">
        {active && <span className="badge ok">{t('settings.activeModel')}</span>}
        {!providerEnabled && <span className="badge warn">{t('settings.providerDisabled')}</span>}
        {onRemove && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onRemove}
            aria-label={t('settings.removeNamedModelOption', { provider: providerName, model })}>
            {t('settings.removeModelOption')}
          </button>
        )}
      </div>
    </div>
  )
}

export function ModelDefaultsTab({ draft, patch, llmTest, onTest }: SettingsEditor & {
  llmTest: LlmPingResult | 'loading' | null
  onTest: () => void
}): JSX.Element {
  const { t } = useI18n()
  const { llm } = draft
  const selectable = PROVIDERS_ORDERED.filter(({ id }) =>
    llm.providers[id]?.enabled || [llm.tiers.highTier.provider, llm.tiers.fastTier.provider].includes(id))
  const fast = llm.tiers.fastTier

  return (
    <div className="model-defaults col gap-lg">
      <section className="card pad-lg col gap-md">
        <header className="row wrap gap-sm">
          <h2>{t('settings.tierModels')}</h2>
          <span className="spacer" />
          <button className="btn btn-sm" onClick={onTest}
            disabled={llmTest === 'loading' || !llm.providers[fast.provider]?.enabled ||
              !getProviderProfile(llm.providers[fast.provider], fast.profileId) || !fast.model.trim()}>
            <IconRefresh size={13} /> {llmTest === 'loading' ? t('settings.testing') : t('settings.testFastTierModel')}
          </button>
        </header>
        <p className="hint">{t('settings.tierModelDefaultsDescription')}</p>
        {llmTest && llmTest !== 'loading' && (
          <p role="status" className={llmTest.ok ? 'hint' : 'form-error'}>
            {llmTest.ok
              ? t('settings.connected', { reply: llmTest.message, timing: llmTest.model ? ` · ${llmTest.model}` : '' })
              : t('settings.failed', { error: llmTest.message })}
          </p>
        )}
        <div className="model-tier-grid">
          {(['highTier', 'fastTier'] as const).map((tier) => (
            <fieldset className="model-tier" key={tier}>
              <legend>{t(tier === 'highTier' ? 'settings.highTierModelGenerationReflectionMeta'
                : 'settings.fastTierModelRankingProximityEvolution')}</legend>
              <ModelRefField value={llm.tiers[tier]} selectable={selectable} accounts={llm.providers} tier={tier}
                onChange={(ref) => patch((settings) => { settings.llm.tiers[tier] = ref })} />
            </fieldset>
          ))}
        </div>
      </section>

      <section className="card pad-lg col gap-md">
        <h2>{t('settings.chatModel.title')}</h2>
        <p className="hint">{t('settings.chatModel.description')}</p>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={!llm.chatModel}
            onChange={(event) => patch((settings) => {
              if (event.target.checked) {
                delete settings.llm.chatModel
              } else {
                settings.llm.chatModel = structuredClone(settings.llm.tiers.highTier)
              }
            })}
          />
          {t('settings.chatModel.useHighTier', { model: llm.tiers.highTier.model })}
        </label>
        {llm.chatModel && (
          <ModelRefField
            value={llm.chatModel}
            selectable={selectable}
            accounts={llm.providers}
            tier="highTier"
            onChange={(ref) => patch((settings) => { settings.llm.chatModel = ref })}
          />
        )}
      </section>

      <section className="card pad-lg col gap-md">
        <h2>{t('settings.requestDefaults')}</h2>
        <div className="model-tier-grid">
          <div className="field">
            <label htmlFor="settings-auto-tokens" className="checkbox-row">
              <input id="settings-auto-tokens" type="checkbox" checked={llm.maxTokens <= 0}
                onChange={(event) => patch((settings) => { settings.llm.maxTokens = event.target.checked ? 0 : 8192 })} />
              {t('settings.autoUseEachModelSDetected')}
            </label>
            {llm.maxTokens > 0 && (
              <>
                <label htmlFor="settings-max-tokens">{t('settings.maxOutputTokens')}</label>
                <input id="settings-max-tokens" type="number" min={512} max={384000} value={llm.maxTokens}
                  onChange={(event) => patch((settings) => { settings.llm.maxTokens = +event.target.value })} />
              </>
            )}
            <span className="hint">
              {t(llm.maxTokens > 0 ? 'settings.capsTheOutputBudgetWhenAn' : 'settings.eachRequestUsesTheModelS')}
            </span>
          </div>
          <div className="field">
            <label htmlFor="settings-temperature">{t('settings.temperatureOpenaiCompatibleOnly')}</label>
            <input id="settings-temperature" type="number" min={0} max={2} step={0.1} value={llm.temperature}
              onChange={(event) => patch((settings) => { settings.llm.temperature = +event.target.value })} />
            <span className="hint">{t('settings.honouredByOpenaiCompatibleProvidersIgnored')}</span>
          </div>
        </div>
      </section>
    </div>
  )
}
