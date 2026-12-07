import type { HostPresetId } from '@shared/domain'

export interface CoreReaction {
  id: string
  name: string
  /** Stoichiometry: negative = reactant, positive = product. */
  stoich: Record<string, number>
  lb: number
  ub: number
  /** Normalized or canonical gene identifiers catalyzing this step. */
  genes: string[]
  /** Approximate standard transformed Gibbs energy Δ_rG'° (kJ/mol) at pH 7, I=0.1M. */
  deltaG0KjMol?: number
}

export interface HostCoreModel {
  modelId: string
  host: HostPresetId
  biomassReactionId: string
  /** Metabolites balanced as internal (`S v = 0`). External boundary metabolites are omitted. */
  internalMetabolites: string[]
  reactions: CoreReaction[]
  /** Single-gene deletions known to cause lethal growth arrest on minimal medium. */
  essentialGenes: string[]
  /** Double-gene deletions known to be synthetically lethal. */
  syntheticLethalPairs: [string, string][]
}

/**
 * Shared central-carbon core network adapted per built-in chassis with
 * organism-specific gene nomenclature, isozyme redundancy, and respiratory/ATP yield.
 */
function buildCentralCarbonModel(opts: {
  modelId: string
  host: HostPresetId
  biomassAtpCost: number
  pxpGenes: {
    pfk: string[]
    gap: string[]
    pgk: string[]
    pyk: string[]
    pdh: string[]
    ldh: string[]
    ack: string[]
    adh: string[]
    zwf: string[]
    pgi: string[]
    tkt: string[]
    glt: string[]
    ppc: string[]
    atp: string[]
  }
  essentialGenes: string[]
  syntheticLethalPairs: [string, string][]
}): HostCoreModel {
  const { pxpGenes: g } = opts
  const internalMetabolites = [
    'g6p', 'f6p', 'g3p', 'pep', 'pyr', 'accoa', 'cit', 'akg', 'oaa', 'r5p',
    'nadh', 'nadph', 'atp', 'lac', 'ac', 'etoh'
  ]
  const reactions: CoreReaction[] = [
    {
      id: 'GLC_UPTAKE',
      name: 'Glucose uptake & phosphorylation',
      stoich: { g6p: 1, atp: -1 },
      lb: 0,
      ub: 10,
      genes: ['ptsG', 'glk', 'hxk2'],
      deltaG0KjMol: -16.7
    },
    {
      id: 'PGI',
      name: 'Phosphoglucose isomerase',
      stoich: { g6p: -1, f6p: 1 },
      lb: -50,
      ub: 50,
      genes: g.pgi,
      deltaG0KjMol: 2.5
    },
    {
      id: 'PFK',
      name: 'Phosphofructokinase',
      stoich: { f6p: -1, atp: -1, g3p: 2 },
      lb: 0,
      ub: 50,
      genes: g.pfk,
      deltaG0KjMol: -14.2
    },
    {
      id: 'GAP_PGK',
      name: 'Lower glycolysis (GAPDH + PGK)',
      stoich: { g3p: -1, nadh: 1, atp: 1, pep: 1 },
      lb: 0,
      ub: 60,
      genes: [...g.gap, ...g.pgk],
      deltaG0KjMol: -12.5
    },
    {
      id: 'PYK',
      name: 'Pyruvate kinase',
      stoich: { pep: -1, pyr: 1, atp: 1 },
      lb: 0,
      ub: 60,
      genes: g.pyk,
      deltaG0KjMol: -31.4
    },
    {
      id: 'PDH',
      name: 'Pyruvate dehydrogenase',
      stoich: { pyr: -1, accoa: 1, nadh: 1 },
      lb: 0,
      ub: 50,
      genes: g.pdh,
      deltaG0KjMol: -33.0
    },
    {
      id: 'PPP_OX',
      name: 'Oxidative pentose phosphate pathway',
      stoich: { g6p: -1, r5p: 1, nadph: 2 },
      lb: 0,
      ub: 30,
      genes: g.zwf,
      deltaG0KjMol: -22.0
    },
    {
      id: 'PPP_NONOX',
      name: 'Non-oxidative PPP (TKT/TAL)',
      stoich: { r5p: -3, f6p: 2, g3p: 1 },
      lb: -20,
      ub: 20,
      genes: g.tkt,
      deltaG0KjMol: -4.0
    },
    {
      id: 'CS',
      name: 'Citrate synthase',
      stoich: { accoa: -1, oaa: -1, cit: 1 },
      lb: 0,
      ub: 40,
      genes: g.glt,
      deltaG0KjMol: -32.2
    },
    {
      id: 'TCA_TOP',
      name: 'Aconitase & Isocitrate DH',
      stoich: { cit: -1, akg: 1, nadph: 1 },
      lb: 0,
      ub: 40,
      genes: ['acnA', 'acnB', 'icd'],
      deltaG0KjMol: -14.0
    },
    {
      id: 'TCA_BOT',
      name: '2-Oxoglutarate DH to OAA',
      stoich: { akg: -1, oaa: 1, nadh: 2, atp: 1 },
      lb: 0,
      ub: 40,
      genes: ['sucA', 'sucB', 'sdhA', 'fumA', 'mdh'],
      deltaG0KjMol: -35.0
    },
    {
      id: 'PPC',
      name: 'Anaplerotic PEP/Pyruvate carboxylase',
      stoich: { pep: -1, oaa: 1 },
      lb: 0,
      ub: 25,
      genes: g.ppc,
      deltaG0KjMol: -28.0
    },
    {
      id: 'OXPHOS_NADH',
      name: 'Respiratory NADH oxidation',
      stoich: { nadh: -1, atp: 2.0 },
      lb: 0,
      ub: 100,
      genes: ['nuoA', 'cyoA', 'atpA'],
      deltaG0KjMol: -52.0
    },
    {
      id: 'THYD',
      name: 'Transhydrogenase (NADH <-> NADPH)',
      stoich: { nadh: -1, nadph: 1 },
      lb: -30,
      ub: 30,
      genes: ['pntAB', 'udhA'],
      deltaG0KjMol: -1.5
    },
    {
      id: 'LDH',
      name: 'Lactate dehydrogenase (fermentation)',
      stoich: { pyr: -1, nadh: -1, lac: 1 },
      lb: 0,
      ub: 40,
      genes: g.ldh,
      deltaG0KjMol: -25.1
    },
    {
      id: 'ACK_PTA',
      name: 'Acetate overflow',
      stoich: { accoa: -1, atp: 1, ac: 1 },
      lb: 0,
      ub: 40,
      genes: g.ack,
      deltaG0KjMol: -15.0
    },
    {
      id: 'ADH',
      name: 'Alcohol dehydrogenase',
      stoich: { accoa: -1, nadh: -2, etoh: 1 },
      lb: 0,
      ub: 40,
      genes: g.adh,
      deltaG0KjMol: -20.0
    },
    {
      id: 'EX_LAC',
      name: 'Lactate secretion',
      stoich: { lac: -1 },
      lb: 0,
      ub: 40,
      genes: [],
      deltaG0KjMol: 0
    },
    {
      id: 'EX_AC',
      name: 'Acetate secretion',
      stoich: { ac: -1 },
      lb: 0,
      ub: 40,
      genes: [],
      deltaG0KjMol: 0
    },
    {
      id: 'EX_ETOH',
      name: 'Ethanol secretion',
      stoich: { etoh: -1 },
      lb: 0,
      ub: 40,
      genes: [],
      deltaG0KjMol: 0
    },
    {
      id: 'ATPM',
      name: 'Non-growth ATP maintenance',
      stoich: { atp: -1 },
      lb: 1,
      ub: 50,
      genes: g.atp,
      deltaG0KjMol: -30.5
    },
    {
      id: 'BIOMASS',
      name: 'Core biomass synthesis',
      stoich: {
        g6p: -0.2,
        f6p: -0.1,
        r5p: -0.15,
        g3p: -0.25,
        pep: -0.2,
        pyr: -0.3,
        accoa: -0.5,
        oaa: -0.35,
        akg: -0.25,
        nadph: -1.6,
        atp: -opts.biomassAtpCost,
        nadh: 0.4
      },
      lb: 0,
      ub: 20,
      genes: [],
      deltaG0KjMol: -40.0
    }
  ]

  return {
    modelId: opts.modelId,
    host: opts.host,
    biomassReactionId: 'BIOMASS',
    internalMetabolites,
    reactions,
    essentialGenes: opts.essentialGenes,
    syntheticLethalPairs: opts.syntheticLethalPairs
  }
}

