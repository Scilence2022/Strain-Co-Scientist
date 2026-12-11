import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { IconCheck, IconChevron, IconCopy } from './Icons'

export function AssetNotation({ value, label, name }: {
  value: string
  label: string
  name: string
}): JSX.Element {
  const { t } = useI18n()
  const id = useId()
  const notation = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const [feedback, setFeedback] = useState<'copied' | 'error' | null>(null)

  useLayoutEffect(() => {
    const element = notation.current
    if (!element || expanded) return
    const measure = () => setOverflowing(element.scrollHeight > element.clientHeight)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(element)
    return () => observer.disconnect()
  }, [value, expanded])

  useEffect(() => {
    if (!feedback) return
    const timeout = setTimeout(() => setFeedback(null), 2200)
    return () => clearTimeout(timeout)
  }, [feedback])

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback('copied')
    } catch {
      setFeedback('error')
    }
  }

  const copyLabel = t('assets.notationCopy', { label, name })
  return (
    <div className="asset-notation">
      <code id={id} ref={notation} className={`asset-notation-text${expanded ? '' : ' is-collapsed'}`}>{value}</code>
      <button type="button" className="btn btn-icon btn-ghost asset-notation-copy" title={copyLabel} aria-label={copyLabel} onClick={() => void copy()}>
        {feedback === 'copied' ? <IconCheck size={14} /> : <IconCopy size={14} />}
      </button>
      {(overflowing || expanded) && (
        <button
          type="button"
          className="text-button asset-notation-toggle"
          aria-controls={id}
          aria-expanded={expanded}
          aria-label={t(expanded ? 'assets.notationCollapseLabel' : 'assets.notationExpandLabel', { label, name })}
          onClick={() => setExpanded((current) => !current)}
        >
          <IconChevron size={12} /> {t(expanded ? 'assets.notationCollapse' : 'assets.notationExpand')}
        </button>
      )}
      <span role="status" className={feedback === 'error' ? 'asset-notation-error' : 'visually-hidden'}>
        {feedback === 'error' ? t('overview.copyFailed') : feedback === 'copied' ? t('overview.copied') : ''}
      </span>
    </div>
  )
}

export function AssetNotationEditor({ id, label, value, limit, hint, placeholder, onChange }: {
  id: string
  label: string
  value: string
  limit: number
  hint: string
  placeholder?: string
  onChange: (value: string) => void
}): JSX.Element {
  const { t, number } = useI18n()
  const overLimit = value.length > limit
  const count = { count: number(value.length), limit: number(limit) }
  return (
    <div className="field asset-notation-field">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        className="asset-notation-input"
        rows={4}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-describedby={`${id}-hint ${id}-count`}
        aria-invalid={overLimit || undefined}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
      />
      <div className="asset-notation-meta">
        <span id={`${id}-hint`} className="hint">{hint}</span>
        <span id={`${id}-count`} className={`hint asset-notation-count${overLimit ? ' is-invalid' : ''}`}>
          {t(overLimit ? 'assets.notationTooLong' : 'assets.notationCount', count)}
        </span>
      </div>
    </div>
  )
}
