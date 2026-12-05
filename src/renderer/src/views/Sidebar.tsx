import { useI18n } from '../i18n'
import { useStore, type ViewKey } from '../store/useStore'
import { navigation } from '../navigation'
import { ProjectPicker } from '../components/ProjectPicker'
import { IconSettings, IconSidePanel } from '../components/Icons'

export function Sidebar({ compact, onToggle }: { compact: boolean; onToggle: () => void }): JSX.Element {
  const { t, number } = useI18n()
  const { view, setView, snapshot, openDesign, campaigns, workspaceTasks, planningSuggestions } = useStore()

  const counts: Partial<Record<ViewKey, number>> = {
    designs: snapshot?.designs.filter((d) => d.status !== 'rejected').length,
    tournament: snapshot?.matches.length,
    experiments: snapshot?.results?.length,
    log: snapshot?.events.length
  }
  const activity = new Map<ViewKey, string[]>()
  let runningCount = 0
  for (const campaign of campaigns) {
    if (campaign.status !== 'running') continue
    const label = t('sidebar.researchRunning', { project: campaign.title })
    activity.set('monitor', [...(activity.get('monitor') ?? []), label])
    runningCount++
  }
  for (const campaign of campaigns) {
    const requests = planningSuggestions[campaign.id]
    for (const [stage, label] of [['hosts', t('sidebar.generatingHostSuggestions')], ['pathways', t('sidebar.generatingPathwaySuggestions')]] as const) {
      if (requests?.[stage]?.status !== 'running') continue
      activity.set(stage, [...(activity.get(stage) ?? []), t('sidebar.taskInProject', { task: label, project: campaign.title })])
      runningCount++
    }
  }
  for (const task of workspaceTasks.values()) {
    if (task.status !== 'running') continue
    const title = campaigns.find((campaign) => campaign.id === task.campaignId)?.title
    const taskLabel = task.labelKey ? t(task.labelKey) : task.label
    const label = title ? t('sidebar.taskInProject', { task: taskLabel, project: title }) : taskLabel
    activity.set(task.view, [...(activity.get(task.view) ?? []), label])
    runningCount++
  }

  const navigate = (next: ViewKey) => {
    openDesign(null)
    setView(next)
  }
  const toggleLabel = t(compact ? 'navigation.expandSidebar' : 'navigation.collapseSidebar')
  const taskSummary = t('sidebar.runningTasks', { count: runningCount })

  return (
    <aside id="research-sidebar" className={`sidebar${compact ? ' compact' : ''}`}>
      <div className="brand" title="Strain Co-Scientist">
        <div className="brand-mark"><Logo /></div>
        {!compact && <span className="brand-title">Strain Co-Scientist</span>}
      </div>
      {!compact && <ProjectPicker />}
      <nav className="nav" aria-label={t('navigation.mainNavigation')}>
        {navigation.map((group) => (
          <div className="nav-group" role="group" aria-label={t(group.label)} key={group.label}>
            {!compact && <div className="nav-section" aria-hidden="true">{t(group.label)}</div>}
            {group.items.map(({ key, label, icon: Icon }) => {
              const name = t(label)
              const count = counts[key]
              const running = activity.get(key)?.join('\n')
              const details = count ? `${name} (${number(count)})` : name
              return (
                <button
                  key={key}
                  type="button"
                  className="nav-item"
                  aria-current={view === key ? 'page' : undefined}
                  aria-label={details}
                  aria-description={running}
                  title={running ? `${details}\n${running}` : details}
                  onClick={() => navigate(key)}
                >
                  <span className="nav-symbol">
                    <Icon size={17} />
                    {running && <span className="nav-activity" />}
                  </span>
                  {!compact && <>
                    <span className="nav-label">{name}</span>
                    {!!count && <span className="nav-count">{number(count)}</span>}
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
            <span className="activity-dot" aria-hidden="true" />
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
            title={t('common.settings')}
            onClick={() => navigate('settings')}
          >
            <IconSettings size={17} />
            {!compact && <span className="nav-label">{t('common.settings')}</span>}
          </button>
          <button type="button" className="sidebar-toggle" aria-label={toggleLabel}
            title={toggleLabel} aria-expanded={!compact} aria-controls="research-sidebar" onClick={onToggle}>
            <IconSidePanel size={17} compact={compact} />
          </button>
        </div>
      </footer>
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
