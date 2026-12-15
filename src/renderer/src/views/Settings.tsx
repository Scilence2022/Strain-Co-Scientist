import { isLocale, LOCALES, useI18n, type MessageKey } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { useStore, type SettingsTabKey } from '../store/useStore'
import { IconCheck, IconClose, IconCopy, IconPlus, IconRefresh, IconTrash } from '../components/Icons'
import {
  cleanMcpServerDraft,
  createNewMcpServer,
  formatAllowedToolsText,
  formatArgsText,
  formatEnvText,
  MAX_CUSTOM_MCP_SERVERS,
  parseAllowedToolsText,
  parseArgsText,
  parseEnvText,
  validateMcpServersDraft
} from './mcpServerSettings'
import {
  AssistantSettingsContent,
  cleanAssistantDraft,
  hasInvalidAssistantModel,
  normalizeAssistantDraft
} from '../components/AssistantSettingsView'
import { ModelDefaultsTab, ResearchStepsSection } from './ModelSettings'
import {
  clearLegacyWorkerDrafts,
  findStepsExceedingGlobalLimit,
  migrateLegacyWorkerDrafts,
  type ResearchStep
} from './ResearchWorkerDraft'
import { discoveryKey, ProviderSettings, type ModelDiscovery } from './ProviderSettings'
import {
  AGENT_LABELS,
  DEFAULT_ASSISTANT_SETTINGS,
  MAX_WORKER_CONCURRENCY,
  type AgentRole,
  type AppSettings,
  type AssistantSettings,
  type HostPresetId,
  type LLMProvider,
  type McpRegistryServerConfig,
  type McpTransportKind,
  type ProviderAccountConfig,
  type ProviderProfileConfig,
  type UiTheme
} from '@shared/domain'
import { HOST_PRESETS } from '@shared/hosts'
import { GEM_MODEL_HOSTS, GEM_MODELS, type DownloadableGemHost } from '@shared/gemModels'
import type {
  CompactStorageResult,
  GemModelDownloadResult,
  LlmPingResult,
  McpTestResult,
  McpTool,
  McpServerStatus,
  ProviderCredentials,
  ProviderModelProbe,
  RebuildSearchIndexResult,
  SimulationSidecarTestResult,
  SystemStatus
} from '@shared/ipc'
import { defaultSelectedModels, getProvider, getProviderProfile, resolveBaseUrl } from '@shared/providers'
import { useAiContext } from '../hooks/useAiContext'

const THEME_OPTIONS: { value: UiTheme; label: MessageKey }[] = [
  { value: 'dark', label: 'settings.dark' },
  { value: 'light', label: 'settings.light' },
  { value: 'nord', label: 'settings.nord' },
  { value: 'midnight', label: 'settings.midnight' },
  { value: 'sepia', label: 'settings.sepia' }
]

type TabKey = SettingsTabKey

const TABS: { key: TabKey; label: MessageKey }[] = [
  { key: 'engine', label: 'settings.engine' },
  { key: 'assistant', label: 'settings.assistant' },
  { key: 'models', label: 'settings.modelDefaults' },
  { key: 'providers', label: 'common.providers' },
  { key: 'appearance', label: 'settings.appearance' },
  { key: 'grounding', label: 'settings.mcpServers' },
  { key: 'storage', label: 'settings.storage' }
]

function credentials(profile?: ProviderProfileConfig): ProviderCredentials {
  return { apiKey: profile?.apiKey.trim() ?? '', baseUrl: profile?.baseUrl?.trim() || undefined }
}

function sameConnection(id: LLMProvider, a?: ProviderProfileConfig, b?: ProviderProfileConfig): boolean {
  const provider = getProvider(id)!
  return credentials(a).apiKey === credentials(b).apiKey &&
    resolveBaseUrl(provider, a?.baseUrl) === resolveBaseUrl(provider, b?.baseUrl)
}

