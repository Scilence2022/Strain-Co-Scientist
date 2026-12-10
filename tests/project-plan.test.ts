import { existsSync, promises as fs, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Engine } from '../src/main/engine/Engine'
import { KnowledgeEntries } from '../src/main/knowledge/KnowledgeEntries'
import type { LLMClient } from '../src/main/llm'
import { importProjectArchive, serializeProjectArchive } from '../src/main/memory/ProjectArchive'
import { SqliteStorage } from '../src/main/memory/SqliteStorage'
import { Store } from '../src/main/memory/Store'
import { LiteratureLibrary } from '../src/main/reference/LiteratureLibrary'
import type { Campaign, Project } from '../src/shared/domain'
import {
  availablePathways,
  effectiveHost,
  hostKey,
  selectedPathway,
  type EngineeringPlan,
  type HostOption,
  type PathwayDraft,
  type PathwayOption
} from '../src/shared/engineering'
import type { CreateCampaignInput, EngineEvent } from '../src/shared/ipc'
import { literatureResearch, type LiteratureResearchStatus } from '../src/shared/literature'
import { adoptPlan, hasPlan, mirrorPlan, planFields, readPlan, samePlan } from '../src/shared/projectPlan'
import { campaign, deferred, design, snapshot } from './fixtures'

const state = vi.hoisted(() => ({
  runs: [] as { cancelled: boolean; resolve: (result: 'paused' | 'completed' | 'stopped') => void }[],
  /** What the model answers to a planning request. A promise keeps the request in flight. */
  answer: null as ((prompt: string) => string | Promise<string>) | null,
  asked: [] as string[]
}))

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../src/main/engine/Supervisor', () => ({
  Supervisor: class {
    job: (typeof state.runs)[number] | undefined
    cancelled = false
    run() {
      return new Promise<'completed' | 'paused' | 'stopped'>((resolve) => {
        this.job = { cancelled: this.cancelled, resolve }
        state.runs.push(this.job)
      })
    }
    cancel() { this.cancelled = true; if (this.job) this.job.cancelled = true }
  }
}))
vi.mock('../src/main/llm', async (load) => ({
  ...await load<typeof import('../src/main/llm')>(),
  createLLMClient: (): LLMClient => ({
    complete: async (request) => {
      state.asked.push(request.prompt)
      return { text: (await state.answer?.(request.prompt)) ?? '', usage: { inputTokens: 0, outputTokens: 0 }, model: 'test' }
    },
    ping: async () => 'test'
  })
}))

const active: { engine: Engine; root: string }[] = []
const cleanup: { dirs: string[]; stores: Store[] } = { dirs: [], stores: [] }

async function makeRoot(prefix = 'strain-plan-'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  cleanup.dirs.push(root)
  return root
}

/** A project that has decided nothing yet: the plan is drawn up for the project, not for a study. */
async function setup() {
  const root = await makeRoot()
  const events: EngineEvent[] = []
  const engine = new Engine((event) => events.push(structuredClone(event)), root)
  active.push({ engine, root })
  state.answer = null
  state.asked.length = 0
  const project = await engine.createProject({ title: 'Lysine', productTarget: 'L-lysine' })
  return { engine, events, project, root }
}

/** Shut an engine down on its root and open a fresh one there, leaving that one to be cleaned up. */
async function reopen(engine: Engine, root: string): Promise<Engine> {
  await engine.shutdown()
  const reopened = new Engine(() => {}, root)
  active[active.findIndex((item) => item.engine === engine)].engine = reopened
  return reopened
}

afterEach(async () => {
  for (const job of state.runs) job.resolve('paused')
  for (const { engine, root } of active.splice(0)) {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true })
  }
  state.runs.length = 0
  for (const store of cleanup.stores.splice(0)) await store.close()
  for (const dir of cleanup.dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

// -- Fixtures ---------------------------------------------------------------

const hostOption = (id: string, preset: HostOption['host']['preset']): HostOption => ({
  id, host: { preset }, rationale: 'Grows well on cheap sugar', limitations: 'Phage risk', source: 'scientist'
})
const pathwayOption = (id: string, host: string, title: string): PathwayOption => ({
  id, hostKey: host, title, summary: `Route to the product: ${title}`, evidence: 'unknown', limitations: 'Not validated', source: 'scientist'
})
const draft = (title: string): PathwayDraft => ({ title, summary: 'Route concept', evidence: 'unknown', limitations: 'Open questions' })

const ECOLI = hostKey({ preset: 'ecoli' })
const YEAST = hostKey({ preset: 'scerevisiae' })
const routeA = pathwayOption('p-ecoli-a', ECOLI, 'Diaminopimelate route')
const routeB = pathwayOption('p-ecoli-b', ECOLI, 'Aminoadipate bypass')
const yeastRoute = pathwayOption('p-yeast-a', YEAST, 'Homocitrate route')

const PARSED = { restatedGoal: 'Parsed goal', focusAreas: [], derivedConstraints: [], evaluationRubric: '', parsedAt: 1 }

/** A study as a build before the plan moved up to the project saved it: carrying the plan itself. */
function savedStudy(
  id: string,
  projectId: string,
  title: string,
  updatedAt: number,
  engineering?: EngineeringPlan,
  research?: Record<string, LiteratureResearchStatus>
): Campaign {
  return {
    ...campaign(id),
    projectId,
    title,
    updatedAt,
    ...(engineering ? { engineering: structuredClone(engineering) } : {}),
    ...(research ? { literatureResearchByPathway: research } : {})
  }
}

/** A project folder as a build before the plan moved up to the project wrote it: a manifest with no plan, each study carrying its own. */
async function writeLegacyProject(root: string, id: string, title: string, studies: Campaign[]): Promise<string> {
  const folder = join(root, 'projects', id)
  const registry = join(root, 'projects.json')
  const manifest = { id, createdAt: 1, updatedAt: 2, title, productTarget: title, folderPath: folder }
  await mkdir(join(folder, 'studies'), { recursive: true })
  await writeFile(join(folder, 'project.json'), JSON.stringify(manifest))
  await writeFile(registry, JSON.stringify([
    ...(existsSync(registry) ? (JSON.parse(readFileSync(registry, 'utf8')) as { id: string }[]) : []),
    manifest
  ]))
  for (const study of studies) {
    const dir = join(folder, 'studies', `study-${study.id}`)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'study.json'), JSON.stringify({ ...snapshot(study.id), campaign: study }))
  }
  return folder
}

