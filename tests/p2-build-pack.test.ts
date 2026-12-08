import { describe, expect, it } from 'vitest'
import {
  HOST_BUILD_RULES,
  computeTm,
  designHostBuildPlan,
  exportBuildPackFasta,
  exportBuildPackGenBank,
  exportBuildPackSbol3,
  exportPrimerOrderCsv,
  gcPercent,
  parseFasta,
  reverseComplement,
  scanCas9Guides
} from '../src/shared/buildPack'
import { campaign, design } from './fixtures'

// Real deterministic synthetic locus (~240 bp) containing both + and - NGG PAMs without AAAA/TTTT/GGGG/CCCC runs in ideal spacer regions.
const TEST_LOCUS_SEQ =
  'ATGCTAGCTAGCATCGATCGTAGCTAGCTAGCATCGATCGTACGATCGAT' +
  'CGATCGATCGATAGCATCGATCGATCGATAGCATCGATCGTAGCTAGGCT' +
  'AGCTAGCATCGGATCGTAGCTAGCTAGCATCGATCGTAGCTAGGCTAGCA' +
  'TCGATCGTAGCTAGCTAGCATCGATCGTAGCTAGCATCGATCGTAGCTAC' +
  'GATCGTAGCTAGCATCGATCGATAGCATCGATCGTAGCTAGCATCGATCG'

