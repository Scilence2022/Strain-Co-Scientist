import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExperimentalResult, StrainInstance } from '../src/shared/domain'
import {
  analyzeLineageEffects,
  buildLineageTree,
  formatGenotypeSummary,
  lineageSummaryForPrompts
} from '../src/shared/strainLineage'
import { parseExperimentalBatch, welchTTest } from '../src/shared/batchImport'
import {
  exportPlateMapCsv,
  generatePlackettBurmanMatrix,
  generatePromoterRbsGrid,
  generateSingleFactorDeconvolution
} from '../src/shared/doe'
import { KnowledgeEntries } from '../src/main/knowledge/KnowledgeEntries'
import { LiteratureLibrary } from '../src/main/reference/LiteratureLibrary'
import { importProjectArchive, serializeProjectArchive } from '../src/main/memory/ProjectArchive'
import { Store } from '../src/main/memory/Store'
import { campaign, design } from './fixtures'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

const cleanup: { stores: Store[]; roots: string[] } = { stores: [], roots: [] }

afterEach(async () => {
  await Promise.all(cleanup.stores.splice(0).map((s) => s.close()))
  await Promise.all(cleanup.roots.splice(0).map((r) => rm(r, { recursive: true, force: true })))
})

function mkResult(
  id: string,
  designId: string,
  measuredValue: number,
  baselineValue: number,
  extra: Partial<ExperimentalResult> = {}
): ExperimentalResult {
  return {
    id,
    campaignId: 'c1',
    designId,
    createdAt: Date.now(),
    outcome: measuredValue >= baselineValue ? 'confirmed' : 'refuted',
    metric: 'titer',
    measuredValue,
    baselineValue,
    unit: 'g/L',
    observations: 'measured',
    author: 'Tester',
    status: 'recorded',
    ...extra
  }
}

