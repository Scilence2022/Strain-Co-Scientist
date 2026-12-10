import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { AppSettings, ModelRef } from '@shared/domain'
import {
  effectiveModelIds,
  getProvider,
  getProviderProfile,
  isModelRefConfigured,
  modelLabelFor,
  PROVIDERS_ORDERED
} from '@shared/providers'
import { useI18n } from '../i18n'
import { modelProviderLabel } from '../i18n/display'
import { IconCheck, IconChevron, IconLayers, IconSearch, IconSettings } from './Icons'

const SHORTCUT_COUNT = 6
type ModelGroup = 'assistantDefault' | 'presets' | 'available'

function modelKey({ provider, profileId, model }: ModelRef): string {
  return JSON.stringify([provider, profileId, model])
}

function availableModels(llm: AppSettings['llm'], defaultModel: ModelRef, presets?: ModelRef[]) {
  const models = new Map<string, { ref: ModelRef; group: ModelGroup }>()
  const defaultKey = modelKey(defaultModel)
  const add = (ref: ModelRef, preset = false) => {
    const key = modelKey(ref)
    if (key !== defaultKey && !models.has(key) && isModelRefConfigured(llm.providers, ref)) {
      models.set(key, { ref, group: preset ? 'presets' : 'available' })
    }
  }

  for (const ref of presets ?? []) add(ref, true)
  add(llm.tiers.highTier)
  add(llm.tiers.fastTier)
  for (const provider of PROVIDERS_ORDERED) {
    const account = llm.providers[provider.id]
    if (!account?.enabled) continue
    for (const profileId of [undefined, ...Object.keys(account.profiles ?? {})]) {
      for (const model of effectiveModelIds(provider, getProviderProfile(account, profileId))) {
        add({ provider: provider.id, profileId, model })
      }
    }
  }
  return [...models.values()]
}

export function ChatModelPicker({
  llm, defaultModel, presets, value, onChange, onSettings
}: {
  llm: AppSettings['llm']
  defaultModel: ModelRef
  presets?: ModelRef[]
  value?: ModelRef
  onChange: (model?: ModelRef) => void
  onSettings: () => void
}): JSX.Element {
  const { t } = useI18n()
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [providerFilter, setProviderFilter] = useState('')
  const models = useMemo(() => availableModels(llm, defaultModel, presets), [llm, defaultModel, presets])
  const providers = new Set([defaultModel.provider, ...models.map(({ ref }) => ref.provider)])
  const activeRef = value ?? defaultModel
  const activeKey = modelKey(activeRef)
  const activeLabel = modelLabelFor(getProvider(activeRef.provider), activeRef.model) || t('chat.modelMenu.title')
  const filter = query.trim().toLocaleLowerCase()
  const rows = [{ ref: defaultModel, group: 'assistantDefault' as const }, ...models].flatMap(({ ref, group }) => {
    if (providerFilter && ref.provider !== providerFilter) return []
    const label = modelLabelFor(getProvider(ref.provider), ref.model) || t('chat.modelMenu.assistantDefault')
    const connection = modelProviderLabel(t, ref, llm.providers[ref.provider])
    const searchable = `${label} ${ref.model} ${connection} ${t(`chat.modelMenu.${group}`)}`.toLocaleLowerCase()
    return searchable.includes(filter) ? [{ ref, group, label, connection }] : []
  })

  useEffect(() => {
    if (!open) return
    search.current?.focus()
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const toggle = () => {
    if (!open) {
      setQuery('')
      setProviderFilter('')
    }
    setOpen(!open)
  }

  const choose = (row: (typeof rows)[number]) => onChange(row.group === 'assistantDefault' ? undefined : row.ref)

  return (
    <div className="chat-model-picker" ref={root} onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }} onKeyDown={(event) => {
      if (!open) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
      }
      if (event.key === 'Enter' && event.target === search.current && !event.nativeEvent.isComposing) {
        event.preventDefault()
        if (rows[0]) choose(rows[0])
      }
      if (event.ctrlKey && /^[1-6]$/.test(event.key)) {
        const row = rows[Number(event.key) - 1]
        if (row) {
          event.preventDefault()
          choose(row)
        }
      }
    }}>
      <button
        ref={trigger}
        type="button"
        className="chat-toggle-chip chat-model-trigger"
        aria-label={t('chat.modelMenu.trigger', { model: activeLabel })}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={t('chat.modelMenu.trigger', { model: activeLabel })}
        onClick={toggle}
      >
        <IconLayers size={13} />
        <span>{activeLabel}</span>
        <IconChevron size={12} className="chat-model-chevron" />
      </button>
      {open && (
        <div id={id} className="chat-model-menu" role="dialog" aria-label={t('chat.modelMenu.title')}>
          <div className="chat-model-filters">
            <label className="chat-model-search">
              <IconSearch size={15} />
              <input
                ref={search}
                type="search"
                aria-label={t('chat.modelMenu.search')}
                placeholder={t('chat.modelMenu.search')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <select aria-label={t('settings.provider')} value={providerFilter} onChange={(event) => setProviderFilter(event.target.value)}>
              <option value="">{t('chat.modelMenu.allProviders')}</option>
              {PROVIDERS_ORDERED.filter(({ id }) => providers.has(id)).map(({ id, label }) => (
                <option key={id} value={id}>{label}</option>
              ))}
            </select>
          </div>
          <div className="chat-model-results">
            {!rows.length && <p className="chat-model-empty" role="status">{t('chat.modelMenu.noResults')}</p>}
            {rows.map((row, index) => {
              const selected = modelKey(row.ref) === activeKey
              const showHeading = row.group !== rows[index - 1]?.group
              return (
                <div key={modelKey(row.ref)}>
                  {showHeading && <div className="chat-model-menu-label">{t(`chat.modelMenu.${row.group}`)}</div>}
                  <button
                    type="button"
                    className="chat-model-option"
                    aria-pressed={selected}
                    aria-keyshortcuts={index < SHORTCUT_COUNT ? `Control+${index + 1}` : undefined}
                    onClick={() => choose(row)}
                  >
                    <span className="chat-model-description" title={`${row.ref.model} · ${row.connection}`}>
                      <strong>{row.label}</strong>
                      <span className="hint">{row.connection}</span>
                    </span>
                    {index < SHORTCUT_COUNT && <kbd aria-hidden="true">Ctrl+{index + 1}</kbd>}
                    {selected && <IconCheck size={13} />}
                  </button>
                </div>
              )
            })}
          </div>
          <div className="chat-model-footer">
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => {
              setOpen(false)
              onSettings()
            }}>
              <IconSettings size={13} /> {t('chat.modelMenu.openFullSettings')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
