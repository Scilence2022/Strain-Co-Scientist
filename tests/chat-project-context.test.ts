import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chatScopeForContext, type ChatActionKind, type ChatViewContext } from '../src/shared/chat'
import type { CreateCampaignInput, EngineEvent } from '../src/shared/ipc'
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
  const events: EngineEvent[] = []
  const engine = new Engine((event) => events.push(event), root)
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
  return { engine, project, parent, child, design, plasmid, strain, store, events, contextDeps, toolDeps }
}

function proposalBlock(kind: ChatActionKind, payload: object): string {
  return ['```action-proposal', JSON.stringify({ kind, summary: kind, payload }), '```'].join('\n')
}

async function confirm(engine: Engine, store: Store, context: ChatViewContext, kind: ChatActionKind, payload: object) {
  const [proposal] = extractActionProposals(proposalBlock(kind, payload), context.campaignId, store, context.projectId).proposals
  expect(proposal).toBeDefined()
  const scopeId = chatScopeForContext(context)
  const conversation = await engine.chat.createConversation(scopeId)
  const message = {
    id: proposal.id,
    scopeId,
    conversationId: conversation.id,
    content: '',
    role: 'assistant' as const,
    status: 'complete' as const,
    context,
    proposals: [proposal],
    createdAt: Date.now()
  }
  await store.upsertChatMessage(message)
  const updated = await engine.chat.executeAction(scopeId, message.id, proposal.id, conversation.id)
  return updated.proposals?.[0]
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
    const projectOnly = await assembleChatContext({
      view: 'strains-plasmids', campaignId: null, projectId: contextDeps.store.getCampaign(child.id)?.projectId
    }, contextDeps)
    expect(projectOnly).toContain('1 strain(s), 1 plasmid(s)')
    const none = await assembleChatContext({ view: 'strains-plasmids', campaignId: null }, contextDeps)
    expect(none).toContain('## Module: Strains & Plasmids\nNo active project.')
  })

  it('registers project materials on confirmation even without a study and refreshes only the owning project', async () => {
    const { engine, project, child, parent, store, events } = await setup()
    const context = { view: 'strains-plasmids', subView: 'strains', campaignId: null, projectId: project.id } as const
    const source = { kind: 'custom', origin: 'Reference strain' }
    const before = events.length

    const missing = await confirm(engine, store, context, 'register-project-strain', {
      name: 'Invalid stock', source, plasmidIds: ['unknown-plasmid']
    })
    expect(missing).toMatchObject({ status: 'failed', error: 'Plasmid not found in this project' })
    expect(events.slice(before)).not.toContainEqual({ kind: 'project-assets-changed', projectId: project.id })

    const strain = await confirm(engine, store, context, 'register-project-strain', {
      name: 'E. coli MG1655 WT', genotype: 'Wild type', source
    })
    const plasmid = await confirm(engine, store, {
      ...context, campaignId: child.id, subView: 'plasmids'
    }, 'register-project-plasmid', { name: 'Reference plasmid', source: { kind: 'custom', origin: 'Reference record' } })
    expect(strain).toMatchObject({ status: 'applied', resultSummary: expect.stringContaining('Strains & Plasmids') })
    expect(plasmid).toMatchObject({ status: 'applied', resultSummary: expect.stringContaining('Strains & Plasmids') })
    expect(await engine.assets.listStrains(parent.id)).toMatchObject([{ name: 'E. coli MG1655 WT' }, { name: 'SCS-R2-07' }])
    expect(await engine.assets.listPlasmids(project.id)).toMatchObject([{ name: 'Reference plasmid' }, { name: 'pLys-01' }])
    expect(engine.getSnapshot(child.id)?.strains).toEqual([])
    expect(events.slice(before).filter(({ kind }) => kind === 'project-assets-changed')).toEqual([
      { kind: 'project-assets-changed', projectId: project.id },
      { kind: 'project-assets-changed', projectId: project.id }
    ])
  })

  it('saves knowledge in the selected project or explicitly shared tier and signals both destinations', async () => {
    const { engine, project, store, events } = await setup()
    const context = { view: 'knowledge', campaignId: null, projectId: project.id } as const
    const entry = { statement: 'Project-only observation', kind: 'finding', status: 'active', sources: [] }
    const projectAction = await confirm(engine, store, context, 'save-knowledge-entry', { entry })
    const sharedAction = await confirm(engine, store, context, 'save-knowledge-entry', {
      entry: { ...entry, tier: 'lab', statement: 'Shared lab observation' }
    })

    expect(projectAction).toMatchObject({ status: 'applied', resultSummary: expect.stringContaining('project knowledge') })
    expect(sharedAction).toMatchObject({ status: 'applied', resultSummary: expect.stringContaining('lab knowledge') })
    expect(await engine.knowledge.list(project.id)).toMatchObject([{ statement: 'Project-only observation' }])
    expect(await engine.knowledge.listShared()).toMatchObject([{ statement: 'Shared lab observation', tier: 'lab' }])
    expect(events).toContainEqual({ kind: 'project-knowledge-changed', projectId: project.id })
    expect(events).toContainEqual({ kind: 'shared-knowledge-changed' })
  })

  it('uses the selected project for shared tools without falling back to other projects or requiring a study', async () => {
    const { engine, toolDeps, contextDeps } = await setup()
    const empty = await engine.createProject({ title: 'Project without studies', productTarget: 'Reference' })
    await engine.assets.savePlasmid(empty.id, { name: 'Empty-project reference', source: { kind: 'custom', origin: 'Reference record' } })
    const deps = { ...toolDeps, projectId: empty.id }
    const summary = await executeChatTool({ tool: 'summarize_project_research', args: {} }, null, deps, [])
    expect(summary.observation).toContain('Empty-project reference')
    expect(summary.observation).not.toContain('pLys-01')
    const context = await assembleChatContext({ view: 'literature', campaignId: null, projectId: empty.id }, contextDeps)
    expect(context).toContain('Total saved records: 0')
    const literature = await executeChatTool({ tool: 'search_literature', args: { query: 'reference' } }, null, deps, [])
    expect(literature.trace.status).toBe('ok')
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
    expect(extractActionProposals(proposal(foreign.id), null, store, project.id).proposals).toHaveLength(0)
    const misplaced = proposalBlock('register-project-strain', {
      name: 'Foreign stock', projectId: other.id, source: { kind: 'custom', origin: 'Reference stock' }
    })
    expect(extractActionProposals(misplaced, null, store, project.id).proposals).toHaveLength(0)
  })
})
