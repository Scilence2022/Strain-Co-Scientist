import { useI18n, type MessageKey, type Translate } from '../i18n'
import { useId, useRef, useState } from 'react'
import type { AgentRole, AppSettings, LLMProvider, ModelRef, ProviderProfileConfig } from '@shared/domain'
import {
  PROVIDER_GROUP_ORDER,
  PROVIDERS_ORDERED,
  MIN_COMPLETION_TIMEOUT_SECONDS,
  MAX_COMPLETION_TIMEOUT_SECONDS,
  defaultSelectedModels,
  effectiveModelIds,
  getProvider,
  getProviderProfile,
  modelLabelFor,
  resolveBaseUrl,
  type ProviderDefinition
} from '@shared/providers'
import { completionTimeoutSchema, providerCredentialsSchema } from '@shared/validation'
import type { ModelListResult, ProviderCredentials } from '@shared/ipc'
import { IconRefresh } from '../components/Icons'
import { apiKeyProfileLabel } from '../i18n/display'

export type ModelDiscovery = Partial<Record<string, ModelListResult | 'loading'>>
export const discoveryKey = (id: LLMProvider, profileId?: string) => `${id}:${profileId ?? ''}`
type Tier = keyof AppSettings['llm']['tiers']
type Filter = 'all' | 'enabled' | 'assigned'

interface ProviderSettingsProps {
  llm: AppSettings['llm']
  assistant?: AppSettings['assistant']
  activeId: LLMProvider
  onSelect: (id: LLMProvider) => void
  discovery: ModelDiscovery
  onConnection: (id: LLMProvider, profileId: string | undefined, changes: Partial<ProviderCredentials>) => void
  onToggle: (id: LLMProvider, enabled: boolean) => void
  onAddProfile: (id: LLMProvider, profileId: string, name: string) => void
  onRenameProfile: (id: LLMProvider, profileId: string, name: string) => void
  onRemoveProfile: (id: LLMProvider, profileId: string) => void
  onTimeout: (id: LLMProvider, profileId: string | undefined, seconds?: number) => void
  onRefresh: (id: LLMProvider, profileId?: string) => void
  onShortlist: (id: LLMProvider, profileId: string | undefined, models: string[]) => void
  onAssign: (ref: ModelRef, tier: Tier) => void
  onOpenSteps: () => void
}

const TIERS: { key: Tier; label: MessageKey }[] = [
  { key: 'highTier', label: 'providers.highTier' },
  { key: 'fastTier', label: 'providers.fastTier' }
]

function connectionReady(provider: ProviderDefinition, profile?: ProviderProfileConfig) {
  return Boolean(resolveBaseUrl(provider, profile?.baseUrl)) &&
    (!provider.requiresApiKey || Boolean(profile?.apiKey.trim())) &&
    providerCredentialsSchema.safeParse({ apiKey: '', baseUrl: profile?.baseUrl?.trim() }).success
}

function accountStatus(t: Translate, enabled?: boolean, ready?: boolean) {
  if (!enabled) return { label: t('providers.disabled'), tone: '' }
  return ready ? { label: t('providers.enabled'), tone: 'ok' } : { label: t('providers.setupNeeded'), tone: 'warn' }
}

