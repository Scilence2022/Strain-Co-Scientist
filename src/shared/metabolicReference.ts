import type { PathwayReaction } from './engineering'

export const METABOLIC_REFERENCE_PATHWAYS = [
  { id: 'map00010', title: 'Glycolysis / Gluconeogenesis' },
  { id: 'map00020', title: 'Citrate cycle (TCA cycle)' },
  { id: 'map00030', title: 'Pentose phosphate pathway' },
  { id: 'map00620', title: 'Pyruvate metabolism' },
  { id: 'map00900', title: 'Terpenoid backbone biosynthesis' },
  { id: 'map00400', title: 'Phe, Tyr and Trp biosynthesis' },
  { id: 'map00061', title: 'Fatty acid biosynthesis' },
  { id: 'map00650', title: 'Butanoate metabolism' }
] as const

export type MetabolicSearchKind = 'pathway' | 'module' | 'reaction' | 'compound' | 'enzyme'

export interface MetabolicSearchHit {
  id: string
  kind: MetabolicSearchKind
  name: string
  subtitle?: string
}

export interface LinkedPathwayRef {
  id: string
  name: string
  kind: 'pathway' | 'module'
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
  | {
    kind: 'pathway' | 'module' | 'reaction' | 'compound'
    id: string
    name: string
    description?: string
    formula?: string
    linkedPathways?: LinkedPathwayRef[]
    totalReactions?: number
    reactions: ReferenceReaction[]
    url: string
  }
