import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { campaign, design, snapshot } from './fixtures'
import { DEFAULT_SETTINGS, type MetaReview } from '../src/shared/domain'
import {
  compareRoadmaps,
  deriveStageStatus,
  normalizeStageKind,
  summarizeEvidenceStanding
} from '../src/shared/roadmap'
import type { LLMRequest, LLMResponse } from '../src/main/llm/types'
import { createI18n } from '../src/renderer/src/i18n/locale'
import { buildOverviewMarkdown } from '../src/renderer/src/overviewMarkdown'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { Store } from '../src/main/memory/Store'
import { EngineContext } from '../src/main/engine/context'
import { MetaReviewAgent } from '../src/main/engine/agents/MetaReviewAgent'
import { KnowledgeEntries } from '../src/main/knowledge/KnowledgeEntries'
import { KnowledgeRetrieval } from '../src/main/knowledge/KnowledgeRetrieval'
import { LiteratureFullText } from '../src/main/reference/LiteratureFullText'
import { LiteratureLibrary } from '../src/main/reference/LiteratureLibrary'

const active: { store: Store; root: string }[] = []

async function setup(
  complete: (request: LLMRequest) => Promise<LLMResponse>,
  locale: 'en' | 'zh-CN' = 'en'
) {
  const root = await mkdtemp(join(tmpdir(), 'strain-metareview-'))
  const store = new Store(root)
  active.push({ store, root })
  const c = campaign()
  c.productTarget = 'L-tryptophan'
  c.host = { preset: 'ecoli', strainBackground: 'MG1655' }
  store.upsertCampaign(c)
  const entries = new KnowledgeEntries(store)
  const knowledge = new KnowledgeRetrieval(store, entries, new LiteratureFullText(store), new LiteratureLibrary(store))
  const settings = structuredClone(DEFAULT_SETTINGS)
  settings.ui.locale = locale
  const ctx = new EngineContext(
    store,
    { complete, ping: async () => '' },
    { available: false } as never,
    { available: false } as never,
    settings,
    vi.fn(),
    undefined,
    knowledge
  )
  return { store, campaign: c, entries, ctx, agent: new MetaReviewAgent(ctx) }
}

const response = (text: string): LLMResponse => ({ text, model: 'test', usage: { inputTokens: 1, outputTokens: 1 } })

afterEach(async () => {
  for (const { store, root } of active.splice(0)) {
    await store.flush()
    await rm(root, { recursive: true, force: true })
  }
})