export function ProviderSettings(props: ProviderSettingsProps): JSX.Element {
  const { t } = useI18n()
  const { llm, assistant, activeId, onSelect } = props
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const query = search.trim().toLowerCase()
  const assigned = new Set([
    llm.tiers.highTier.provider,
    llm.tiers.fastTier.provider,
    assistant?.model?.provider ?? llm.chatModel?.provider,
    assistant?.toolPlannerModel?.provider,
    ...Object.values(llm.overrides).map((ref) => ref?.provider)
  ])
  const visible = PROVIDERS_ORDERED.filter((provider) => {
    const matches = [provider.label, provider.id, provider.baseUrl, llm.providers[provider.id]?.baseUrl]
      .some((value) => value?.toLowerCase().includes(query))
    if (filter === 'enabled') return matches && llm.providers[provider.id]?.enabled
    if (filter === 'assigned') return matches && assigned.has(provider.id)
    return matches
  })
  const selected = getProvider(activeId) ?? PROVIDERS_ORDERED[0]

  return (
    <div className="provider-settings">
      <div className="provider-workspace">
        <section className="card provider-directory" aria-label={t('providers.providerDirectory')}>
          <div className="provider-directory-tools col gap-sm">
            <div className="row wrap gap-sm">
              <h2>{t('common.providers')}</h2>
              <span className="spacer" />
              <span className="hint">{t('providers.enabledCount', { count: Object.values(llm.providers).filter((account) => account?.enabled).length })}</span>
            </div>
            <input type="search" aria-label={t('providers.searchProviders')} placeholder={t('providers.findAProvider')} value={search}
              onChange={(e) => setSearch(e.target.value)} />
            <div className="provider-filters" role="group" aria-label={t('providers.filterProviders')}>
              {([['all', t('providers.all')], ['enabled', t('providers.enabled')], ['assigned', t('providers.assigned')]] as const).map(([key, label]) => (
                <button key={key} type="button" className="btn btn-sm" aria-pressed={filter === key}
                  onClick={() => setFilter(key)}>{label}</button>
              ))}
            </div>
          </div>
          <div className="provider-list">
            {PROVIDER_GROUP_ORDER.map((group) => {
              const entries = visible.filter((provider) => provider.group === group)
              if (!entries.length) return null
              return (
                <div className="provider-group" key={group}>
                  <h3>{t(`providerGroup.${group}`)}</h3>
                  {entries.map((provider) => {
                    const account = llm.providers[provider.id]
                    const ready = [account, ...Object.values(account?.profiles ?? {})].some((profile) => connectionReady(provider, profile))
                    const status = accountStatus(t, account?.enabled, ready)
                    return (
                      <button key={provider.id} type="button" className="provider-entry"
                        aria-current={selected.id === provider.id ? 'true' : undefined} onClick={() => onSelect(provider.id)}>
                        <span className="provider-entry-label">{provider.label}</span>
                        <span className="provider-entry-meta">
                          <span className={`provider-dot ${status.tone}`} aria-hidden="true" />{status.label}
                          {assigned.has(provider.id) && <span>{' '}{t('providers.assignedBadge')}</span>}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )
            })}
            {!visible.length && <div className="provider-empty-list col gap-sm">
              <p className="hint">{t('providers.noProvidersMatchTheseFilters')}</p>
              <button type="button" className="btn btn-sm" onClick={() => { setSearch(''); setFilter('all') }}>{t('providers.showAllProviders')}</button>
            </div>}
          </div>
        </section>

        <ProviderDetail key={selected.id} provider={selected} {...props} />
      </div>
    </div>
  )
}

function ProviderDetail({
  provider, llm, assistant, discovery, onConnection, onToggle, onAddProfile, onRenameProfile, onRemoveProfile,
  onTimeout, onRefresh, onShortlist, onAssign, onOpenSteps
}: ProviderSettingsProps & { provider: ProviderDefinition }): JSX.Element {
  const { t, list } = useI18n()
  const id = useId()
  const [revealKey, setRevealKey] = useState(false)
  const [modelId, setModelId] = useState('')
  const [profileId, setProfileId] = useState<string>()
  const modelInput = useRef<HTMLInputElement>(null)
  const account = llm.providers[provider.id]
  const profiles = account?.profiles ?? {}
  const profile = getProviderProfile(account, profileId)
  const fetchState = discovery[discoveryKey(provider.id, profileId)]
  const catalog = profile?.fetchedModels ?? []
  const shortlist = profile?.selectedModels ?? catalog
  const ready = connectionReady(provider, profile)
  const status = accountStatus(t, account?.enabled, ready)
  const urlValid = providerCredentialsSchema.safeParse({ apiKey: '', baseUrl: profile?.baseUrl?.trim() }).success
  const timeoutValid = profile?.timeoutSeconds === undefined || completionTimeoutSchema.safeParse(profile.timeoutSeconds).success
  const matchesProfile = (ref?: ModelRef) => ref?.provider === provider.id && ref.profileId === profileId
  const overrides = Object.entries(llm.overrides).filter(([, ref]) => matchesProfile(ref))
  const assistantRefs = [assistant?.model ?? llm.chatModel, assistant?.toolPlannerModel]
  const assignedModelIds = [
    ...TIERS.flatMap(({ key }) => matchesProfile(llm.tiers[key]) ? [llm.tiers[key].model] : []),
    ...assistantRefs.flatMap((ref) => matchesProfile(ref) && ref?.model ? [ref.model] : []),
    ...overrides.flatMap(([, ref]) => ref?.model ? [ref.model] : [])
  ]
  const modelOptions = [...new Set([...effectiveModelIds(provider, profile), ...assignedModelIds])].filter(Boolean)
  const selectProfile = (nextId?: string) => {
    setProfileId(nextId)
    setRevealKey(false)
    setModelId('')
  }

  return (
    <div className="provider-detail col gap-md">
      <section className="card provider-connection col gap-md">
        <header className="provider-detail-header">
          <div>
            <div className="provider-protocol">{provider.id === 'anthropic' ? t('providers.anthropicApi') : t('providers.openAiCompatibleApi')}</div>
            <h2>{provider.label}</h2>
          </div>
          <label className="provider-enable checkbox-row">
            <input type="checkbox" checked={account?.enabled ?? false}
              onChange={(e) => onToggle(provider.id, e.target.checked)} />{t('providers.enableProvider')}</label>
        </header>
        <p className="hint">
          {provider.description}
          {provider.docsUrl && <> <a href={provider.docsUrl} target="_blank" rel="noreferrer">{t('providers.apiDocumentation')}</a></>}
        </p>

        <div className="field">
          <label htmlFor={`${id}-profile`}>{t('providers.apiKeyProfile')}</label>
          <div className="row wrap gap-sm">
            <select id={`${id}-profile`} value={profileId ?? ''} onChange={(e) => selectProfile(e.target.value || undefined)}>
              <option value="">{t('providers.defaultApiKey')}</option>
              {Object.keys(profiles).map((key) => (
                <option key={key} value={key}>{apiKeyProfileLabel(t, account, key)}</option>
              ))}
            </select>
            <button className="btn" type="button" onClick={() => {
              const key = crypto.randomUUID()
              onAddProfile(provider.id, key, t('providers.newApiKeyName', { count: Object.keys(profiles).length + 2 }))
              selectProfile(key)
            }}>{t('providers.addApiKey')}</button>
            {profileId && (
              <button className="btn" type="button" disabled={assignedModelIds.length > 0} onClick={() => {
                onRemoveProfile(provider.id, profileId)
                selectProfile()
              }}>{t('providers.removeApiKey')}</button>
            )}
          </div>
          {profileId && assignedModelIds.length > 0 && <span className="hint">{t('providers.apiKeyInUse')}</span>}
        </div>

        {profileId && (
          <div className="field">
            <label htmlFor={`${id}-profile-name`}>{t('providers.apiKeyName')}</label>
            <input id={`${id}-profile-name`} maxLength={80} value={profiles[profileId]?.name ?? ''}
              onChange={(e) => onRenameProfile(provider.id, profileId, e.target.value)} />
          </div>
        )}

        <div className="provider-credentials">
          <div className="field">
            <label htmlFor={`${id}-key`}>{t('providers.apiKey')}{!provider.requiresApiKey && t('providers.optional')}</label>
            <div className="row gap-sm">
              <input id={`${id}-key`} type={revealKey ? 'text' : 'password'} value={profile?.apiKey ?? ''}
                autoComplete="off" spellCheck={false} placeholder={provider.requiresApiKey ? t('providers.enterProviderApiKey') : t('providers.keylessConnectionSupported')}
                onChange={(e) => onConnection(provider.id, profileId, { apiKey: e.target.value })} />
              <button className="btn" type="button" aria-label={revealKey ? t('providers.hideApiKey') : t('providers.showApiKey')}
                onClick={() => setRevealKey((visible) => !visible)}>{revealKey ? t('providers.hide') : t('providers.show')}</button>
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${id}-url`}>{t('providers.apiBaseUrl')}</label>
            <div className="row gap-sm">
              <input id={`${id}-url`} type="url" value={profile?.baseUrl ?? ''} placeholder={provider.baseUrl || 'https://your-endpoint/v1'}
                aria-invalid={!urlValid} autoComplete="off" spellCheck={false} readOnly={!provider.customBaseUrl}
                onChange={(e) => onConnection(provider.id, profileId, { baseUrl: e.target.value || undefined })} />
              {provider.baseUrl && profile?.baseUrl && (
                <button className="btn" type="button" aria-label={t('providers.restoreDefaultBaseUrl')}
                  onClick={() => onConnection(provider.id, profileId, { baseUrl: undefined })}>{t('providers.reset')}</button>
              )}
            </div>
            {!urlValid && <span className="form-error">{t('providers.useAnHttpOrHttpsUrl')}</span>}
          </div>
          {provider.id !== 'anthropic' && (
            <div className="field">
              <label htmlFor={`${id}-timeout`}>{t('providers.requestTimeout')}</label>
              <input id={`${id}-timeout`} type="number" min={MIN_COMPLETION_TIMEOUT_SECONDS} max={MAX_COMPLETION_TIMEOUT_SECONDS}
                value={profile?.timeoutSeconds ?? ''} placeholder={String(provider.completionTimeoutSeconds ?? '120–300')}
                aria-invalid={!timeoutValid} aria-describedby={`${id}-timeout-hint`}
                onChange={(e) => onTimeout(provider.id, profileId, e.target.value ? e.target.valueAsNumber : undefined)} />
              <span id={`${id}-timeout-hint`} className={timeoutValid ? 'hint' : 'form-error'}>
                {t('providers.requestTimeoutRange', { min: MIN_COMPLETION_TIMEOUT_SECONDS, max: MAX_COMPLETION_TIMEOUT_SECONDS })}
              </span>
            </div>
          )}
        </div>

        <div className="provider-connection-footer">
          <div className="row wrap gap-sm">
            <span className={`badge ${status.tone}`}>{status.label}</span>
            {fetchState === 'loading' && <span className="hint" role="status">{t('providers.fetchingTheModelCatalog')}</span>}
            {fetchState && fetchState !== 'loading' && fetchState.ok && (
              <span className="hint" role="status">{t('providers.catalogVerified', { count: fetchState.models.length })}</span>
            )}
          </div>
          <button className="btn btn-primary" type="button" disabled={!ready || fetchState === 'loading'}
            onClick={() => onRefresh(provider.id, profileId)}>
            <IconRefresh size={14} /> {fetchState === 'loading' ? t('providers.refreshing') : t('providers.refreshModels')}
          </button>
        </div>
        {fetchState && fetchState !== 'loading' && !fetchState.ok && (
          <p className="form-error" role="alert">{fetchState.message}</p>
        )}
      </section>

      <section className="card provider-routing col gap-md">
        <header className="row wrap gap-sm">
          <h2>{t('providers.modelRouting')}</h2>
          <span className="spacer" />
          <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenSteps}>{t('providers.openResearchSteps')}</button>
        </header>
        <div className="provider-tiers">
          {TIERS.map(({ key, label }) => {
            const ref = llm.tiers[key]
            return (
              <div key={key}>
                <span className="hint">{t(label)}</span>
                <strong title={ref.model}>{ref.provider === provider.id
                  ? (ref.model || t('providers.chooseAModel')) + (ref.profileId || Object.keys(profiles).length
                    ? ` · ${apiKeyProfileLabel(t, account, ref.profileId)}` : '')
                  : getProvider(ref.provider)?.label ?? ref.provider}</strong>
              </div>
            )
          })}
        </div>
        {overrides.length > 0 && (
          <p className="hint">{t('providers.agentOverrides')}{' '}{list(overrides.map(([agent]) => t(`agent.${agent as AgentRole}`)))}</p>
        )}
        <div className="field">
          <label htmlFor={`${id}-model`}>{t('providers.modelId')}</label>
          <input ref={modelInput} id={`${id}-model`} value={modelId} list={`${id}-models`} autoComplete="off" spellCheck={false}
            onChange={(e) => setModelId(e.target.value)} placeholder={t('providers.chooseFromTheCatalogOrEnter')} />
          <datalist id={`${id}-models`}>
            {modelOptions.slice(0, 120).map((model) => <option key={model} value={model} />)}
          </datalist>
        </div>
        <div className="row wrap gap-sm">
          {TIERS.map(({ key }) => (
            <button className="btn btn-sm" key={key} type="button" disabled={!account?.enabled || !modelId.trim()}
              onClick={() => onAssign({ provider: provider.id, profileId, model: modelId.trim() }, key)}>{t(`providers.assign.${key}`)}</button>
          ))}
          {!account?.enabled && <span className="hint">{t('providers.enableThisProviderToAssignA')}</span>}
        </div>
      </section>

      <section className="card provider-catalog col gap-md">
        <header className="row wrap gap-sm">
          <h2>{t('providers.modelCatalog')}</h2>
          {catalog.length > 0 && <span className="hint">{t('providers.ofShortlisted', { shortlisted: shortlist.length, total: catalog.length })}</span>}
        </header>
        {catalog.length ? <ModelCatalog key={profileId ?? 'default'}
          provider={provider} fetched={catalog} selected={shortlist} onPick={(model) => {
            setModelId(model)
            modelInput.current?.focus()
          }}
          onChange={(models) => onShortlist(provider.id, profileId, models)}
        /> : <p className="hint">{t('providers.refreshModelsToLoadThisToken')}</p>}
      </section>
    </div>
  )
}

const MODEL_PAGE_SIZE = 60

function ModelCatalog({ provider, fetched, selected, onPick, onChange }: {
  provider: ProviderDefinition
  fetched: string[]
  selected: string[]
  onPick: (id: string) => void
  onChange: (ids: string[]) => void
}): JSX.Element {
  const { t } = useI18n()
  const [search, setSearch] = useState('')
  const [shortlistedOnly, setShortlistedOnly] = useState(false)
  const [limit, setLimit] = useState(MODEL_PAGE_SIZE)
  const selectedIds = new Set(selected)
  const query = search.trim().toLowerCase()
  const matches = fetched.filter((id) =>
    (!shortlistedOnly || selectedIds.has(id)) &&
    (id.toLowerCase().includes(query) || modelLabelFor(provider, id).toLowerCase().includes(query))
  )
  const matchedIds = new Set(matches)
  return (
    <div className="col gap-sm">
      <div className="row wrap gap-sm provider-model-tools">
        <input type="search" aria-label={t('providers.searchModelCatalog')} placeholder={t('providers.searchModelIds')}
          value={search} onChange={(e) => { setSearch(e.target.value); setLimit(MODEL_PAGE_SIZE) }} />
        <label className="checkbox-row">
          <input type="checkbox" checked={shortlistedOnly}
            onChange={(e) => { setShortlistedOnly(e.target.checked); setLimit(MODEL_PAGE_SIZE) }} />{t('providers.shortlistedOnly')}</label>
      </div>
      <div className="row wrap gap-sm">
        <button type="button" className="btn btn-sm btn-ghost" disabled={!matches.length}
          onClick={() => onChange([...new Set([...selected, ...matches])])}>{t('providers.selectMatches')}</button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={!matches.some((model) => selectedIds.has(model))}
          onClick={() => onChange(selected.filter((model) => !matchedIds.has(model)))}>{t('providers.clearMatches')}</button>
        <button type="button" className="btn btn-sm btn-ghost"
          onClick={() => onChange(defaultSelectedModels(provider, fetched))}>{t('providers.suggestedShortlist')}</button>
      </div>
      {matches.length ? (
        <div className="model-checklist" tabIndex={0} role="region" aria-label={t('providers.discoveredModels')}>
          {matches.slice(0, limit).map((model) => (
            <div key={model} className="model-check">
              <input type="checkbox" checked={selectedIds.has(model)} aria-label={t('providers.shortlist', { model })}
                onChange={() => onChange(selectedIds.has(model) ? selected.filter((id) => id !== model) : [...selected, model])} />
              <span className="model-check-id">{model}</span>
              <span className="spacer" />
              <button className="btn btn-sm btn-ghost" type="button" aria-label={t('providers.useForRouting', { model })}
                onClick={() => onPick(model)}>{t('providers.useId')}</button>
            </div>
          ))}
        </div>
      ) : <p className="hint">{t('providers.noModelsMatchThisFilter')}</p>}
      {limit < matches.length && <div>
        <button className="btn btn-sm" type="button" onClick={() => setLimit(limit + MODEL_PAGE_SIZE)}>{t('providers.showMoreOf', { visible: limit, total: matches.length })}</button>
      </div>}
    </div>
  )
}
