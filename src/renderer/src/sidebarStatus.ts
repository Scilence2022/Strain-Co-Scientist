import type { Campaign, CampaignSnapshot, Project } from '@shared/domain'
import { inEngineeringScope, selectedHost, selectedPathway } from '@shared/engineering'
import { literatureResearch, shouldReviewLiterature } from '@shared/literature'
import { currentBatch } from '@shared/resultNotebook'
import { usesPathwayWorkflow } from '@shared/studyResearch'
import type { Translate } from './i18n/locale'
import type { PlanningSuggestion, ViewKey } from './store/useStore'

export interface WorkspaceTaskIndicator {
  view: ViewKey
  campaignId?: string
  /** The project a project-level task (planning its engineering plan) runs for. */
  projectId?: string
  status: 'running' | 'failed'
  labelKey?: Parameters<Translate>[0]
  label?: string
  message?: string
}

export interface SidebarIndicatorInput {
  campaigns: Campaign[]
  projects: Project[]
  snapshot: CampaignSnapshot | null
  workspaceTasks: ReadonlyMap<string, WorkspaceTaskIndicator>
  /** Planning suggestions keyed by project id: the engineering plan is the project's. */
  planningSuggestions: Record<string, Partial<Record<'hosts' | 'pathways', PlanningSuggestion>> | undefined>
  t: Translate
}

export interface SidebarIndicators {
  /** Modules currently executing background work (no immediate user input needed). */
  running: Map<ViewKey, string[]>
  /** Modules that reached a stage requiring user review, decision, or intervention. */
  attention: Map<ViewKey, string[]>
  runningCount: number
}

function append(map: Map<ViewKey, string[]>, key: ViewKey, message: string): void {
  const existing = map.get(key)
  if (!existing) {
    map.set(key, [message])
  } else if (!existing.includes(message)) {
    existing.push(message)
  }
}

export function computeSidebarIndicators({
  campaigns,
  projects,
  snapshot,
  workspaceTasks,
  planningSuggestions,
  t
}: SidebarIndicatorInput): SidebarIndicators {
  const running = new Map<ViewKey, string[]>()
  const attention = new Map<ViewKey, string[]>()
  let runningCount = 0

  for (const campaign of campaigns) {
    if (campaign.status === 'running') {
      append(running, 'monitor', t('sidebar.researchRunning', { project: campaign.title }))
      runningCount++
    }
  }

  // Planning suggestions are made for a project: its plan is what its studies share.
  for (const project of projects) {
    const requests = planningSuggestions[project.id]
    for (const [stage, runningLabel, readyKey] of [
      ['hosts', t('sidebar.generatingHostSuggestions'), 'sidebar.attention.hostSuggestionsReady'],
      ['pathways', t('sidebar.generatingPathwaySuggestions'), 'sidebar.attention.pathwaySuggestionsReady']
    ] as const) {
      const suggestion = requests?.[stage]
      if (!suggestion) continue
      if (suggestion.status === 'running') {
        append(running, stage, t('sidebar.taskInProject', { task: runningLabel, project: project.title }))
        runningCount++
      } else if (suggestion.status === 'complete' && suggestion.addedIds.length > 0) {
        const resolved = stage === 'hosts' ? !!selectedHost(project) : !!selectedPathway(project)
        if (!resolved) {
          append(attention, stage, t('sidebar.taskInProject', { task: t(readyKey), project: project.title }))
        }
      } else if (suggestion.status === 'failed') {
        append(attention, stage, t('sidebar.taskInProject', { task: t('sidebar.attention.taskFailed'), project: project.title }))
      }
    }
  }

  for (const task of workspaceTasks.values()) {
    // A project-level task is reported for its project, a study-level one for its study.
    const owner = task.projectId
      ? projects.find((project) => project.id === task.projectId)?.title
      : campaigns.find((campaign) => campaign.id === task.campaignId)?.title
    const taskLabel = task.labelKey ? t(task.labelKey) : (task.label ?? '')
    if (task.status === 'running') {
      const label = owner ? t('sidebar.taskInProject', { task: taskLabel, project: owner }) : taskLabel
      append(running, task.view, label)
      runningCount++
    } else if (task.status === 'failed') {
      const detail = t('sidebar.attention.taskFailed')
      append(attention, task.view, owner ? t('sidebar.taskInProject', { task: detail, project: owner }) : detail)
    }
  }

  // Highlight the single current workflow milestone on the active project that needs user input.
  if (snapshot) {
    const { campaign } = snapshot
    const literature = usesPathwayWorkflow(campaign.researchType) ? literatureResearch(campaign) : undefined
    if (literature?.status === 'needs-host') {
      append(attention, 'hosts', t('sidebar.attention.chooseHost'))
    } else if (literature?.status === 'needs-pathway' && campaign.status !== 'running') {
      append(attention, 'pathways', t('sidebar.attention.choosePathway'))
    } else if (shouldReviewLiterature(snapshot)) {
      append(attention, 'literature-research', t('sidebar.attention.reviewLiterature'))
    } else {
      const queue = currentBatch(snapshot)
      const pendingExperiments = queue.filter(({ whole }) => !whole).length
      if (pendingExperiments > 0) {
        append(attention, 'experiments', t('sidebar.attention.recordResults', { count: pendingExperiments }))
      } else if (campaign.status === 'completed' || campaign.status === 'paused') {
        const scoped = snapshot.designs.filter((design) => inEngineeringScope(campaign, design))
        const candidates = scoped.filter((design) => design.status === 'active' || design.status === 'flagged')
        const scopedIds = new Set(scoped.map((design) => design.id))
        const recorded = snapshot.results.filter((result) => result.status === 'recorded' && scopedIds.has(result.designId))
        if (candidates.length > 0 && queue.length === 0 && recorded.length === 0) {
          append(attention, 'designs', t('sidebar.attention.reviewDesigns', { count: candidates.length }))
        }
      }
    }
  }

  return { running, attention, runningCount }
}
