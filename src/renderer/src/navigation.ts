import type { MessageKey } from './i18n'
import type { ViewKey } from './store/useStore'
import {
  IconBeaker, IconCampaigns, IconDashboard, IconExperiment, IconExpert, IconGraph,
  IconLog, IconMap, IconMonitor, IconOverview, IconTarget, IconTournament
} from './components/Icons'

interface Destination {
  key: ViewKey
  label: MessageKey
  icon: typeof IconDashboard
}

export const navigation: { label: MessageKey; items: Destination[] }[] = [
  {
    label: 'navigation.workspace',
    items: [
      { key: 'dashboard', label: 'common.researchWorkbench', icon: IconDashboard },
      { key: 'campaigns', label: 'common.researchProjects', icon: IconCampaigns }
    ]
  },
  {
    label: 'navigation.labWorkflow',
    items: [
      { key: 'hosts', label: 'common.hostSelection', icon: IconBeaker },
      { key: 'pathways', label: 'common.metabolicPathways', icon: IconGraph },
      { key: 'designs', label: 'common.metabolicTargets', icon: IconTarget },
      { key: 'experiments', label: 'common.experimentsResults', icon: IconExperiment },
      { key: 'overview', label: 'common.engineeringRoadmap', icon: IconOverview },
      { key: 'expert', label: 'common.scientistInput', icon: IconExpert }
    ]
  },
  {
    label: 'navigation.analysis',
    items: [
      { key: 'monitor', label: 'navigation.researchMonitor', icon: IconMonitor },
      { key: 'tournament', label: 'navigation.aiComparisons', icon: IconTournament },
      { key: 'proximity', label: 'navigation.strategyMap', icon: IconMap },
      { key: 'log', label: 'common.activityLog', icon: IconLog }
    ]
  }
]

export const destinations = navigation.flatMap((group) => group.items)
