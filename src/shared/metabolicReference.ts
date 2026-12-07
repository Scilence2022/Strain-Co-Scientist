import type { PathwayReaction } from './engineering'

export const METABOLIC_REFERENCE_PATHWAYS = [
  { id: 'map00010', title: 'Glycolysis' },
  { id: 'map00020', title: 'Citrate cycle (TCA)' }
] as const

export interface MetabolicSearchHit {
  id: string
  kind: 'pathway' | 'reaction' | 'enzyme'
  name: string
  subtitle?: string
}

export interface ReferenceReaction {
  id: string
  name: string
  definition: string
  equation: string
  ecNumbers: string[]
  url: string
  networkReaction: PathwayReaction
}

export type MetabolicReference =
  | {
    kind: 'enzyme'
    id: string
    name: string
    activity: string
    url: string
    rheaEquations?: string[]
    uniprotSummary?: string
  }
  | { kind: 'pathway' | 'reaction'; id: string; name: string; reactions: ReferenceReaction[]; url: string }
