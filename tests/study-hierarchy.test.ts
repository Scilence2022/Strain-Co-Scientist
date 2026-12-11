import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CreateCampaignInput, EngineEvent, StudyParameters } from '../src/shared/ipc'
import { effectiveHost } from '../src/shared/engineering'
import { campaign } from './fixtures'
import { campaignInputSchema, studyParametersSchema } from '../src/shared/validation'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { Engine } from '../src/main/engine/Engine'

const active: { engine: Engine; root: string }[] = []
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'strain-tree-'))
  const events: EngineEvent[] = []
  const engine = new Engine((event) => events.push(structuredClone(event)), root)
  active.push({ engine, root })
  const project = await engine.createProject({ title: 'Lysine', productTarget: 'L-lysine' })
  return { engine, events, project, root }
}
afterEach(async () => {
  for (const { engine, root } of active.splice(0)) {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

/** A minimal brief for a new study; research never starts, so no model is needed. */
function brief(projectId: string | undefined, title: string, extra: Partial<CreateCampaignInput> = {}): CreateCampaignInput {
  const { id: _id, createdAt, updatedAt, status, researchPlan, engineering, literatureResearchByPathway, studyFolderName, ...input } = campaign()
  return { ...input, ...(projectId ? { projectId } : {}), title, ...extra }
}

describe('study tree', () => {
  it('validates and persists an enzyme study alongside the project product', async () => {
    const { engine, project, root } = await setup()
    const input = brief(project.id, 'Enzyme activity', {
      researchType: 'enzyme', researchTarget: 'Aspartokinase', objective: 'increase-enzyme-activity',
      labContext: { metric: 'activity', unit: 'U/mg', referenceSample: 'Reference enzyme' }
    })
    expect(campaignInputSchema.parse(input)).toMatchObject({
      researchType: input.researchType, researchTarget: input.researchTarget, labContext: input.labContext
    })
    expect(campaignInputSchema.safeParse({ ...input, researchTarget: undefined }).success).toBe(false)
    expect(campaignInputSchema.safeParse({ ...input, objective: 'increase-titer' }).success).toBe(false)
    const enzyme = engine.createCampaign(input)
    const edited = await engine.updateStudyParameters(enzyme.id, {
      ...input,
      objective: 'reduce-feedback-inhibition',
      labContext: { metric: 'inhibition', unit: '%', baselineValue: 50, referenceSample: 'Reference enzyme' }
    })
    const followUp = await engine.startNewStudy({
      sourceCampaignId: enzyme.id, title: 'Assay study', goal: 'Assess detection sensitivity',
      researchType: 'assay', researchTarget: 'Activity assay', startNow: false
    })
    expect(followUp).toMatchObject({
      productTarget: input.productTarget, researchType: 'assay', researchTarget: 'Activity assay',
      objective: 'improve-assay-sensitivity', labContext: { metric: 'detection-limit' }
    })
    expect(followUp.labContext?.baselineValue).toBeUndefined()
    await engine.shutdown()
    const reopened = new Engine(() => {}, root)
    active[active.length - 1].engine = reopened
    expect(reopened.getSnapshot(enzyme.id)?.campaign).toMatchObject({
      researchType: input.researchType, researchTarget: input.researchTarget,
      objective: edited.objective, labContext: edited.labContext
    })
  })

  it('files a sub-study under its parent with the parent’s findings and the project’s plan in it', async () => {
    const { engine, project } = await setup()
    const parent = engine.createCampaign(brief(project.id, 'Round 1'))
    await engine.updateEngineeringPlan(parent.id, { action: 'set-host', host: { preset: 'ecoli' } })
    engine.submitExpertDesign({
      campaignId: parent.id,
      title: 'Knock out ldhA',
      summary: 'Lactate is the main carbon sink',
      chassis: '',
      mechanism: 'Removes fermentative overflow',
      predictedEffect: 'More pyruvate for lysine',
      interventions: [{ type: 'knockout', targets: ['ldhA'], details: '' }]
    })

    const child = engine.createCampaign(brief(project.id, 'Round 2', { parentStudyId: parent.id }))
    expect(child.parentStudyId).toBe(parent.id)
    expect(child.projectId).toBe(project.id)
    expect(child.engineering).toEqual(engine.getSnapshot(parent.id)!.campaign.engineering)
    expect(child.goal.startsWith('Test goal')).toBe(true)
    expect(child.goal).toContain('Findings from the parent study "Round 1"')
    expect(child.goal).toContain('Knock out ldhA')

    // Building on a study is only about citing its findings: the plan is the project's, and every study takes it.
    const linkedOnly = engine.createCampaign(brief(project.id, 'Round 2b', { parentStudyId: parent.id, inheritParentContext: false }))
    expect(linkedOnly.parentStudyId).toBe(parent.id)
    expect(linkedOnly.goal).toBe('Test goal')
    const plan = engine.listProjects().find((item) => item.id === project.id)!
    expect(linkedOnly.engineering).toEqual(plan.engineering)
    expect(effectiveHost(linkedOnly)).toEqual(effectiveHost(plan))
    // The plan reaches a study that existed before it was drawn up just the same.
    expect(effectiveHost(engine.getSnapshot(parent.id)!.campaign)).toEqual(effectiveHost(plan))
  })

  it('joins the parent’s project when none is given, and refuses a parent from another project', async () => {
    const { engine, project } = await setup()
    const parent = engine.createCampaign(brief(project.id, 'Round 1'))
    const other = await engine.createProject({ title: 'Butanol', productTarget: 'n-butanol' })

    expect(() => engine.createCampaign(brief(other.id, 'Misplaced', { parentStudyId: parent.id }))).toThrow('same project')
    expect(() => engine.createCampaign(brief(project.id, 'Orphan', { parentStudyId: 'missing-study' }))).toThrow('Parent study not found')

    const { projectId: _projectId, ...adopted } = brief(undefined, 'Adopted', { parentStudyId: parent.id })
    const created = engine.createCampaign(adopted)
    expect(created.projectId).toBe(project.id)
  })

  it('moves a study under another study or to the top level, never into its own subtree', async () => {
    const { engine, project, root } = await setup()
    const a = engine.createCampaign(brief(project.id, 'A'))
    const b = engine.createCampaign(brief(project.id, 'B', { parentStudyId: a.id }))
    const c = engine.createCampaign(brief(project.id, 'C', { parentStudyId: b.id }))
    const d = engine.createCampaign(brief(project.id, 'D'))
    const other = await engine.createProject({ title: 'Butanol', productTarget: 'n-butanol' })
    const foreign = engine.createCampaign(brief(other.id, 'Foreign'))

    await engine.updateStudyParent(d.id, b.id)
    expect(engine.getSnapshot(d.id)!.campaign.parentStudyId).toBe(b.id)

    await expect(engine.updateStudyParent(a.id, a.id)).rejects.toThrow('cannot be moved under itself')
    await expect(engine.updateStudyParent(a.id, c.id)).rejects.toThrow('cannot be moved under itself')
    await expect(engine.updateStudyParent(a.id, foreign.id)).rejects.toThrow('same project')
    await expect(engine.updateStudyParent(a.id, 'missing-study')).rejects.toThrow('Parent study not found')
    expect(engine.getSnapshot(a.id)!.campaign.parentStudyId).toBeUndefined()

    // Moving to where it already sits changes nothing, not even the timestamp.
    const before = engine.getSnapshot(a.id)!.campaign
    const unchanged = await engine.updateStudyParent(a.id, null)
    expect(unchanged.parentStudyId).toBeUndefined()
    expect(unchanged.updatedAt).toBe(before.updatedAt)

    await engine.updateStudyParent(b.id, null)
    expect(engine.getSnapshot(b.id)!.campaign.parentStudyId).toBeUndefined()
    expect(engine.getSnapshot(c.id)!.campaign.parentStudyId).toBe(b.id)
    expect(engine.getSnapshot(d.id)!.campaign.parentStudyId).toBe(b.id)

    const saved = active[active.length - 1]
    await engine.shutdown()
    const reopened = new Engine(() => {}, root)
    saved.engine = reopened
    const parents = reopened.listCampaigns().map((study) => [study.title, study.parentStudyId])
    expect(parents).toEqual(expect.arrayContaining([
      ['A', undefined], ['B', undefined], ['C', b.id], ['D', b.id]
    ]))
  })

  it('splices a deleted study out of the tree: its sub-studies move up one level', async () => {
    const { engine, events, project } = await setup()
    const a = engine.createCampaign(brief(project.id, 'A'))
    const b = engine.createCampaign(brief(project.id, 'B', { parentStudyId: a.id }))
    const c = engine.createCampaign(brief(project.id, 'C', { parentStudyId: b.id }))
    events.length = 0

    await engine.deleteCampaign(b.id)
    expect(engine.getSnapshot(c.id)!.campaign.parentStudyId).toBe(a.id)
    expect(events.some((e) => e.kind === 'campaign-upsert' && e.campaignId === c.id)).toBe(true)

    await engine.deleteCampaign(a.id)
    expect(engine.getSnapshot(c.id)!.campaign.parentStudyId).toBeUndefined()
    expect(engine.listCampaigns().map((study) => study.id)).toEqual([c.id])
  })

  it('saves parameters in place and preserves the study folder, lineage and records', async () => {
    const { engine, events, project, root } = await setup()
    const parent = engine.createCampaign(brief(project.id, 'Parent'))
    const study = engine.createCampaign(brief(project.id, 'Follow-up', { parentStudyId: parent.id }))
    const folder = study.studyFolderName
    await engine.updateEngineeringPlan(study.id, { action: 'set-host', host: { preset: 'ecoli' } })
    const plan = engine.getSnapshot(study.id)!.campaign.engineering
    engine.submitExpertDesign({
      campaignId: study.id,
      title: 'Saved candidate',
      summary: 'Candidate summary',
      chassis: '',
      mechanism: 'Candidate mechanism',
      predictedEffect: 'Candidate effect',
      interventions: []
    })
    const parameters: StudyParameters = {
      title: 'Revised title',
      productTarget: study.productTarget,
      objective: study.objective,
      goal: 'Revised goal',
      labContext: { metric: 'titer', unit: 'g/L', baselineValue: 2, targetValue: 4 },
      constraints: { ...study.constraints, regulatoryNotes: 'Existing notes' },
      preferences: 'Revised preferences',
      tournamentConfig: study.tournamentConfig,
      computeBudget: { ...study.computeBudget, maxCycles: 140, maxTotalTokens: 120_000_000 }
    }
    expect(studyParametersSchema.safeParse(parameters).success).toBe(true)
    expect(campaignInputSchema.safeParse(parameters).success).toBe(false)

    await engine.updateStudyParameters(study.id, parameters)
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'campaign-upsert', campaignId: study.id, campaign: expect.objectContaining({ title: 'Revised title' })
    }))
    await engine.shutdown()
    const reopened = new Engine(() => {}, root)
    active.at(-1)!.engine = reopened
    const saved = reopened.getSnapshot(study.id)!
    expect(saved.campaign).toMatchObject({
      ...parameters, id: study.id, projectId: project.id, parentStudyId: parent.id,
      studyFolderName: folder, status: 'draft'
    })
    expect(saved.campaign.engineering).toEqual(plan)
    expect(effectiveHost(saved.campaign).preset).toBe('ecoli')
    expect(saved.designs.map((design) => design.title)).toEqual(['Saved candidate'])
    expect(reopened.getSnapshot(parent.id)?.campaign.title).toBe('Parent')
  })

  it('files an assistant follow-up under the study it builds on, with that study’s findings first', async () => {
    const { engine, project } = await setup()
    const parent = engine.createCampaign(brief(project.id, 'Round 1'))
    const side = engine.createCampaign(brief(project.id, 'Side study'))
    // Each prior study contributes a digest, so both are cited in the new goal.
    for (const [study, title] of [[parent, 'Knock out ldhA'], [side, 'Overexpress ppc']] as const) {
      engine.submitExpertDesign({
        campaignId: study.id,
        title,
        summary: 's',
        chassis: '',
        mechanism: 'm',
        predictedEffect: 'p',
        interventions: [{ type: 'knockout', targets: ['ldhA'], details: '' }]
      })
    }

    const created = await engine.startNewStudy({
      sourceCampaignId: parent.id,
      title: 'Round 2',
      goal: 'Improve tolerance',
      startNow: false
    })
    expect(created.parentStudyId).toBe(parent.id)
    expect(created.projectId).toBe(project.id)
    expect(created.goal.startsWith('Improve tolerance')).toBe(true)
    expect(created.goal.indexOf('[Parent study "Round 1"')).toBeGreaterThanOrEqual(0)
    expect(created.goal.indexOf('[Parent study "Round 1"')).toBeLessThan(created.goal.indexOf('[Prior study "Side study"'))
    expect(created.engineering).toBeUndefined()

    const other = await engine.createProject({ title: 'Butanol', productTarget: 'n-butanol' })
    await expect(engine.startNewStudy({
      sourceCampaignId: parent.id, projectId: other.id, title: 'Misplaced', goal: 'g', startNow: false
    })).rejects.toThrow('same project')
  })
})