describe('P2.4 host-specific molecular build pack & sequence-grounded exporters', () => {
  it('defines distinct host homology arm lengths and editing systems per chassis', () => {
    expect(HOST_BUILD_RULES.ecoli.homologyArmBp).toBe(50)
    expect(HOST_BUILD_RULES.scerevisiae.homologyArmBp).toBe(300)
    expect(HOST_BUILD_RULES.cglutamicum.homologyArmBp).toBe(800)
    expect(HOST_BUILD_RULES.ppastoris.homologyArmBp).toBe(1000)
    expect(HOST_BUILD_RULES.ecoli.editingSystem).not.toEqual(HOST_BUILD_RULES.scerevisiae.editingSystem)
  })

  it('never fabricates DNA sequences when no FASTA is provided across all 4 export formats', () => {
    const c = campaign('c1')
    c.host = { preset: 'scerevisiae' }
    const d = design('d1', 'Delete competing dehydrogenase')
    d.interventions = [{ type: 'knockout', targets: ['PDC1'], details: 'Redirect pyruvate' }]

    const plan = designHostBuildPlan(c, d)
    expect(plan.hostRule.homologyArmBp).toBe(300)
    expect(plan.allSequencesProvided).toBe(false)
    expect(plan.targets).toHaveLength(1)
    expect(plan.targets[0].sequenceRequired).toBe(true)
    expect(plan.targets[0].guides).toEqual([])
    expect(plan.targets[0].primers).toEqual([])

    const gb = exportBuildPackGenBank(plan)
    expect(gb).toContain('SEQUENCE_REQUIRED')
    expect(gb).toContain('0 bp    DNA')

    const sbol = JSON.parse(exportBuildPackSbol3(plan))
    expect(sbol['@graph'].some((node: Record<string, unknown>) => node['@type'] === 'sbol:Sequence')).toBe(false)

    const fasta = exportBuildPackFasta(plan)
    expect(fasta).toContain('SEQUENCE_REQUIRED')
    expect(fasta).not.toContain('\nATGC')

    const primerCsv = exportPrimerOrderCsv(plan)
    expect(primerCsv).toContain('PDC1_SEQUENCE_REQUIRED')
  })

  it('designs sgRNAs, homology arms, verification primers, GenBank, SBOL3, FASTA & Primer CSV when FASTA sequence is supplied', () => {
    const parsed = parseFasta(`>ldhA E. coli lactate dehydrogenase locus\n${TEST_LOCUS_SEQ}`)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].id).toBe('ldhA')
    expect(reverseComplement('ATGCCN')).toBe('NGGCAT')
    expect(gcPercent('GGCCAA')).toBeCloseTo(66.7, 1)
    expect(computeTm('ATGCTAGCTAGCATCGATCG')).toBeGreaterThan(45)

    const guides = scanCas9Guides(TEST_LOCUS_SEQ)
    expect(guides.length).toBeGreaterThan(0)
    expect(guides[0].spacer).toHaveLength(20)
    expect(guides[0].pam).toMatch(/^[ACGT]GG$/)

    const c = campaign('c2')
    c.host = { preset: 'ecoli' }
    const d = design('d2', 'Clean E. coli ldhA knockout')
    d.interventions = [{ type: 'knockout', targets: ['ldhA'], details: 'Clean scarless deletion' }]

    const plan = designHostBuildPlan(c, d, `>ldhA E. coli locus\n${TEST_LOCUS_SEQ}`)
    expect(plan.allSequencesProvided).toBe(true)
    const spec = plan.targets[0]
    expect(spec.sequenceRequired).toBe(false)
    expect(spec.homologyArms.requiredBp).toBe(50)
    expect(spec.homologyArms.upstreamBp).toBe(50)
    expect(spec.homologyArms.downstreamBp).toBe(50)
    expect(spec.primers.length).toBeGreaterThanOrEqual(2)
    expect(spec.guides.length).toBeGreaterThan(0)

    const gb = exportBuildPackGenBank(plan)
    expect(gb).toContain('LOCUS       ldhA')
    expect(gb).toContain('FEATURES')
    expect(gb).toContain('ORIGIN')
    expect(gb).toContain('1 atgctagcta')

    const sbol = JSON.parse(exportBuildPackSbol3(plan))
    expect(sbol['@context'].sbol).toBe('http://sbols.org/v3#')
    const seqNode = sbol['@graph'].find((n: Record<string, unknown>) => n['@type'] === 'sbol:Sequence')
    expect(seqNode['sbol:elements']).toBe(TEST_LOCUS_SEQ)

    const fasta = exportBuildPackFasta(plan)
    expect(fasta).toContain('>ldhA_locus')
    expect(fasta).toContain('>ldhA_sgRNA_1')
    expect(fasta).toContain('>ldhA_ver_F')

    const csv = exportPrimerOrderCsv(plan)
    expect(csv).toContain('Name,Target,Role,Sequence_5_to_3,Length_bp,GC_pct,Tm_C,Notes')
    expect(csv).toContain('ldhA_ver_F')
  })

  it('places colony-PCR verification primers strictly outside donor homology arms and annotates true GenBank coordinates', () => {
    const c = campaign('c3')
    c.host = { preset: 'ecoli' }
    const d = design('d3', 'External verification flank check')
    d.interventions = [{ type: 'knockout', targets: ['ldhA'], details: 'Clean knockout' }]

    const plan = designHostBuildPlan(c, d, `>ldhA\n${TEST_LOCUS_SEQ}`)
    const spec = plan.targets[0]
    const verF = spec.primers.find((p) => p.role === 'forward-verify')!
    const verR = spec.primers.find((p) => p.role === 'reverse-verify')!
    const armUpF = spec.primers.find((p) => p.role === 'arm-up-fwd')!
    const armDnR = spec.primers.find((p) => p.role === 'arm-down-rev')!

    expect(verF).toBeDefined()
    expect(verR).toBeDefined()
    expect(spec.homologyArms.verifyOuterFlankBp).toBeGreaterThanOrEqual(40)
    expect(spec.homologyArms.upstreamStart).toBeGreaterThan(verF.lengthBp)
    expect(spec.homologyArms.downstreamEnd).toBeLessThan(TEST_LOCUS_SEQ.length - verR.lengthBp + 1)
    expect(verF.sequence).not.toBe(armUpF.sequence)
    expect(verR.sequence).not.toBe(armDnR.sequence)
    expect(spec.homologyArms.upstreamArm).not.toContain(verF.sequence)
    expect(spec.homologyArms.downstreamArm).not.toContain(reverseComplement(verR.sequence))

    const gb = exportBuildPackGenBank(plan)
    expect(gb).toContain(`primer_bind     1..${verF.lengthBp}`)
    expect(gb).toContain(`misc_feature    ${spec.homologyArms.upstreamStart}..${spec.homologyArms.upstreamEnd}`)
    expect(gb).toContain(`misc_feature    ${spec.homologyArms.downstreamStart}..${spec.homologyArms.downstreamEnd}`)
    expect(gb).toContain(`primer_bind     complement(${TEST_LOCUS_SEQ.length - verR.lengthBp + 1}..${TEST_LOCUS_SEQ.length})`)
  })

  it('omits colony-PCR verification primers with an explicit warning when sequence lacks external flanks outside homology arms', () => {
    const c = campaign('c4')
    c.host = { preset: 'ecoli' }
    const d = design('d4', 'Short locus without external flanks')
    d.interventions = [{ type: 'knockout', targets: ['ldhA'], details: 'Short sequence' }]

    const shortSeq = TEST_LOCUS_SEQ.slice(0, 120)
    const plan = designHostBuildPlan(c, d, `>ldhA\n${shortSeq}`)
    const spec = plan.targets[0]

    expect(spec.primers.some((p) => p.role === 'forward-verify')).toBe(false)
    expect(spec.primers.some((p) => p.role === 'reverse-verify')).toBe(false)
    expect(spec.primers.some((p) => p.role === 'arm-up-fwd')).toBe(true)
    expect(spec.homologyArms.verifyOuterFlankBp).toBe(0)
    expect(spec.homologyArms.warning).toContain('unintegrated donor DNA')
  })
})
