import { useI18n } from '../i18n'
import { useStore, type ViewKey } from '../store/useStore'
import { NAV } from '../App'
import { IconSettings } from '../components/Icons'

export function Sidebar(): JSX.Element {
  const { t } = useI18n()
  const { view, setView, snapshot, openDesign, campaigns, workspaceTasks, planningSuggestions } = useStore()

  const counts: Partial<Record<string, number>> = {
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

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">
          <Logo />
          <div>
            <div className="brand-title">Strain Co-Scientist</div>
          </div>
        </div>
        <div className="brand-sub">{t('sidebar.rationalStrainEngineering')}</div>
      </div>
      <nav className="nav">
        {NAV.map((item, index) => {
          const Icon = item.icon
          const count = counts[item.key]
          const running = activity.get(item.key)?.join('\n')
          return (
            <div key={item.key}>
              {(index === 0 || NAV[index - 1].group !== item.group) && (
                <div className="nav-section">{t(item.group)}</div>
              )}
              <button
                type="button"
                aria-current={view === item.key ? 'page' : undefined}
                aria-description={running}
                title={running}
                className={`nav-item ${view === item.key ? 'active' : ''}`}
                onClick={() => {
                  openDesign(null)
                  setView(item.key)
                }}
              >
                <Icon size={16} />
                <span>{t(item.label)}</span>
                {running && <span className="nav-activity" aria-hidden="true" />}
                {typeof count === 'number' && count > 0 && (
                  <span className="nav-count">{count}</span>
                )}
              </button>
            </div>
          )
        })}
      </nav>
      <button
        className={`nav-item ${view === 'settings' ? 'active' : ''}`}
        style={{
          margin: '0 8px',
          borderTop: '1px solid var(--border-subtle)',
          borderRadius: 0,
          paddingTop: 10
        }}
        onClick={() => {
          openDesign(null)
          setView('settings')
        }}
      >
        <IconSettings size={16} />
        <span>{t('common.settings')}</span>
      </button>
      <div className="sidebar-footer">
        <div className="sidebar-activity" role="status">
          {runningCount > 0 && t('sidebar.runningTasks', { count: runningCount })}
        </div>
        {runningCount === 0 && t('sidebar.designBuildTestLearn')}
      </div>
    </aside>
  )
}

function Logo(): JSX.Element {
  return (
    <svg className="brand-logo" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="10" stroke="var(--accent)" strokeWidth="1.5" />
      {/* upturned mouth → smile */}
      <path
        d="M8 13.5c1.6 2.5 6.4 2.5 8 0"
        stroke="var(--accent-strong)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="9" cy="9.5" r="1.4" fill="var(--accent-strong)" />
      <circle cx="15" cy="9.5" r="1.4" fill="var(--accent-strong)" />
    </svg>
  )
}
