import { useI18n } from '../i18n'
import { useStore } from '../store/useStore'
import { ProximityGraph } from '../components/ProximityGraph'
import { Empty } from '../components/ui'
import { IconGraph } from '../components/Icons'
import { useAiContext } from '../hooks/useAiContext'

export function ProximityView(): JSX.Element {
  const { t } = useI18n()
  const { snapshot, selectedDesignId, openDesign } = useStore()
  const activeCount = snapshot ? snapshot.designs.filter((d) => d.status === 'active' || d.status === 'flagged').length : 0
  const clusterCount = snapshot ? new Set(snapshot.designs.filter((d) => d.status === 'active' || d.status === 'flagged').map((d) => d.clusterId ?? 0)).size : 0
  useAiContext({
    summary: `${activeCount} active designs across ${clusterCount} cluster(s)`
  })
  if (!snapshot) return <div className="page"><Empty icon={<IconGraph size={36} />} title={t('common.noCampaignSelected')} /></div>

  const active = snapshot.designs.filter((d) => d.status === 'active' || d.status === 'flagged')
  const clusters = new Set(active.map((d) => d.clusterId ?? 0)).size

  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 16 }}>
        <h2 style={{ fontSize: 'var(--fs-xl)' }}>{t('navigation.designSimilarityMap')}</h2>
        <span className="spacer" />
        <span className="badge">{t('designs.designCount', { count: active.length })}</span>
        <span className="badge accent">{t('strategyMap.clusterCount', { count: clusters })}</span>
      </div>
      <div className="card pad-lg">
        <div className="faint" style={{ fontSize: 'var(--fs-sm)', marginBottom: 10 }}>{t('strategyMap.theProximityAgentGroupsRelatedDesigns')}</div>
        <ProximityGraph designs={active} selectedId={selectedDesignId} onSelect={openDesign} />
      </div>
    </div>
  )
}