export const HOST_CORE_MODELS: Record<HostPresetId, HostCoreModel> = {
  ecoli: buildCentralCarbonModel({
    modelId: 'ecoli-core-ts',
    host: 'ecoli',
    biomassAtpCost: 8,
    pxpGenes: {
      pfk: ['pfkA', 'pfkB'],
      gap: ['gapA'],
      pgk: ['pgk', 'eno', 'gpmA'],
      pyk: ['pykF', 'pykA'],
      pdh: ['aceE', 'aceF', 'lpd'],
      ldh: ['ldhA'],
      ack: ['ackA', 'pta'],
      adh: ['adhE'],
      zwf: ['zwf'],
      pgi: ['pgi'],
      tkt: ['tktA', 'tktB'],
      glt: ['gltA'],
      ppc: ['ppc'],
      atp: ['atpA', 'atpB']
    },
    essentialGenes: ['gapA', 'pgk', 'eno', 'tpiA', 'fbaA', 'prs', 'accA', 'fabZ'],
    syntheticLethalPairs: [['pfkA', 'pfkB'], ['pykF', 'pykA'], ['tktA', 'tktB'], ['pgi', 'zwf']]
  }),
  scerevisiae: buildCentralCarbonModel({
    modelId: 'yeast-core-ts',
    host: 'scerevisiae',
    biomassAtpCost: 10,
    pxpGenes: {
      pfk: ['PFK1', 'PFK2'],
      gap: ['TDH1', 'TDH2', 'TDH3'],
      pgk: ['PGK1', 'ENO1', 'ENO2'],
      pyk: ['CDC19', 'PYK2'],
      pdh: ['PDA1', 'PDB1'],
      ldh: ['DLD1'],
      ack: ['ACS1', 'ACS2'],
      adh: ['ADH1', 'ADH2'],
      zwf: ['ZWF1'],
      pgi: ['PGI1'],
      tkt: ['TKL1', 'TKL2'],
      glt: ['CIT1', 'CIT2'],
      ppc: ['PYC1', 'PYC2'],
      atp: ['ATP1', 'ATP2']
    },
    essentialGenes: ['PGK1', 'PGI1', 'CDC19', 'FBA1', 'TPI1', 'ACC1'],
    syntheticLethalPairs: [['PFK1', 'PFK2'], ['TKL1', 'TKL2'], ['PYC1', 'PYC2'], ['ACS1', 'ACS2']]
  }),
  cglutamicum: buildCentralCarbonModel({
    modelId: 'cglutamicum-core-ts',
    host: 'cglutamicum',
    biomassAtpCost: 9,
    pxpGenes: {
      pfk: ['pfkA'],
      gap: ['gapA', 'gapB'],
      pgk: ['pgk', 'eno'],
      pyk: ['pyk'],
      pdh: ['aceE', 'aceF'],
      ldh: ['ldhA'],
      ack: ['ackA', 'pta'],
      adh: ['adhA'],
      zwf: ['zwf'],
      pgi: ['pgi'],
      tkt: ['tkt'],
      glt: ['gltA'],
      ppc: ['ppc', 'pyc'],
      atp: ['atpA']
    },
    essentialGenes: ['pgk', 'eno', 'pfkA', 'gapA', 'gltA', 'accBC'],
    syntheticLethalPairs: [['ppc', 'pyc'], ['pgi', 'zwf']]
  }),
  bsubtilis: buildCentralCarbonModel({
    modelId: 'bsubtilis-core-ts',
    host: 'bsubtilis',
    biomassAtpCost: 9,
    pxpGenes: {
      pfk: ['pfkA'],
      gap: ['gapA'],
      pgk: ['pgk', 'eno'],
      pyk: ['pyk'],
      pdh: ['pdhA', 'pdhB'],
      ldh: ['ldh'],
      ack: ['ackA', 'pta'],
      adh: ['adhA'],
      zwf: ['zwf'],
      pgi: ['pgi'],
      tkt: ['tkt'],
      glt: ['citZ'],
      ppc: ['pycA'],
      atp: ['atpA']
    },
    essentialGenes: ['pgk', 'eno', 'pfkA', 'gapA', 'pyk', 'accA'],
    syntheticLethalPairs: [['pgi', 'zwf']]
  }),
  pputida: buildCentralCarbonModel({
    modelId: 'pputida-core-ts',
    host: 'pputida',
    biomassAtpCost: 8,
    pxpGenes: {
      pfk: ['edd', 'eda'],
      gap: ['gapA', 'gapB'],
      pgk: ['pgk', 'eno'],
      pyk: ['pykA', 'pykF'],
      pdh: ['aceE', 'aceF'],
      ldh: ['lldD'],
      ack: ['ackA', 'pta'],
      adh: ['adhA'],
      zwf: ['zwfA', 'zwfB'],
      pgi: ['pgi'],
      tkt: ['tkt'],
      glt: ['gltA'],
      ppc: ['ppc', 'pyc'],
      atp: ['atpA']
    },
    essentialGenes: ['pgk', 'eno', 'edd', 'eda', 'gltA', 'accA'],
    syntheticLethalPairs: [['zwfA', 'zwfB'], ['pykA', 'pykF']]
  }),
  ppastoris: buildCentralCarbonModel({
    modelId: 'ppastoris-core-ts',
    host: 'ppastoris',
    biomassAtpCost: 10,
    pxpGenes: {
      pfk: ['PFK1', 'PFK2'],
      gap: ['TDH3'],
      pgk: ['PGK1', 'ENO1'],
      pyk: ['CDC19'],
      pdh: ['PDA1'],
      ldh: ['DLD1'],
      ack: ['ACS1'],
      adh: ['ADH1'],
      zwf: ['ZWF1'],
      pgi: ['PGI1'],
      tkt: ['TKL1'],
      glt: ['CIT1'],
      ppc: ['PYC1'],
      atp: ['ATP1']
    },
    essentialGenes: ['PGK1', 'ENO1', 'CDC19', 'TDH3', 'ACC1'],
    syntheticLethalPairs: [['PFK1', 'PFK2'], ['PGI1', 'ZWF1']]
  }),
  custom: buildCentralCarbonModel({
    modelId: 'generic-core-ts',
    host: 'custom',
    biomassAtpCost: 8,
    pxpGenes: {
      pfk: ['pfkA', 'pfkB'],
      gap: ['gapA'],
      pgk: ['pgk', 'eno'],
      pyk: ['pykF', 'pykA'],
      pdh: ['aceE', 'aceF'],
      ldh: ['ldhA'],
      ack: ['ackA', 'pta'],
      adh: ['adhE'],
      zwf: ['zwf'],
      pgi: ['pgi'],
      tkt: ['tktA', 'tktB'],
      glt: ['gltA'],
      ppc: ['ppc', 'pyc'],
      atp: ['atpA']
    },
    essentialGenes: ['gapA', 'pgk', 'eno'],
    syntheticLethalPairs: [['pfkA', 'pfkB'], ['pgi', 'zwf']]
  }),
  agnostic: buildCentralCarbonModel({
    modelId: 'generic-core-ts',
    host: 'agnostic',
    biomassAtpCost: 8,
    pxpGenes: {
      pfk: ['pfkA', 'pfkB'],
      gap: ['gapA'],
      pgk: ['pgk', 'eno'],
      pyk: ['pykF', 'pykA'],
      pdh: ['aceE', 'aceF'],
      ldh: ['ldhA'],
      ack: ['ackA', 'pta'],
      adh: ['adhE'],
      zwf: ['zwf'],
      pgi: ['pgi'],
      tkt: ['tktA', 'tktB'],
      glt: ['gltA'],
      ppc: ['ppc', 'pyc'],
      atp: ['atpA']
    },
    essentialGenes: ['gapA', 'pgk', 'eno'],
    syntheticLethalPairs: [['pfkA', 'pfkB'], ['pgi', 'zwf']]
  })
}

