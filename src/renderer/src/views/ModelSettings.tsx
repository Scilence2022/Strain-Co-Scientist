import { useId, useState } from 'react'
import { modelTierForAgent, type AgentRole, type AppSettings, type LLMProvider, type ModelRef, type ModelTierConfig } from '@shared/domain'
import type { LlmPingResult } from '@shared/ipc'
import { modelCapabilities } from '@shared/models'
import {
  PROVIDERS_ORDERED, defaultFastTierModel, defaultHighTierModel, effectiveModelIds,
  getProvider, modelLabelFor, type ProviderDefinition
} from '@shared/providers'
import { IconPlus, IconRefresh } from '../components/Icons'
import { useI18n } from '../i18n'

const RESEARCH_STEPS: AgentRole[] = ['generation', 'reflection', 'ranking', 'proximity', 'evolution', 'meta-review']
const TIER_LABEL = { highTier: 'providers.highTier', fastTier: 'providers.fastTier' } as const

type SettingsEditor = {
  draft: AppSettings
  patch: (update: (settings: AppSettings) => void) => void
}

const providerLabel = (id: LLMProvider) => getProvider(id)?.label ?? id
const sameModel = (a: ModelRef, b: ModelRef) => a.provider === b.provider && a.model === b.model

function modelChoices(llm: AppSettings['llm'], step: AgentRole): ModelRef[] {
  const presets = llm.modelPresets?.[step] ?? []
  const override = llm.overrides[step]
  // Older installations may have an override that predates saved presets.
  return override && !presets.some((ref) => sameModel(ref, override)) ? [...presets, override] : presets
}

export function ResearchStepsSection({ draft, patch, step, onSelectStep, onOpenProviders }: SettingsEditor & {
  step: AgentRole
  onSelectStep: (role: AgentRole) => void
  onOpenProviders: () => void
}): JSX.Element {
  const { t } = useI18n()
  const { llm } = draft

  return (
    <section className="research-models col gap-md" aria-labelledby="settings-research-steps-title">
      <header className="col gap-sm">
        <div className="row wrap gap-sm">
          <h2 id="settings-research-steps-title" className="card-title">{t('settings.researchSteps')}</h2>
          <span className="spacer" />
          <button type="button" className="btn btn-sm" onClick={onOpenProviders}>{t('settings.manageProviders')}</button>
        </div>
        <p className="hint">{t('settings.chooseOneModelPerStep')}</p>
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
                <span className="research-step-model">{active.model}</span>
                <span className="research-step-provider">
                  {providerLabel(active.provider)}
                  {!enabled && <> · {t('providers.disabled')}</>}
                </span>
              </button>
            )
          })}
        </nav>
        <StepModels key={step} step={step} draft={draft} patch={patch} />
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
          refValue={tierModel} active={!override} providerEnabled={Boolean(llm.providers[tierModel.provider]?.enabled)}
          onSelect={() => select()} />
        {choices.map((ref) => {
          const active = Boolean(override && sameModel(ref, override))
          const providerEnabled = Boolean(llm.providers[ref.provider]?.enabled)
          return (
            <ModelOption key={JSON.stringify([ref.provider, ref.model])} groupId={groupId} refValue={ref}
              active={active} providerEnabled={providerEnabled} disabled={!providerEnabled && !active}
              onSelect={() => select(ref)}
              onRemove={active ? undefined : () => updatePresets((current) => current.filter((item) => !sameModel(item, ref)))} />
          )
        })}
      </fieldset>
      {candidate && (
        <form className="research-model-form col gap-sm" onSubmit={(event) => {
          event.preventDefault()
          if (!proposed?.model || duplicate || !llm.providers[proposed.provider]?.enabled) return
          updatePresets((current) => [...current, proposed])
          setCandidate(undefined)
        }}>
          <ModelRefField value={candidate} selectable={enabled} accounts={llm.providers} onChange={setCandidate} focusProvider />
          {duplicate && <p className="hint" role="status">{t('settings.modelOptionAlreadySaved')}</p>}
          <div className="row wrap gap-sm">
            <button type="submit" className="btn btn-primary btn-sm" disabled={!proposed?.model || Boolean(duplicate)}>
              {t('settings.addModelOption')}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setCandidate(undefined)}>{t('common.cancel')}</button>
          </div>
        </form>
      )}
    </section>
  )
}

