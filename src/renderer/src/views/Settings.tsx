import { isLocale, LOCALES, useI18n, type MessageKey } from '../i18n'
import { useRef, useState } from 'react'
import { useStore } from '../store/useStore'
import { IconCheck, IconRefresh } from '../components/Icons'
import { ModelDefaultsTab, ResearchStepsSection } from './ModelSettings'
import type { ResearchStep } from './ResearchWorkerDraft'
import { ProviderSettings, type ModelDiscovery } from './ProviderSettings'
import type { AppSettings, LLMProvider, ProviderAccountConfig, UiTheme } from '@shared/domain'
import type { LlmPingResult, McpTestResult, McpTool, ProviderCredentials, ProviderModelProbe } from '@shared/ipc'
import { defaultSelectedModels, getProvider, resolveBaseUrl } from '@shared/providers'

const THEME_OPTIONS: { value: UiTheme; label: MessageKey }[] = [
  { value: 'dark', label: 'settings.dark' },
  { value: 'light', label: 'settings.light' }
]

type TabKey = 'engine' | 'models' | 'providers' | 'appearance' | 'grounding'

const TABS: { key: TabKey; label: MessageKey }[] = [
  { key: 'engine', label: 'settings.engine' },
  { key: 'models', label: 'settings.modelDefaults' },
  { key: 'providers', label: 'common.providers' },
  { key: 'appearance', label: 'settings.appearance' },
  { key: 'grounding', label: 'settings.mcpServers' }
]

function credentials(account?: ProviderAccountConfig): ProviderCredentials {
  return { apiKey: account?.apiKey.trim() ?? '', baseUrl: account?.baseUrl?.trim() || undefined }
}

