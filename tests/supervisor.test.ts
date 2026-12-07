import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { campaign, deferred, design } from './fixtures'
import { engineeringScope, hostKey } from '../src/shared/engineering'
import { DEFAULT_SETTINGS } from '../src/shared/domain'
import type { LLMRequest, LLMResponse } from '../src/main/llm/types'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { Store } from '../src/main/memory/Store'
import { Supervisor } from '../src/main/engine/Supervisor'
import { EngineContext } from '../src/main/engine/context'
import { KnowledgeEntries } from '../src/main/knowledge/KnowledgeEntries'
import { KnowledgeProposals } from '../src/main/knowledge/KnowledgeProposals'
import { KnowledgeRetrieval } from '../src/main/knowledge/KnowledgeRetrieval'
import { LiteratureFullText } from '../src/main/reference/LiteratureFullText'
import { LiteratureLibrary } from '../src/main/reference/LiteratureLibrary'

const active: { store: Store; root: string }[] = []
async function setup(complete: (request: LLMRequest) => Promise<LLMResponse>) {
  const root = await mkdtemp(join(tmpdir(), 'strain-supervisor-'))
  const store = new Store(root)
  active.push({ store, root })
  const c = campaign()
  c.status = 'running'
  c.researchPlan = { restatedGoal: c.goal, focusAreas: [], derivedConstraints: [], evaluationRubric: '', parsedAt: 1 }
  store.upsertCampaign(c)
  const entries = new KnowledgeEntries(store)
  const knowledge = new KnowledgeRetrieval(store, entries, new LiteratureFullText(store), new LiteratureLibrary(store))
  const proposals = new KnowledgeProposals(store, entries)
  const ctx = new EngineContext(store, { complete, ping: async () => '' }, { available: false } as never, { available: false } as never, structuredClone(DEFAULT_SETTINGS), vi.fn(), undefined, knowledge, proposals)
  return { store, campaign: c, entries, proposals, supervisor: new Supervisor(ctx, c.id) }
}
const response = (text: string): LLMResponse => ({ text, model: 'test', usage: { inputTokens: 1, outputTokens: 1 } })
afterEach(async () => {
  for (const { store, root } of active.splice(0)) {
    await store.flush()
    await rm(root, { recursive: true, force: true })
  }
})

