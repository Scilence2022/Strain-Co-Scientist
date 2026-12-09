import type { Campaign, CampaignSnapshot, ResearchRound } from './domain'
import { engineeringScopeId } from './engineering'

/** Number of supervisor cycles already completed in the campaign's current engineering scope. */
export function scopeCyclesCompleted(snapshot: Pick<CampaignSnapshot, 'campaign' | 'statistics'>): number {
  const scopeId = engineeringScopeId(snapshot.campaign)
  return snapshot.statistics.filter((s) => s.engineeringScopeId === scopeId).length
}

/** The round still being executed (scheduled and not yet completed), if any. */
export function activeResearchRound(campaign: Campaign): ResearchRound | undefined {
  const last = campaign.researchRounds?.at(-1)
  if (!last || last.completedAt !== undefined) return undefined
  if (last.engineeringScopeId !== engineeringScopeId(campaign)) return undefined
  return last
}

export interface ResearchProgress {
  status: Campaign['status']
  completedCycles: number
  maxCycles: number
  remainingCycles: number
  activeRound?: ResearchRound & { cyclesDone: number }
  lastRound?: ResearchRound
}

/** Compact, UI- and prompt-friendly view of how far a study has progressed. */
export function researchProgress(snapshot: Pick<CampaignSnapshot, 'campaign' | 'statistics'>): ResearchProgress {
  const { campaign } = snapshot
  const completedCycles = scopeCyclesCompleted(snapshot)
  const maxCycles = campaign.computeBudget.maxCycles
  const round = activeResearchRound(campaign)
  return {
    status: campaign.status,
    completedCycles,
    maxCycles,
    remainingCycles: Math.max(0, maxCycles - completedCycles),
    ...(round
      ? {
          activeRound: {
            ...round,
            cyclesDone: Math.max(0, Math.min(round.requestedCycles, completedCycles - round.fromScopeCycle))
          }
        }
      : {}),
    ...(campaign.researchRounds?.length ? { lastRound: campaign.researchRounds.at(-1) } : {})
  }
}

export function formatResearchProgress(progress: ResearchProgress): string {
  const parts = [
    `status=${progress.status}`,
    `cycles completed=${progress.completedCycles}/${progress.maxCycles}`,
    `remaining budget=${progress.remainingCycles}`
  ]
  if (progress.activeRound) {
    const r = progress.activeRound
    parts.push(
      `active continuation round: ${r.cyclesDone}/${r.requestedCycles} cycles done${r.focus ? `, focus="${r.focus.slice(0, 200)}"` : ''}`
    )
  } else if (progress.lastRound?.completedAt) {
    parts.push(`last continuation round finished (${progress.lastRound.requestedCycles} cycles)`)
  }
  return parts.join(' | ')
}