const studyOf = (engine: Engine, id: string): Campaign => engine.getSnapshot(id)!.campaign
const projectOf = (engine: Engine, id: string): Project => engine.listProjects().find((project) => project.id === id)!
const projectEvents = (events: EngineEvent[]): Project[] => events.flatMap((event) => (event.kind === 'project-upsert' ? [event.project] : []))
const upserts = (events: EngineEvent[]): string[] => events.flatMap((event) => (event.kind === 'campaign-upsert' ? [event.campaignId] : []))

/** The plan a study is kept on: its project's, compared the way the Store compares copies. */
function expectSharesPlan(engine: Engine, studyId: string, projectId: string): void {
  expect(samePlan(studyOf(engine, studyId), projectOf(engine, projectId))).toBe(true)
}

/** A minimal brief for a new study. It names no host or pathway: the project's plan applies. */
function brief(projectId: string, title: string, extra: Partial<CreateCampaignInput> = {}): CreateCampaignInput {
  const { id: _id, createdAt, updatedAt, status, host, researchPlan, engineering, literatureResearchByPathway, studyFolderName, ...input } = campaign()
  return { ...input, projectId, title, ...extra }
}

/** A study's goal as the supervisor leaves it parsed, written the way a run writes the Store. */
function withParsedGoal(engine: Engine, id: string): void {
  (engine as unknown as { store: Store }).store.upsertCampaign({ ...studyOf(engine, id), researchPlan: PARSED })
}

