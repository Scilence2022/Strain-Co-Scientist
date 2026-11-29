import { create } from 'zustand'
import type { QuantPrediction, ResultOutcome } from '@shared/domain'

export interface ResultDraft {
  targetId: string
  outcome: ResultOutcome | ''
  metric: QuantPrediction['metric']
  measuredValue: string
  baselineValue: string
  unit: string
  replicates: string
  observations: string
  author: string
  runLabel: string
  strainLabel: string
  controlStrain: string
  assay: string
  samplingPoint: string
  conditions: string
}

// Drafts live only in this app window. Both entry points see the same edits.
export const useResultDrafts = create<{
  drafts: Record<string, ResultDraft>
  saving: Record<string, boolean>
}>(() => ({ drafts: {}, saving: {} }))

export function clearResultDraft(key: string): void {
  useResultDrafts.setState(({ drafts }) => {
    const next = { ...drafts }
    delete next[key]
    return { drafts: next }
  })
}
