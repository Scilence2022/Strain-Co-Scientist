import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../src/main/memory/Store'
import { ProjectAssets } from '../src/main/assets/ProjectAssets'
import { campaign, design } from './fixtures'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const cleanup: { dirs: string[]; stores: Store[] } = { dirs: [], stores: [] }

afterEach(async () => {
  for (const store of cleanup.stores.splice(0)) {
    await store.close()
  }
  for (const dir of cleanup.dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'scs-assets-'))
  cleanup.dirs.push(root)
  const store = new Store(root)
  cleanup.stores.push(store)
  const assets = new ProjectAssets(store)
  const project = await store.createProject({ title: 'Lysine Production', productTarget: 'L-lysine' })
  const other = await store.createProject({ title: 'Butanol', productTarget: 'n-butanol' })
  return { root, store, assets, project, other }
}

const custom = (origin: string) => ({ kind: 'custom' as const, origin })

describe('project strains & plasmids', () => {
  it('keeps separate strain and plasmid lists in the project folder, shared by its studies', async () => {
    const { store, assets, project, other } = await setup()
    const study = { ...campaign('study-1'), projectId: project.id, title: 'Phase 1' }
    store.upsertCampaign(study)
    await store.flush()

    expect(await assets.listStrains(project.id)).toEqual([])
    await assets.saveStrain(project.id, { name: '  SCU-01  ', host: 'E. coli BL21(DE3)', genotype: 'ΔldhA', plasmidIds: [], source: custom('Lab stock') })
    await assets.savePlasmid(project.id, { name: 'pLys-01', backbone: 'pET-28a', selectionMarker: 'kanR', source: custom('Addgene #12345') })
    expect(existsSync(join(project.folderPath, 'strains.json'))).toBe(true)
    expect(existsSync(join(project.folderPath, 'plasmids.json'))).toBe(true)

    // A study of the project resolves to the same lists.
    const [fromStudy, plasmids] = await Promise.all([assets.listStrains(study.id), assets.listPlasmids(study.id)])
    expect(fromStudy).toHaveLength(1)
    expect(fromStudy[0]).toMatchObject({ name: 'SCU-01', host: 'E. coli BL21(DE3)', genotype: 'ΔldhA', plasmidIds: [], source: custom('Lab stock') })
    expect(plasmids[0]).toMatchObject({ name: 'pLys-01', backbone: 'pET-28a', selectionMarker: 'kanR' })

    // Another project has its own, empty lists.
    expect(await assets.listStrains(other.id)).toEqual([])
    expect(await assets.listPlasmids(other.id)).toEqual([])
    expect(existsSync(join(other.folderPath, 'strains.json'))).toBe(false)
  })

  it('round-trips the registries through a store reload and edits a record in place', async () => {
    const { root, store, assets, project, other } = await setup()
    await assets.saveStrain(project.id, { name: 'SCU-01', plasmidIds: [], source: custom('Lab stock') })
    const plasmids = await assets.savePlasmid(project.id, { name: 'pLys-01', source: custom('Addgene #12345') })
    const plasmidId = plasmids[0].id
    await assets.saveStrain(other.id, { name: 'B-07', plasmidIds: [], source: custom('Vendor') })

    await store.close()
    cleanup.stores.splice(cleanup.stores.indexOf(store), 1)
    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    const reloaded = new ProjectAssets(reopened)
    expect((await reloaded.listStrains(project.id)).map(({ name }) => name)).toEqual(['SCU-01'])
    expect((await reloaded.listStrains(other.id)).map(({ name }) => name)).toEqual(['B-07'])

    const strain = (await reloaded.listStrains(project.id))[0]
    const saved = await reloaded.saveStrain(project.id, { name: 'SCU-01', plasmidIds: [plasmidId], source: custom('Lab stock') }, strain.id)
    expect(saved[0].id).toBe(strain.id)
    expect(saved[0].createdAt).toBe(strain.createdAt)
    expect(saved[0].plasmidIds).toEqual([plasmidId])
    expect(saved[0].updatedAt).toBeGreaterThanOrEqual(strain.updatedAt)
    await expect(reloaded.saveStrain(project.id, { name: 'X', plasmidIds: [], source: custom('Lab stock') }, 'unknown-id')).rejects.toThrow('Strain not found')
  })

  it('links a record to the study, design or strain record it came from, and validates the citation', async () => {
    const { store, assets, project, other } = await setup()
    const study = { ...campaign('study-1'), projectId: project.id, title: 'Phase 1' }
    store.upsertCampaign(study)
    store.upsertCampaign({ ...campaign('study-2'), projectId: project.id, title: 'Phase 2' })
    store.upsertDesign({ ...design('design-1', 'study-1'), title: 'Knock out ldhA' })
    store.upsertStrain({
      id: 'strain-node-1', campaignId: 'study-1', label: 'SCS-01', designId: 'design-1', appliedEdits: [], genotypeSummary: 'ΔldhA', createdAt: 1
    })
    store.upsertCampaign({ ...campaign('foreign'), projectId: other.id, title: 'Butanol study' })

    await assets.saveStrain(project.id, {
      name: 'SCS-01', genotype: 'ΔldhA', plasmidIds: [],
      source: { kind: 'study', studyId: 'study-1', designId: 'design-1', strainId: 'strain-node-1' }
    })
    expect((await assets.listStrains(project.id))[0].source).toEqual({
      kind: 'study', studyId: 'study-1', designId: 'design-1', strainId: 'strain-node-1'
    })

    const strain = { name: 'Bad', plasmidIds: [] }
    await expect(assets.saveStrain(project.id, { ...strain, source: { kind: 'study', studyId: 'foreign' } })).rejects.toThrow('Source study not found in this project')
    await expect(assets.saveStrain(project.id, { ...strain, source: { kind: 'study', studyId: 'missing' } })).rejects.toThrow('Source study not found in this project')
    await expect(assets.saveStrain(project.id, { ...strain, source: { kind: 'study', studyId: 'study-1', designId: 'nope' } })).rejects.toThrow('Source design not found')
    await expect(assets.saveStrain(project.id, { ...strain, source: { kind: 'study', studyId: 'study-1', strainId: 'nope' } })).rejects.toThrow('Source strain record not found')
    // A design belongs to one study: citing it from a sibling study does not count.
    await expect(assets.saveStrain(project.id, { ...strain, source: { kind: 'study', studyId: 'study-2', designId: 'design-1' } })).rejects.toThrow('Source design not found')
    await expect(assets.savePlasmid(project.id, { name: 'pBad', source: { kind: 'study', studyId: 'foreign', designId: 'design-1' } })).rejects.toThrow('Source study not found in this project')
    expect(await assets.listStrains(project.id)).toHaveLength(1)
    expect(await assets.listPlasmids(project.id)).toEqual([])
  })

  it('lets a record keep citing a study that was deleted, but never lets a new record cite it', async () => {
    const { store, assets, project } = await setup()
    const study = { ...campaign('study-1'), projectId: project.id, title: 'Phase 1' }
    store.upsertCampaign(study)
    const source = { kind: 'study' as const, studyId: 'study-1' }
    const [strain] = await assets.saveStrain(project.id, { name: 'SCS-01', plasmidIds: [], source })
    await store.deleteCampaign('study-1')

    // Editing the surviving record keeps its provenance.
    const edited = await assets.saveStrain(project.id, { name: 'SCU-01', notes: 'Kept in the -80 °C stock', plasmidIds: [], source }, strain.id)
    expect(edited[0].source).toEqual(source)
    // But the deleted study is no longer a valid source for anything else.
    await expect(assets.saveStrain(project.id, { name: 'New', plasmidIds: [], source })).rejects.toThrow('Source study not found in this project')
    await expect(assets.saveStrain(project.id, { name: 'SCS-01', plasmidIds: [], source: { ...source, designId: 'design-9' } }, strain.id)).rejects.toThrow('Source study not found in this project')
  })

  it('requires a carried plasmid to be in the project and detaches a removed plasmid from its carriers', async () => {
    const { assets, project, other } = await setup()
    await expect(assets.saveStrain(project.id, { name: 'SCU-01', plasmidIds: ['missing'], source: custom('Lab stock') })).rejects.toThrow('Plasmid not found in this project')
    const plasmids = await assets.savePlasmid(project.id, { name: 'pLys-01', source: custom('Addgene #12345') })
    const pLys = plasmids[0].id
    const kept = (await assets.savePlasmid(project.id, { name: 'pKeep', source: custom('Lab stock') }))[0].id
    await assets.savePlasmid(other.id, { name: 'pOther', source: custom('Vendor') })

    await assets.saveStrain(project.id, { name: 'Carrier A', plasmidIds: [pLys, kept], source: custom('Lab stock') })
    await assets.saveStrain(project.id, { name: 'Carrier B', plasmidIds: [pLys], source: custom('Lab stock') })
    await assets.saveStrain(project.id, { name: 'No plasmids', plasmidIds: [], source: custom('Lab stock') })
    await assets.saveStrain(project.id, { name: 'Plain host', plasmidIds: [], source: custom('Lab stock') })

    await assets.removePlasmid(project.id, pLys)
    expect((await assets.listPlasmids(project.id)).map(({ name }) => name)).toEqual(['pKeep'])
    expect((await assets.listStrains(project.id)).map(({ name, plasmidIds }) => [name, plasmidIds])).toEqual([
      ['Plain host', []],
      ['No plasmids', []],
      ['Carrier B', []],
      ['Carrier A', [kept]]
    ])
    // The other project is untouched, and removing an unknown plasmid is harmless.
    expect((await assets.listPlasmids(other.id)).map(({ name }) => name)).toEqual(['pOther'])
    expect(await assets.removePlasmid(project.id, 'missing')).toHaveLength(1)
    expect(await assets.removeStrain(project.id, 'missing')).toHaveLength(4)
  })
})