describe('MetaReviewAgent context, truncation fix, and structured parsing', () => {
  it('preserves the newest reviews & matches when >25 exist and enriches prompt context', async () => {
    let capturedPrompt = ''
    const { store, campaign: c, entries, agent } = await setup(async (req) => {
      capturedPrompt = req.prompt
      return response(JSON.stringify({
        critiquePatterns: ['Feedback inhibition at trpE'],
        agentFeedback: { generation: 'Avoid plasmid burden' },
        overview: {
          summary: 'Staged convergence on chromosomal trpE.\n\nValidate minimal discriminator first.',
          openGaps: ['Baseline MG1655 L-Trp titer in MOPS medium not yet recorded'],
          areas: [
            {
              phaseLabel: 'Phase 1',
              stageKind: 'sequential',
              title: 'Chromosomal trpE feedback release',
              justification: 'Relieves terminal feedback inhibition.',
              dependsOn: ['Phase 0 baseline'],
              decisionRule: 'Proceed if L-Trp titer increases >= 2-fold vs MG1655',
              readouts: ['L-Trp titer', 'anthranilate', 'OD600'],
              exampleExperiments: ['Scarless knock-in at native trpE locus'],
              relatedDesigns: [1]
            },
            {
              phaseLabel: 'Contingency',
              stageKind: 'backup',
              title: 'AroE cofactor swap',
              justification: 'Fallback if NADPH becomes limiting.',
              exampleExperiments: ['Replace NADPH-dependent AroE'],
              relatedDesigns: [2]
            }
          ]
        },
        suggestedExperts: []
      }))
    }, 'zh-CN')

    const d1 = {
      ...design('d1', c.id),
      title: 'Chromosomal trpE-fbr',
      summary: 'Single-copy feedback-resistant trpE',
      status: 'flagged' as const,
      elo: 1310,
      interventions: [{ type: 'enzyme-engineering' as const, targets: ['trpE'], details: 'S40F' }],
      metabolicTargets: [{
        id: 'mt1',
        name: 'Anthranilate synthase',
        category: 'rate-limiting-step' as const,
        hypothesis: 'Release Trp feedback',
        readout: 'L-Trp HPLC',
        limitation: 'Growth burden'
      }],
      simulation: {
        backend: 'core-ts' as const,
        modelId: 'ecoli_core',
        computedAt: 1,
        verdict: 'feasible' as const,
        growthRatio: 0.92,
        essentialityAlerts: [],
        notes: []
      }
    }
    const d2 = { ...design('d2', c.id), title: 'AroE NADH variant', elo: 1250 }
    const dRej = { ...design('dRej', c.id), title: 'High-copy trpEDCBA plasmid', status: 'rejected' as const }
    store.upsertDesign(d1)
    store.upsertDesign(d2)
    store.upsertDesign(dRej)

    // Add 32 reviews & 32 matches: newest ones (#26-#32) must NOT be dropped.
    for (let i = 1; i <= 32; i++) {
      store.addReview({
        id: `rev-${i}`,
        designId: 'd1',
        campaignId: c.id,
        type: 'full',
        createdAt: i,
        scores: { effectiveness: 8 },
        verdict: 'pass',
        narrative: `Review marker #${i}`,
        evidence: [],
        author: 'Reflection'
      })
      store.addMatch({
        id: `m-${i}`,
        campaignId: c.id,
        cycle: i,
        createdAt: i,
        designAId: 'd1',
        designBId: 'd2',
        winnerId: 'd1',
        mode: 'debate',
        transcript: '',
        rationale: `Match rationale #${i}`,
        eloDelta: 10
      })
    }
    store.addReview({
      id: 'rev-rej',
      designId: 'dRej',
      campaignId: c.id,
      type: 'initial',
      createdAt: 40,
      scores: { safety: 8 },
      verdict: 'reject',
      narrative: 'Severe plasmid instability without antibiotic selection',
      evidence: [],
      author: 'Reflection'
    })

    await entries.save(c.id, {
      author: 'Scientist',
      kind: 'constraint',
      status: 'active',
      statement: 'No antibiotic plasmids allowed in L-tryptophan fed-batch',
      sources: [{ kind: 'design', id: 'd1', note: 'Fermentation constraint' }]
    })

    store.upsertStrain({
      id: 's1',
      campaignId: c.id,
      label: 'SCS-01',
      appliedEdits: [{ type: 'knockout', targets: ['trpR'], details: 'delete trpR' }],
      genotypeSummary: 'ΔtrpR',
      createdAt: 1
    })
    store.addResult({
      id: 'res-s1',
      campaignId: c.id,
      designId: 'd1',
      strainId: 's1',
      strainLabel: 'SCS-01',
      outcome: 'partial',
      measuredValue: 1.4,
      baselineValue: 1.0,
      unit: 'g/L',
      observations: 'Improved 40%',
      author: 'Lab',
      status: 'recorded',
      createdAt: 2
    })

    const meta = await agent.synthesize(c, 8)

    // Newest review & match (#32) are present; oldest (#1) was outside the 25-item window.
    expect(capturedPrompt).toContain('Review marker #32')
    expect(capturedPrompt).not.toContain('Review marker #1\n')
    expect(capturedPrompt).toContain('Match rationale #32')
    expect(capturedPrompt).not.toContain('Match rationale #1\n')

    // Enriched context blocks
    expect(capturedPrompt).toContain('Shortlisted')
    expect(capturedPrompt).toContain('Interventions: [enzyme-engineering] trpE')
    expect(capturedPrompt).toContain('Targets: Anthranilate synthase (rate-limiting-step)')
    expect(capturedPrompt).toContain('Simulation (core-ts): feasible, growth 92%')
    expect(capturedPrompt).toContain('REJECTED DESIGNS / RULED-OUT PATHS:')
    expect(capturedPrompt).toContain('High-copy trpEDCBA plasmid: Severe plasmid instability')
    expect(capturedPrompt).toContain('No antibiotic plasmids allowed in L-tryptophan fed-batch')
    expect(capturedPrompt).toContain('STRAIN LINEAGE & EPISTASIS ANALYSIS:')
    expect(capturedPrompt).toContain('SCS-01')
    expect(capturedPrompt).toContain('Simplified Chinese (简体中文)')

    // Structured output parsing & stageKind alias normalization
    expect(meta.overview.openGaps).toEqual(['Baseline MG1655 L-Trp titer in MOPS medium not yet recorded'])
    expect(meta.overview.areas[0]).toMatchObject({
      phaseLabel: 'Phase 1',
      stageKind: 'sequential',
      dependsOn: ['Phase 0 baseline'],
      decisionRule: 'Proceed if L-Trp titer increases >= 2-fold vs MG1655',
      readouts: ['L-Trp titer', 'anthranilate', 'OD600'],
      relatedDesignIds: ['d1']
    })
    expect(meta.overview.areas[1].stageKind).toBe('contingency')
  })

  it('omits Chinese output directive when locale is English and tolerates legacy JSON shape', async () => {
    let capturedPrompt = ''
    const { store, campaign: c, agent } = await setup(async (req) => {
      capturedPrompt = req.prompt
      return response(JSON.stringify({
        critiquePatterns: [],
        agentFeedback: {},
        overview: {
          summary: 'Legacy summary',
          areas: [{ title: 'Legacy area', justification: 'Why', exampleExperiments: ['Exp 1'], relatedDesigns: [1] }]
        },
        suggestedExperts: []
      }))
    }, 'en')

    store.upsertDesign({ ...design('d1', c.id), title: 'Delta trpR' })
    const meta = await agent.generate(c, 2)

    expect(capturedPrompt).not.toContain('Simplified Chinese')
    expect(meta.overview.openGaps).toBeUndefined()
    expect(meta.overview.areas[0]).toEqual({
      title: 'Legacy area',
      justification: 'Why',
      exampleExperiments: ['Exp 1'],
      relatedDesignIds: ['d1']
    })
  })
})

