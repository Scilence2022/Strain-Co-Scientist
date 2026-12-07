import { useEffect, useMemo, useState } from 'react'
import {
  CHAT_BUILTIN_TOOLS,
  CHAT_TOOL_CATEGORIES,
  type ChatToolCategory
} from '@shared/chat'
import {
  DEFAULT_ASSISTANT_SETTINGS,
  type AppSettings,
  type AssistantEffort,
  type AssistantPlannerMode,
  type AssistantResponseStyle,
  type AssistantSettings,
  type ModelRef
} from '@shared/domain'
import type { LlmPingResult } from '@shared/ipc'
import { PROVIDERS_ORDERED, getProvider, getProviderProfile } from '@shared/providers'
import { useI18n, type MessageKey } from '../i18n'
import { modelProviderLabel } from '../i18n/display'
import { useStore } from '../store/useStore'
import { IconArrowLeft, IconCheck, IconPlus, IconRefresh, IconTrash } from './Icons'
import { ModelRefField } from './ModelRefField'

const EFFORT_OPTIONS: AssistantEffort[] = ['low', 'medium', 'high', 'max']
const STYLE_OPTIONS: AssistantResponseStyle[] = ['balanced', 'concise', 'deep-scientific']
const PLANNER_MODES: AssistantPlannerMode[] = ['fast-tier', 'same-as-chat', 'custom']

function sameRef(a?: ModelRef, b?: ModelRef): boolean {
  return Boolean(a && b && a.provider === b.provider && a.profileId === b.profileId && a.model === b.model)
}

export function normalizeAssistantDraft(settings: AppSettings): AssistantSettings {
  const base = structuredClone(settings.assistant ?? DEFAULT_ASSISTANT_SETTINGS)
  if (!base.model && settings.llm.chatModel?.model?.trim()) {
    base.model = structuredClone(settings.llm.chatModel)
  }
  return {
    ...DEFAULT_ASSISTANT_SETTINGS,
    ...base,
    customInstructions: base.customInstructions ?? ''
  }
}

export function cleanAssistantDraft(draft: AssistantSettings): AssistantSettings {
  const model = draft.model?.model.trim() ? { ...draft.model, model: draft.model.model.trim() } : undefined
  const toolPlannerModel =
    draft.toolPlannerMode === 'custom' && draft.toolPlannerModel?.model.trim()
      ? { ...draft.toolPlannerModel, model: draft.toolPlannerModel.model.trim() }
      : undefined
  const modelPresets = (draft.modelPresets ?? [])
    .filter((ref) => ref.model.trim().length > 0)
    .map((ref) => ({ ...ref, model: ref.model.trim() }))
  const disabledTools = (draft.disabledTools ?? []).filter((name) => name.trim().length > 0)

  return {
    ...(model ? { model } : {}),
    ...(modelPresets.length ? { modelPresets } : {}),
    toolPlannerMode: draft.toolPlannerMode,
    ...(toolPlannerModel ? { toolPlannerModel } : {}),
    effort: draft.effort,
    think: draft.think,
    maxTokens: Number.isFinite(draft.maxTokens) && draft.maxTokens > 0 ? Math.min(1_000_000, Math.round(draft.maxTokens)) : 0,
    enableTools: draft.enableTools,
    maxToolSteps: Math.max(1, Math.min(5, Math.round(draft.maxToolSteps || 3))),
    ...(disabledTools.length ? { disabledTools } : {}),
    allowMcpTools: draft.allowMcpTools,
    autoVerifyCitations: draft.autoVerifyCitations,
    enableActionProposals: draft.enableActionProposals,
    maxHistoryMessages: Math.max(4, Math.min(40, Math.round(draft.maxHistoryMessages || 16))),
    responseStyle: draft.responseStyle,
    customInstructions: draft.customInstructions.slice(0, 4_000)
  }
}

export function hasInvalidAssistantModel(draft?: AssistantSettings): boolean {
  if (!draft) return false
  return (
    Boolean(draft.model && !draft.model.model.trim()) ||
    (draft.toolPlannerMode === 'custom' && !draft.toolPlannerModel?.model.trim())
  )
}