describe('adoptPlan, mirrorPlan and readPlan', () => {
  it('gives a project the plan of the study that decided most recently, keeping every candidate', () => {
    const older = savedStudy('older', 'p', 'Round 1', 100, {
      hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA, routeB], selectedHostId: 'h-ecoli', selectedPathwayId: routeA.id
    }, { [routeA.id]: 'completed' })
    const newer = savedStudy('newer', 'p', 'Round 2', 200, {
      hosts: [hostOption('h-yeast', 'scerevisiae')], pathways: [yeastRoute, { ...yeastRoute, id: 'p-yeast-again' }],
      selectedHostId: 'h-yeast', selectedPathwayId: yeastRoute.id
    }, { [yeastRoute.id]: 'deferred' })
    const newest = savedStudy('newest', 'p', 'Round 3', 300, {
      hosts: [hostOption('h-ecoli-again', 'ecoli'), hostOption('h-bsub', 'bsubtilis')], pathways: [routeA]
    }, { 'p-listed-no-more': 'completed' })

    // The newest study listed candidates but decided nothing, so the one before it decides.
    expect(adoptPlan([older, newest, newer])).toEqual({
      host: { preset: 'agnostic' },
      engineering: {
        hosts: [hostOption('h-yeast', 'scerevisiae'), hostOption('h-ecoli-again', 'ecoli'), hostOption('h-bsub', 'bsubtilis')],
        pathways: [yeastRoute, routeA, routeB],
        selectedHostId: 'h-yeast',
        selectedPathwayId: yeastRoute.id
      },
      literatureResearchByPathway: { [routeA.id]: 'completed', [yeastRoute.id]: 'deferred' }
    })
    // Reading the plan off the studies changes none of them.
    expect(older.host).toEqual({ preset: 'agnostic' })
    expect(newest.engineering?.pathways).toHaveLength(1)
  })

  it('takes over nothing the project already decided', () => {
    const study = savedStudy('s', 'p', 'S', 1, {
      hosts: [hostOption('h-yeast', 'scerevisiae')], pathways: [yeastRoute], selectedHostId: 'h-yeast', selectedPathwayId: yeastRoute.id
    })
    expect(adoptPlan([study], { engineering: { hosts: [], pathways: [] } })).toBeUndefined()
    // A project that only lacks a plan keeps the host given in its own brief.
    expect(adoptPlan([study], { host: { preset: 'ecoli' } })).toEqual({ host: { preset: 'ecoli' }, engineering: study.engineering })
  })

  it('keeps what the deciding study selected when a duplicate of it is listed first', () => {
    const firstListing = pathwayOption('p-first', YEAST, 'Homocitrate route')
    const chosenPath = { ...yeastRoute, id: 'p-chosen', summary: 'The route as the study refined it' }
    const firstHost = hostOption('h-model', 'ecoli')
    const chosenHost = { ...hostOption('h-scientist', 'ecoli'), rationale: 'Chosen by hand' }
    const study = savedStudy('s', 'p', 'S', 1, {
      hosts: [firstHost, chosenHost, hostOption('h-yeast', 'scerevisiae')],
      pathways: [firstListing, chosenPath],
      selectedHostId: chosenHost.id,
      selectedPathwayId: chosenPath.id
    })
    // A design is scoped to the selected ids, so they come through the merge.
    const plan = adoptPlan([study])!
    expect(plan.engineering?.selectedHostId).toBe(chosenHost.id)
    expect(plan.engineering?.selectedPathwayId).toBe(chosenPath.id)
    expect(plan.engineering?.pathways.map((pathway) => pathway.id)).toEqual([firstListing.id, chosenPath.id])
    expect(plan.engineering?.hosts.map((option) => option.id)).toEqual([firstHost.id, chosenHost.id, 'h-yeast'])
  })

  it('falls back to the host given in the most recent brief when no study planned anything', () => {
    const agnostic = { ...campaign('old'), updatedAt: 100 }
    const ecoli = { ...campaign('mid'), updatedAt: 200, host: { preset: 'ecoli' as const } }
    const yeast = { ...campaign('new'), updatedAt: 300, host: { preset: 'scerevisiae' as const } }
    expect(adoptPlan([ecoli, agnostic, yeast])).toEqual({ host: { preset: 'scerevisiae' } })
    expect(adoptPlan([ecoli], { host: { preset: 'cglutamicum' } })).toBeUndefined()
    expect(adoptPlan([agnostic])).toBeUndefined()
    expect(adoptPlan([])).toBeUndefined()
  })

  it('puts a study on the project’s plan, leaves it alone when it carries it, and keeps its own copy', () => {
    const engineering: EngineeringPlan = {
      hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA], selectedHostId: 'h-ecoli', selectedPathwayId: routeA.id
    }
    const study = savedStudy('s', 'p', 'S', 1, { hosts: [], pathways: [yeastRoute] })
    const research = { [routeA.id]: 'completed' as const }
    expect(mirrorPlan(study, { host: { preset: 'ecoli' }, engineering, literatureResearchByPathway: research })).toBe(true)
    expect(planFields(study)).toEqual({ host: { preset: 'ecoli' }, engineering, literatureResearchByPathway: research })
    // The copy is the study's own: a later edit of the plan does not reach it.
    expect(study.engineering).not.toBe(engineering)
    expect(study.engineering?.hosts[0]).not.toBe(engineering.hosts[0])
    // Carrying the plan already, with the research recorded in another order.
    expect(mirrorPlan(study, { host: { preset: 'ecoli' }, engineering, literatureResearchByPathway: research })).toBe(false)

    // What the project dropped is dropped from the study as well.
    expect(mirrorPlan(study, { host: { preset: 'ecoli' }, engineering: { hosts: [], pathways: [] } })).toBe(true)
    expect(study.engineering).toEqual({ hosts: [], pathways: [] })
    expect(study.literatureResearchByPathway).toBeUndefined()

    // A project that has planned nothing leaves its studies alone.
    const own = savedStudy('own', 'p', 'Own', 1, { hosts: [], pathways: [yeastRoute] })
    expect(mirrorPlan(own, {})).toBe(false)
    expect(own.engineering).toEqual({ hosts: [], pathways: [yeastRoute] })
    expect(hasPlan({})).toBe(false)
    expect(hasPlan({ host: { preset: 'agnostic' } })).toBe(true)
  })

  it('compares plans by content and reads only well-formed plan fields', () => {
    expect(samePlan({}, { host: { preset: 'agnostic' } })).toBe(true)
    expect(samePlan(
      { literatureResearchByPathway: { a: 'completed', b: 'deferred' } },
      { literatureResearchByPathway: { b: 'deferred', a: 'completed' } }
    )).toBe(true)
    expect(samePlan(
      { engineering: { hosts: [], pathways: [routeA], selectedPathwayId: routeA.id } },
      { engineering: { hosts: [], pathways: [routeB] } }
    )).toBe(false)

    // The order keys and entries were written in is not part of the plan, so a
    // study is not rewritten for it.
    const ordered: EngineeringPlan = {
      hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA], selectedHostId: 'h-ecoli', selectedPathwayId: routeA.id
    }
    const written = {
      host: { preset: 'ecoli' as const },
      engineering: { selectedPathwayId: routeA.id, pathways: [routeA], selectedHostId: 'h-ecoli', hosts: ordered.hosts },
      literatureResearchByPathway: { b: 'completed' as const, a: 'deferred' as const }
    }
    const alike = {
      host: { preset: 'ecoli' as const }, engineering: ordered,
      literatureResearchByPathway: { a: 'deferred' as const, b: 'completed' as const }
    }
    expect(samePlan(written, alike)).toBe(true)
    expect(mirrorPlan({ ...savedStudy('s', 'p', 'S', 1), ...written }, alike)).toBe(false)

    expect(readPlan(undefined)).toEqual({})
    const plan = {
      host: { preset: 'ecoli' as const }, engineering: { hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA] },
      literatureResearchByPathway: { [routeA.id]: 'completed' as const }
    }
    expect(readPlan(plan)).toEqual(plan)
    expect(readPlan({
      host: 'E. coli', engineering: { hosts: [] }, literatureResearchByPathway: { [routeA.id]: 'maybe' }
    } as unknown as Partial<Project>)).toEqual({})
  })
})

