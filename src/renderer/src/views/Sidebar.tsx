import { useEffect, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { useStore, type ViewKey } from '../store/useStore'
import { destinations, navigation } from '../navigation'
import { computeSidebarIndicators } from '../sidebarStatus'
import { ProjectPicker } from '../components/ProjectPicker'
import { IconSettings, IconSidePanel } from '../components/Icons'

export function Sidebar({ compact, onToggle }: { compact: boolean; onToggle: () => void }): JSX.Element {
  const { t, number } = useI18n()
  const [tip, setTip] = useState<{ key: ViewKey; position: CSSProperties } | null>(null)

  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTip(null)
    }
    const reset = () => setTip(null)
    window.addEventListener('keydown', dismiss)
    window.addEventListener('resize', reset)
    return () => {
      window.removeEventListener('keydown', dismiss)
      window.removeEventListener('resize', reset)
    }
  }, [])

  const { view, setView, snapshot, openDesign, campaigns, workspaceTasks, planningSuggestions } = useStore()

  const counts: Partial<Record<ViewKey, number>> = {
    designs: snapshot?.designs.filter((d) => d.status !== 'rejected').length,
    tournament: snapshot?.matches.length,
    experiments: snapshot?.results?.length,
    log: snapshot?.events.length
  }

  const { running: activity, attention, runningCount } = computeSidebarIndicators({
    campaigns,
    snapshot,
    workspaceTasks,
    planningSuggestions,
    t
  })

  const purpose = (key: ViewKey) => t(`sidebar.purpose.${key}`)
  const showTip = (key: ViewKey, button: HTMLButtonElement) => {
    const buttonRect = button.getBoundingClientRect()
    const sidebar = button.closest('.sidebar')
    if (!sidebar) return
    const left = sidebar.getBoundingClientRect().right + 6
    const position = buttonRect.top < window.innerHeight / 2
      ? { left, top: buttonRect.top }
      : { left, bottom: window.innerHeight - buttonRect.bottom }
    setTip({ key, position })
  }
  const tipProps = (key: ViewKey) => ({
    'aria-description': [purpose(key), ...(activity.get(key) ?? []), ...(attention.get(key) ?? [])].join(' '),
    onPointerEnter: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType !== 'touch') showTip(key, event.currentTarget)
    },
    onPointerLeave: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (!event.currentTarget.matches(':focus-visible')) setTip(null)
    },
    onFocus: (event: React.FocusEvent<HTMLButtonElement>) => {
      if (event.currentTarget.matches(':focus-visible')) showTip(key, event.currentTarget)
    },
    onBlur: () => setTip(null)
  })

  const navigate = (next: ViewKey) => {
    setTip(null)
    openDesign(null)
    setView(next)
  }
  const toggleLabel = t(compact ? 'navigation.expandSidebar' : 'navigation.collapseSidebar')
  const taskSummary = t('sidebar.runningTasks', { count: runningCount })

  const tipLabel = tip?.key === 'settings' ? 'common.settings'
    : destinations.find((item) => item.key === tip?.key)?.label

  const settingsRunning = activity.has('settings')
  const settingsAttention = attention.has('settings')

  return (
    <aside id="research-sidebar" className={`sidebar${compact ? ' compact' : ''}`}>
      <div className="brand" title="Strain Co-Scientist">
        <div className="brand-mark"><Logo /></div>
        {!compact && <span className="brand-title">Strain Co-Scientist</span>}
      </div>
      {!compact && <ProjectPicker />}
      <nav className="nav" aria-label={t('navigation.mainNavigation')} onScroll={() => setTip(null)}>
        {navigation.map((group) => (
          <div className="nav-group" role="group" aria-label={t(group.label)} key={group.label}>
            {!compact && <div className="nav-section" aria-hidden="true">{t(group.label)}</div>}
            {group.items.map(({ key, label, icon: Icon }) => {
              const name = t(label)
              const count = counts[key]
              const isRunning = activity.has(key)
              const needsAttention = !isRunning && attention.has(key)
              const details = count ? `${name} (${number(count)})` : name
              return (
                <button
                  key={key}
                  type="button"
                  className="nav-item"
                  aria-current={view === key ? 'page' : undefined}
                  aria-label={details}
                  {...tipProps(key)}
                  onClick={() => navigate(key)}
                >
                  <span className="nav-symbol">
                    <Icon size={17} />
                    {compact && isRunning && <span className="nav-spinner nav-symbol-indicator" aria-hidden="true" />}
                    {compact && needsAttention && <span className="nav-attention nav-symbol-indicator" aria-hidden="true" />}
                  </span>
                  {!compact && <>
                    <span className="nav-label">{name}</span>
                    {(!!count || isRunning || needsAttention) && (
                      <span className="nav-trailing">
                        {!!count && <span className="nav-count">{number(count)}</span>}
                        {isRunning && <span className="nav-spinner" aria-hidden="true" />}
                        {needsAttention && <span className="nav-attention" aria-hidden="true" />}
                      </span>
                    )}
                  </>}
                </button>
              )
            })}
          </div>
        ))}
      </nav>
      <footer className="sidebar-footer">
        <div className="sidebar-activity" role="status" title={runningCount ? taskSummary : undefined}>
          {runningCount > 0 && <>
            <span className="nav-spinner" aria-hidden="true" />
            {compact && <span aria-hidden="true">{number(runningCount)}</span>}
            <span className={compact ? 'visually-hidden' : undefined}>{taskSummary}</span>
          </>}
        </div>
        <div className="sidebar-actions">
          <button
            type="button"
            className="nav-item"
            aria-current={view === 'settings' ? 'page' : undefined}
            aria-label={t('common.settings')}
            {...tipProps('settings')}
            onClick={() => navigate('settings')}
          >
            <span className="nav-symbol">
              <IconSettings size={17} />
              {compact && settingsRunning && <span className="nav-spinner nav-symbol-indicator" aria-hidden="true" />}
              {compact && !settingsRunning && settingsAttention && <span className="nav-attention nav-symbol-indicator" aria-hidden="true" />}
            </span>
            {!compact && <>
              <span className="nav-label">{t('common.settings')}</span>
              {(settingsRunning || settingsAttention) && (
                <span className="nav-trailing">
                  {settingsRunning && <span className="nav-spinner" aria-hidden="true" />}
                  {!settingsRunning && settingsAttention && <span className="nav-attention" aria-hidden="true" />}
                </span>
              )}
            </>}
          </button>
          <button type="button" className="sidebar-toggle" aria-label={toggleLabel}
            title={toggleLabel} aria-expanded={!compact} aria-controls="research-sidebar" onClick={onToggle}>
            <IconSidePanel size={17} compact={compact} />
          </button>
        </div>
      </footer>
      {tip && tipLabel && createPortal(
        <div className="sidebar-tip" style={tip.position} aria-hidden="true" role="tooltip">
          <strong>{t(tipLabel)}</strong>
          <div>{purpose(tip.key)}</div>
          {activity.get(tip.key)?.map((task, index) => (
            <div className="sidebar-tip-activity" key={`run-${index}`}>{task}</div>
          ))}
          {attention.get(tip.key)?.map((note, index) => (
            <div className="sidebar-tip-attention" key={`attn-${index}`}>{note}</div>
          ))}
        </div>,
        document.body
      )}
    </aside>
  )
}

function Logo(): JSX.Element {
  return (
    <svg aria-hidden="true" className="brand-logo" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.5" />
      {/* upturned mouth → smile */}
      <path
        d="M8 13.5c1.6 2.5 6.4 2.5 8 0"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="9" cy="9.5" r="1.4" fill="currentColor" />
      <circle cx="15" cy="9.5" r="1.4" fill="currentColor" />
    </svg>
  )
}
