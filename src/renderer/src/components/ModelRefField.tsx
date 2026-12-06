import { useId, useState } from 'react'
import type { AppSettings, LLMProvider, ModelRef, ModelTierConfig } from '@shared/domain'
import { modelCapabilities } from '@shared/models'
import {
  defaultFastTierModel, defaultHighTierModel, effectiveModelIds, getProvider, modelLabelFor, type ProviderDefinition
} from '@shared/providers'
import { useI18n } from '../i18n'

export function ModelRefField({ value, selectable, accounts, tier, onChange, focusProvider, showLimits = true }: {
  value: ModelRef
  selectable: ProviderDefinition[]
  accounts: AppSettings['llm']['providers']
  tier?: keyof ModelTierConfig
  onChange: (ref: ModelRef) => void
  focusProvider?: boolean
  showLimits?: boolean
}): JSX.Element {
  const { t } = useI18n()
  const id = useId()
  const [custom, setCustom] = useState(false)
  const provider = getProvider(value.provider)
  const ids = effectiveModelIds(provider, accounts[value.provider])
  const options = value.model && !ids.includes(value.model) ? [value.model, ...ids] : ids
  const limits = showLimits && value.model.trim() ? modelCapabilities(value.model) : undefined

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