describe('one engineering plan per project (Store)', () => {
  it('takes the plan of the first study written into it that has one, and keeps every study on it', async () => {
    const root = await makeRoot()
    const store = new Store(root)
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Lysine', productTarget: 'L-lysine' })
    const other = await store.createProject({ title: 'Butanol', productTarget: 'n-butanol' })
    const engineering: EngineeringPlan = {
      hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA, routeB], selectedHostId: 'h-ecoli', selectedPathwayId: routeA.id
    }
    const plan = { host: { preset: 'ecoli' as const }, engineering, literatureResearchByPathway: { [routeA.id]: 'completed' as const } }

    // Nothing decided, nothing to share: a study without a plan adds nothing.
    store.upsertCampaign({ ...campaign('empty'), projectId: project.id })
    expect(hasPlan(store.getProject(project.id)!)).toBe(false)

    // The first study that brings a plan hands it to the project, and to the studies already in it.
    store.upsertCampaign({ ...campaign('seed'), projectId: project.id, ...plan })
    expect(planFields(store.getProject(project.id)!)).toEqual(plan)
    expect(planFields(store.getCampaign('empty')!)).toEqual(plan)

    // From then on a study written with a plan of its own, stale or foreign, is put on the project's plan.
    const foreign: EngineeringPlan = {
      hosts: [hostOption('h-yeast', 'scerevisiae')], pathways: [yeastRoute], selectedHostId: 'h-yeast', selectedPathwayId: yeastRoute.id
    }
    expect(planFields(store.upsertCampaign({ ...campaign('stale'), projectId: project.id, engineering: foreign }))).toEqual(plan)
    expect(planFields(store.upsertCampaign({ ...campaign('bare'), projectId: project.id }))).toEqual(plan)
    for (const id of ['empty', 'seed', 'stale', 'bare']) expect(planFields(store.getCampaign(id)!)).toEqual(plan)

    // Another project keeps a plan of its own.
    store.upsertCampaign({ ...campaign('elsewhere'), projectId: other.id, engineering: foreign })
    expect(store.getProject(other.id)?.engineering).toEqual(foreign)
    expect(planFields(store.getProject(project.id)!)).toEqual(plan)
  })

  it('saves the plan with the project and copies it into each study', async () => {
    const root = await makeRoot()
    const store = new Store(root)
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Lysine', productTarget: 'L-lysine' })
    const study = store.upsertCampaign({ ...campaign('study'), projectId: project.id, researchPlan: PARSED })
    const engineering: EngineeringPlan = {
      hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA, routeB], selectedHostId: 'h-ecoli', selectedPathwayId: routeA.id
    }

    const saved = await store.saveProjectPlan(project.id, { engineering }, () => {})
    expect(saved.project.updatedAt).toBeGreaterThan(project.updatedAt)
    expect(saved.project.engineering).toEqual(engineering)
    expect(saved.studies.map((item) => item.id)).toEqual(['study'])
    expect(saved.studies[0].researchPlan).toEqual(PARSED)
    expect(store.getCampaign('study')!.updatedAt).toBe(study.updatedAt)

    // `touchStudy` runs on each study before it takes the new plan.
    await store.saveProjectPlan(project.id, { engineering: { ...engineering, selectedPathwayId: routeB.id } }, (item) => {
      item.researchPlan = undefined
    })
    expect(store.getCampaign('study')!.researchPlan).toBeUndefined()
    expect(store.getCampaign('study')!.engineering?.selectedPathwayId).toBe(routeB.id)

    // A field the new plan leaves out is removed, not left behind from the old one.
    await store.saveProjectPlan(project.id, { host: { preset: 'ecoli' } })
    expect(planFields(store.getProject(project.id)!)).toEqual({ host: { preset: 'ecoli' } })
    expect(planFields(store.getCampaign('study')!)).toEqual({ host: { preset: 'ecoli' } })
  })

  it('takes over the plan of a study that predates projects, and shares it with studies added later', async () => {
    const root = await makeRoot()
    const engineering: EngineeringPlan = {
      hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA, routeB], selectedHostId: 'h-ecoli', selectedPathwayId: routeA.id
    }
    const snap = snapshot('legacy1')
    snap.campaign.engineering = structuredClone(engineering)
    await mkdir(join(root, 'campaigns', 'legacy1'), { recursive: true })
    await writeFile(join(root, 'campaigns', 'legacy1', 'snapshot.json'), JSON.stringify(snap))

    const store = new Store(root)
    cleanup.stores.push(store)
    // The study is its own project, which now holds the plan.
    expect(store.getProject('legacy1')?.engineering).toEqual(engineering)
    expect(store.upsertCampaign({ ...campaign('added'), projectId: 'legacy1' }).engineering).toEqual(engineering)
    // A project without a folder of its own keeps the plan where its studies find it.
    await store.saveProjectPlan('legacy1', { engineering: { ...engineering, selectedPathwayId: routeB.id } })
    expect(store.getCampaign('added')!.engineering?.selectedPathwayId).toBe(routeB.id)

    await store.close()
    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.getProject('legacy1')?.engineering).toEqual({ ...engineering, selectedPathwayId: routeB.id })
    for (const id of ['legacy1', 'added']) {
      expect(reopened.getCampaign(id)!.engineering).toEqual(reopened.getProject('legacy1')?.engineering)
    }
  })

  it('takes over the plans of a folder saved before the plan moved up to the project when it is opened', async () => {
    const source = await makeRoot()
    const folder = await writeLegacyProject(source, 'legacy-lysine', 'Lysine', [
      savedStudy('older', 'legacy-lysine', 'Round 1', 100, {
        hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA, routeB], selectedHostId: 'h-ecoli', selectedPathwayId: routeA.id
      }, { [routeA.id]: 'completed' }),
      savedStudy('newer', 'legacy-lysine', 'Round 2', 200, {
        hosts: [hostOption('h-yeast', 'scerevisiae')], pathways: [yeastRoute], selectedHostId: 'h-yeast', selectedPathwayId: yeastRoute.id
      })
    ])
    const root = await makeRoot()
    const store = new Store(root)
    cleanup.stores.push(store)

    const { project, studiesLoaded } = await store.attachProjectFolder(folder)
    const engineering = {
      hosts: [hostOption('h-yeast', 'scerevisiae'), hostOption('h-ecoli', 'ecoli')],
      pathways: [yeastRoute, routeA, routeB],
      selectedHostId: 'h-yeast',
      selectedPathwayId: yeastRoute.id
    }
    expect(studiesLoaded).toBe(2)
    expect(project.engineering).toEqual(engineering)
    expect(project.literatureResearchByPathway).toEqual({ [routeA.id]: 'completed' })
    // The manifest written on attach is already complete, and the studies already follow it.
    expect(planFields(JSON.parse(await readFile(join(folder, 'project.json'), 'utf8')))).toEqual(planFields(project))
    for (const id of ['older', 'newer']) expect(planFields(store.getCampaign(id)!)).toEqual(planFields(project))

    await store.close()
    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.getProject(project.id)?.engineering).toEqual(engineering)
    expect(reopened.getCampaign('older')!.engineering).toEqual(engineering)
  })

  it('makes an imported archive its own project, carrying the plan it was saved with', async () => {
    const root = await makeRoot()
    const store = new Store(root)
    cleanup.stores.push(store)
    const knowledge = new KnowledgeEntries(store)
    const literature = new LiteratureLibrary(store)
    const engineering: EngineeringPlan = {
      hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA], selectedHostId: 'h-ecoli', selectedPathwayId: routeA.id
    }
    store.upsertCampaign({
      ...campaign('orig1'), title: 'Lycopene study', engineering, literatureResearchByPathway: { [routeA.id]: 'completed' }
    })
    await store.flush()
    const { contents } = await serializeProjectArchive(store, knowledge, literature, 'orig1')
    const { campaign: copy } = await importProjectArchive(store, knowledge, literature, contents)

    const plan = { host: { preset: 'agnostic' as const }, engineering, literatureResearchByPathway: { [routeA.id]: 'completed' as const } }
    expect(copy.projectId).toBe(copy.id)
    expect(planFields(store.getProject(copy.id)!)).toEqual(plan)
    expect(planFields(store.getCampaign(copy.id)!)).toEqual(plan)
    // Importing the same archive again makes another project, on the same plan.
    const { campaign: again } = await importProjectArchive(store, knowledge, literature, contents)
    expect(again.projectId).not.toBe(copy.projectId)
    expect(store.getProject(again.projectId!)?.engineering).toEqual(engineering)

    await store.close()
    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.getProject(copy.id)?.engineering).toEqual(engineering)
  })

  it('does not show a plan that could not be written to the project folder', async () => {
    const root = await makeRoot()
    const store = new Store(root)
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Lysine', productTarget: 'L-lysine' })
    store.upsertCampaign({ ...campaign('study'), projectId: project.id })
    const manifest = join(project.folderPath, 'project.json')
    const original = await readFile(manifest, 'utf8')
    const engineering: EngineeringPlan = { hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA], selectedHostId: 'h-ecoli' }
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('Disk is full'))

    await expect(store.saveProjectPlan(project.id, { engineering })).rejects.toThrow('Disk is full')
    expect(store.getProject(project.id)).toEqual(project)
    expect(store.getCampaign('study')?.engineering).toBeUndefined()
    expect(await readFile(manifest, 'utf8')).toBe(original)

    const moved = join(root, 'moved-project')
    await rename(project.folderPath, moved)
    try {
      await expect(store.saveProjectPlan(project.id, { engineering })).rejects.toThrow('folder is unavailable')
      expect(store.getProject(project.id)).toEqual(project)
      expect(store.getCampaign('study')?.engineering).toBeUndefined()
    } finally {
      await rename(moved, project.folderPath)
    }
  })

  it('keeps a saved plan when the index and registry behind it cannot be updated', async () => {
    const root = await makeRoot()
    const store = new Store(root)
    cleanup.stores.push(store)
    const project = await store.createProject({ title: 'Lysine', productTarget: 'L-lysine' })
    store.upsertCampaign({ ...campaign('study'), projectId: project.id })
    const registry = join(root, 'projects.json')
    const engineering: EngineeringPlan = { hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA], selectedHostId: 'h-ecoli' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(SqliteStorage.prototype, 'upsertProject').mockImplementationOnce(() => { throw new Error('Index unavailable') })
    const originalRename = fs.rename.bind(fs)
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === registry) throw new Error('Registry unavailable')
      await originalRename(from, to)
    })

    const saved = await store.saveProjectPlan(project.id, { engineering })
    expect(saved.project.engineering).toEqual(engineering)
    expect(planFields(JSON.parse(await readFile(join(project.folderPath, 'project.json'), 'utf8')))).toEqual({ engineering })
    expect(store.getCampaign('study')?.engineering).toEqual(engineering)
    expect(warn).toHaveBeenCalledWith('Project metadata saved, but the local registry could not be updated', expect.any(Error))

    await store.close()
    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.getProject(project.id)?.engineering).toEqual(engineering)
    expect(reopened.getCampaign('study')?.engineering).toEqual(engineering)
  })
})