function ModelOption({ groupId, label, refValue, active, providerEnabled, disabled, onSelect, onRemove }: {
  groupId: string
  label?: string
  refValue: ModelRef
  active: boolean
  providerEnabled: boolean
  disabled?: boolean
  onSelect: () => void
  onRemove?: () => void
}): JSX.Element {
  const { t } = useI18n()
  const { provider, model } = refValue
  const providerName = providerLabel(provider)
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
            disabled={llmTest === 'loading' || !llm.providers[fast.provider]?.enabled || !fast.model.trim()}>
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

function ModelRefField({ value, selectable, accounts, tier, onChange, focusProvider }: {
  value: ModelRef
  selectable: ProviderDefinition[]
  accounts: AppSettings['llm']['providers']
  tier?: keyof ModelTierConfig
  onChange: (ref: ModelRef) => void
  focusProvider?: boolean
}): JSX.Element {
  const { t } = useI18n()
  const id = useId()
  const [custom, setCustom] = useState(false)
  const provider = getProvider(value.provider)
  const ids = effectiveModelIds(provider, accounts[value.provider])
  const options = value.model && !ids.includes(value.model) ? [value.model, ...ids] : ids
  const limits = value.model.trim() ? modelCapabilities(value.model) : undefined

  const changeProvider = (providerId: LLMProvider) => {
    const next = getProvider(providerId)
    const models = effectiveModelIds(next, accounts[providerId])
    const preferred = next && (tier === 'highTier' ? defaultHighTierModel(next) : defaultFastTierModel(next))
    const model = tier ? (preferred && models.includes(preferred) ? preferred : models[0] ?? '') : ''
    setCustom(Boolean(tier && !model && next?.customModels))
    onChange({ provider: providerId, model })
  }

  return (
    <div className="model-ref col gap-sm">
      <div className="model-ref-fields">
        <div className="field">
          <label htmlFor={`${id}-provider`}>{t('settings.provider')}</label>
          <select id={`${id}-provider`} autoFocus={focusProvider} value={value.provider}
            onChange={(event) => changeProvider(event.target.value as LLMProvider)}>
            {selectable.map(({ id, label }) => (
              <option key={id} value={id}>{label}{!accounts[id]?.enabled && ` · ${t('providers.disabled')}`}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-model`}>{t('settings.model')}</label>
          <select id={`${id}-model`} value={custom ? 'custom' : value.model && `id:${value.model}`}
            onChange={(event) => {
              const selected = event.target.value
              setCustom(selected === 'custom')
              if (selected !== 'custom') onChange({ ...value, model: selected.slice(3) })
              else if (!tier) onChange({ ...value, model: '' })
            }}>
            <option value="" disabled>{t(options.length ? 'providers.chooseAModel' : 'settings.noModelsRefreshOnProvidersTab')}</option>
            {options.map((model) => <option key={model} value={`id:${model}`}>{modelLabelFor(provider, model)}</option>)}
            {provider?.customModels && <option value="custom">{t('settings.customModelId')}</option>}
          </select>
        </div>
      </div>
      {custom && (
        <div className="field">
          <label htmlFor={`${id}-custom`}>{t('providers.modelId')}</label>
          <input id={`${id}-custom`} autoFocus autoComplete="off" spellCheck={false}
            value={value.model} placeholder={t('settings.customModelIdEGGpt')}
            onChange={(event) => onChange({ ...value, model: event.target.value })} />
        </div>
      )}
      {limits && (
        <span className="hint">
          {t('settings.detectedModelLimits', { context: fmtTokens(limits.contextWindow), output: fmtTokens(limits.maxOutput) })}
        </span>
      )}
    </div>
  )
}

function fmtTokens(count: number): string {
  if (count >= 1_000_000) return `${+(count / 1_000_000).toFixed(1)}M`
  if (count >= 1_000) return `${Math.round(count / 1_000)}K`
  return String(count)
}