describe('supervisor orchestration', () => {
  it('halts a failed seed cycle instead of spending the entire budget', async () => {
    const complete = vi.fn(async () => response('[]'))
    const { supervisor, store } = await setup(complete)
    await expect(supervisor.run()).rejects.toThrow('All tasks in the cycle failed')
    expect(complete).toHaveBeenCalledOnce()
    expect(store.getSnapshot('campaign1')?.tasks[0].state).toBe('failed')
  })

  it('does not overwrite a refined goal with an older in-flight research plan', async () => {
    const pending = deferred<LLMResponse>()
    const { supervisor, campaign: c } = await setup(() => pending.promise)
    c.researchPlan = undefined
    const parsing = supervisor.parseGoal(c)
    c.goal = 'A newly refined goal'
    pending.resolve(response('{"restatedGoal":"The old goal"}'))
    await parsing
    expect(c.researchPlan).toBeUndefined()
  })

  it('records one statistics point per completed cycle', async () => {
    const { supervisor, store, campaign: c } = await setup(async (req) => {
      if (req.agent === 'generation') return response('[{"title":"Generated test design"}]')
      return response('{"overview":{"summary":"Test overview","areas":[]}}')
    })
    c.computeBudget.maxCycles = 1
    await expect(supervisor.run()).resolves.toBe('completed')
    expect(store.getSnapshot(c.id)?.statistics).toHaveLength(1)
    expect(store.getSnapshot(c.id)?.metaReviews).toHaveLength(1)
  })

  it('does not schedule the same tournament pair twice in one cycle', async () => {
    const { supervisor, store, campaign: c } = await setup(async (req) => {
      if (req.agent === 'ranking') return response('{"scoresA":{"effectiveness":8},"scoresB":{"effectiveness":6}}')
      if (req.agent === 'reflection') return response('{"verdict":"pass","scores":{"safety":9}}')
      return response('{"overview":{"summary":"Test overview","areas":[]}}')
    })
    store.upsertDesign(design('a'))
    store.upsertDesign(design('b'))
    c.computeBudget.maxCycles = 1
    await supervisor.run()
    expect(store.getSnapshot(c.id)?.matches).toHaveLength(1)
  })
  it('seeds and reviews a new pathway within its own cycle budget', async () => {
    const complete = vi.fn(async (req: LLMRequest) => {
      if (req.agent === 'generation') return response('[{"title":"New route design","chassis":"S. cerevisiae","metabolicTargets":[{"name":"Named target","category":"precursor-supply","hypothesis":"Causal hypothesis","readout":"Matched comparison","limitation":"Unverified"}]}]')
      if (req.agent === 'reflection') return response('{"verdict":"pass","scores":{"safety":9}}')
      return response('{"overview":{"summary":"New route overview","areas":[]}}')
    })
    const { supervisor, store, campaign: c } = await setup(complete)
    c.host = { preset: 'scerevisiae' }
    c.computeBudget.maxCycles = 2
    c.engineering = {
      hosts: [],
      selectedPathwayId: 'new-route',
      pathways: [{ id: 'new-route', hostKey: hostKey(c.host), source: 'scientist', title: 'Candidate pathway',
        evidence: 'hypothetical', summary: 'Route concept', limitations: 'Unknown' }]
    }
    store.upsertDesign(design('earlier'))
    store.addStatistics({ campaignId: c.id, cycle: 5, bestElo: 1200 } as never)
    await supervisor.run()
    const snap = store.getSnapshot(c.id)!
    const generated = snap.designs.find((entry) => entry.title === 'New route design')
    expect(generated).toMatchObject({ status: 'active', engineeringScope: { id: 'new-route' } })
    expect(generated?.metabolicTargets?.[0].name).toBe('Named target')
    expect(snap.statistics.slice(-2).map((stats) => [stats.cycle, stats.engineeringScopeId]))
      .toEqual([[6, 'new-route'], [7, 'new-route']])
    const generation = complete.mock.calls.find(([req]) => req.agent === 'generation')?.[0].prompt
    expect(generation).toContain('Scientist-selected pathway: Candidate pathway')
    expect(generation).not.toContain('earlier')
  })

  it('feeds target observations into review and evolution without rejecting the entire design', async () => {
    const complete = vi.fn(async (req: LLMRequest) => {
      if (req.agent === 'reflection') return response('{"verdict":"reject","scores":{"safety":9}}')
      if (req.agent === 'evolution') return response('{"title":"Follow-up design"}')
      return response('{"overview":{"summary":"Summary","areas":[]}}')
    })
    const { supervisor, store, campaign: c } = await setup(complete)
    c.computeBudget.maxCycles = 1
    const d = design('parent')
    d.reviewCount = 2
    d.engineeringScope = engineeringScope(c)
    d.metabolicTargets = [{ id: 'target1', name: 'Specific target', category: 'precursor-supply',
      hypothesis: 'Causal hypothesis', readout: 'Matched comparison', limitation: 'Unverified' }]
    store.upsertDesign(d)
    store.addResult({ id: 'result1', campaignId: c.id, designId: d.id, targetId: 'target1', createdAt: 2,
      outcome: 'refuted', status: 'recorded', author: 'Scientist', observations: 'Named observation', conditions: 'Matched batch' })
    await supervisor.run()
    const snap = store.getSnapshot(c.id)!
    expect(snap.designs.find((entry) => entry.id === d.id)?.status).toBe('active')
    expect(snap.reviews.find((review) => review.type === 'calibration')?.resultFingerprint).toBeTruthy()
    for (const agent of ['reflection', 'evolution']) {
      const prompt = complete.mock.calls.find(([req]) => req.agent === agent)?.[0].prompt
      expect(prompt).toContain('Target: Specific target (Precursor supply)')
      expect(prompt).toContain('Named observation')
      expect(prompt).toContain('Matched batch')
    }
  })

  it('grounds generation, review and evolution prompts in the project knowledge relevant to them', async () => {
    const complete = vi.fn(async (req: LLMRequest) => {
      if (req.agent === 'generation') return response('[{"title":"Generated design"}]')
      if (req.agent === 'evolution') return response('{"title":"Follow-up design"}')
      return response('{"verdict":"pass","scores":{"safety":9}}')
    })
    const { supervisor, store, campaign: c, entries } = await setup(complete)
    c.computeBudget.maxCycles = 1
    await entries.save(c.id, {
      statement: 'ldhA is essential for Test product formation', kind: 'constraint', status: 'active', scope: 'M9 minimal medium', sources: []
    })
    await entries.save(c.id, {
      statement: 'Plasmid copy number is unstable', kind: 'constraint', status: 'active', sources: []
    })
    await entries.save(c.id, {
      statement: 'The Test product assay is unreliable', kind: 'lesson', status: 'retired', refutation: 'Replaced by HPLC', sources: []
    })
    const d = design('targeted')
    d.interventions = [{ type: 'knockout', targets: ['ldhA'], details: 'Delete ldhA' }]
    store.upsertDesign(d)
    store.addResult({ id: 'result1', campaignId: c.id, designId: d.id, createdAt: 2, outcome: 'refuted', status: 'recorded',
      author: 'Scientist', observations: 'Growth defect', conditions: 'M9 batch' })
    await supervisor.run()

    const prompt = (agent: string) => complete.mock.calls.find(([req]) => req.agent === agent)![0].prompt
    expect(prompt('reflection')).toContain('PROJECT KNOWLEDGE')
    expect(prompt('reflection')).toContain('[constraint] ldhA is essential for Test product formation (scope: M9 minimal medium)')
    expect(prompt('evolution')).toContain('[constraint] ldhA is essential for Test product formation')
    for (const agent of ['reflection', 'evolution']) {
      expect(prompt(agent)).not.toContain('Plasmid copy number')
      expect(prompt(agent)).not.toContain('assay is unreliable')
    }

    const seeded = await setup(complete)
    seeded.campaign.computeBudget.maxCycles = 1
    await seeded.entries.save(seeded.campaign.id, {
      statement: 'Test product overflows into acetate at high glucose', kind: 'finding', status: 'active', sources: []
    })
    await seeded.supervisor.run()
    expect(prompt('generation')).toContain('[finding] Test product overflows into acetate at high glucose')
  })

  it('keeps researching when the knowledge entries cannot be read', async () => {
    const complete = vi.fn(async (req: LLMRequest) => {
      if (req.agent === 'generation') return response('[{"title":"Generated design"}]')
      return response('{"verdict":"pass","scores":{"safety":9}}')
    })
    const { supervisor, store, campaign: c, entries } = await setup(complete)
    c.computeBudget.maxCycles = 1
    await entries.save(c.id, { statement: 'ldhA is essential', kind: 'constraint', status: 'active', sources: [] })
    await writeFile(join(active.at(-1)!.root, 'campaigns', c.id, 'knowledge', 'entries.json'), '{not json')
    store.upsertDesign(design('draft'))
    await expect(supervisor.run()).resolves.toBe('completed')
    expect(complete.mock.calls.find(([req]) => req.agent === 'reflection')![0].prompt).not.toContain('PROJECT KNOWLEDGE')
    expect(store.getSnapshot(c.id)?.events.some(({ message }) => message.startsWith('Project knowledge could not be retrieved'))).toBe(true)
  })

  it('collects the knowledge entries a calibration review proposes, for the scientist to confirm', async () => {
    const complete = vi.fn(async (req: LLMRequest) => {
      if (req.agent === 'evolution') return response('{"title":"Follow-up design"}')
      if (req.agent === 'reflection') return response(JSON.stringify({
        verdict: 'revise', scores: { safety: 9 }, narrative: 'Interpretation',
        knowledgeProposals: [
          { statement: 'ldhA knockout lowers lactate only in M9', kind: 'finding', scope: 'M9', notes: 'Batch A' },
          { statement: 'ldhA knockout lowers lactate only in M9', kind: 'finding' },
          { statement: 'Plasmid X is unstable', kind: 'lesson' },
          { statement: 'No kind given' },
          { statement: 'Fifth', kind: 'lesson' }, { statement: 'Sixth', kind: 'lesson' }
        ]
      }))
      return response('{"overview":{"summary":"Summary","areas":[]}}')
    })
    const { supervisor, store, campaign: c, proposals } = await setup(complete)
    c.computeBudget.maxCycles = 1
    c.host = { preset: 'ecoli', strainBackground: 'BL21' }
    c.engineering = {
      hosts: [], selectedPathwayId: 'route-a', pathways: [{
        id: 'route-a', title: 'Test pathway', summary: '', limitations: '', evidence: 'unknown',
        hostKey: hostKey(c.host), source: 'scientist'
      }]
    }
    const d = design('measured')
    d.engineeringScope = engineeringScope(c)
    d.reviewCount = 2
    d.interventions = [{ type: 'knockout', targets: ['ldhA'], details: 'Delete ldhA' }]
    store.upsertDesign(d)
    store.addResult({ id: 'result1', campaignId: c.id, designId: d.id, createdAt: 2, outcome: 'partial', status: 'recorded',
      author: 'Scientist', observations: 'Lactate fell', conditions: 'M9 batch' })
    store.addResult({ id: 'disputed', campaignId: c.id, designId: d.id, createdAt: 3, outcome: 'refuted', status: 'disputed',
      author: 'Scientist', observations: 'Excluded' })
    await supervisor.run()

    const listed = await proposals.list(c.id)
    expect(listed.map(({ statement }) => statement)).toEqual(['ldhA knockout lowers lactate only in M9', 'Plasmid X is unstable', 'Fifth'])
    expect(listed[0]).toMatchObject({
      designId: d.id, kind: 'finding', scope: 'M9', notes: 'Batch A', host: 'ecoli', pathwayId: 'route-a',
      reviewId: store.getSnapshot(c.id)!.reviews.find((review) => review.type === 'calibration')!.id,
      sources: [{ kind: 'design', id: d.id }, { kind: 'result', id: 'result1' }]
    })
    const calibration = complete.mock.calls.find(([req]) => req.agent === 'reflection')![0].prompt
    expect(calibration).toContain('"knowledgeProposals"')
    expect(store.getSnapshot(c.id)?.events.some(({ message }) => message.includes('proposed 3 knowledge entries for confirmation'))).toBe(true)
    expect(await new KnowledgeEntries(store).list(c.id)).toEqual([])
  })

})
