import { projectIdOf } from '@shared/studyTree'
import type {
  Plasmid,
  PlasmidInput,
  ProjectAssetSource,
  ProjectStrain,
  ProjectStrainInput
} from '@shared/projectAssets'
import type { Store } from '../memory/Store'
import { readJson } from '../knowledge/KnowledgeEntries'
import { genId } from '../util/id'

const STRAINS_FILE = 'strains.json'
const PLASMIDS_FILE = 'plasmids.json'

const optional = (value: string | undefined): string | undefined => value?.trim() || undefined

/**
 * Project-level strain and plasmid registries, kept as `strains.json` and
 * `plasmids.json` at the root of the project folder so they travel with it
 * (attach elsewhere, unlink, backup) and are shared by every study inside.
 *
 * Records that came out of one of the project's studies cite it as their
 * source. The citation is kept even after that study is deleted — provenance
 * is not rewritten — but a deleted study can never be cited by a new record.
 */
export class ProjectAssets {
  constructor(
    private readonly store: Store,
    private readonly onChanged?: (projectId: string) => void
  ) {}

  listStrains(id: string): Promise<ProjectStrain[]> {
    return this.store.withProjectFile(id, (directory) => readJson<ProjectStrain>(directory, STRAINS_FILE))
  }

  listPlasmids(id: string): Promise<Plasmid[]> {
    return this.store.withProjectFile(id, (directory) => readJson<Plasmid>(directory, PLASMIDS_FILE))
  }

  /** Create a strain, or replace the one with `strainId` keeping its creation time. */
  async saveStrain(id: string, input: ProjectStrainInput, strainId?: string): Promise<ProjectStrain[]> {
    const projectId = this.store.resolveProjectId(id)
    return this.store.withProjectFile(projectId, async (directory, write) => {
      const current = await readJson<ProjectStrain>(directory, STRAINS_FILE)
      const index = current.findIndex(({ id }) => id === strainId)
      if (strainId && index < 0) throw new Error('Strain not found')
      this.assertSource(projectId, input.source, current[index]?.source)
      if (input.plasmidIds.length) {
        const plasmids = await readJson<Plasmid>(directory, PLASMIDS_FILE)
        if (input.plasmidIds.some((id) => !plasmids.some((plasmid) => plasmid.id === id))) {
          throw new Error('Plasmid not found in this project')
        }
      }
      const now = Date.now()
      const next: ProjectStrain = {
        id: strainId ?? genId(12),
        createdAt: current[index]?.createdAt ?? now,
        updatedAt: now,
        name: input.name.trim(),
        ...(input.host?.trim() ? { host: input.host.trim() } : {}),
        ...(input.genotype?.trim() ? { genotype: input.genotype.trim() } : {}),
        plasmidIds: [...new Set(input.plasmidIds)],
        source: input.source,
        ...(input.notes?.trim() ? { notes: input.notes.trim() } : {})
      }
      if (index >= 0) current[index] = next
      else current.unshift(next)
      await write(STRAINS_FILE, current)
      this.onChanged?.(projectId)
      return current
    })
  }

  async removeStrain(id: string, strainId: string): Promise<ProjectStrain[]> {
    const projectId = this.store.resolveProjectId(id)
    return this.store.withProjectFile(projectId, async (directory, write) => {
      const current = await readJson<ProjectStrain>(directory, STRAINS_FILE)
      const next = current.filter(({ id }) => id !== strainId)
      if (next.length !== current.length) {
        await write(STRAINS_FILE, next)
        this.onChanged?.(projectId)
      }
      return next
    })
  }

  /** Create a plasmid, or replace the one with `plasmidId` keeping its creation time. */
  async savePlasmid(id: string, input: PlasmidInput, plasmidId?: string): Promise<Plasmid[]> {
    const projectId = this.store.resolveProjectId(id)
    return this.store.withProjectFile(projectId, async (directory, write) => {
      const current = await readJson<Plasmid>(directory, PLASMIDS_FILE)
      const index = current.findIndex(({ id }) => id === plasmidId)
      if (plasmidId && index < 0) throw new Error('Plasmid not found')
      this.assertSource(projectId, input.source, current[index]?.source)
      const now = Date.now()
      const next: Plasmid = {
        id: plasmidId ?? genId(12),
        createdAt: current[index]?.createdAt ?? now,
        updatedAt: now,
        name: input.name.trim(),
        ...(input.backbone?.trim() ? { backbone: input.backbone.trim() } : {}),
        ...(input.selectionMarker?.trim() ? { selectionMarker: input.selectionMarker.trim() } : {}),
        ...(input.originOfReplication?.trim() ? { originOfReplication: input.originOfReplication.trim() } : {}),
        ...(input.insert?.trim() ? { insert: input.insert.trim() } : {}),
        source: input.source,
        ...(input.notes?.trim() ? { notes: input.notes.trim() } : {})
      }
      if (index >= 0) current[index] = next
      else current.unshift(next)
      await write(PLASMIDS_FILE, current)
      this.onChanged?.(projectId)
      return current
    })
  }

  /** Remove a plasmid and detach it from every strain that carried it. */
  async removePlasmid(id: string, plasmidId: string): Promise<Plasmid[]> {
    const projectId = this.store.resolveProjectId(id)
    return this.store.withProjectFile(projectId, async (directory, write) => {
      const current = await readJson<Plasmid>(directory, PLASMIDS_FILE)
      const next = current.filter(({ id }) => id !== plasmidId)
      if (next.length !== current.length) await write(PLASMIDS_FILE, next)
      const strains = await readJson<ProjectStrain>(directory, STRAINS_FILE)
      const carriers = strains.filter(({ plasmidIds }) => plasmidIds.includes(plasmidId))
      if (carriers.length) {
        await write(STRAINS_FILE, strains.map((strain) =>
          strain.plasmidIds.includes(plasmidId)
            ? { ...strain, plasmidIds: strain.plasmidIds.filter((id) => id !== plasmidId) }
            : strain
        ))
      }
      if (next.length !== current.length || carriers.length) this.onChanged?.(projectId)
      return next
    })
  }

  /**
   * A study source must cite a study of the same project, and a design or
   * lineage node it names must exist in that study. The one exception is a
   * record whose citation was valid when made and whose study was deleted
   * since: it may keep that exact citation, nothing more.
   */
  private assertSource(projectId: string, source: ProjectAssetSource, previous?: ProjectAssetSource): void {
    if (source.kind !== 'study') return
    const sameStudy = previous?.kind === 'study' && previous.studyId === source.studyId
    const unchanged = (field: 'designId' | 'strainId'): boolean =>
      sameStudy && previous?.kind === 'study' && previous[field] === source[field]
    const study = this.store.getCampaign(source.studyId)
    if (!study || projectIdOf(study) !== projectId) {
      if (sameStudy && unchanged('designId') && unchanged('strainId')) return
      throw new Error('Source study not found in this project')
    }
    const snapshot = this.store.getSnapshot(source.studyId)
    if (source.designId && !snapshot?.designs.some(({ id }) => id === source.designId) && !unchanged('designId')) {
      throw new Error('Source design not found in that study')
    }
    if (source.strainId && !snapshot?.strains?.some(({ id }) => id === source.strainId) && !unchanged('strainId')) {
      throw new Error('Source strain record not found in that study')
    }
  }
}
