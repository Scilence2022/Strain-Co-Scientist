import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CreateCampaignInput } from '../src/shared/ipc'
import { campaign } from './fixtures'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { Engine } from '../src/main/engine/Engine'
import type { Store } from '../src/main/memory/Store'
import { assembleChatContext } from '../src/main/chat/ContextAssembler'
import { executeChatTool } from '../src/main/chat/ChatTools'
import { extractActionProposals } from '../src/main/chat/ChatActions'

const active: { engine: Engine; root: string }[] = []
afterEach(async () => {
  for (const { engine, root } of active.splice(0)) {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

/** A minimal brief for a new study; research never starts, so no model is needed. */
function brief(projectId: string, title: string, extra: Partial<CreateCampaignInput> = {}): CreateCampaignInput {
  const { id: _id, createdAt, updatedAt, status, researchPlan, engineering, literatureResearchByPathway, studyFolderName, ...input } = campaign()
  return { ...input, projectId, title, ...extra }
}

/** A project with a study, a sub-study of it, and a plasmid and a strain on record. */
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'strain-chat-project-'))
  const engine = new Engine(() => {}, root)
  active.push({ engine, root })
  const project = await engine.createProject({ title: 'Lysine', productTarget: 'L-lysine' })
  const parent = engine.createCampaign(brief(project.id, 'Round 1'))
  const child = engine.createCampaign(brief(project.id, 'Round 2', { parentStudyId: parent.id }))
  const design = engine.submitExpertDesign({
    campaignId: child.id,
    title: 'Knock out ldhA',
    summary: 'Lactate is the main carbon sink',
    chassis: '',
    mechanism: 'Removes fermentative overflow',
    predictedEffect: 'More pyruvate for lysine',
    interventions: [{ type: 'knockout', targets: ['ldhA'], details: '' }]
  })
  const plasmid = (await engine.assets.savePlasmid(project.id, {
    name: 'pLys-01',
    selectionMarker: 'kanR',
    source: { kind: 'study', studyId: child.id, designId: design.id }
  }))[0]
  const strain = (await engine.assets.saveStrain(project.id, {
    name: 'SCS-R2-07',
    host: 'E. coli BL21(DE3)',
    genotype: 'ΔldhA',
    plasmidIds: [plasmid.id],
    source: { kind: 'custom', origin: 'lab stock SCU-12' }
  }))[0]
  const store = (engine as any).store as Store
  const contextDeps = {
    store,
    literature: engine.literature,
    knowledge: engine.knowledge,
    knowledgeProposals: engine.knowledgeProposals,
    assets: engine.assets
  }
  const toolDeps = {
    store,
    knowledge: engine.knowledge,
    knowledgeRetrieval: (engine as any).knowledgeRetrieval,
    literature: engine.literature,
    fullText: engine.fullText,
    mcp: (engine as any).mcp,
    assets: engine.assets
  }
  return { engine, project, parent, child, design, plasmid, strain, store, contextDeps, toolDeps }
}

describe('assistant context for the study tree and project strains/plasmids', () => {
  it('shows the project’s studies as a tree and names the study the active one builds on', async () => {
    const { parent, child, contextDeps } = await setup()
    const context = await assembleChatContext({ view: 'campaigns', campaignId: child.id }, contextDeps)
    expect(context).toContain('Studies in project (2)')
    expect(context).toContain(`  - [${parent.id}] "Round 1" (draft)\n    - [${child.id}] "Round 2" (draft) ← sub-study of [${parent.id}]`)
    expect(context).toContain(`- This study builds on study [${parent.id}].`)
    // The study list underneath says the same.
    const listed = context.split('\n').find((line) => line.startsWith(`- [${child.id}] "Round 2" (draft)`))
    expect(listed?.endsWith(`, sub-study of ${parent.id}`)).toBe(true)
  })

  it('lists the strains and plasmids of the project with their sources while that page is open', async () => {
    const { child, design, plasmid, strain, contextDeps } = await setup()
    const context = await assembleChatContext({ view: 'strains-plasmids', campaignId: child.id, subView: 'plasmids' }, contextDeps)
    expect(context).toContain('## Module: Strains & Plasmids (tab: plasmids)')
    expect(context).toContain('1 strain(s), 1 plasmid(s)')
    expect(context).toContain(`- Strain [${strain.id}] SCS-R2-07 | host: E. coli BL21(DE3) | genotype: ΔldhA | plasmids: pLys-01 | source: custom: lab stock SCU-12`)
    expect(context).toContain(`- Plasmid [${plasmid.id}] pLys-01 | marker: kanR | carried by: SCS-R2-07 | source: study ${child.id} (design ${design.id})`)
    // With no study selected there is no project to list from.
    const none = await assembleChatContext({ view: 'strains-plasmids', campaignId: null }, contextDeps)
    expect(none).toContain('## Module: Strains & Plasmids\nNo active project.')
  })

  it('adds the project’s strains and plasmids to its research summary', async () => {
    const { child, plasmid, strain, toolDeps } = await setup()
    const summary = await executeChatTool({ tool: 'summarize_project_research', args: {} }, child.id, toolDeps, [])
    expect(summary.trace.status).toBe('ok')
    expect(summary.observation).toContain(`Project Strains (1): [${strain.id}] SCS-R2-07 [ΔldhA]`)
    expect(summary.observation).toContain(`Project Plasmids (1): [${plasmid.id}] pLys-01 (kanR)`)

    // Nothing is listed where the tool has no registries to read.
    const bare = await executeChatTool({ tool: 'summarize_project_research', args: {} }, child.id, { ...toolDeps, assets: undefined }, [])
    expect(bare.trace.status).toBe('ok')
    expect(bare.observation).not.toContain('Project Strains')
    expect(bare.observation).not.toContain('Project Plasmids')
  })

  it('marks a sub-study in the study list', async () => {
    const { project, parent, child, toolDeps } = await setup()
    const listed = await executeChatTool({ tool: 'list_campaigns', args: {} }, child.id, toolDeps, [])
    expect(listed.observation).toContain(`- [${child.id}] "Round 2" (project=${project.id}) (sub-study of ${parent.id})`)
    expect(listed.observation).not.toContain(`- [${parent.id}] "Round 1" (project=${project.id}) (sub-study`)
  })

  it('refuses a follow-up that a study of another project is named the source of', async () => {
    const { engine, project, child, parent, store } = await setup()
    const other = await engine.createProject({ title: 'Butanol', productTarget: 'n-butanol' })
    const foreign = engine.createCampaign(brief(other.id, 'Butanol round 1'))
    const proposal = (sourceCampaignId: string) => `\`\`\`action-proposal\n{"kind":"start-new-study","summary":"Follow-up","payload":{"title":"Round 3","goal":"Test the winner at scale","sourceCampaignId":"${sourceCampaignId}","projectId":"${project.id}"}}\n\`\`\``

    // The assistant is talking about the lysine study, so a follow-up of it is filed under it.
    expect(extractActionProposals(proposal(parent.id), child.id, store).proposals).toHaveLength(1)
    // A butanol study cannot be what a lysine study builds on.
    expect(extractActionProposals(proposal(foreign.id), child.id, store).proposals).toHaveLength(0)
  })
})
