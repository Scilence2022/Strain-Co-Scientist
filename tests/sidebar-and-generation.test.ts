import { describe, expect, it, vi } from 'vitest'
import { createI18n } from '../src/renderer/src/i18n/locale'
import { computeSidebarIndicators } from '../src/renderer/src/sidebarStatus'
import { GenerationAgent, splitGenerationBatches } from '../src/main/engine/agents/GenerationAgent'
import type { EngineContext } from '../src/main/engine/context'
import { resolveMaxOutputTokens } from '../src/shared/models'
import { hostKey } from '../src/shared/engineering'
import type { Project } from '../src/shared/domain'
import { campaign, design, snapshot } from './fixtures'

describe('sidebar running vs attention indicators', () => {
  const { t } = createI18n('zh-CN')

  it('separates background running tasks (spinner) from stage-ready attention items (dot)', () => {
    const c = campaign('c1')
    c.status = 'running'
    c.host = { preset: 'ecoli' }
    c.engineering = {
      hosts: [{ id: 'h1', host: { preset: 'ecoli' }, rationale: 'Good', limitations: 'None', source: 'scientist' }],
      selectedHostId: 'h1',
      pathways: [{ id: 'p1', hostKey: hostKey(c.host), title: 'MVA', summary: 'Route', evidence: 'unknown', limitations: 'None', source: 'scientist' }],
      selectedPathwayId: 'p1'
    }
    const snap = snapshot('c1')
    snap.campaign = c
    // The plan is the project's; the study carries a copy of it, and planning suggestions are made for the project.
    const project: Project = {
      id: 'p1', createdAt: 1, updatedAt: 1, title: 'Lysine', productTarget: 'L-lysine', folderPath: '',
      host: c.host, engineering: c.engineering
    }
    c.projectId = 'p1'

    const indicators = computeSidebarIndicators({
      campaigns: [c],
      projects: [project],
      snapshot: snap,
      workspaceTasks: new Map([
        ['ref', { view: 'pathways', status: 'running', labelKey: 'workspace.lookupReference' }],
        ['lit', { view: 'literature', status: 'failed', label: 'Search failed', message: 'Network error' }],
        ['plan', { view: 'pathways', status: 'failed', projectId: 'p1', label: 'Update the plan', message: 'Plan is locked' }]
      ]),
      planningSuggestions: {
        p1: { hosts: { status: 'running', startedAt: 1 } }
      },
      t
    })

    expect(indicators.runningCount).toBe(3)
    expect(indicators.running.has('monitor')).toBe(true)
    expect(indicators.running.has('pathways')).toBe(true)
    expect(indicators.running.has('hosts')).toBe(true)
    expect(indicators.attention.has('literature')).toBe(true)
    expect(indicators.attention.has('monitor')).toBe(false)
    // A project-level task is reported against its project, a study-level one against nothing that can be named.
    expect(indicators.attention.get('pathways')).toEqual([t('sidebar.taskInProject', { task: t('sidebar.attention.taskFailed'), project: 'Lysine' })])
  })

  it('shows a literature search running on the tab it was started from, reported for its project', () => {
    const project: Project = { id: 'p1', createdAt: 1, updatedAt: 1, title: 'Lysine', productTarget: '', folderPath: '' }
    const search = { status: 'running', projectId: 'p1', labelKey: 'workspace.searchLiterature' } as const
    const label = t('sidebar.taskInProject', { task: t('workspace.searchLiterature'), project: 'Lysine' })

    // From the project library, or from a study's literature research step: the spinner stays where the search began.
    for (const view of ['literature', 'literature-research'] as const) {
      const indicators = computeSidebarIndicators({
        campaigns: [], projects: [project], snapshot: null, planningSuggestions: {},
        workspaceTasks: new Map([[`literature:${view}`, { ...search, view }]]), t
      })
      expect(indicators.running.get(view)).toEqual([label])
      expect(indicators.running.has(view === 'literature' ? 'literature-research' : 'literature')).toBe(false)
      expect(indicators.runningCount).toBe(1)
    }
  })

  it('marks the active workflow milestone needing user action with an attention dot', () => {
    const c = campaign('c2')
    c.status = 'draft'
    const snap = snapshot('c2')
    snap.campaign = c

    // Needs host first
    const step1 = computeSidebarIndicators({
      campaigns: [c], projects: [], snapshot: snap, workspaceTasks: new Map(), planningSuggestions: {}, t
    })
    expect(step1.attention.has('hosts')).toBe(true)
    expect(step1.attention.has('pathways')).toBe(false)

    // Host chosen -> needs pathway
    c.host = { preset: 'scerevisiae' }
    const step2 = computeSidebarIndicators({
      campaigns: [c], projects: [], snapshot: snap, workspaceTasks: new Map(), planningSuggestions: {}, t
    })
    expect(step2.attention.has('hosts')).toBe(false)
    expect(step2.attention.has('pathways')).toBe(true)

    // Pathway chosen -> needs literature research review
    c.engineering = {
      hosts: [],
      pathways: [{ id: 'pw1', hostKey: hostKey(c.host), title: 'MVA', summary: 'Route', evidence: 'unknown', limitations: 'None', source: 'scientist' }],
      selectedPathwayId: 'pw1'
    }
    const step3 = computeSidebarIndicators({
      campaigns: [c], projects: [], snapshot: snap, workspaceTasks: new Map(), planningSuggestions: {}, t
    })
    expect(step3.attention.has('literature-research')).toBe(true)

    // Literature deferred & campaign completed with active designs -> designs need review
    c.literatureResearchByPathway = { pw1: 'deferred' }
    c.status = 'completed'
    const d = design('d1', 'c2')
    d.engineeringScope = { id: 'pw1', host: c.host }
    snap.designs = [d]
    const step4 = computeSidebarIndicators({
      campaigns: [c], projects: [], snapshot: snap, workspaceTasks: new Map(), planningSuggestions: {}, t
    })
    expect(step4.attention.has('designs')).toBe(true)
  })
})