export function AssistantSettingsContent({
  draft,
  llm,
  patch,
  onResetDefaults,
  onOpenProviders,
  onOpenMcp,
  layout = 'panel'
}: {
  draft: AssistantSettings
  llm: AppSettings['llm']
  patch: (fn: (d: AssistantSettings) => void) => void
  onResetDefaults: () => void
  onOpenProviders: () => void
  onOpenMcp: () => void
  layout?: 'panel' | 'page'
}): JSX.Element {
  const { t } = useI18n()
  const [pingResult, setPingResult] = useState<LlmPingResult | 'loading' | null>(null)
  const [presetCandidate, setPresetCandidate] = useState<ModelRef>()

  const cleanedDraft = useMemo(() => cleanAssistantDraft(draft), [draft])

  const selectable = useMemo(() => {
    const referenced = new Set([
      llm.tiers.highTier.provider,
      llm.tiers.fastTier.provider,
      draft.model?.provider,
      draft.toolPlannerModel?.provider
    ])
    return PROVIDERS_ORDERED.filter(({ id }) => llm.providers[id]?.enabled || referenced.has(id))
  }, [llm, draft.model?.provider, draft.toolPlannerModel?.provider])

  const enabledProviders = useMemo(
    () => PROVIDERS_ORDERED.filter(({ id }) => llm.providers[id]?.enabled),
    [llm]
  )

  const activeReplyRef = cleanedDraft.model ?? llm.tiers.highTier
  const activeAccount = llm.providers[activeReplyRef.provider]
  const activeProfile = getProviderProfile(activeAccount, activeReplyRef.profileId)
  const canPing =
    Boolean(activeAccount?.enabled) &&
    Boolean(activeProfile) &&
    Boolean(activeReplyRef.model.trim()) &&
    (Boolean(activeProfile?.apiKey.trim()) || getProvider(activeReplyRef.provider)?.requiresApiKey === false)

  const testAssistantModel = async () => {
    if (!canPing || pingResult === 'loading') return
    setPingResult('loading')
    const probe = {
      ...activeReplyRef,
      apiKey: activeProfile?.apiKey.trim() ?? '',
      baseUrl: activeProfile?.baseUrl?.trim() || undefined,
      timeoutSeconds: activeProfile?.timeoutSeconds
    }
    const res = await window.api
      .pingLlm(probe)
      .catch((err: unknown) => ({ ok: false, message: err instanceof Error ? err.message : String(err) }))
    setPingResult(res)
  }

  const presets = draft.modelPresets ?? []
  const currentAlreadyInPresets = Boolean(
    cleanedDraft.model && presets.some((p) => sameRef(p, cleanedDraft.model))
  )
  const proposedPreset = presetCandidate && { ...presetCandidate, model: presetCandidate.model.trim() }
  const presetDuplicate = Boolean(proposedPreset && presets.some((p) => sameRef(p, proposedPreset)))
  const presetAccount = proposedPreset && llm.providers[proposedPreset.provider]
  const canAddPreset = Boolean(
    proposedPreset?.model &&
      !presetDuplicate &&
      presetAccount?.enabled &&
      getProviderProfile(presetAccount, proposedPreset.profileId)
  )

  const disabledSet = new Set(draft.disabledTools ?? [])
  const enabledToolCount =
    CHAT_BUILTIN_TOOLS.length - CHAT_BUILTIN_TOOLS.filter((tool) => disabledSet.has(tool.name)).length

  const toggleTool = (toolName: string, checked: boolean) => {
    patch((d) => {
      const set = new Set(d.disabledTools ?? [])
      if (checked) set.delete(toolName)
      else set.add(toolName)
      d.disabledTools = set.size ? [...set] : undefined
    })
  }

  const sectionClass =
    layout === 'page'
      ? 'card pad-lg assistant-settings-section col gap-md'
      : 'card assistant-settings-section col gap-sm'

  return (
    <div className={layout === 'page' ? 'assistant-settings-page col gap-lg' : 'col gap-md'}>
      {/* Section 1: Models & Routing */}
      <section className={sectionClass}>
        <header className="row wrap gap-sm">
          <h3>{t('chat.settings.modelsSection')}</h3>
          <span className="spacer" />
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canPing || pingResult === 'loading'}
            onClick={() => void testAssistantModel()}
          >
            <IconRefresh size={13} /> {pingResult === 'loading' ? t('settings.testing') : t('chat.settings.testModel')}
          </button>
        </header>

        {pingResult && pingResult !== 'loading' && (
          <p role="status" className={pingResult.ok ? 'hint' : 'form-error'}>
            {pingResult.ok
              ? t('settings.connected', {
                  reply: pingResult.message,
                  timing: pingResult.model ? ` · ${pingResult.model}` : ''
                })
              : t('settings.failed', { error: pingResult.message })}
          </p>
        )}

        <div className="field">
          <label>{t('chat.settings.primaryModel')}</label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={!draft.model}
              onChange={(event) => {
                setPingResult(null)
                patch((d) => {
                  if (event.target.checked) delete d.model
                  else d.model = structuredClone(llm.tiers.highTier)
                })
              }}
            />
            {t('chat.settings.useHighTier', { model: llm.tiers.highTier.model })}
          </label>
          {draft.model && (
            <ModelRefField
              value={draft.model}
              selectable={selectable}
              accounts={llm.providers}
              tier="highTier"
              onChange={(ref) => {
                setPingResult(null)
                patch((d) => {
                  d.model = ref
                })
              }}
            />
          )}
        </div>

        <div className="divider" />

        <div className="col gap-xs">
          <div className="row wrap gap-xs">
            <strong className="assistant-sublabel">{t('chat.settings.presetsTitle')}</strong>
            <span className="spacer" />
            {cleanedDraft.model && !currentAlreadyInPresets && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  patch((d) => {
                    d.modelPresets = [...(d.modelPresets ?? []), structuredClone(cleanedDraft.model!)]
                  })
                }
              >
                <IconPlus size={12} /> {t('chat.settings.addCurrentPreset')}
              </button>
            )}
            {!presetCandidate && enabledProviders.length > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  setPresetCandidate({
                    provider: enabledProviders[0].id,
                    model: ''
                  })
                }
              >
                <IconPlus size={12} /> {t('chat.settings.addPreset')}
              </button>
            )}
          </div>
          <p className="hint">{t('chat.settings.presetsHint')}</p>

          {presets.length > 0 && (
            <div className="assistant-preset-list col gap-xs">
              {presets.map((preset) => {
                const isActive = sameRef(preset, cleanedDraft.model)
                return (
                  <div key={JSON.stringify([preset.provider, preset.profileId, preset.model])} className="assistant-preset-row">
                    <div className="col">
                      <strong className="assistant-preset-model">{preset.model}</strong>
                      <span className="hint">{modelProviderLabel(t, preset, llm.providers[preset.provider])}</span>
                    </div>
                    <span className="spacer" />
                    {isActive ? (
                      <span className="badge ok">{t('chat.settings.activePreset')}</span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          patch((d) => {
                            d.model = structuredClone(preset)
                          })
                        }
                      >
                        {t('chat.settings.usePreset')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-icon btn-ghost"
                      aria-label={t('settings.removeModelOption')}
                      onClick={() =>
                        patch((d) => {
                          const next = (d.modelPresets ?? []).filter((item) => !sameRef(item, preset))
                          d.modelPresets = next.length ? next : undefined
                        })
                      }
                    >
                      <IconTrash size={13} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          {presetCandidate && (
            <form
              className="assistant-preset-form col gap-sm"
              onSubmit={(event) => {
                event.preventDefault()
                if (!proposedPreset || !canAddPreset) return
                patch((d) => {
                  d.modelPresets = [...(d.modelPresets ?? []), proposedPreset]
                })
                setPresetCandidate(undefined)
              }}
            >
              <ModelRefField
                value={presetCandidate}
                selectable={enabledProviders}
                accounts={llm.providers}
                onChange={setPresetCandidate}
                showLimits={false}
              />
              {presetDuplicate && <p className="hint">{t('chat.settings.presetDuplicate')}</p>}
              <div className="row gap-xs">
                <button type="submit" className="btn btn-sm btn-primary" disabled={!canAddPreset}>
                  {t('chat.settings.addPreset')}
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPresetCandidate(undefined)}>
                  {t('common.cancel')}
                </button>
              </div>
            </form>
          )}
        </div>

        <div className="divider" />

        <div className="field">
          <label>{t('chat.settings.plannerTitle')}</label>
          <p className="hint">{t('chat.settings.plannerHint')}</p>
          <div className="assistant-segmented" role="radiogroup" aria-label={t('chat.settings.plannerTitle')}>
            {PLANNER_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={draft.toolPlannerMode === mode}
                className={`btn btn-sm${draft.toolPlannerMode === mode ? ' btn-primary' : ''}`}
                onClick={() =>
                  patch((d) => {
                    d.toolPlannerMode = mode
                    if (mode === 'custom' && !d.toolPlannerModel) {
                      d.toolPlannerModel = structuredClone(llm.tiers.fastTier)
                    }
                  })
                }
              >
                {t(`chat.settings.plannerMode.${mode}`)}
              </button>
            ))}
          </div>
          {draft.toolPlannerMode === 'custom' && (
            <ModelRefField
              value={draft.toolPlannerModel ?? llm.tiers.fastTier}
              selectable={selectable}
              accounts={llm.providers}
              tier="fastTier"
              showLimits={false}
              onChange={(ref) =>
                patch((d) => {
                  d.toolPlannerModel = ref
                })
              }
            />
          )}
        </div>
      </section>

      {/* Section 2: Reasoning & Output */}
      <section className={sectionClass}>
        <h3>{t('chat.settings.reasoningSection')}</h3>

        <div className={layout === 'page' ? 'grid grid-2' : 'col gap-sm'}>
          <div className="field">
            <label>{t('chat.settings.effortTitle')}</label>
            <div className="assistant-segmented" role="radiogroup" aria-label={t('chat.settings.effortTitle')}>
              {EFFORT_OPTIONS.map((effort) => (
                <button
                  key={effort}
                  type="button"
                  role="radio"
                  aria-checked={draft.effort === effort}
                  className={`btn btn-sm${draft.effort === effort ? ' btn-primary' : ''}`}
                  onClick={() => patch((d) => (d.effort = effort))}
                >
                  {t(`chat.effort.${effort}`)}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label>{t('chat.settings.styleTitle')}</label>
            <div className="assistant-segmented" role="radiogroup" aria-label={t('chat.settings.styleTitle')}>
              {STYLE_OPTIONS.map((style) => (
                <button
                  key={style}
                  type="button"
                  role="radio"
                  aria-checked={draft.responseStyle === style}
                  className={`btn btn-sm${draft.responseStyle === style ? ' btn-primary' : ''}`}
                  onClick={() => patch((d) => (d.responseStyle = style))}
                >
                  {t(`chat.settings.style.${style}`)}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="field">
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={draft.think}
              onChange={(event) => patch((d) => (d.think = event.target.checked))}
            />
            {t('chat.settings.thinkLabel')}
          </label>
          <span className="hint">{t('chat.settings.thinkHint')}</span>
        </div>

        <div className={layout === 'page' ? 'grid grid-2' : 'col gap-sm'}>
          <div className="field">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={draft.maxTokens <= 0}
                onChange={(event) => patch((d) => (d.maxTokens = event.target.checked ? 0 : 16384))}
              />
              {t('chat.settings.maxTokensAuto')}
            </label>
            {draft.maxTokens > 0 && (
              <>
                <label htmlFor={`assistant-max-tokens-${layout}`}>{t('chat.settings.maxTokensLabel')}</label>
                <input
                  id={`assistant-max-tokens-${layout}`}
                  type="number"
                  min={512}
                  max={384000}
                  step={512}
                  value={draft.maxTokens}
                  onChange={(event) => patch((d) => (d.maxTokens = +event.target.value || 0))}
                />
              </>
            )}
          </div>

          <div className="field">
            <label htmlFor={`assistant-history-window-${layout}`}>{t('chat.settings.historyLabel')}</label>
            <input
              id={`assistant-history-window-${layout}`}
              type="number"
              min={4}
              max={40}
              step={2}
              value={draft.maxHistoryMessages}
              onChange={(event) => patch((d) => (d.maxHistoryMessages = +event.target.value || 16))}
            />
            <span className="hint">{t('chat.settings.historyHint')}</span>
          </div>
        </div>
      </section>

      {/* Section 3: Tools, MCP & Grounding */}
      <section className={sectionClass}>
        <h3>{t('chat.settings.toolsSection')}</h3>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={draft.enableTools}
            onChange={(event) => patch((d) => (d.enableTools = event.target.checked))}
          />
          {t('chat.settings.enableToolsLabel')}
        </label>

        <div className="field">
          <label htmlFor={`assistant-max-tool-steps-${layout}`}>{t('chat.settings.maxToolStepsLabel')}</label>
          <input
            id={`assistant-max-tool-steps-${layout}`}
            type="number"
            min={1}
            max={5}
            step={1}
            value={draft.maxToolSteps}
            onChange={(event) => patch((d) => (d.maxToolSteps = +event.target.value || 3))}
          />
        </div>

        <div className="col gap-xs">
          <div className="row wrap gap-xs">
            <strong className="assistant-sublabel">{t('chat.settings.builtinToolsLabel')}</strong>
            <span className="badge">
              {t('chat.settings.toolsEnabledCount', {
                enabled: enabledToolCount,
                total: CHAT_BUILTIN_TOOLS.length
              })}
            </span>
            <span className="spacer" />
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => patch((d) => (d.disabledTools = undefined))}
            >
              {t('chat.settings.enableAllTools')}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() =>
                patch((d) => {
                  d.disabledTools = CHAT_BUILTIN_TOOLS.map((tool) => tool.name)
                })
              }
            >
              {t('chat.settings.disableAllTools')}
            </button>
          </div>

          <div className={layout === 'page' ? 'assistant-tool-grid' : 'col gap-xs'}>
            {CHAT_TOOL_CATEGORIES.map((category: ChatToolCategory) => {
              const tools = CHAT_BUILTIN_TOOLS.filter((tool) => tool.category === category)
              return (
                <div key={category} className="assistant-tool-group col gap-xs">
                  <div className="assistant-tool-group-title">{t(`chat.toolCategory.${category}`)}</div>
                  {tools.map((tool) => {
                    const checked = !disabledSet.has(tool.name)
                    return (
                      <label key={tool.name} className="assistant-tool-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => toggleTool(tool.name, event.target.checked)}
                        />
                        <span className="col">
                          <span className="assistant-tool-name">{t(`chat.tool.${tool.name}.label` as MessageKey)}</span>
                          <span className="hint">{t(`chat.tool.${tool.name}.desc` as MessageKey)}</span>
                        </span>
                      </label>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>

        <div className="divider" />

        <div className="row wrap gap-xs">
          <label className="checkbox-row" style={{ flex: 1 }}>
            <input
              type="checkbox"
              checked={draft.allowMcpTools}
              onChange={(event) => patch((d) => (d.allowMcpTools = event.target.checked))}
            />
            {t('chat.settings.allowMcpLabel')}
          </label>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenMcp}>
            {t('chat.settings.manageMcp')}
          </button>
        </div>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={draft.autoVerifyCitations}
            onChange={(event) => patch((d) => (d.autoVerifyCitations = event.target.checked))}
          />
          {t('chat.settings.autoCitationsLabel')}
        </label>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={draft.enableActionProposals}
            onChange={(event) => patch((d) => (d.enableActionProposals = event.target.checked))}
          />
          {t('chat.settings.enableProposalsLabel')}
        </label>
      </section>

      {/* Section 4: Custom Instructions */}
      <section className={sectionClass}>
        <div className="row wrap gap-xs">
          <h3>{t('chat.settings.instructionsSection')}</h3>
          <span className="spacer" />
          <span className="hint">
            {t('chat.settings.charCount', { count: draft.customInstructions.length, max: 4000 })}
          </span>
        </div>
        <p className="hint">{t('chat.settings.instructionsHint')}</p>
        <textarea
          rows={4}
          maxLength={4000}
          value={draft.customInstructions}
          placeholder={t('chat.settings.instructionsPlaceholder')}
          onChange={(event) => patch((d) => (d.customInstructions = event.target.value))}
        />
      </section>

      <div className="assistant-settings-footer row wrap gap-sm">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            setPingResult(null)
            onResetDefaults()
          }}
        >
          {t('chat.settings.resetDefaults')}
        </button>
        <span className="spacer" />
        <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenProviders}>
          {t('chat.settings.manageProviders')}
        </button>
      </div>
    </div>
  )
}

export function AssistantSettingsView({ onBack }: { onBack: () => void }): JSX.Element {
  const { t } = useI18n()
  const { settings, setSettings, openSettings } = useStore()
  const [draft, setDraft] = useState<AssistantSettings>(() =>
    settings ? normalizeAssistantDraft(settings) : structuredClone(DEFAULT_ASSISTANT_SETTINGS)
  )
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<string>()

  useEffect(() => {
    if (!settings) return
    setDraft(normalizeAssistantDraft(settings))
  }, [settings])

  const baseline = useMemo(
    () => (settings ? JSON.stringify(cleanAssistantDraft(normalizeAssistantDraft(settings))) : ''),
    [settings]
  )
  const cleanedDraft = useMemo(() => cleanAssistantDraft(draft), [draft])
  const hasInvalidModel = hasInvalidAssistantModel(draft)
  const dirty = Boolean(settings) && (JSON.stringify(cleanedDraft) !== baseline || hasInvalidModel)

  if (!settings) {
    return (
      <div className="assistant-settings col gap-md">
        <header className="chat-head">
          <button type="button" className="btn btn-sm btn-ghost" onClick={onBack}>
            <IconArrowLeft size={14} /> {t('chat.settings.backToChat')}
          </button>
          <h2>{t('chat.settings.title')}</h2>
        </header>
        <div className="empty">{t('settings.loading')}</div>
      </div>
    )
  }

  const patch = (fn: (d: AssistantSettings) => void) => {
    setDraft((current) => {
      const next = structuredClone(current)
      fn(next)
      return next
    })
    setSaved(false)
    setSaveError(undefined)
  }

  const save = async () => {
    if (saving || !dirty) return
    if (hasInvalidModel) {
      setSaveError(t('settings.workerValidationError'))
      return
    }
    setSaving(true)
    setSaveError(undefined)
    try {
      const nextSettings: AppSettings = structuredClone(settings)
      nextSettings.assistant = cleanedDraft
      if (cleanedDraft.model) {
        nextSettings.llm.chatModel = structuredClone(cleanedDraft.model)
      } else {
        delete nextSettings.llm.chatModel
      }
      const persisted = await window.api.saveSettings(nextSettings)
      setSettings(persisted)
      setDraft(normalizeAssistantDraft(persisted))
      setSaved(true)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="assistant-settings">
      <header className="chat-head assistant-settings-head">
        <div className="row gap-xs chat-head-title">
          <button type="button" className="btn btn-sm btn-ghost" onClick={onBack} aria-label={t('chat.settings.backToChat')}>
            <IconArrowLeft size={14} /> {t('chat.settings.backToChat')}
          </button>
          <h2>{t('chat.settings.title')}</h2>
        </div>
        <div className="row gap-xs">
          {saved && !dirty && (
            <span className="badge ok" role="status">
              <IconCheck size={12} /> {t('settings.saved')}
            </span>
          )}
          <button type="button" className="btn btn-sm btn-primary" disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? t('common.saving') : t('common.saveChanges')}
          </button>
        </div>
      </header>

      <div className="assistant-settings-body col gap-md">
        {saveError && (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        )}

        <AssistantSettingsContent
          draft={draft}
          llm={settings.llm}
          patch={patch}
          onResetDefaults={() => {
            setDraft(structuredClone(DEFAULT_ASSISTANT_SETTINGS))
            setSaved(false)
            setSaveError(undefined)
          }}
          onOpenProviders={() => openSettings('providers')}
          onOpenMcp={() => openSettings('grounding')}
          layout="panel"
        />
      </div>
    </div>
  )
}