export function Settings(): JSX.Element {
  const { t } = useI18n()
  const { settings, setSettings } = useStore()
  const [draft, setDraft] = useState<AppSettings | null>(settings ? structuredClone(settings) : null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<string>()
  const [tab, setTab] = useState<TabKey>('engine')
  const [step, setStep] = useState<ResearchStep>('generation')
  const [providerId, setProviderId] = useState<LLMProvider>(settings?.llm.tiers.fastTier.provider ?? 'anthropic')
  const [tests, setTests] = useState<Record<string, McpTestResult | 'loading'>>({})
  const [llmTest, setLlmTest] = useState<{ probe: ProviderModelProbe; result: LlmPingResult | 'loading' }>()
  const [modelFetch, setModelFetch] = useState<ModelDiscovery>({})
  const requests = useRef(new Map<LLMProvider, symbol>())

  if (!draft) return <div className="page">{t('settings.loading')}</div>

  const dirty = JSON.stringify(draft) !== JSON.stringify(settings)
  const fastTier = draft.llm.tiers.fastTier
  const fastAccount = draft.llm.providers[fastTier.provider]
  const fastProbe = { ...fastTier, ...credentials(fastAccount) }
  const testResult = fastAccount?.enabled && JSON.stringify(llmTest?.probe) === JSON.stringify(fastProbe)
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
    setSaving(true)
    setSaveError(undefined)
    try {
      const result = await window.api.saveSettings(draft)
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

  const testLlm = async () => {
    if (testResult === 'loading') return
    setLlmTest({ probe: fastProbe, result: 'loading' })
    const result = await window.api.pingLlm(fastProbe).catch((err: unknown) => ({ ok: false, message: String(err) }))
    setLlmTest((current) => current?.probe === fastProbe ? { probe: fastProbe, result } : current)
  }

  const refreshModels = async (id: LLMProvider) => {
    if (requests.current.has(id)) return
    const request = Symbol()
    requests.current.set(id, request)
    setModelFetch((s) => ({ ...s, [id]: 'loading' }))
    try {
      const res = await window.api.listProviderModels(id, credentials(draft.llm.providers[id]))
      if (requests.current.get(id) !== request) return
      setModelFetch((s) => ({ ...s, [id]: res }))
      if (res.ok) mutateAccount(id, (account) => {
        const available = new Set(res.models)
        account.fetchedModels = res.models
        account.selectedModels = account.selectedModels
          ? account.selectedModels.filter((model) => available.has(model))
          : defaultSelectedModels(getProvider(id), res.models)
      })
    } catch (err) {
      if (requests.current.get(id) === request) {
        setModelFetch((s) => ({ ...s, [id]: { ok: false, models: [], message: String(err) } }))
      }
    } finally {
      if (requests.current.get(id) === request) requests.current.delete(id)
    }
  }

  const mutateAccount = (id: LLMProvider, fn: (account: ProviderAccountConfig) => void) =>
    patch((d) => fn(d.llm.providers[id] ??= { enabled: false, apiKey: '' }))

  const changeConnection = (id: LLMProvider, changes: Partial<ProviderCredentials>) => {
    const provider = getProvider(id)!
    const account = draft.llm.providers[id]
    const next = { ...credentials(account), ...changes }
    const matches = (candidate?: ProviderAccountConfig) =>
      next.apiKey.trim() === credentials(candidate).apiKey &&
      resolveBaseUrl(provider, next.baseUrl) === resolveBaseUrl(provider, candidate?.baseUrl)
    const changed = !matches(account)
    if (changed) {
      requests.current.delete(id)
      setModelFetch((state) => ({ ...state, [id]: undefined }))
      setLlmTest((current) => current?.probe.provider === id ? undefined : current)
    }
    mutateAccount(id, (a) => {
      Object.assign(a, changes)
      if (changed) {
        const persisted = settings?.llm.providers[id]
        const matchingAccount = matches(persisted) ? persisted : undefined
        a.fetchedModels = matchingAccount?.fetchedModels
        a.selectedModels = matchingAccount?.selectedModels
      }
    })
  }

  const switchTab = (next: TabKey) => {
    setTab(next)
    document.getElementById(`settings-tab-${next}`)?.focus()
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
            className={`tab${tab === key ? ' active' : ''}`} onClick={() => setTab(key)}>
            {t(label)}
          </button>
        ))}
      </div>

      {TABS.map(({ key }) => (
        <div key={key} id={`settings-panel-${key}`} role="tabpanel" aria-labelledby={`settings-tab-${key}`} hidden={tab !== key}>
          {tab === key && <>
            {tab === 'providers' && (
              <ProviderSettings llm={draft.llm} activeId={providerId} onSelect={setProviderId} discovery={modelFetch}
                onConnection={changeConnection}
                onToggle={(id, enabled) => mutateAccount(id, (account) => { account.enabled = enabled })}
                onRefresh={refreshModels}
                onShortlist={(id, models) => mutateAccount(id, (account) => { account.selectedModels = models })}
                onAssign={(provider, model, tier) => patch((d) => { d.llm.tiers[tier] = { provider, model } })}
                onOpenSteps={() => switchTab('engine')} />
            )}
            {tab === 'engine' && (
              <div className="col gap-lg">
                <ResearchStepsSection draft={draft} patch={patch} step={step} onSelectStep={setStep}
                  onOpenProviders={() => switchTab('providers')} />
                <EngineRunSettings draft={draft} patch={patch} />
              </div>
            )}
            {tab === 'models' && (
              <ModelDefaultsTab draft={draft} patch={patch} llmTest={testResult} onTest={testLlm} />
            )}
            {tab === 'appearance' && <AppearanceTab draft={draft} patch={patch} />}
            {tab === 'grounding' && <GroundingTab draft={draft} patch={patch} tests={tests} onTestMcp={testMcp} />}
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
  return (
    <div className="card pad-lg">
      <div className="card-title" style={{ marginBottom: 6 }}>{t('settings.appearance')}</div>
      <div className="field">
        <label htmlFor="interface-locale">{t('settings.interfaceLanguage')}</label>
        <select id="interface-locale" value={locale} onChange={(event) => {
          const next = event.target.value
          if (isLocale(next)) setLocale(next)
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
        <div className="row gap-sm" role="radiogroup" aria-label={t('settings.uiStyle')}>
          {THEME_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={draft.ui.theme === opt.value}
              className={`btn${draft.ui.theme === opt.value ? ' btn-primary' : ''}`}
              onClick={() => {
                patch((d) => (d.ui.theme = opt.value))
                document.documentElement.setAttribute('data-theme', opt.value)
              }}
            >
              {t(opt.label)}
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
  return (
    <section className="card pad-lg" aria-labelledby="settings-engine-run-title">
      <h2 id="settings-engine-run-title" className="card-title" style={{ marginBottom: 14 }}>{t('settings.runSettings')}</h2>
      <div className="field">
        <label htmlFor="settings-worker-concurrency">{t('settings.workerConcurrency')}</label>
        <input
          id="settings-worker-concurrency"
          type="number"
          min={1}
          max={8}
          value={draft.run.concurrency}
          onChange={(e) => patch((d) => (d.run.concurrency = +e.target.value))}
        />
        <span className="hint">{t('settings.maxSimultaneousAgentTasks')}</span>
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

// ---------------------------------------------------------------------------
// Grounding tab — MCP servers
// ---------------------------------------------------------------------------

function GroundingTab({
  draft,
  patch,
  tests,
  onTestMcp
}: {
  draft: AppSettings
  patch: (fn: (d: AppSettings) => void) => void
  tests: Record<string, McpTestResult | 'loading'>
  onTestMcp: (server: 'deepResearch' | 'codexomics') => void
}): JSX.Element {
  const { t } = useI18n()
  return (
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
