import { useId, useState } from 'react'
import type { AppSettings, LLMProvider, ModelRef, ModelTierConfig } from '@shared/domain'
import { modelCapabilities } from '@shared/models'
import {
  defaultFastTierModel, defaultHighTierModel, effectiveModelIds, getProvider, getProviderProfile, modelLabelFor, type ProviderDefinition
} from '@shared/providers'
import { useI18n } from '../i18n'
import { apiKeyProfileLabel } from '../i18n/display'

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
  const account = accounts[value.provider]
  const profiles = Object.keys(account?.profiles ?? {})
  const selectedProfileMissing = value.profileId !== undefined && !getProviderProfile(account, value.profileId)
  const showProfiles = profiles.length > 0 || value.profileId !== undefined
  const ids = selectedProfileMissing ? [] : effectiveModelIds(provider, getProviderProfile(account, value.profileId))
  const options = value.model && !ids.includes(value.model) ? [value.model, ...ids] : ids
  const limits = showLimits && value.model.trim() ? modelCapabilities(value.model) : undefined

  const changeConnection = (providerId: LLMProvider, profileId?: string) => {
    const next = getProvider(providerId)
    const models = effectiveModelIds(next, getProviderProfile(accounts[providerId], profileId))
    const preferred = next && (tier === 'highTier' ? defaultHighTierModel(next) : defaultFastTierModel(next))
    const model = tier ? (preferred && models.includes(preferred) ? preferred : models[0] ?? '') : ''
    setCustom(Boolean(tier && !model && next?.customModels))
    onChange({ provider: providerId, profileId, model })
  }

  return (
    <div className="model-ref col gap-sm">
      <div className={showProfiles ? 'model-ref-fields model-ref-with-profiles' : 'model-ref-fields'}>
        <div className="field">
          <label htmlFor={`${id}-provider`}>{t('settings.provider')}</label>
          <select id={`${id}-provider`} autoFocus={focusProvider} value={value.provider}
            onChange={(event) => changeConnection(event.target.value as LLMProvider)}>
            {selectable.map(({ id, label }) => (
              <option key={id} value={id}>{label}{!accounts[id]?.enabled && ` · ${t('providers.disabled')}`}</option>
            ))}
          </select>
        </div>
        {showProfiles && (
          <div className="field">
            <label htmlFor={`${id}-profile`}>{t('providers.apiKeyProfile')}</label>
            <select id={`${id}-profile`} value={value.profileId ?? ''} aria-invalid={selectedProfileMissing}
              onChange={(event) => changeConnection(value.provider, event.target.value || undefined)}>
              <option value="">{t('providers.defaultApiKey')}</option>
              {selectedProfileMissing && <option value={value.profileId} disabled>{t('providers.missingApiKeyProfile')}</option>}
              {profiles.map((id) => <option key={id} value={id}>{apiKeyProfileLabel(t, account, id)}</option>)}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor={`${id}-model`}>{t('settings.model')}</label>
          <select id={`${id}-model`} disabled={selectedProfileMissing} value={custom ? 'custom' : value.model && `id:${value.model}`}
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
      {custom && !selectedProfileMissing && (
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
