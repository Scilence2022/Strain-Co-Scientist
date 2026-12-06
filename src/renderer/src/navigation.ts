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
      { key: 'campaigns', label: 'common.researchProjects', icon: IconCampaigns },
      { key: 'literature', label: 'literature.title', icon: IconOverview },
      { key: 'knowledge', label: 'knowledge.title', icon: IconLog }
    ]
  },
  {
    label: 'navigation.labWorkflow',
    items: [
      { key: 'hosts', label: 'common.hostSelection', icon: IconBeaker },
      { key: 'pathways', label: 'common.synthesisPathways', icon: IconGraph },
      { key: 'literature-research', label: 'literature.step', icon: IconOverview },
      { key: 'designs', label: 'common.candidateDesigns', icon: IconTarget },
      { key: 'experiments', label: 'common.experimentsResults', icon: IconExperiment },
      { key: 'overview', label: 'common.engineeringRoadmap', icon: IconOverview },
      { key: 'expert', label: 'common.researchGuidance', icon: IconExpert }
    ]
  },
  {
    label: 'navigation.analysis',
    items: [
      { key: 'monitor', label: 'navigation.researchMonitor', icon: IconMonitor },
      { key: 'tournament', label: 'navigation.designTournament', icon: IconTournament },
      { key: 'proximity', label: 'navigation.designSimilarityMap', icon: IconMap },
      { key: 'log', label: 'common.activityLog', icon: IconLog }
    ]
  }
]

export const destinations = navigation.flatMap((group) => group.items)