describe('generation batching, timeout recovery, and model output limits', () => {
  it('recognizes modern GPT-6 / GPT-5 / Gemini output ceilings instead of clamping to 8K', () => {
    expect(resolveMaxOutputTokens('gpt-6.2-sol', 16_000)).toBe(16_000)
    expect(resolveMaxOutputTokens('gpt-5.2', 24_000)).toBe(24_000)
    expect(resolveMaxOutputTokens('gemini-2.5-pro', 32_000)).toBe(32_000)
  })

  it('splits large seed generation counts into small batches', () => {
    expect(splitGenerationBatches(6)).toEqual([2, 2, 2])
    expect(splitGenerationBatches(5)).toEqual([2, 2, 1])
    expect(splitGenerationBatches(1)).toEqual([1])
  })

  it('chunks 6-design seed generation, retries timed-out batch with 1 design, and preserves partial progress', async () => {
    const c = campaign('c-gen')
    const saved: string[] = []
    let idSeq = 1
    let callNum = 0

    const complete = vi.fn(async (req: { prompt: string; effort?: string }) => {
      callNum++
      // Batch 1 (2 designs): times out on first try -> triggers retry with 1 design at medium effort
      if (callNum === 1) {
        throw new Error('LLM request to Zhongkeyu (中科云) (gpt-6.2-sol) timed out after 300 seconds')
      }
      if (callNum === 2) {
        expect(req.effort).toBe('medium')
        expect(req.prompt).toContain('Generate 1 distinct')
        return { text: '[{"title":"Design Alpha"}]', model: 'gpt-6.2-sol', usage: { inputTokens: 10, outputTokens: 10 } }
      }
      // Batch 2 (2 designs): sees Design Alpha in existingTitles and succeeds with 2 designs
      if (callNum === 3) {
        expect(req.prompt).toContain('Design Alpha')
        return { text: '[{"title":"Design Beta"},{"title":"Design Gamma"}]', model: 'gpt-6.2-sol', usage: { inputTokens: 10, outputTokens: 10 } }
      }
      // Batch 3 (2 designs): fails even on retry -> should keep the 3 designs already generated
      throw new Error('LLM request to Zhongkeyu (中科云) (gpt-6.2-sol) timed out after 300 seconds')
    })

    const ctx = {
      llm: { complete },
      store: { getDesigns: () => [] },
      deepResearch: { available: false },
      mcp: { toolsForAgent: async () => [] },
      knowledgeContext: vi.fn().mockResolvedValue(undefined),
      upsertDesign: vi.fn((d: { title: string }) => saved.push(d.title)),
      log: vi.fn(),
      newId: () => `d-${idSeq++}`
    } as unknown as EngineContext

    const designs = await new GenerationAgent(ctx).generate(c, 'literature', 6, 1)
    expect(designs.map((d) => d.title)).toEqual(['Design Alpha', 'Design Beta', 'Design Gamma'])
    expect(saved).toEqual(['Design Alpha', 'Design Beta', 'Design Gamma'])
  })
})