describe('P2.3 strain genotype lineage, epistasis attribution, batch CSV import & DoE', () => {
  it('builds strain lineage trees, isolates marginal single-edit effects, and flags synergistic/antagonistic epistasis', () => {
    const wt: StrainInstance = {
      id: 'wt',
      campaignId: 'c1',
      label: 'WT',
      appliedEdits: [],
      genotypeSummary: 'WT',
      createdAt: 1
    }
    const sA: StrainInstance = {
      id: 'sA',
      campaignId: 'c1',
      label: 'SCS-A',
      parentStrainId: 'wt',
      appliedEdits: [{ type: 'knockout', targets: ['ldhA'], details: 'remove lactate' }],
      genotypeSummary: formatGenotypeSummary([{ type: 'knockout', targets: ['ldhA'], details: 'remove lactate' }]),
      createdAt: 2
    }
    const sB: StrainInstance = {
      id: 'sB',
      campaignId: 'c1',
      label: 'SCS-B',
      parentStrainId: 'wt',
      appliedEdits: [{ type: 'overexpression', targets: ['mvaE'], details: 'boost flux' }],
      genotypeSummary: formatGenotypeSummary([{ type: 'overexpression', targets: ['mvaE'], details: 'boost flux' }]),
      createdAt: 3
    }
    const sSyn: StrainInstance = {
      id: 'sAB_syn',
      campaignId: 'c1',
      label: 'SCS-AB-Syn',
      parentStrainId: 'sA',
      appliedEdits: [
        { type: 'knockout', targets: ['ldhA'], details: 'remove lactate' },
        { type: 'overexpression', targets: ['mvaE'], details: 'boost flux' }
      ],
      genotypeSummary: 'ΔldhA, ↑mvaE',
      createdAt: 4
    }
    const sC: StrainInstance = {
      id: 'sC',
      campaignId: 'c1',
      label: 'SCS-C',
      parentStrainId: 'wt',
      appliedEdits: [{ type: 'knockout', targets: ['pta'], details: 'block acetate' }],
      genotypeSummary: 'Δpta',
      createdAt: 5
    }
    const sAnt: StrainInstance = {
      id: 'sAC_ant',
      campaignId: 'c1',
      label: 'SCS-AC-Ant',
      parentStrainId: 'sA',
      appliedEdits: [
        { type: 'knockout', targets: ['ldhA'], details: 'remove lactate' },
        { type: 'knockout', targets: ['pta'], details: 'block acetate' }
      ],
      genotypeSummary: 'ΔldhA, Δpta',
      createdAt: 6
    }

    const strains = [wt, sA, sB, sSyn, sC, sAnt]
    // WT=1.0; ΔldhA=+20% (1.2); ↑mvaE=+30% (1.3); ΔldhA+↑mvaE expected=+50%, observed=+120% (2.2) => synergistic
    // Δpta=+25% (1.25); ΔldhA+Δpta expected=+45%, observed=-10% (0.9) => antagonistic
    const results: ExperimentalResult[] = [
      mkResult('r_wt', 'd1', 1.0, 1.0, { strainId: 'wt' }),
      mkResult('r_a', 'd1', 1.2, 1.0, { strainId: 'sA' }),
      mkResult('r_b', 'd1', 1.3, 1.0, { strainId: 'sB' }),
      mkResult('r_ab', 'd1', 2.2, 1.0, { strainId: 'sAB_syn' }),
      mkResult('r_c', 'd1', 1.25, 1.0, { strainId: 'sC' }),
      mkResult('r_ac', 'd1', 0.9, 1.0, { strainId: 'sAC_ant' })
    ]

    const tree = buildLineageTree(strains, results)
    expect(tree).toHaveLength(1)
    expect(tree[0].strain.id).toBe('wt')
    expect(tree[0].children.map((c) => c.strain.id)).toEqual(['sA', 'sB', 'sC'])

    const analysis = analyzeLineageEffects(strains, results)
    expect(analysis.editEffects.length).toBeGreaterThanOrEqual(3)
    const syn = analysis.epistasis.find((e) => e.strainId === 'sAB_syn')
    const ant = analysis.epistasis.find((e) => e.strainId === 'sAC_ant')
    expect(syn?.interaction).toBe('synergistic')
    expect(syn?.expectedAdditiveChange).toBeCloseTo(0.5, 2)
    expect(ant?.interaction).toBe('antagonistic')

    const promptText = lineageSummaryForPrompts(strains, results)
    expect(promptText).toContain('SCS-AB-Syn')
    expect(promptText).toContain('synergistic')
  })

  it('computes accurate Welch t-test p-values and parses CSV/TSV batches with yield & productivity', () => {
    const wt = [1.0, 1.1, 0.9, 1.05]
    const tr = [2.2, 2.4, 2.1, 2.3]
    const tRes = welchTTest(tr, wt)
    expect(tRes).toBeDefined()
    expect(tRes!.tStat).toBeGreaterThan(10)
    expect(tRes!.pValue).toBeLessThan(0.001)

    const d = design('d1', 'c1')
    d.title = 'Mevalonate high flux'
    const csv = [
      'design\tstrain\tis_control\tmeasured\tunit\tmetric\tconditions\tassay\tsubstrate_consumed\tod600\ttime_hours',
      '\tWT\ttrue\t1.0\tg/L\ttiter\tM9\tHPLC\t20\t3.0\t24',
      '\tWT\ttrue\t1.1\tg/L\ttiter\tM9\tHPLC\t20\t3.1\t24',
      '\tWT\ttrue\t0.9\tg/L\ttiter\tM9\tHPLC\t20\t2.9\t24',
      'Mevalonate high flux\tSCS-1\tfalse\t2.2\tg/L\ttiter\tM9\tHPLC\t20\t4.0\t24',
      'Mevalonate high flux\tSCS-1\tfalse\t2.4\tg/L\ttiter\tM9\tHPLC\t20\t4.0\t24',
      'Mevalonate high flux\tSCS-1\tfalse\t2.0\tg/L\ttiter\tM9\tHPLC\t20\t4.0\t24',
      'Unknown Design\tSCS-X\tfalse\t1.5\tg/L\ttiter\tM9\tHPLC\t20\t3.5\t24'
    ].join('\n')

    const preview = parseExperimentalBatch(csv, { campaignId: 'c1', designs: [d] })
    expect(preview.delimiter).toBe('\t')
    expect(preview.unmatchedRows).toBe(1)
    expect(preview.records).toHaveLength(1)
    expect(preview.records[0].designId).toBe('d1')
    expect(preview.records[0].outcome).toBe('confirmed')
    expect(preview.records[0].replicates).toBe(3)

    const matchedGroup = preview.groups.find((g) => g.designId === 'd1')!
    expect(matchedGroup.mean).toBeCloseTo(2.2, 2)
    expect(matchedGroup.controlMean).toBeCloseTo(1.0, 2)
    expect(matchedGroup.carbonYield).toBeCloseTo(2.2 / 20, 3)
    expect(matchedGroup.specificProductivity).toBeCloseTo(2.2 / (4.0 * 24), 4)
    expect(matchedGroup.welch!.pValue).toBeLessThan(0.01)
  })

  it('generates single-factor deconvolution, Plackett-Burman screening, PromoterxRBS grid, and safe 96-well CSVs', () => {
    const d = design('d1', 'Stacked Strain')
    d.interventions = [
      { type: 'knockout', targets: ['ldhA', 'pflB'], details: 'block fermentation' },
      { type: 'overexpression', targets: ['=FORMULA_RISK'], details: 'test CSV neutralization' }
    ]
    const single = generateSingleFactorDeconvolution(d)
    expect(single.runs).toHaveLength(5) // 1 parent + 3 single + 1 full combo

    const pb = generatePlackettBurmanMatrix([
      { name: 'ldhA', low: 'WT', high: 'KO' },
      { name: 'pflB', low: 'WT', high: 'KO' },
      { name: 'adhE', low: 'WT', high: 'KO' },
      { name: 'mvaE', low: 'native', high: 'Ptac' }
    ])
    expect(pb.runs).toHaveLength(8) // PB-8
    expect(pb.runs[7].isControl).toBe(true)

    const grid = generatePromoterRbsGrid(['P1', 'P2'], ['R1', 'R2', 'R3'], 'hmgS')
    expect(grid.runs).toHaveLength(6)

    const csv = exportPlateMapCsv(single, { replicates: 2, includeBlankControl: true })
    const lines = csv.split('\n')
    expect(lines[0]).toContain('Plate,Well,Run,Label,Control,Replicate')
    expect(lines[1]).toContain('Plate-1,A01,1,')
    // Ensure formula-like header/name cannot inject executable CSV formulas.
    expect(lines[0]).toContain("'=FORMULA_RISK")
  })

  it('persists strains in Store snapshots and preserves them across portable .scs ProjectArchive round-trip', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strain-p2-lineage-'))
    cleanup.roots.push(root)
    const store = new Store(root)
    cleanup.stores.push(store)

    const c = campaign('orig1')
    store.upsertCampaign(c)
    const d = design('d1', 'Target Design')
    d.campaignId = c.id
    store.upsertDesign(d)

    const strain: StrainInstance = {
      id: 'st_1',
      campaignId: c.id,
      label: 'SCS-01',
      designId: d.id,
      appliedEdits: [{ type: 'knockout', targets: ['ldhA'], details: 'clean knockout' }],
      genotypeSummary: 'ΔldhA',
      createdAt: Date.now()
    }
    store.upsertStrain(strain)
    await store.flush()

    const reopened = new Store(root)
    cleanup.stores.push(reopened)
    expect(reopened.getStrains('orig1')).toHaveLength(1)
    expect(reopened.getStrains('orig1')[0].label).toBe('SCS-01')

    const knowledge = new KnowledgeEntries(store)
    const literature = new LiteratureLibrary(store)
    const { contents } = await serializeProjectArchive(store, knowledge, literature, 'orig1')
    const imported = await importProjectArchive(store, knowledge, literature, contents)
    expect(store.getStrains(imported.campaign.id)).toHaveLength(1)
    expect(store.getStrains(imported.campaign.id)[0].genotypeSummary).toBe('ΔldhA')
  })
})