describe('shared roadmap helpers and localized Markdown export', () => {
  it('normalizes stage kinds and derives stage validation status from linked designs', () => {
    expect(normalizeStageKind('PARALLEL')).toBe('parallel')
    expect(normalizeStageKind('gate')).toBe('sequential')
    expect(normalizeStageKind('fallback')).toBe('contingency')
    expect(normalizeStageKind('reference')).toBe('baseline')
    expect(normalizeStageKind('unknown-value')).toBeUndefined()

    const designs = [
      { ...design('d1'), status: 'active' as const, evidence: 'predicted-only' as const },
      { ...design('d2'), status: 'flagged' as const, evidence: 'predicted-only' as const },
      { ...design('d3'), status: 'active' as const, evidence: 'measured-partial' as const },
      { ...design('d4'), status: 'active' as const, evidence: 'measured-confirmed' as const },
      { ...design('d5'), status: 'active' as const, evidence: 'measured-refuted' as const }
    ]

    expect(deriveStageStatus({ relatedDesignIds: [] }, designs)).toBe('planned')
    expect(deriveStageStatus({ relatedDesignIds: ['d1'] }, designs)).toBe('planned')
    expect(deriveStageStatus({ relatedDesignIds: ['d1', 'd2'] }, designs)).toBe('shortlisted')
    expect(deriveStageStatus({ relatedDesignIds: ['d2', 'd3'] }, designs)).toBe('partial')
    expect(deriveStageStatus({ relatedDesignIds: ['d3', 'd4'] }, designs)).toBe('validated')
    expect(deriveStageStatus({ relatedDesignIds: ['d5'] }, designs)).toBe('refuted')
  })

  it('summarises evidence standing and compares cycles accurately', () => {
    const d1 = { ...design('d1'), status: 'flagged' as const, evidence: 'measured-confirmed' as const }
    const d2 = { ...design('d2'), status: 'active' as const, evidence: 'predicted-only' as const }
    const dRej = { ...design('dRej'), status: 'rejected' as const }

    const emptyStanding = summarizeEvidenceStanding([d1, d2, dRej], [])
    expect(emptyStanding.isModelOnly).toBe(true)
    expect(emptyStanding.activeDesigns).toBe(2)
    expect(emptyStanding.shortlistedDesigns).toBe(1)

    const measuredStanding = summarizeEvidenceStanding([d1, d2], [
      { id: 'r1', campaignId: 'c1', designId: 'd1', createdAt: 1, outcome: 'confirmed', observations: 'ok', author: 'A', status: 'recorded' },
      { id: 'r2', campaignId: 'c1', designId: 'd2', createdAt: 2, outcome: 'refuted', observations: 'no', author: 'A', status: 'disputed' }
    ])
    expect(measuredStanding.isModelOnly).toBe(false)
    expect(measuredStanding.recordedResults).toBe(1)
    expect(measuredStanding.confirmedDesigns).toBe(1)

    const prev: MetaReview = {
      id: 'm1', campaignId: 'c1', cycle: 4, createdAt: 1,
      critiquePatterns: ['Old issue', 'Shared issue'],
      agentFeedback: {},
      overview: {
        summary: 'v1',
        areas: [
          { title: 'Phase 0 Baseline', justification: '', exampleExperiments: [], relatedDesignIds: [] },
          { title: 'Old branch', justification: '', exampleExperiments: [], relatedDesignIds: [] }
        ]
      },
      suggestedExperts: []
    }
    const curr: MetaReview = {
      ...prev,
      id: 'm2',
      cycle: 8,
      critiquePatterns: ['Shared issue', 'New critique'],
      overview: {
        summary: 'v2',
        areas: [
          { title: 'Phase 0 Baseline', justification: '', exampleExperiments: [], relatedDesignIds: [] },
          { title: 'Phase 1 trpE', justification: '', exampleExperiments: [], relatedDesignIds: [] }
        ]
      }
    }
    const diff = compareRoadmaps(curr, prev)
    expect(diff.previousCycle).toBe(4)
    expect(diff.addedStages).toEqual(['Phase 1 trpE'])
    expect(diff.removedStages).toEqual(['Old branch'])
    expect(diff.newCritiques).toEqual(['New critique'])
    expect(diff.resolvedCritiques).toEqual(['Old issue'])
  })

  it('builds localized Markdown export in Chinese and English', () => {
    const snap = snapshot('c1')
    snap.campaign.title = 'E.coli Tryptophan'
    snap.designs = [{ ...design('d1', 'c1'), title: 'trpE-fbr knock-in', elo: 1290 }]
    const meta: MetaReview = {
      id: 'm1',
      campaignId: 'c1',
      cycle: 12,
      createdAt: Date.UTC(2026, 0, 15),
      critiquePatterns: ['Unverified baseline'],
      agentFeedback: { generation: 'Focus on chromosomal edits' },
      overview: {
        summary: 'Staged roadmap summary.',
        openGaps: ['Missing MOPS baseline'],
        areas: [{
          phaseLabel: 'Phase 1',
          stageKind: 'sequential',
          title: 'Feedback release',
          justification: 'Core bottleneck.',
          dependsOn: ['Phase 0'],
          decisionRule: '2x titer increase',
          readouts: ['L-Trp'],
          exampleExperiments: ['Construct trpE knock-in'],
          relatedDesignIds: ['d1']
        }]
      },
      suggestedExperts: []
    }

    const zh = createI18n('zh-CN')
    const mdZh = buildOverviewMarkdown(snap, meta, zh.t, zh.dateTime)
    expect(mdZh).toContain('# 研究总结与工程路线 — E.coli Tryptophan')
    expect(mdZh).toContain('## 分阶段工程路线')
    expect(mdZh).toContain('Go / No-Go 决策判据')
    expect(mdZh).toContain('## 关键缺口与待补齐前提')
    expect(mdZh).toContain('Missing MOPS baseline')

    const en = createI18n('en')
    const mdEn = buildOverviewMarkdown(snap, meta, en.t, en.dateTime)
    expect(mdEn).toContain('# Research summary & roadmap — E.coli Tryptophan')
    expect(mdEn).toContain('## Staged engineering roadmap')
    expect(mdEn).toContain('Go / No-Go decision rule')
    expect(mdEn).toContain('trpE-fbr knock-in (Elo 1290, Predicted only)')
  })
})
