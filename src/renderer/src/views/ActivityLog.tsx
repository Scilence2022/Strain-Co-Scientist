import { useI18n } from '../i18n'
import { useState } from 'react'
import { useStore } from '../store/useStore'
import { Empty } from '../components/ui'
import { IconLog } from '../components/Icons'

export function ActivityLog(): JSX.Element {
  const { t, time } = useI18n()
  const { snapshot } = useStore()
  const [agent, setAgent] = useState<string>('all')
  const [severity, setSeverity] = useState<string>('all')

  if (!snapshot) return <div className="page"><Empty icon={<IconLog size={36} />} title={t('common.noCampaignSelected')} /></div>

  let events = [...snapshot.events].reverse()
  if (agent !== 'all') events = events.filter((e) => e.agent === agent)
  if (severity !== 'all') events = events.filter((e) => e.severity === severity)

  const agents = Array.from(new Set(snapshot.events.map((e) => e.agent)))

  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 16 }}>
        <h2 style={{ fontSize: 'var(--fs-xl)' }}>{t('common.activityLog')}</h2>
        <span className="spacer" />
        <select aria-label={t('activity.agentFilter')} value={agent} onChange={(e) => setAgent(e.target.value)} style={{ width: 160 }}>
          <option value="all">{t('activity.allAgents')}</option>
          {agents.map((a) => (
            <option key={a} value={a}>{t(`agent.${a}`)}</option>
          ))}
        </select>
        <select aria-label={t('activity.severityFilter')} value={severity} onChange={(e) => setSeverity(e.target.value)} style={{ width: 140 }}>
          <option value="all">{t('activity.allLevels')}</option>
          <option value="info">{t('activity.info')}</option>
          <option value="success">{t('activity.success')}</option>
          <option value="warning">{t('activity.warning')}</option>
          <option value="error">{t('common.error')}</option>
        </select>
      </div>

      <div className="card">
        {events.length === 0 ? (
          <Empty title={t('activity.noEvents')} hint={t('activity.runTheCampaignToPopulateThe')} />
        ) : (
          <div className="scroll-y" style={{ maxHeight: 'calc(100vh - 220px)' }}>
            {events.map((e) => (
              <div key={e.id} className="feed-line">
                <span className="feed-time">{time(e.at)}</span>
                <span className="feed-agent">{t(`agent.${e.agent}`)}</span>
                <span className={`feed-msg ${e.severity}`}>{e.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
