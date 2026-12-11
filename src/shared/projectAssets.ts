import { z } from 'zod'

/**
 * Project-level strain and plasmid registries.
 *
 * A project keeps its own lists of the strains and plasmids its studies work
 * with. They are separate from a study's strain *lineage* (`StrainInstance`),
 * which analyses constructed genotypes inside one study: these records describe
 * the materials themselves — what they are and where they came from — and are
 * shared by every study in the project.
 *
 * Each record cites its source: either a study of the same project (research
 * produced it), or a custom origin that did not come from research, such as a
 * lab stock, a vendor, a colleague or a publication.
 */

const text = (max: number) => z.string().max(max)
const recordId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/, 'Invalid identifier')

export const projectAssetNotationLimits = { genotype: 2000, insert: 4000 } as const

export const projectAssetSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('study'),
    studyId: recordId,
    /** The design whose interventions the material realises, when applicable. */
    designId: recordId.optional(),
    /** The study's lineage node it was registered from, when applicable. */
    strainId: recordId.optional()
  }),
  z.object({
    kind: z.literal('custom'),
    origin: text(500).trim().min(1, 'Describe where this came from')
  })
])

export type ProjectAssetSource = z.infer<typeof projectAssetSourceSchema>

export interface ProjectStrain {
  id: string
  createdAt: number
  updatedAt: number
  name: string
  /** Host and background, e.g. "E. coli BL21(DE3)". */
  host?: string
  /** Genotype or relevant markers, e.g. "ΔldhA ΔpflB, kanR". */
  genotype?: string
  /** Ids of plasmids in this project's plasmid list that the strain carries. */
  plasmidIds: string[]
  source: ProjectAssetSource
  notes?: string
}

export interface Plasmid {
  id: string
  createdAt: number
  updatedAt: number
  name: string
  /** Backbone, e.g. "pET-28a", "pRSFDuet-1". */
  backbone?: string
  /** Selection marker, e.g. "kanR". */
  selectionMarker?: string
  /** Origin of replication, e.g. "pSC101", "ColE1". */
  originOfReplication?: string
  /** Insert / expressed genes or pathway. */
  insert?: string
  source: ProjectAssetSource
  notes?: string
}

export const projectStrainInputSchema = z.object({
  name: text(200).trim().min(1),
  host: text(300).optional(),
  genotype: text(projectAssetNotationLimits.genotype).optional(),
  plasmidIds: z.array(recordId).max(50),
  source: projectAssetSourceSchema,
  notes: text(4000).optional()
})

export const plasmidInputSchema = z.object({
  name: text(200).trim().min(1),
  backbone: text(200).optional(),
  selectionMarker: text(200).optional(),
  originOfReplication: text(200).optional(),
  insert: text(projectAssetNotationLimits.insert).optional(),
  source: projectAssetSourceSchema,
  notes: text(4000).optional()
})

export type ProjectStrainInput = z.infer<typeof projectStrainInputSchema>
export type PlasmidInput = z.infer<typeof plasmidInputSchema>
