import { useI18n } from '../i18n'
import { useStore } from '../store/useStore'

export function ProjectPicker(): JSX.Element {
  const { t } = useI18n()
  const { campaigns, selectedId, selectCampaign } = useStore()
  return (
    <label className="project-picker">
      <span>{t('topBar.currentResearchProject')}</span>
      <select
        value={selectedId ?? ''}
        disabled={!campaigns.length}
        title={campaigns.find((campaign) => campaign.id === selectedId)?.title}
        onChange={(event) => void selectCampaign(event.target.value || null)}
      >
        {!campaigns.length && <option value="">{t('topBar.noResearchProjectsYet')}</option>}
        {campaigns.map((campaign) => <option key={campaign.id} value={campaign.id}>{campaign.title}</option>)}
      </select>
    </label>
  )
}
