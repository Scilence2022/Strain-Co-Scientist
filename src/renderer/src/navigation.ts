import type { MessageKey } from './i18n'
import type { ViewKey } from './store/useStore'
import {
  IconBeaker, IconCampaigns, IconDashboard, IconDna, IconExperiment, IconExpert, IconGraph,
  IconLayers, IconLog, IconMap, IconMonitor, IconOverview, IconTarget, IconTournament
} from './components/Icons'

export interface Destination {
  key: ViewKey
  label: MessageKey
  icon: typeof IconDashboard
}

/**
 * Project-level shared modules (shared across all studies inside the active
 * Project). The host and the synthesis pathway are chosen here, once: every
 * study of the project shares them.
 */
export const projectNavigation: Destination[] = [
  { key: 'campaigns', label: 'common.projectInfo', icon: IconCampaigns },
  { key: 'hosts', label: 'common.hostSelection', icon: IconBeaker },
  { key: 'pathways', label: 'common.synthesisPathways', icon: IconGraph },
  { key: 'literature', label: 'literature.title', icon: IconOverview },
  { key: 'knowledge', label: 'knowledge.title', icon: IconLog },
  { key: 'strains-plasmids', label: 'navigation.strainsPlasmids', icon: IconDna }
]

export const projectStudiesDestination: Destination = { key: 'studies', label: 'studies.allStudies', icon: IconLayers }

/** Study-level DBTL workflow modules for the currently selected Study. */
export const studyWorkflowNavigation: Destination[] = [
  { key: 'dashboard', label: 'common.researchWorkbench', icon: IconDashboard },
  { key: 'literature-research', label: 'literature.step', icon: IconOverview },
  { key: 'designs', label: 'common.candidateDesigns', icon: IconTarget },
  { key: 'experiments', label: 'common.experimentsResults', icon: IconExperiment },
  { key: 'overview', label: 'common.engineeringRoadmap', icon: IconOverview },
  { key: 'expert', label: 'common.researchGuidance', icon: IconExpert }
]

/** Study-level analysis & monitoring modules (collapsible in the sidebar). */
export const studyAnalysisNavigation: Destination[] = [
  { key: 'monitor', label: 'navigation.researchMonitor', icon: IconMonitor },
  { key: 'tournament', label: 'navigation.designTournament', icon: IconTournament },
  { key: 'proximity', label: 'navigation.designSimilarityMap', icon: IconMap },
  { key: 'log', label: 'common.activityLog', icon: IconLog }
]

export const navigation: { label: MessageKey; items: Destination[] }[] = [
  { label: 'navigation.projectSection', items: projectNavigation },
  { label: 'sidebar.studies', items: [projectStudiesDestination] },
  { label: 'navigation.labWorkflow', items: studyWorkflowNavigation },
  { label: 'navigation.analysis', items: studyAnalysisNavigation }
]

export const destinations = navigation.flatMap((group) => group.items)