export interface CompoundChem {
  names: string[]
  mw: number
  /** Degree of reduction (available electrons per mol compound). */
  electrons: number
}

export const SUBSTRATE_CHEM: readonly CompoundChem[] = [
  { names: ['glucose', 'd-glucose', 'dextrose'], mw: 180.16, electrons: 24 },
  { names: ['glycerol'], mw: 92.09, electrons: 14 },
  { names: ['xylose', 'd-xylose'], mw: 150.13, electrons: 20 },
  { names: ['sucrose'], mw: 342.3, electrons: 48 },
  { names: ['acetate', 'acetic acid'], mw: 60.05, electrons: 8 },
  { names: ['methanol'], mw: 32.04, electrons: 6 },
  { names: ['arabinose'], mw: 150.13, electrons: 20 }
]

export const PRODUCT_CHEM: readonly CompoundChem[] = [
  { names: ['mevalonate', 'mevalonic acid'], mw: 148.16, electrons: 26 },
  { names: ['lactate', 'lactic acid', 'd-lactate', 'l-lactate'], mw: 90.08, electrons: 12 },
  { names: ['succinate', 'succinic acid'], mw: 118.09, electrons: 14 },
  { names: ['ethanol'], mw: 46.07, electrons: 12 },
  { names: ['butanol', '1-butanol', 'isobutanol'], mw: 74.12, electrons: 24 },
  { names: ['lysine', 'l-lysine'], mw: 146.19, electrons: 28 },
  { names: ['glutamate', 'l-glutamate', 'glutamic acid'], mw: 147.13, electrons: 18 },
  { names: ['shikimate', 'shikimic acid'], mw: 174.15, electrons: 24 },
  { names: ['lycopene'], mw: 536.87, electrons: 216 },
  { names: ['squalene'], mw: 410.72, electrons: 172 },
  { names: ['3-hydroxypropionate', '3-hp', '3hp'], mw: 90.08, electrons: 12 },
  { names: ['isoprene'], mw: 68.12, electrons: 28 },
  { names: ['citrate', 'citric acid'], mw: 192.12, electrons: 18 },
  { names: ['malate', 'malic acid'], mw: 134.09, electrons: 12 },
  { names: ['itaconate', 'itaconic acid'], mw: 130.1, electrons: 18 },
  { names: ['resveratrol'], mw: 228.24, electrons: 60 }
]