describe('one engineering plan per project (Engine)', () => {
  it('gives every study the plan decided for its project, whether it existed by then or not', async () => {
    const { engine, project } = await setup()
    // A project with no study yet can already decide.
    await engine.updateEngineeringPlan(project.id, { action: 'set-host', host: { preset: 'cglutamicum' } })
    await engine.updateEngineeringPlan(project.id, { action: 'add-pathway', pathway: draft('Native route'), select: true })

    const first = engine.createCampaign(brief(project.id, 'Round 1'))
    const second = engine.createCampaign(brief(project.id, 'Round 2'))
    const child = engine.createCampaign(brief(project.id, 'Round 2a', { parentStudyId: second.id, inheritParentContext: false }))
    for (const created of [first, second, child]) {
      expectSharesPlan(engine, created.id, project.id)
      expect(effectiveHost(studyOf(engine, created.id))).toEqual({ preset: 'cglutamicum' })
      expect(selectedPathway(studyOf(engine, created.id))?.title).toBe('Native route')
    }
    // A new study starts with nothing left to choose: only the literature on its pathway.
    expect(literatureResearch(studyOf(engine, second.id)).status).toBe('pending')
  })

  it('brings every study of the project in line with a change of plan, and nothing outside it', async () => {
    const { engine, events, project } = await setup()
    const a = engine.createCampaign(brief(project.id, 'A'))
    const b = engine.createCampaign(brief(project.id, 'B', { parentStudyId: a.id }))
    const other = await engine.createProject({ title: 'Butanol', productTarget: 'n-butanol' })
    const outsider = engine.createCampaign(brief(other.id, 'Outsider'))
    await engine.updateEngineeringPlan(project.id, { action: 'set-host', host: { preset: 'ecoli' } })
    for (const title of ['Route one', 'Route two']) {
      await engine.updateEngineeringPlan(project.id, { action: 'add-pathway', pathway: draft(title) })
    }
    for (const id of [a.id, b.id, outsider.id]) withParsedGoal(engine, id)
    const stamped = new Map([a, b, outsider].map((item): [string, number] => [item.id, studyOf(engine, item.id).updatedAt]))

    // Listing one more candidate decides nothing new, so the goals stay parsed.
    await engine.updateEngineeringPlan(b.id, {
      action: 'add-host-option', select: false,
      option: { host: { preset: 'scerevisiae' }, rationale: 'r', limitations: 'l', source: 'scientist' }
    })
    expect(studyOf(engine, a.id).researchPlan).toEqual(PARSED)

    // Choosing a pathway does: every study of the project drops what it derived from the old selection.
    const [, two] = availablePathways(studyOf(engine, a.id))
    events.length = 0
    const updated = await engine.updateEngineeringPlan(a.id, { action: 'select-pathway', optionId: two.id })
    expect(updated.engineering?.selectedPathwayId).toBe(two.id)
    expect(projectEvents(events)).toHaveLength(1)
    expect(projectEvents(events)[0].engineering?.selectedPathwayId).toBe(two.id)
    expect([...upserts(events)].sort()).toEqual([a.id, b.id].sort())
    for (const id of [a.id, b.id]) {
      expect(selectedPathway(studyOf(engine, id))?.id).toBe(two.id)
      expect(studyOf(engine, id).researchPlan).toBeUndefined()
      // The study itself was not edited, so the tree does not reorder around a decision of the project.
      expect(studyOf(engine, id).updatedAt).toBe(stamped.get(id))
      expect(engine.getSnapshot(id)!.events.at(-1)?.message).toBe("Scientist updated the engineering plan shared by the project's studies")
    }
    expect(studyOf(engine, outsider.id).researchPlan).toEqual(PARSED)
    expect(studyOf(engine, outsider.id).engineering).toBeUndefined()
  })

  it('keeps the plan when the studies that brought it in are deleted', async () => {
    const { engine, project } = await setup()
    const a = engine.createCampaign(brief(project.id, 'A'))
    const b = engine.createCampaign(brief(project.id, 'B'))
    await engine.updateEngineeringPlan(a.id, { action: 'set-host', host: { preset: 'ecoli' } })
    await engine.updateEngineeringPlan(project.id, { action: 'add-pathway', pathway: draft('Route one'), select: true })

    await engine.deleteCampaign(a.id)
    expect(effectiveHost(projectOf(engine, project.id))).toEqual({ preset: 'ecoli' })
    expectSharesPlan(engine, b.id, project.id)
    // With its last study gone the project still holds the plan for the next one.
    await engine.deleteCampaign(b.id)
    expect(engine.listCampaigns()).toEqual([])
    const next = engine.createCampaign(brief(project.id, 'Round 2'))
    expectSharesPlan(engine, next.id, project.id)
    expect(selectedPathway(studyOf(engine, next.id))?.title).toBe('Route one')
  })

  it('records literature research on the pathway, once for the whole project', async () => {
    const { engine, project } = await setup()
    const a = engine.createCampaign(brief(project.id, 'A'))
    const b = engine.createCampaign(brief(project.id, 'B'))
    await engine.updateEngineeringPlan(project.id, { action: 'set-host', host: { preset: 'ecoli' } })
    await engine.updateEngineeringPlan(a.id, { action: 'add-pathway', pathway: draft('Route one') })
    await engine.updateEngineeringPlan(project.id, { action: 'add-pathway', pathway: draft('Route two') })
    const [one] = availablePathways(studyOf(engine, a.id))

    await expect(engine.setLiteratureResearchStatus(b.id, one.id, 'completed')).rejects.toThrow('confirm the current pathway')
    await engine.updateEngineeringPlan(b.id, { action: 'select-pathway', optionId: one.id })
    await engine.setLiteratureResearchStatus(b.id, one.id, 'completed')
    expect(projectOf(engine, project.id).literatureResearchByPathway).toEqual({ [one.id]: 'completed' })
    for (const id of [a.id, b.id]) {
      expect(literatureResearch(studyOf(engine, id))).toMatchObject({ status: 'completed', pathway: { id: one.id } })
    }
  })

  it('refuses a change of plan while a study of the project runs, and takes it once that study has paused', async () => {
    const { engine, project } = await setup()
    engine.createCampaign(brief(project.id, 'A'))
    const b = engine.createCampaign(brief(project.id, 'B'))
    await engine.startCampaign(b.id)
    expect(state.runs).toHaveLength(1)

    const paused = 'Pause research and wait for it to finish pausing before editing the plan its project shares'
    await expect(engine.updateEngineeringPlan(project.id, { action: 'set-host', host: { preset: 'ecoli' } })).rejects.toThrow(`${paused} ("B")`)
    await expect(engine.suggestEngineeringOptions(b.id, 'hosts')).rejects.toThrow(paused)
    expect(hasPlan(projectOf(engine, project.id))).toBe(false)

    const pausing = engine.pauseCampaign(b.id)
    state.runs.at(-1)!.resolve('paused')
    await pausing
    const updated = await engine.updateEngineeringPlan(project.id, { action: 'set-host', host: { preset: 'ecoli' } })
    expect(effectiveHost(updated)).toEqual({ preset: 'ecoli' })
    expect(effectiveHost(studyOf(engine, b.id))).toEqual({ preset: 'ecoli' })
  })

  it('writes suggestions into the project’s plan, where every study finds them', async () => {
    const { engine, project } = await setup()
    const a = engine.createCampaign(brief(project.id, 'Round 1', { goal: 'Tolerate low pH' }))
    engine.createCampaign(brief(project.id, 'Round 2', { goal: 'Use xylose' }))
    // Pathways are compared for a host, so a project without one has to choose it first.
    await expect(engine.suggestEngineeringOptions(project.id, 'pathways')).rejects.toThrow('Choose a host before comparing pathways')
    expect(state.asked).toHaveLength(0)
    state.answer = () => JSON.stringify([
      { host: { preset: 'ecoli' }, rationale: 'Well tooled', limitations: 'Phage risk' },
      { host: { preset: 'custom', customName: 'Pseudomonas putida KT2440' }, rationale: 'Solvent tolerant', limitations: 'Few tools' }
    ])

    // Asked for by way of a study, answered for the project: the brief covers every study in it.
    const updated = await engine.suggestEngineeringOptions(a.id, 'hosts')
    expect(updated.engineering?.hosts.map((option) => [option.source, option.host.preset])).toEqual([['model', 'ecoli'], ['model', 'custom']])
    expect(state.asked).toHaveLength(1)
    expect(state.asked[0]).toContain(`Title: ${project.title}`)
    expect(state.asked[0]).toContain(`Product target: ${project.productTarget}`)
    expect(state.asked[0]).toContain("The project's 2 study(ies), which all share the host and pathway chosen here:")
    expect(state.asked[0]).toContain('"Round 1"')
    expect(state.asked[0]).toContain('"Round 2"')
    expectSharesPlan(engine, a.id, project.id)
  })

  it('discards suggestions drawn up against a plan or brief that changed meanwhile', async () => {
    const { engine, project } = await setup()
    const a = engine.createCampaign(brief(project.id, 'Round 1'))
    const stale = 'The brief or selection changed. Generate suggestions again for the current context.'
    const listed = JSON.stringify([{ host: { preset: 'scerevisiae' }, rationale: 'r', limitations: 'l' }])
    const reply = deferred<string>()
    state.answer = () => reply.promise
    const pending = engine.suggestEngineeringOptions(project.id, 'hosts')
    // One request per project, whichever of its studies asks.
    await expect(engine.suggestEngineeringOptions(a.id, 'hosts')).rejects.toThrow('Planning suggestions are already in progress')

    // The brief gained a study while the model was thinking.
    engine.createCampaign(brief(project.id, 'Round 2'))
    const staleBrief = expect(pending).rejects.toThrow(stale)
    reply.resolve(listed)
    await staleBrief
    expect(hasPlan(projectOf(engine, project.id))).toBe(false)

    // The same when the selection changed instead.
    const other = deferred<string>()
    state.answer = () => other.promise
    const raced = engine.suggestEngineeringOptions(project.id, 'hosts')
    await engine.updateEngineeringPlan(project.id, { action: 'set-host', host: { preset: 'ecoli' } })
    const stalePlan = expect(raced).rejects.toThrow(stale)
    other.resolve(listed)
    await stalePlan
    expect(projectOf(engine, project.id).engineering?.hosts.map((option) => option.host.preset)).toEqual(['ecoli'])

    // The requests are over, so the project can be asked again, and this time the answer counts.
    state.answer = () => listed
    await engine.suggestEngineeringOptions(a.id, 'hosts')
    expect(projectOf(engine, project.id).engineering?.hosts.map((option) => option.host.preset)).toEqual(['ecoli', 'scerevisiae'])
  })

  it('abandons a suggestion in flight when a study of the project starts running, or the project goes away', async () => {
    const { engine, project } = await setup()
    const a = engine.createCampaign(brief(project.id, 'A'))
    const reply = deferred<string>()
    state.answer = () => reply.promise
    const starting = expect(engine.suggestEngineeringOptions(project.id, 'hosts')).rejects.toMatchObject({ name: 'AbortError' })
    await engine.startCampaign(a.id)
    reply.resolve('[]')
    await starting
    expect(hasPlan(projectOf(engine, project.id))).toBe(false)

    const pausing = engine.pauseCampaign(a.id)
    state.runs.at(-1)!.resolve('paused')
    await pausing
    const last = deferred<string>()
    state.answer = () => last.promise
    const deleted = expect(engine.suggestEngineeringOptions(project.id, 'hosts')).rejects.toMatchObject({ name: 'AbortError' })
    await engine.deleteProject(project.id)
    last.resolve('[]')
    await deleted
    expect(engine.listProjects()).toEqual([])
  })

  it('lets the assistant give a project its first host, but not a second one', async () => {
    const { engine, project } = await setup()
    const source = engine.createCampaign(brief(project.id, 'Round 1'))
    const created = await engine.startNewStudy({
      sourceCampaignId: source.id, title: 'Round 2', goal: 'Improve tolerance', startNow: false, host: { preset: 'scerevisiae' }
    })
    // The host becomes the project's, so the study that was already there follows it too.
    for (const study of [source, created]) expect(effectiveHost(studyOf(engine, study.id))).toEqual({ preset: 'scerevisiae' })

    const another = { sourceCampaignId: source.id, title: 'Round 3', goal: 'Improve tolerance', startNow: false }
    await expect(engine.startNewStudy({ ...another, host: { preset: 'ecoli' } })).rejects.toThrow(
      "This project already uses S. cerevisiae. Every study shares the project's host and pathway; change them in the project's host selection instead."
    )
    expect(engine.listCampaigns()).toHaveLength(2)
    // Asking for the host the project already uses is no change at all.
    const same = await engine.startNewStudy({ ...another, host: { preset: 'scerevisiae' } })
    expect(same.parentStudyId).toBe(source.id)
    expect(projectOf(engine, project.id).engineering?.hosts).toHaveLength(1)
  })

  it('saves the plan with the project and in each study file, and sets a stale copy right on start', async () => {
    const { engine, project, root } = await setup()
    const a = engine.createCampaign(brief(project.id, 'Round 1'))
    const b = engine.createCampaign(brief(project.id, 'Round 2', { parentStudyId: a.id }))
    await engine.updateEngineeringPlan(a.id, { action: 'set-host', host: { preset: 'ecoli' } })
    await engine.updateEngineeringPlan(project.id, { action: 'add-pathway', pathway: draft('Route one'), select: true })
    await engine.setLiteratureResearchStatus(b.id, selectedPathway(studyOf(engine, a.id))!.id, 'completed')
    const plan = planFields(projectOf(engine, project.id))

    const reopened = await reopen(engine, root)
    expect(planFields(projectOf(reopened, project.id))).toEqual(plan)
    expect(planFields(JSON.parse(await readFile(join(project.folderPath, 'project.json'), 'utf8')))).toEqual(plan)
    for (const id of [a.id, b.id]) {
      expectSharesPlan(reopened, id, project.id)
      const file = join(project.folderPath, 'studies', studyOf(reopened, id).studyFolderName!, 'study.json')
      expect(samePlan(JSON.parse(await readFile(file, 'utf8')).campaign, plan)).toBe(true)
    }

    // A study file left behind by an older build is put back on the project's plan.
    // Without the index, the study files are what a start reads.
    for (const name of ['strain-co-scientist.db', 'strain-co-scientist.db-wal', 'strain-co-scientist.db-shm']) {
      await rm(join(root, name), { force: true })
    }
    const stale = join(project.folderPath, 'studies', studyOf(reopened, a.id).studyFolderName!, 'study.json')
    const contents = JSON.parse(await readFile(stale, 'utf8'))
    contents.campaign.engineering = { hosts: [], pathways: [] }
    delete contents.campaign.literatureResearchByPathway
    await writeFile(stale, JSON.stringify(contents))
    const repaired = await reopen(reopened, root)
    expectSharesPlan(repaired, a.id, project.id)
    expectSharesPlan(repaired, b.id, project.id)
  })

  it('moves the plans of studies saved before the plan belonged to the project into one plan per project', async () => {
    const root = await makeRoot()
    const folder = await writeLegacyProject(root, 'legacy-lysine', 'Lysine', [
      savedStudy('older', 'legacy-lysine', 'Round 1', 100, {
        hosts: [hostOption('h-ecoli', 'ecoli')], pathways: [routeA, routeB], selectedHostId: 'h-ecoli', selectedPathwayId: routeA.id
      }, { [routeA.id]: 'completed' }),
      savedStudy('newer', 'legacy-lysine', 'Round 2', 200, {
        hosts: [hostOption('h-yeast', 'scerevisiae')], pathways: [yeastRoute], selectedHostId: 'h-yeast', selectedPathwayId: yeastRoute.id
      }),
      savedStudy('newest', 'legacy-lysine', 'Round 3', 300, {
        hosts: [hostOption('h-ecoli-again', 'ecoli')], pathways: [structuredClone(routeA)]
      })
    ])
    await writeLegacyProject(root, 'legacy-butanol', 'Butanol', [
      savedStudy('solvent', 'legacy-butanol', 'Solvent strain', 250, {
        hosts: [hostOption('h-cg', 'cglutamicum')], pathways: [], selectedHostId: 'h-cg'
      })
    ])
    // Work done under the plan a study used to hold.
    const olderFile = join(folder, 'studies', 'study-older', 'study.json')
    const olderSnapshot = JSON.parse(await readFile(olderFile, 'utf8'))
    olderSnapshot.designs = [{
      ...design('d1', 'older'), engineeringScope: { id: routeA.id, host: { preset: 'ecoli' } }
    }]
    await writeFile(olderFile, JSON.stringify(olderSnapshot))

    const events: EngineEvent[] = []
    const engine = new Engine((event) => events.push(structuredClone(event)), root)
    active.push({ engine, root })
    const lysine = projectOf(engine, 'legacy-lysine')
    const engineering = {
      hosts: [hostOption('h-yeast', 'scerevisiae'), hostOption('h-ecoli-again', 'ecoli')],
      pathways: [yeastRoute, routeA, routeB],
      selectedHostId: 'h-yeast',
      selectedPathwayId: yeastRoute.id
    }
    expect(lysine.engineering).toEqual(engineering)
    expect(lysine.literatureResearchByPathway).toEqual({ [routeA.id]: 'completed' })
    // The other project's plan is its own.
    expect(projectOf(engine, 'legacy-butanol').engineering).toEqual({
      hosts: [hostOption('h-cg', 'cglutamicum')], pathways: [], selectedHostId: 'h-cg'
    })
    for (const study of engine.listCampaigns()) {
      expectSharesPlan(engine, study.id, study.projectId!)
    }
    expect(engine.getSnapshot('older')!.designs.map((item) => item.id)).toEqual(['d1'])

    // The plan is the project's from now on: it is saved with the project, and no
    // longer hangs on the study that happened to decide it.
    const reopened = await reopen(engine, root)
    expect(projectOf(reopened, 'legacy-lysine').engineering).toEqual(engineering)
    expect(planFields(JSON.parse(await readFile(join(folder, 'project.json'), 'utf8')))).toEqual(planFields(lysine))
    await reopened.deleteCampaign('newer')
    expect(effectiveHost(projectOf(reopened, 'legacy-lysine'))).toEqual({ preset: 'scerevisiae' })
    expectSharesPlan(reopened, 'older', 'legacy-lysine')
  })
})