export function Settings(): JSX.Element {
  const { t, locale, setLocale } = useI18n()
  const { settings, setSettings, settingsTab: tab, openSettings, closeSettings } = useStore()
  const initialLocale = useRef(locale)
  const [draft, setDraft] = useState<AppSettings | null>(() => settings ? migrateLegacyWorkerDrafts(settings) : null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<string>()
  const [step, setStep] = useState<ResearchStep>('generation')
  const [providerId, setProviderId] = useState<LLMProvider>(settings?.llm.tiers.fastTier.provider ?? 'anthropic')
  const [tests, setTests] = useState<Record<string, McpTestResult | 'loading'>>({})
  const [registryTests, setRegistryTests] = useState<Record<string, Omit<McpTestResult, 'server'> | 'loading'>>({})
  const [simTest, setSimTest] = useState<SimulationSidecarTestResult | 'loading' | 'installing' | null>(null)
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null)
  const [mcpServerStatus, setMcpServerStatus] = useState<McpServerStatus | null>(null)
  const [statusLoading, setStatusLoading] = useState(false)
  const [llmTest, setLlmTest] = useState<{ probe: ProviderModelProbe; result: LlmPingResult | 'loading' }>()
  const [modelFetch, setModelFetch] = useState<ModelDiscovery>({})
  const requests = useRef(new Map<string, symbol>())
  useAiContext({
    subView: tab,
    summary: `Settings (${tab})`
  })

  const refreshSystemStatus = async () => {
    setStatusLoading(true)
    try {
      const status = await window.api.getSystemStatus()
      setSystemStatus(status)
    } catch {
      setSystemStatus(null)
    } finally {
      setStatusLoading(false)
    }
  }

  const refreshMcpServerStatus = async () => {
    try {
      setMcpServerStatus(await window.api.getMcpServerStatus())
    } catch {
      setMcpServerStatus(null)
    }
  }

  useEffect(() => {
    if (tab !== 'storage') return
    void refreshSystemStatus()
  }, [tab])

  useEffect(() => {
    if (tab === 'grounding') void refreshMcpServerStatus()
  }, [tab, settings?.mcpServer])

  useEffect(() => {
    if (!settings) return
    setDraft((current) => {
      if (!current) return current
      const next = structuredClone(current)
      if (settings.assistant) next.assistant = structuredClone(settings.assistant)
      else delete next.assistant
      if (settings.llm.chatModel) next.llm.chatModel = structuredClone(settings.llm.chatModel)
      else delete next.llm.chatModel
      return next
    })
  }, [settings?.assistant, settings?.llm.chatModel])

  if (!draft) return <div className="page">{t('settings.loading')}</div>

  const dirty = JSON.stringify(draft) !== JSON.stringify(settings)
  const fastTier = draft.llm.tiers.fastTier
  const fastAccount = draft.llm.providers[fastTier.provider]
  const fastProfile = getProviderProfile(fastAccount, fastTier.profileId)
  const fastProbe = { ...fastTier, ...credentials(fastProfile), timeoutSeconds: fastProfile?.timeoutSeconds }
  const testResult = fastAccount?.enabled && fastProfile && JSON.stringify(llmTest?.probe) === JSON.stringify(fastProbe)
    ? llmTest?.result ?? null
    : null

  const patch = (fn: (d: AppSettings) => void) => {
    setDraft((current) => {
      if (!current) return current
      const next = structuredClone(current)
      fn(next)
      return next
    })
    setSaved(false)
    setSaveError(undefined)
  }

  const save = async () => {
    if (saving || !dirty) return
    const validGlobal = Number.isInteger(draft.run.concurrency) &&
      draft.run.concurrency >= 1 &&
      draft.run.concurrency <= MAX_WORKER_CONCURRENCY
    const validSteps = Object.values(draft.run.stepConcurrency ?? {}).every(
      (count) => typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= MAX_WORKER_CONCURRENCY
    )
    if (!validGlobal || !validSteps) {
      setSaveError(t('settings.concurrencyRangeError', { max: MAX_WORKER_CONCURRENCY }))
      return
    }
    const exceedingSteps = findStepsExceedingGlobalLimit(draft.run)
    if (exceedingSteps.length > 0) {
      setSaveError(
        t('settings.stepConcurrencyExceedsGlobalError', {
          steps: exceedingSteps.map((s) => t(`agent.${s}`)).join(', '),
          limit: draft.run.concurrency
        })
      )
      return
    }
    const workers = Object.values(draft.run.stepWorkers ?? {}).flat()
    const validWorkers = workers.every((worker) =>
      Boolean(worker.model.model.trim()) &&
      (worker.weight === undefined || (Number.isFinite(worker.weight) && worker.weight > 0 && worker.weight <= 1000))
    )
    if (!validWorkers) {
      setSaveError(t('settings.workerValidationError'))
      return
    }
    if (hasInvalidAssistantModel(draft.assistant)) {
      setSaveError(t('settings.workerValidationError'))
      return
    }
    const mcpErr = validateMcpServersDraft(draft.mcp.servers)
    if (mcpErr) {
      setSaveError(t('settings.mcpRegistryValidationError', {
        index: mcpErr.index + 1,
        error: mcpErr.message
      }))
      return
    }
    const payload = structuredClone(draft)
    if (payload.mcp.servers?.length) {
      payload.mcp.servers = payload.mcp.servers.map(cleanMcpServerDraft)
    } else {
      delete payload.mcp.servers
    }
    if (payload.assistant) {
      const cleanedAssistant = cleanAssistantDraft(payload.assistant)
      payload.assistant = cleanedAssistant
      if (cleanedAssistant.model) payload.llm.chatModel = structuredClone(cleanedAssistant.model)
      else delete payload.llm.chatModel
    }
    if (payload.simulation) {
      const pythonCommand = payload.simulation.pythonCommand?.trim() || undefined
      const sidecarScriptPath = payload.simulation.sidecarScriptPath?.trim() || undefined
      const cleanedPaths: Partial<Record<HostPresetId, string>> = {}
      for (const [hostKey, rawPath] of Object.entries(payload.simulation.modelPaths ?? {})) {
        const trimmedPath = rawPath?.trim()
        if (trimmedPath) cleanedPaths[hostKey as HostPresetId] = trimmedPath
      }
      payload.simulation = {
        enabled: Boolean(payload.simulation.enabled),
        ...(pythonCommand ? { pythonCommand } : {}),
        ...(sidecarScriptPath ? { sidecarScriptPath } : {}),
        ...(Object.keys(cleanedPaths).length ? { modelPaths: cleanedPaths } : {})
      }
    }
    setSaving(true)
    setSaveError(undefined)
    try {
      const result = await window.api.saveSettings(payload)
      clearLegacyWorkerDrafts()
      setSettings(result)
      setDraft((current) => current === draft ? structuredClone(result) : current)
      setSaved(true)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const testMcp = async (server: 'deepResearch' | 'codexomics') => {
    setTests((t) => ({ ...t, [server]: 'loading' }))
    try {
      const res = await window.api.testMcp(server, draft.mcp[server])
      setTests((t) => ({ ...t, [server]: res }))
    } catch (err) {
      setTests((t) => ({ ...t, [server]: { server, ok: false, message: String(err) } }))
    }
  }

  const testRegistryMcp = async (server: McpRegistryServerConfig) => {
    const cleaned = cleanMcpServerDraft(server)
    setRegistryTests((prev) => ({ ...prev, [cleaned.id]: 'loading' }))
    try {
      const res = await window.api.testRegistryMcp(cleaned)
      setRegistryTests((prev) => ({ ...prev, [cleaned.id]: res }))
    } catch (err) {
      setRegistryTests((prev) => ({ ...prev, [cleaned.id]: { ok: false, message: String(err) } }))
    }
  }

  const testSimulation = async () => {
    setSimTest('loading')
    try {
      const res = await window.api.testSimulationSidecar(draft.simulation ?? { enabled: true })
      setSimTest(res)
    } catch (err) {
      setSimTest({
        ok: false,
        pythonCommand: draft.simulation?.pythonCommand?.trim() || 'python3',
        message: err instanceof Error ? err.message : String(err)
      })
    }
  }

  const installSimulation = async () => {
    setSimTest('installing')
    try {
      const res = await window.api.installSimulationSidecar(draft.simulation ?? { enabled: true })
      setSimTest(res)
      if (res.cobraVersion && res.pythonCommand) {
        patch((d) => {
          d.simulation ??= { enabled: false }
          d.simulation.pythonCommand = res.pythonCommand
        })
      }
    } catch (err) {
      setSimTest({
        ok: false,
        pythonCommand: draft.simulation?.pythonCommand?.trim() || 'python3',
        missingCobra: true,
        message: err instanceof Error ? err.message : String(err)
      })
    }
  }

  const testLlm = async () => {
    if (testResult === 'loading') return
    setLlmTest({ probe: fastProbe, result: 'loading' })
    const result = await window.api.pingLlm(fastProbe).catch((err: unknown) => ({ ok: false, message: String(err) }))
    setLlmTest((current) => current?.probe === fastProbe ? { probe: fastProbe, result } : current)
  }

  const mutateAccount = (id: LLMProvider, fn: (account: ProviderAccountConfig) => void) =>
    patch((d) => fn(d.llm.providers[id] ??= { enabled: false, apiKey: '' }))

  const mutateProfile = (id: LLMProvider, profileId: string | undefined, fn: (profile: ProviderProfileConfig) => void) =>
    mutateAccount(id, (account) => {
      const profile = getProviderProfile(account, profileId)
      if (profile) fn(profile)
    })

  const refreshModels = async (id: LLMProvider, profileId?: string) => {
    const key = discoveryKey(id, profileId)
    if (requests.current.has(key)) return
    const connection = credentials(getProviderProfile(draft.llm.providers[id], profileId))
    const request = Symbol()
    requests.current.set(key, request)
    setModelFetch((s) => ({ ...s, [key]: 'loading' }))
    try {
      const res = await window.api.listProviderModels(id, connection)
      if (requests.current.get(key) !== request) return
      setModelFetch((s) => ({ ...s, [key]: res }))
      if (res.ok) mutateProfile(id, profileId, (profile) => {
        if (!sameConnection(id, connection, profile)) return
        const available = new Set(res.models)
        profile.fetchedModels = res.models
        profile.selectedModels = profile.selectedModels
          ? profile.selectedModels.filter((model) => available.has(model))
          : defaultSelectedModels(getProvider(id), res.models)
      })
    } catch (err) {
      if (requests.current.get(key) === request) {
        setModelFetch((s) => ({ ...s, [key]: { ok: false, models: [], message: String(err) } }))
      }
    } finally {
      if (requests.current.get(key) === request) requests.current.delete(key)
    }
  }

  const clearDiscovery = (id: LLMProvider, profileId?: string) => {
    const key = discoveryKey(id, profileId)
    requests.current.delete(key)
    setModelFetch((state) => ({ ...state, [key]: undefined }))
  }

  const changeConnection = (id: LLMProvider, profileId: string | undefined, changes: Partial<ProviderCredentials>) => {
    const profile = getProviderProfile(draft.llm.providers[id], profileId)
    const next = { ...credentials(profile), ...changes }
    const changed = !sameConnection(id, next, profile)
    if (changed) {
      clearDiscovery(id, profileId)
      setLlmTest((current) => current?.probe.provider === id && current.probe.profileId === profileId ? undefined : current)
    }
    mutateProfile(id, profileId, (connection) => {
      Object.assign(connection, changes)
      if (changed) {
        const persisted = getProviderProfile(settings?.llm.providers[id], profileId)
        const matchingProfile = sameConnection(id, next, persisted) ? persisted : undefined
        connection.fetchedModels = matchingProfile?.fetchedModels
        connection.selectedModels = matchingProfile?.selectedModels
      }
    })
  }

  const switchTab = (next: TabKey) => {
    openSettings(next)
    document.getElementById(`settings-tab-${next}`)?.focus()
  }

  const close = () => {
    if (dirty && !window.confirm(t('settings.confirmDiscardChanges'))) return
    if (dirty) setLocale(settings?.ui.locale ?? initialLocale.current)
    closeSettings()
  }

  return (
    <div className="page settings-page col gap-lg">
      <div className="row wrap gap-sm">
        <h1>{t('common.settings')}</h1>
        <span className="spacer" />
        {dirty ? <span className="hint" role="status">{t('settings.unsavedChanges')}</span> : saved && (
          <span className="badge ok" role="status"><IconCheck size={12} />{' '}{t('settings.saved')}</span>
        )}
        <button className="btn btn-primary" onClick={save} disabled={!dirty || saving}>
          {saving ? t('common.saving') : t('common.saveChanges')}
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          onClick={close}
          disabled={saving}
          aria-label={t('settings.close')}
          title={t('settings.close')}
        >
          <IconClose size={18} />
        </button>
      </div>

      {saveError && <p className="form-error" role="alert">{saveError}</p>}

      <div className="tabs" role="tablist" aria-label={t('settings.settingsSections')} onKeyDown={(event) => {
        const index = TABS.findIndex(({ key }) => key === tab)
        const offsets = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: TABS.length - 1 }
        const nextIndex = offsets[event.key as keyof typeof offsets]
        if (nextIndex === undefined) return
        event.preventDefault()
        switchTab(TABS[(nextIndex + TABS.length) % TABS.length].key)
      }}>
        {TABS.map(({ key, label }) => (
          <button key={key} type="button" id={`settings-tab-${key}`} role="tab" aria-selected={tab === key}
            aria-controls={`settings-panel-${key}`} tabIndex={tab === key ? 0 : -1}
            className={`tab${tab === key ? ' active' : ''}`} onClick={() => openSettings(key)}>
            {t(label)}
          </button>
        ))}
      </div>

      {TABS.map(({ key }) => (
        <div key={key} id={`settings-panel-${key}`} role="tabpanel" aria-labelledby={`settings-tab-${key}`} hidden={tab !== key}>
          {tab === key && <>
            {tab === 'providers' && (
              <ProviderSettings llm={draft.llm} assistant={draft.assistant} activeId={providerId} onSelect={setProviderId} discovery={modelFetch}
                onConnection={changeConnection}
                onToggle={(id, enabled) => mutateAccount(id, (account) => { account.enabled = enabled })}
                onAddProfile={(id, profileId, name) => mutateAccount(id, (account) => {
                  (account.profiles ??= {})[profileId] = { name, apiKey: '' }
                })}
                onRenameProfile={(id, profileId, name) => mutateAccount(id, (account) => {
                  const profile = account.profiles?.[profileId]
                  if (profile) profile.name = name
                })}
                onRemoveProfile={(id, profileId) => {
                  clearDiscovery(id, profileId)
                  mutateAccount(id, (account) => { delete account.profiles?.[profileId] })
                }}
                onTimeout={(id, profileId, timeoutSeconds) => mutateProfile(id, profileId, (profile) => {
                  profile.timeoutSeconds = timeoutSeconds
                })}
                onRefresh={refreshModels}
                onShortlist={(id, profileId, models) => mutateProfile(id, profileId, (profile) => { profile.selectedModels = models })}
                onAssign={(ref, tier) => patch((d) => { d.llm.tiers[tier] = ref })}
                onOpenSteps={() => switchTab('engine')} />
            )}
            {tab === 'engine' && (
              <div className="col gap-lg">
                <ResearchStepsSection draft={draft} patch={patch} step={step} onSelectStep={setStep}
                  onOpenProviders={() => switchTab('providers')} />
                <EngineRunSettings draft={draft} patch={patch} />
                <SimulationSettingsSection
                  draft={draft}
                  patch={patch}
                  testResult={simTest}
                  onTest={testSimulation}
                  onInstall={installSimulation}
                />
              </div>
            )}
            {tab === 'assistant' && (
              <AssistantSettingsContent
                draft={normalizeAssistantDraft(draft)}
                llm={draft.llm}
                patch={(fn: (a: AssistantSettings) => void) =>
                  patch((d) => {
                    const nextAssistant = normalizeAssistantDraft(d)
                    fn(nextAssistant)
                    d.assistant = nextAssistant
                    if (nextAssistant.model?.model.trim()) d.llm.chatModel = structuredClone(nextAssistant.model)
                    else if (!nextAssistant.model) delete d.llm.chatModel
                  })
                }
                onResetDefaults={() =>
                  patch((d) => {
                    d.assistant = structuredClone(DEFAULT_ASSISTANT_SETTINGS)
                    delete d.llm.chatModel
                  })
                }
                onOpenProviders={() => switchTab('providers')}
                onOpenMcp={() => switchTab('grounding')}
                layout="page"
              />
            )}
            {tab === 'models' && (
              <ModelDefaultsTab draft={draft} patch={patch} llmTest={testResult} onTest={testLlm} />
            )}
            {tab === 'appearance' && <AppearanceTab draft={draft} patch={patch} />}
            {tab === 'grounding' && (
              <GroundingTab
                draft={draft}
                patch={patch}
                status={mcpServerStatus}
                onRefreshStatus={() => void refreshMcpServerStatus()}
                tests={tests}
                registryTests={registryTests}
                onTestMcp={testMcp}
                onTestRegistryMcp={testRegistryMcp}
                onRemoveRegistryTest={(id) => setRegistryTests((prev) => {
                  const next = { ...prev }
                  delete next[id]
                  return next
                })}
              />
            )}
            {tab === 'storage' && (
              <StorageTab
                status={systemStatus}
                loading={statusLoading}
                workspaceRoot={draft.storage?.workspaceRoot ?? ''}
                onWorkspaceRootChange={(workspaceRoot) =>
                  setDraft((current) =>
                    current
                      ? {
                          ...current,
                          storage: workspaceRoot.trim() ? { workspaceRoot: workspaceRoot.trim() } : undefined
                        }
                      : current
                  )
                }
                onRefresh={() => void refreshSystemStatus()}
              />
            )}
          </>}
        </div>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Appearance tab
// ---------------------------------------------------------------------------

function AppearanceTab({
  draft,
  patch
}: {
  draft: AppSettings
  patch: (fn: (d: AppSettings) => void) => void
}): JSX.Element {
  const { t, locale, setLocale } = useI18n()
  const setSettingsThemePreview = useStore((state) => state.setSettingsThemePreview)
  return (
    <div className="card pad-lg">
      <div className="card-title" style={{ marginBottom: 6 }}>{t('settings.appearance')}</div>
      <div className="field">
        <label htmlFor="interface-locale">{t('settings.interfaceLanguage')}</label>
        <select id="interface-locale" value={locale} onChange={(event) => {
          const next = event.target.value
          if (!isLocale(next)) return
          setLocale(next)
          patch((d) => { d.ui.locale = next })
        }}>
          {Object.entries(LOCALES).map(([tag, { name }]) => (
            <option key={tag} value={tag} lang={tag}>{name}</option>
          ))}
        </select>
        <span className="hint">{t('settings.languageAppliesImmediately')}</span>
      </div>
      <p className="faint" style={{ fontSize: 'var(--fs-sm)', marginTop: 0, marginBottom: 14 }}>{t('settings.chooseTheInterfaceColourThemeApplies')}</p>
      <div className="field" style={{ marginBottom: 0 }}>
        <label>{t('settings.uiStyle')}</label>
        <div className="row gap-sm theme-options" role="radiogroup" aria-label={t('settings.uiStyle')}>
          {THEME_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={draft.ui.theme === opt.value}
              className="theme-option"
              onClick={() => {
                patch((d) => (d.ui.theme = opt.value))
                setSettingsThemePreview(opt.value)
              }}
            >
              <span className="theme-sample" data-theme={opt.value} aria-hidden="true">
                <span /><span /><span />
              </span>
              <span className="row">
                {t(opt.label)}
                {draft.ui.theme === opt.value && <IconCheck size={15} />}
              </span>
            </button>
          ))}
        </div>
        <span className="hint">{t('settings.lightThemeUsesTheSameTeal')}</span>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Engine run settings
// ---------------------------------------------------------------------------

function EngineRunSettings({
  draft,
  patch
}: {
  draft: AppSettings
  patch: (fn: (d: AppSettings) => void) => void
}): JSX.Element {
  const { t } = useI18n()
  const [concurrencyInput, setConcurrencyInput] = useState(() => String(draft.run.concurrency))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) {
      setConcurrencyInput(String(draft.run.concurrency))
    }
  }, [draft.run.concurrency, focused])

  const trimmed = concurrencyInput.trim()
  const parsed = trimmed === '' ? NaN : Number(trimmed)
  const validConcurrency = Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_WORKER_CONCURRENCY
  const exceedingSteps = validConcurrency ? findStepsExceedingGlobalLimit(draft.run) : []

  return (
    <section className="card pad-lg" aria-labelledby="settings-engine-run-title">
      <h2 id="settings-engine-run-title" className="card-title" style={{ marginBottom: 14 }}>{t('settings.runSettings')}</h2>
      <div className="field">
        <label htmlFor="settings-worker-concurrency">{t('settings.workerConcurrency')}</label>
        <input
          id="settings-worker-concurrency"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_WORKER_CONCURRENCY}
          step={1}
          value={concurrencyInput}
          aria-invalid={!validConcurrency}
          aria-describedby="settings-worker-concurrency-hint"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => {
            const raw = e.target.value
            setConcurrencyInput(raw)
            const rawTrimmed = raw.trim()
            const next = rawTrimmed === '' ? NaN : Number(rawTrimmed)
            patch((d) => {
              d.run.concurrency = Number.isInteger(next) && next >= 1 && next <= MAX_WORKER_CONCURRENCY ? next : 0
            })
          }}
        />
        <span
          id="settings-worker-concurrency-hint"
          className={validConcurrency ? 'hint' : 'form-error'}
          role={validConcurrency ? undefined : 'alert'}
        >
          {validConcurrency
            ? t('settings.maxSimultaneousAgentTasks')
            : t('settings.concurrencyRangeError', { max: MAX_WORKER_CONCURRENCY })}
        </span>
        {exceedingSteps.length > 0 && (
          <div className="row wrap gap-sm" style={{ marginTop: 6 }}>
            <span className="form-error" role="alert">
              {t('settings.stepConcurrencyExceedsGlobalError', {
                steps: exceedingSteps.map((s) => t(`agent.${s}`)).join(', '),
                limit: draft.run.concurrency
              })}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                patch((d) => {
                  const limit = d.run.concurrency
                  if (!d.run.stepConcurrency) return
                  for (const s of exceedingSteps) {
                    if ((d.run.stepConcurrency[s] ?? 0) > limit) {
                      d.run.stepConcurrency[s] = limit
                    }
                  }
                })
              }
            >
              {t('settings.clampExceedingSteps', { limit: draft.run.concurrency })}
            </button>
          </div>
        )}
      </div>
      <label className="checkbox-row" style={{ marginTop: 6 }}>
        <input
          type="checkbox"
          checked={draft.safety.enforceBiosafety}
          onChange={(e) => patch((d) => (d.safety.enforceBiosafety = e.target.checked))}
        />{t('settings.enforceBiosafetyGateAutoRejectLow')}</label>
    </section>
  )
}

