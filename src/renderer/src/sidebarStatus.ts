import type { Campaign, CampaignSnapshot } from '@shared/domain'
import { inEngineeringScope, selectedHost, selectedPathway } from '@shared/engineering'
import { literatureResearch, shouldReviewLiterature } from '@shared/literature'
import { currentBatch } from '@shared/resultNotebook'
import type { Translate } from './i18n/locale'
import type { PlanningSuggestion, ViewKey } from './store/useStore'

export interface WorkspaceTaskIndicator {
  view: ViewKey
  campaignId?: string
  status: 'running' | 'failed'
  labelKey?: Parameters<Translate>[0]
  label?: string
  message?: string
}

export interface SidebarIndicatorInput {
  campaigns: Campaign[]
  snapshot: CampaignSnapshot | null
  workspaceTasks: ReadonlyMap<string, WorkspaceTaskIndicator>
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
    const requests = planningSuggestions[campaign.id]
    for (const [stage, runningLabel, readyKey] of [
      ['hosts', t('sidebar.generatingHostSuggestions'), 'sidebar.attention.hostSuggestionsReady'],
      ['pathways', t('sidebar.generatingPathwaySuggestions'), 'sidebar.attention.pathwaySuggestionsReady']
    ] as const) {
      const suggestion = requests?.[stage]
      if (!suggestion) continue
      if (suggestion.status === 'running') {
        append(running, stage, t('sidebar.taskInProject', { task: runningLabel, project: campaign.title }))
        runningCount++
      } else if (suggestion.status === 'complete' && suggestion.addedIds.length > 0) {
        const resolved = stage === 'hosts' ? !!selectedHost(campaign) : !!selectedPathway(campaign)
        if (!resolved) {
          append(attention, stage, t('sidebar.taskInProject', { task: t(readyKey), project: campaign.title }))
        }
      } else if (suggestion.status === 'failed') {
        append(attention, stage, t('sidebar.taskInProject', { task: t('sidebar.attention.taskFailed'), project: campaign.title }))
      }
    }
  }

  for (const task of workspaceTasks.values()) {
    const title = campaigns.find((campaign) => campaign.id === task.campaignId)?.title
    const taskLabel = task.labelKey ? t(task.labelKey) : (task.label ?? '')
    if (task.status === 'running') {
      const label = title ? t('sidebar.taskInProject', { task: taskLabel, project: title }) : taskLabel
      append(running, task.view, label)
      runningCount++
    } else if (task.status === 'failed') {
      const detail = t('sidebar.attention.taskFailed')
      append(attention, task.view, title ? t('sidebar.taskInProject', { task: detail, project: title }) : detail)
    }
  }

  // Highlight the single current workflow milestone on the active project that needs user input.
  if (snapshot) {
    const { campaign } = snapshot
    const literature = literatureResearch(campaign)
    if (literature.status === 'needs-host') {
      append(attention, 'hosts', t('sidebar.attention.chooseHost'))
    } else if (literature.status === 'needs-pathway' && campaign.status !== 'running') {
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