function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function StorageTab({
  status,
  loading,
  workspaceRoot,
  onWorkspaceRootChange,
  onRefresh
}: {
  status: SystemStatus | null
  loading: boolean
  workspaceRoot: string
  onWorkspaceRootChange: (value: string) => void
  onRefresh: () => void
}): JSX.Element {
  const { t, number } = useI18n()
  const [rebuilding, setRebuilding] = useState(false)
  const [rebuildResult, setRebuildResult] = useState<RebuildSearchIndexResult | null>(null)
  const [compacting, setCompacting] = useState(false)
  const [compactResult, setCompactResult] = useState<CompactStorageResult | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)

  const handleOpenFolder = async () => {
    setOpenError(null)
    try {
      await window.api.openDataDirectory()
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleRebuild = async () => {
    if (rebuilding) return
    setRebuilding(true)
    setRebuildResult(null)
    try {
      const res = await window.api.rebuildSearchIndex()
      setRebuildResult(res)
      onRefresh()
    } catch (err) {
      setRebuildResult({
        ok: false,
        campaignsIndexed: 0,
        knowledgeEntriesIndexed: 0,
        totalIndexedRows: 0,
        message: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setRebuilding(false)
    }
  }

  const handleCompact = async () => {
    if (compacting) return
    setCompacting(true)
    setCompactResult(null)
    try {
      const res = await window.api.compactStorage()
      setCompactResult(res)
      onRefresh()
    } catch (err) {
      setCompactResult({
        ok: false,
        beforeBytes: 0,
        afterBytes: 0,
        message: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setCompacting(false)
    }
  }

  return (
    <div className="col gap-lg">
      <section className="card pad-lg col gap-md" aria-labelledby="settings-storage-engine-title">
        <div className="row wrap gap-sm" style={{ alignItems: 'center' }}>
          <div className="col gap-xs" style={{ flex: 1, minWidth: 220 }}>
            <h2 id="settings-storage-engine-title" className="card-title" style={{ margin: 0 }}>{t('settings.storageTitle')}</h2>
            <p className="faint" style={{ fontSize: 'var(--fs-sm)', margin: 0 }}>{t('settings.storageHint')}</p>
          </div>
          <button type="button" className="btn btn-sm" disabled={loading} onClick={onRefresh}>
            <IconRefresh size={13} /> {loading ? t('settings.storageRefreshing') : t('settings.storageRefresh')}
          </button>
        </div>

        {status ? (
          <>
            <div className="row wrap gap-md" style={{ alignItems: 'center' }}>
              <div className="row gap-sm" style={{ alignItems: 'center' }}>
                <span className="hint">{t('settings.storageEngine')}:</span>
                <span className={`badge ${status.sqliteEnabled ? 'ok' : 'warn'}`}>
                  {status.sqliteEnabled ? t('settings.storageSqlite') : t('settings.storageJsonFallback')}
                </span>
              </div>
              <div className="row gap-sm" style={{ alignItems: 'center' }}>
                <span className="hint">{t('settings.storageEncryption')}:</span>
                <span className={`badge ${status.credentialEncryptionAvailable ? 'ok' : 'warn'}`}>
                  {status.credentialEncryptionAvailable
                    ? t('settings.storageEncryptionActive')
                    : t('settings.storageEncryptionFallback')}
                </span>
              </div>
            </div>
            <div className="row wrap gap-md hint mono">
              <span>{t('settings.storageRuntimeHint', { version: status.nodeVersion })}</span>
              {status.electronVersion && (
                <span>Electron {status.electronVersion}</span>
              )}
            </div>
            {!status.sqliteEnabled && (
              <p className="hint" style={{ margin: 0 }}>{t('settings.storageSqliteFallbackHelp')}</p>
            )}
          </>
        ) : (
          <p className="hint" style={{ margin: 0 }}>{t('settings.loading')}</p>
        )}
      </section>

      <section className="card pad-lg col gap-md" aria-labelledby="settings-storage-usage-title">
        <h2 id="settings-storage-usage-title" className="card-title" style={{ margin: 0 }}>{t('settings.storageLocationTitle')}</h2>
        {status && (
          <>
            <div className="row wrap gap-sm" style={{ alignItems: 'center' }}>
              <code style={{ flex: 1, minWidth: 220, overflowWrap: 'anywhere' }}>{status.dataDirectory}</code>
              <button type="button" className="btn btn-sm" onClick={() => void handleOpenFolder()}>
                {t('settings.storageOpenFolder')}
              </button>
            </div>
            <div className="field">
              <label htmlFor="settings-workspace-root">{t('settings.projectsWorkspaceRoot')}</label>
              <div className="row wrap gap-sm">
                <input
                  id="settings-workspace-root"
                  style={{ flex: 1, minWidth: 220 }}
                  value={workspaceRoot}
                  placeholder={status.projectsRoot ?? ''}
                  onChange={(e) => onWorkspaceRootChange(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    const picked = await window.api.pickProjectDirectory()
                    if (picked) onWorkspaceRootChange(picked)
                  }}
                >
                  {t('projects.chooseFolder')}
                </button>
              </div>
              <span className="hint">{t('settings.projectsWorkspaceRootHint')}</span>
            </div>
            {openError && <p className="form-error" role="alert" style={{ margin: 0 }}>{openError}</p>}
            <div className="grid grid-3">
              <div className="lineage-node col gap-xs">
                <span className="hint">{t('settings.storageTotalSize')}</span>
                <b className="mono">{formatStorageBytes(status.diskUsage.totalBytes)}</b>
              </div>
              <div className="lineage-node col gap-xs">
                <span className="hint">{t('settings.storageSqliteSize')}</span>
                <b className="mono">{formatStorageBytes(status.diskUsage.sqliteBytes)}</b>
              </div>
              <div className="lineage-node col gap-xs">
                <span className="hint">{t('settings.storageProjectsSize')}</span>
                <b className="mono">{formatStorageBytes(status.diskUsage.campaignsBytes)}</b>
              </div>
            </div>
            <div className="row wrap gap-md hint">
              <span>{t('settings.storageCampaignCount', { count: number(status.campaignCount) })}</span>
              <span>{t('settings.storageFtsRows', { count: number(status.ftsIndexedRows) })}</span>
            </div>
          </>
        )}
      </section>

      <section className="card pad-lg col gap-md" aria-labelledby="settings-storage-maint-title">
        <div className="col gap-xs">
          <h2 id="settings-storage-maint-title" className="card-title" style={{ margin: 0 }}>{t('settings.storageMaintenanceTitle')}</h2>
          <p className="faint" style={{ fontSize: 'var(--fs-sm)', margin: 0 }}>{t('settings.storageMaintenanceHint')}</p>
        </div>
        <div className="row wrap gap-sm">
          <button
            type="button"
            className="btn btn-sm"
            disabled={!status?.sqliteEnabled || rebuilding}
            onClick={() => void handleRebuild()}
          >
            <IconRefresh size={13} /> {rebuilding ? t('settings.storageRebuilding') : t('settings.storageRebuildIndex')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!status?.sqliteEnabled || compacting}
            onClick={() => void handleCompact()}
          >
            {compacting ? t('settings.storageCompacting') : t('settings.storageCompactDb')}
          </button>
        </div>
        {rebuildResult && (
          <div className={`badge ${rebuildResult.ok ? 'ok' : 'err'}`} role="status">
            {rebuildResult.message}
          </div>
        )}
        {compactResult && (
          <div className={`badge ${compactResult.ok ? 'ok' : 'err'}`} role="status">
            {compactResult.message}
          </div>
        )}
      </section>
    </div>
  )
}

const SIMULATION_HOSTS = [...GEM_MODEL_HOSTS, 'custom'] as const

function SimulationSettingsSection({
  draft,
  patch,
  testResult,
  onTest,
  onInstall
}: {
  draft: AppSettings
  patch: (fn: (d: AppSettings) => void) => void
  testResult: SimulationSidecarTestResult | 'loading' | 'installing' | null
  onTest: () => void
  onInstall: () => void
}): JSX.Element {
  const { t } = useI18n()
  const [downloads, setDownloads] = useState<Partial<Record<DownloadableGemHost, GemModelDownloadResult | 'loading'>>>({})
  const sim = draft.simulation ?? { enabled: false }
  const modelPaths = sim.modelPaths ?? {}
  const busy = testResult === 'loading' || testResult === 'installing'

  const mutateSim = (fn: (s: NonNullable<AppSettings['simulation']>) => void) => {
    patch((d) => {
      d.simulation ??= { enabled: false }
      fn(d.simulation)
    })
  }

  const browseModel = async (hostId: HostPresetId) => {
    const picked = await window.api.pickSimulationModelFile().catch(() => null)
    if (!picked) return
    mutateSim((s) => {
      s.modelPaths ??= {}
      s.modelPaths[hostId] = picked
    })
  }

  const downloadModel = async (hostId: DownloadableGemHost, originalPath: string) => {
    setDownloads((current) => ({ ...current, [hostId]: 'loading' }))
    const result = await window.api.downloadSimulationModel(hostId).catch((err: unknown): GemModelDownloadResult => ({
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }))
    if (result.ok) {
      mutateSim((s) => {
        if ((s.modelPaths?.[hostId] ?? '') !== originalPath) return
        s.modelPaths ??= {}
        s.modelPaths[hostId] = result.path
      })
    }
    setDownloads((current) => ({ ...current, [hostId]: result }))
  }

  const browsePython = async () => {
    const picked = await window.api.pickSimulationPythonFile().catch(() => null)
    if (!picked) return
    mutateSim((s) => {
      s.pythonCommand = picked
    })
  }

  return (
    <section className="card pad-lg col gap-md" aria-labelledby="settings-simulation-title">
      <div className="row wrap gap-sm" style={{ alignItems: 'flex-start' }}>
        <div className="col gap-xs" style={{ flex: 1, minWidth: 220 }}>
          <h2 id="settings-simulation-title" className="card-title" style={{ margin: 0 }}>{t('settings.simulationTitle')}</h2>
          <p className="faint" style={{ fontSize: 'var(--fs-sm)', margin: 0 }}>{t('settings.simulationHint')}</p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={onTest}
        >
          <IconRefresh size={13} />{' '}
          {testResult === 'loading' ? t('settings.simulationTesting') : t('settings.simulationTest')}
        </button>
      </div>

      <label className="checkbox-row" style={{ fontWeight: 600 }}>
        <input
          type="checkbox"
          checked={Boolean(sim.enabled)}
          onChange={(e) => mutateSim((s) => { s.enabled = e.target.checked })}
        />
        {t('settings.simulationEnable')}
      </label>

      <div className="grid grid-2">
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="settings-sim-python">{t('settings.simulationPythonCommand')}</label>
          <div className="row gap-sm" style={{ alignItems: 'center' }}>
            <input
              id="settings-sim-python"
              style={{ flex: 1, minWidth: 0 }}
              value={sim.pythonCommand ?? ''}
              placeholder="python3"
              disabled={!sim.enabled}
              onChange={(e) => mutateSim((s) => { s.pythonCommand = e.target.value || undefined })}
            />
            <button
              type="button"
              className="btn btn-sm"
              disabled={!sim.enabled || busy}
              onClick={() => void browsePython()}
            >
              {t('settings.simulationBrowse')}
            </button>
          </div>
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="settings-sim-script">{t('settings.simulationScriptPath')}</label>
          <input
            id="settings-sim-script"
            value={sim.sidecarScriptPath ?? ''}
            placeholder={t('settings.simulationScriptPlaceholder')}
            disabled={!sim.enabled}
            onChange={(e) => mutateSim((s) => { s.sidecarScriptPath = e.target.value || undefined })}
          />
        </div>
      </div>

      <div className="col gap-sm">
        <div>
          <div style={{ fontWeight: 600, fontSize: 'var(--fs-sm)' }}>{t('settings.simulationModelPaths')}</div>
          <p className="hint" style={{ margin: '2px 0 0' }}>{t('settings.simulationModelPathsHint')}</p>
        </div>
        {SIMULATION_HOSTS.map((hostId) => {
          const value = modelPaths[hostId] ?? ''
          const model = hostId === 'custom' ? undefined : GEM_MODELS[hostId]
          const download = hostId === 'custom' ? undefined : downloads[hostId]
          const downloadMessage = download && download !== 'loading'
            ? download.ok
              ? value === download.path && t('settings.simulationModelDownloaded')
              : t('settings.simulationModelDownloadFailed', { error: download.message })
            : undefined
          return (
            <div key={hostId} className="col gap-xs">
              <div className="row wrap gap-sm" style={{ alignItems: 'center' }}>
                <div className="col" style={{ width: 170, fontSize: 'var(--fs-sm)' }}>
                  <label htmlFor={`settings-sim-model-${hostId}`}>{HOST_PRESETS[hostId].name}</label>
                  {model && (
                    <span className="hint">
                      <a href={model.sourceUrl} target="_blank" rel="noreferrer">{model.name}</a>
                      {model.strain && ` · ${model.strain}`}
                    </span>
                  )}
                </div>
                <input
                  id={`settings-sim-model-${hostId}`}
                  style={{ flex: 1, minWidth: 180 }}
                  value={value}
                  placeholder="/path/to/model.xml"
                  disabled={!sim.enabled}
                  onChange={(e) => {
                    const nextVal = e.target.value
                    mutateSim((s) => {
                      s.modelPaths ??= {}
                      if (nextVal) s.modelPaths[hostId] = nextVal
                      else delete s.modelPaths[hostId]
                    })
                  }}
                />
                {hostId !== 'custom' && model && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={download === 'loading'}
                    aria-busy={download === 'loading'}
                    aria-label={t('settings.simulationDownloadModelLabel', { model: model.name })}
                    onClick={() => void downloadModel(hostId, value)}
                  >
                    {download === 'loading' ? t('settings.simulationDownloadingModel') : t('settings.simulationDownloadModel')}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!sim.enabled}
                  onClick={() => void browseModel(hostId)}
                >
                  {t('settings.simulationBrowse')}
                </button>
                {value && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={!sim.enabled}
                    onClick={() => mutateSim((s) => { delete s.modelPaths?.[hostId] })}
                  >
                    {t('settings.simulationClear')}
                  </button>
                )}
              </div>
              {downloadMessage && <div role="status" className="hint">{downloadMessage}</div>}
            </div>
          )
        })}
      </div>

      {testResult === 'installing' && (
        <div className="col gap-xs" role="status">
          <div className="badge warn">{t('settings.simulationInstalling')}</div>
        </div>
      )}

      {testResult && testResult !== 'loading' && testResult !== 'installing' && (
        <div className="col gap-xs">
          <div className={`badge ${testResult.ok ? 'ok' : 'err'}`}>{testResult.message}</div>
          {testResult.scriptPath && (
            <span className="hint mono">
              {testResult.pythonExecutable || testResult.pythonCommand}
              {testResult.pythonVersion ? ` (Python ${testResult.pythonVersion})` : ''}
              {' · '}
              {testResult.scriptPath}
            </span>
          )}
          {testResult.autoDetected && testResult.cobraVersion && testResult.pythonCommand !== (sim.pythonCommand ?? '') && (
            <div className="row wrap gap-sm" style={{ alignItems: 'center', marginTop: 2 }}>
              <span className="hint">{t('settings.simulationAutoDetected')}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => mutateSim((s) => { s.pythonCommand = testResult.pythonCommand })}
              >
                {t('settings.simulationUseDetected')}
              </button>
            </div>
          )}
          {testResult.missingCobra && (
            <div className="col gap-xs" style={{ marginTop: 4 }}>
              <p className="hint" style={{ margin: 0 }}>{t('settings.simulationMissingCobraHint')}</p>
              <div className="row wrap gap-sm" style={{ alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={onInstall}
                >
                  {t('settings.simulationInstallCobra')}
                </button>
                <code className="hint mono">
                  {testResult.suggestedCommand || 'pip install cobra'}
                </code>
              </div>
            </div>
          )}
          {testResult.checkedModels && Object.keys(testResult.checkedModels).length > 0 && (
            <ul className="list-tight hint" style={{ marginTop: 4 }}>
              {Object.entries(testResult.checkedModels).map(([host, info]) => (
                <li key={host} className="mono">
                  [{info.ok ? 'OK' : 'ERR'}] {host}: {info.detail}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Grounding tab — MCP servers
// ---------------------------------------------------------------------------

function GroundingTab({
  draft,
  patch,
  status,
  onRefreshStatus,
  tests,
  registryTests,
  onTestMcp,
  onTestRegistryMcp,
  onRemoveRegistryTest
}: {
  draft: AppSettings
  patch: (fn: (d: AppSettings) => void) => void
  status: McpServerStatus | null
  onRefreshStatus: () => void
  tests: Record<string, McpTestResult | 'loading'>
  registryTests: Record<string, Omit<McpTestResult, 'server'> | 'loading'>
  onTestMcp: (server: 'deepResearch' | 'codexomics') => void
  onTestRegistryMcp: (server: McpRegistryServerConfig) => void
  onRemoveRegistryTest: (id: string) => void
}): JSX.Element {
  const { t } = useI18n()
  const customServers = draft.mcp.servers ?? []
  const agentRoles = Object.keys(AGENT_LABELS) as AgentRole[]

  const addServer = () => {
    patch((d) => {
      const list = d.mcp.servers ?? []
      if (list.length >= MAX_CUSTOM_MCP_SERVERS) return
      d.mcp.servers = [...list, createNewMcpServer(list, t('settings.mcpCustomServerDefaultName'))]
    })
  }

  const updateServer = (id: string, fn: (server: McpRegistryServerConfig) => void) => {
    patch((d) => {
      const target = d.mcp.servers?.find((s) => s.id === id)
      if (target) fn(target)
    })
  }

  const removeServer = (id: string) => {
    patch((d) => {
      const next = (d.mcp.servers ?? []).filter((s) => s.id !== id)
      d.mcp.servers = next.length ? next : undefined
    })
    onRemoveRegistryTest(id)
  }

  return (
    <div className="col gap-md">
      <StrainMcpExposureSection draft={draft} patch={patch} status={status} onRefreshStatus={onRefreshStatus} />

      <div className="card pad-lg">
        <div className="card-title" style={{ marginBottom: 6 }}>{t('settings.groundingMcpServers')}</div>
        <p className="faint" style={{ fontSize: 'var(--fs-sm)', marginTop: 0 }}>{t('settings.optionalConnectTheDeepResearchServer')}</p>
        <McpRow
          label={t('settings.deepResearchLiterature')}
          cfg={draft.mcp.deepResearch}
          onToggle={(v) => patch((d) => (d.mcp.deepResearch.enabled = v))}
          onUrl={(v) => patch((d) => (d.mcp.deepResearch.url = v))}
          onToken={(v) => patch((d) => (d.mcp.deepResearch.accessToken = v || undefined))}
          result={tests.deepResearch}
          onTest={() => onTestMcp('deepResearch')}
        />
        <div className="divider" />
        <McpRow
          label={t('settings.codexomicsGenomics')}
          cfg={draft.mcp.codexomics}
          onToggle={(v) => patch((d) => (d.mcp.codexomics.enabled = v))}
          onUrl={(v) => patch((d) => (d.mcp.codexomics.url = v))}
          onToken={(v) => patch((d) => (d.mcp.codexomics.accessToken = v || undefined))}
          result={tests.codexomics}
          onTest={() => onTestMcp('codexomics')}
        />
      </div>

      <div className="card pad-lg col gap-md">
        <div className="row wrap gap-sm" style={{ alignItems: 'flex-start' }}>
          <div className="col gap-xs" style={{ flex: 1, minWidth: 220 }}>
            <div className="card-title">{t('settings.mcpCustomServersTitle')}</div>
            <p className="faint" style={{ fontSize: 'var(--fs-sm)', margin: 0 }}>{t('settings.mcpCustomServersHint')}</p>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={customServers.length >= MAX_CUSTOM_MCP_SERVERS}
            onClick={addServer}
          >
            <IconPlus size={14} /> {t('settings.mcpAddServer')}
          </button>
        </div>

        {customServers.length === 0 ? (
          <div className="mcp-registry-empty">
            <p className="hint" style={{ margin: 0 }}>{t('settings.mcpCustomServersEmpty')}</p>
          </div>
        ) : (
          <div className="col gap-md">
            {customServers.map((server, idx) => (
              <McpRegistryRow
                key={server.id}
                server={server}
                index={idx}
                agentRoles={agentRoles}
                result={registryTests[server.id]}
                onUpdate={(fn) => updateServer(server.id, fn)}
                onTest={() => onTestRegistryMcp(server)}
                onRemove={() => removeServer(server.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function StrainMcpExposureSection({
  draft,
  patch,
  status,
  onRefreshStatus
}: {
  draft: AppSettings
  patch: (fn: (d: AppSettings) => void) => void
  status: McpServerStatus | null
  onRefreshStatus: () => void
}): JSX.Element {
  const { t } = useI18n()
  const [copied, setCopied] = useState<'url' | 'token' | 'config' | null>(null)
  const [copyError, setCopyError] = useState(false)
  const exposure = draft.mcpServer
  const url = status?.url ?? `http://127.0.0.1:${exposure.port}/mcp`
  const token = exposure.accessToken ?? ''
  const clientConfig = JSON.stringify({
    mcpServers: {
      'strain-co-scientist': {
        type: 'http',
        url,
        headers: { Authorization: `Bearer ${token || '<access-token>'}` }
      }
    }
  }, null, 2)

  const copy = async (kind: 'url' | 'token' | 'config', value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(kind)
      setCopyError(false)
    } catch {
      setCopyError(true)
    }
  }

  return (
    <section className="card pad-lg col gap-md" aria-labelledby="settings-strain-mcp-title">
      <div className="row wrap gap-sm" style={{ alignItems: 'flex-start' }}>
        <div className="col gap-xs" style={{ flex: 1, minWidth: 260 }}>
          <h2 id="settings-strain-mcp-title" className="card-title" style={{ margin: 0 }}>{t('settings.mcpExposureTitle')}</h2>
          <p className="faint" style={{ fontSize: 'var(--fs-sm)', margin: 0 }}>{t('settings.mcpExposureHint')}</p>
        </div>
        {status && (
          <span className={`badge ${status.running ? 'ok' : status.enabled ? 'warn' : ''}`}>
            {status.running
              ? t('settings.mcpExposureRunning', { count: status.toolCount })
              : status.enabled ? t('settings.mcpExposureStopped') : t('settings.mcpExposureDisabled')}
          </span>
        )}
        <button type="button" className="btn btn-sm" onClick={onRefreshStatus}>
          <IconRefresh size={13} /> {t('settings.mcpExposureRefresh')}
        </button>
      </div>

      <label className="checkbox-row" style={{ fontWeight: 600 }}>
        <input
          type="checkbox"
          checked={exposure.enabled}
          onChange={(event) => patch((d) => { d.mcpServer.enabled = event.target.checked })}
        />
        {t('settings.mcpExposureEnable')}
      </label>

      <div className="grid grid-2">
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="settings-strain-mcp-url">{t('settings.mcpExposureUrl')}</label>
          <div className="row gap-sm">
            <input id="settings-strain-mcp-url" className="mono" style={{ flex: 1, minWidth: 0 }} value={url} readOnly />
            <button type="button" className="btn btn-sm" onClick={() => void copy('url', url)}>
              <IconCopy size={13} /> {copied === 'url' ? t('settings.mcpCopied') : t('settings.mcpCopy')}
            </button>
          </div>
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="settings-strain-mcp-port">{t('settings.mcpExposurePort')}</label>
          <input
            id="settings-strain-mcp-port"
            type="number"
            min={1024}
            max={65535}
            step={1}
            value={exposure.port}
            disabled={!exposure.enabled}
            onChange={(event) => patch((d) => { d.mcpServer.port = Number(event.target.value) })}
          />
          <span className="hint">{t('settings.mcpExposureLoopback')}</span>
        </div>
      </div>

      <div className="field" style={{ marginBottom: 0 }}>
        <label htmlFor="settings-strain-mcp-token">{t('settings.mcpExposureToken')}</label>
        <div className="row wrap gap-sm">
          <input
            id="settings-strain-mcp-token"
            type="password"
            className="mono"
            style={{ flex: 1, minWidth: 220 }}
            value={token}
            placeholder={t('settings.mcpExposureTokenPlaceholder')}
            readOnly
          />
          <button type="button" className="btn btn-sm" disabled={!token} onClick={() => void copy('token', token)}>
            <IconCopy size={13} /> {copied === 'token' ? t('settings.mcpCopied') : t('settings.mcpCopy')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!exposure.enabled}
            onClick={() => patch((d) => { delete d.mcpServer.accessToken })}
          >
            {t('settings.mcpExposureRegenerate')}
          </button>
        </div>
        <span className="hint">{t('settings.mcpExposureTokenHint')}</span>
      </div>

      <div className="col gap-xs">
        <label className="checkbox-row" style={{ fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={exposure.allowWrite}
            disabled={!exposure.enabled}
            onChange={(event) => patch((d) => { d.mcpServer.allowWrite = event.target.checked })}
          />
          {t('settings.mcpExposureAllowWrite')}
        </label>
        <span className="hint">{t('settings.mcpExposureWriteHint')}</span>
      </div>

      <details>
        <summary>{t('settings.mcpExposureClientConfig')}</summary>
        <div className="col gap-sm" style={{ marginTop: 10 }}>
          <p className="hint" style={{ margin: 0 }}>{t('settings.mcpExposureClientConfigHint')}</p>
          <pre className="chat-code-block" style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{clientConfig}</pre>
          <div>
            <button type="button" className="btn btn-sm" onClick={() => void copy('config', clientConfig)}>
              <IconCopy size={13} /> {copied === 'config' ? t('settings.mcpCopied') : t('settings.mcpCopyConfig')}
            </button>
          </div>
        </div>
      </details>

      <details>
        <summary>{t('settings.mcpExposureTools')}</summary>
        <div className="grid grid-2" style={{ marginTop: 10 }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 'var(--fs-sm)', marginBottom: 6 }}>{t('settings.mcpExposureReadTools')}</div>
            <ul className="list-tight hint mono">
              <li>strain_list_projects</li>
              <li>strain_get_study</li>
              <li>strain_search_workspace</li>
              <li>strain_list_literature</li>
            </ul>
          </div>
          <div>
            <div style={{ fontWeight: 600, fontSize: 'var(--fs-sm)', marginBottom: 6 }}>{t('settings.mcpExposureWriteTools')}</div>
            <ul className="list-tight hint mono">
              <li>strain_create_study</li>
              <li>strain_control_study</li>
              <li>strain_continue_study</li>
              <li>strain_record_experiment_result</li>
              <li>strain_run_design_simulation</li>
            </ul>
          </div>
        </div>
      </details>

      {status?.error && <p className="form-error" role="alert" style={{ margin: 0 }}>{status.error}</p>}
      {copyError && <p className="form-error" role="alert" style={{ margin: 0 }}>{t('settings.mcpCopyFailed')}</p>}
    </section>
  )
}

function McpRegistryRow({
  server,
  index,
  agentRoles,
  result,
  onUpdate,
  onTest,
  onRemove
}: {
  server: McpRegistryServerConfig
  index: number
  agentRoles: AgentRole[]
  result?: Omit<McpTestResult, 'server'> | 'loading'
  onUpdate: (fn: (s: McpRegistryServerConfig) => void) => void
  onTest: () => void
  onRemove: () => void
}): JSX.Element {
  const { t } = useI18n()
  const [argsDraft, setArgsDraft] = useState(() => formatArgsText(server.args))
  const [envDraft, setEnvDraft] = useState(() => formatEnvText(server.env))
  const [toolsDraft, setToolsDraft] = useState(() => formatAllowedToolsText(server.allowedTools))

  const canTest = server.enabled && (
    server.transport === 'streamable-http'
      ? Boolean(server.url?.trim())
      : Boolean(server.command?.trim())
  )

  return (
    <div className="mcp-registry-card col gap-sm">
      <div className="row wrap gap-sm" style={{ alignItems: 'center' }}>
        <label className="checkbox-row" style={{ fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={server.enabled}
            onChange={(e) => onUpdate((s) => { s.enabled = e.target.checked })}
          />
          <span className="visually-hidden">{t('settings.mcpEnableServer', { name: server.name || String(index + 1) })}</span>
        </label>
        <input
          style={{ flex: 1, minWidth: 180 }}
          value={server.name}
          maxLength={120}
          placeholder={t('settings.mcpServerNamePlaceholder')}
          aria-label={t('settings.mcpServerName')}
          onChange={(e) => onUpdate((s) => { s.name = e.target.value })}
        />
        <select
          value={server.transport}
          aria-label={t('settings.mcpTransport')}
          onChange={(e) => {
            const nextTransport = e.target.value as McpTransportKind
            onUpdate((s) => {
              s.transport = nextTransport
              if (nextTransport === 'streamable-http') {
                s.url = s.url ?? ''
                delete s.command
                delete s.args
                delete s.env
              } else {
                s.command = s.command ?? ''
                delete s.url
                delete s.accessToken
              }
            })
          }}
        >
          <option value="streamable-http">{t('settings.mcpTransportHttp')}</option>
          <option value="stdio">{t('settings.mcpTransportStdio')}</option>
        </select>
        <button
          type="button"
          className="btn btn-sm"
          disabled={!canTest || result === 'loading'}
          onClick={onTest}
        >
          <IconRefresh size={13} /> {result === 'loading' ? t('settings.testing') : t('settings.testConnection')}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          aria-label={t('settings.mcpRemoveServerAria', { name: server.name || String(index + 1) })}
          onClick={onRemove}
        >
          <IconTrash size={14} /> {t('settings.mcpRemoveServer')}
        </button>
      </div>

      {server.transport === 'streamable-http' ? (
        <div className="grid grid-2">
          <div className="field" style={{ marginBottom: 0 }}>
            <label>{t('settings.serverUrl')}</label>
            <input
              value={server.url ?? ''}
              placeholder="http://127.0.0.1:8080/mcp"
              disabled={!server.enabled}
              onChange={(e) => onUpdate((s) => { s.url = e.target.value })}
            />
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label>{t('settings.accessTokenOptional')}</label>
            <input
              type="password"
              value={server.accessToken ?? ''}
              placeholder={t('settings.accessTokenOptional')}
              disabled={!server.enabled}
              onChange={(e) => onUpdate((s) => { s.accessToken = e.target.value || undefined })}
            />
          </div>
        </div>
      ) : (
        <div className="col gap-sm">
          <div className="field" style={{ marginBottom: 0 }}>
            <label>{t('settings.mcpCommand')}</label>
            <input
              value={server.command ?? ''}
              placeholder="npx / python3 / uvx"
              disabled={!server.enabled}
              onChange={(e) => onUpdate((s) => { s.command = e.target.value })}
            />
          </div>
          <div className="grid grid-2">
            <div className="field" style={{ marginBottom: 0 }}>
              <label>{t('settings.mcpArgs')}</label>
              <textarea
                rows={2}
                value={argsDraft}
                placeholder={t('settings.mcpArgsPlaceholder')}
                disabled={!server.enabled}
                onChange={(e) => {
                  setArgsDraft(e.target.value)
                  onUpdate((s) => { s.args = parseArgsText(e.target.value) })
                }}
              />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label>{t('settings.mcpEnv')}</label>
              <textarea
                rows={2}
                value={envDraft}
                placeholder="API_KEY=value"
                disabled={!server.enabled}
                onChange={(e) => {
                  setEnvDraft(e.target.value)
                  onUpdate((s) => { s.env = parseEnvText(e.target.value) })
                }}
              />
            </div>
          </div>
        </div>
      )}

      <details className="mcp-registry-advanced">
        <summary>{t('settings.mcpAccessControl')}</summary>
        <div className="col gap-sm" style={{ marginTop: 10 }}>
          <div className="col gap-xs">
            <span className="hint">{t('settings.mcpAllowedAgentsHint')}</span>
            <div className="row wrap gap-sm">
              {agentRoles.map((role) => {
                const checked = server.allowedAgents?.includes(role) ?? false
                return (
                  <label key={role} className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!server.enabled}
                      onChange={(e) => {
                        onUpdate((s) => {
                          const current = new Set(s.allowedAgents ?? [])
                          if (e.target.checked) current.add(role)
                          else current.delete(role)
                          s.allowedAgents = current.size ? [...current] : undefined
                        })
                      }}
                    />
                    {t(`agent.${role}`)}
                  </label>
                )
              })}
            </div>
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label>{t('settings.mcpAllowedTools')}</label>
            <input
              value={toolsDraft}
              placeholder={t('settings.mcpAllowedToolsPlaceholder')}
              disabled={!server.enabled}
              onChange={(e) => {
                setToolsDraft(e.target.value)
                onUpdate((s) => { s.allowedTools = parseAllowedToolsText(e.target.value) })
              }}
            />
          </div>
        </div>
      </details>

      {result && result !== 'loading' && (
        <div>
          <div className={`badge ${result.ok ? 'ok' : 'err'}`} style={{ marginBottom: result.ok && result.tools?.length ? 10 : 0 }}>
            {result.ok ? t('settings.connectedTools', { count: result.toolCount ?? 0 }) : t('settings.failed', { error: result.message })}
          </div>
          {result.ok && result.tools?.length ? <ToolList tools={result.tools} /> : null}
        </div>
      )}
    </div>
  )
}

function ToolList({ tools }: { tools: McpTool[] }): JSX.Element {
  return (
    <div className="tool-list">
      {tools.map((t) => (
        <div key={t.name} className="tool-item">
          <span className="tool-name">{t.name}</span>
          {t.description && <span className="tool-desc">{t.description}</span>}
        </div>
      ))}
    </div>
  )
}

function McpRow({
  label,
  cfg,
  onToggle,
  onUrl,
  onToken,
  result,
  onTest
}: {
  label: string
  cfg: { enabled: boolean; url: string; accessToken?: string }
  onToggle: (v: boolean) => void
  onUrl: (v: string) => void
  onToken: (v: string) => void
  result?: McpTestResult | 'loading'
  onTest: () => void
}): JSX.Element {
  const { t } = useI18n()
  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <label className="checkbox-row" style={{ fontWeight: 600 }}>
          <input type="checkbox" checked={cfg.enabled} onChange={(e) => onToggle(e.target.checked)} />
          {label}
        </label>
        <span className="spacer" />
        <button className="btn btn-sm" disabled={!cfg.enabled || result === 'loading'} onClick={onTest}>
          <IconRefresh size={13} /> {result === 'loading' ? t('settings.testing') : t('settings.testConnection')}
        </button>
      </div>
      <div className="grid grid-2">
        <div className="field" style={{ marginBottom: 8 }}>
          <input value={cfg.url} onChange={(e) => onUrl(e.target.value)} placeholder={t('settings.serverUrl')} disabled={!cfg.enabled} />
        </div>
        <div className="field" style={{ marginBottom: 8 }}>
          <input
            type="password"
            value={cfg.accessToken ?? ''}
            onChange={(e) => onToken(e.target.value)}
            placeholder={t('settings.accessTokenOptional')}
            disabled={!cfg.enabled}
          />
        </div>
      </div>
      {result && result !== 'loading' && (
        <>
          <div className={`badge ${result.ok ? 'ok' : 'err'}`} style={{ marginBottom: result.ok && result.tools?.length ? 10 : 0 }}>
            {result.ok ? t('settings.connectedTools', { count: result.toolCount ?? 0 }) : t('settings.failed', { error: result.message })}
          </div>
          {result.ok && result.tools?.length ? (
            <ToolList tools={result.tools} />
          ) : null}
        </>
      )}
    </div>
  )
}
