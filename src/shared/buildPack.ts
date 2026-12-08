import type { Campaign, HostPresetId, Intervention, StrainDesign } from './domain'
import { effectiveHost } from './engineering'

export interface HostBuildRule {
  hostId: HostPresetId
  organism: string
  editingSystem: string
  homologyArmBp: number
  pam: string
  promoterConventions: string[]
  terminatorConventions: string[]
  selectionMarkers: string[]
  assemblyNotes: string
}

export const HOST_BUILD_RULES: Record<HostPresetId, HostBuildRule> = {
  ecoli: {
    hostId: 'ecoli',
    organism: 'Escherichia coli',
    editingSystem: 'λ-Red recombineering + pCas/pTarget CRISPR-Cas9 counter-selection',
    homologyArmBp: 50,
    pam: 'NGG',
    promoterConventions: ['BBa_J23100 (strong)', 'BBa_J23119', 'PTrc / PlacUV5'],
    terminatorConventions: ['BBa_B0015 (double)', 'rrnB T1'],
    selectionMarkers: ['kanR', 'cmR', 'ampR'],
    assemblyNotes: '50 bp PCR-extended homology arms support markerless CRISPR-Cas9 edits at ~70-95% efficiency.'
  },
  scerevisiae: {
    hostId: 'scerevisiae',
    organism: 'Saccharomyces cerevisiae',
    editingSystem: 'CRISPR-Cas9 + endogenous homologous recombination (in vivo gap repair)',
    homologyArmBp: 300,
    pam: 'NGG',
    promoterConventions: ['pTDH3 (strong constitutive)', 'pTEF1', 'pGAL1 (inducible)'],
    terminatorConventions: ['tCYC1', 'tADH1', 'tSSA1'],
    selectionMarkers: ['URA3', 'HIS3', 'LEU2', 'NatMX'],
    assemblyNotes: '300-500 bp locus homology flanks provide high-efficiency markerless genomic integration via yeast HR.'
  },
  cglutamicum: {
    hostId: 'cglutamicum',
    organism: 'Corynebacterium glutamicum',
    editingSystem: 'pK18mobsacB allelic exchange or RecET + CRISPR-Cpf1/Cas9',
    homologyArmBp: 800,
    pam: 'NGG',
    promoterConventions: ['Ptuf', 'Psod', 'Ptac-M'],
    terminatorConventions: ['TrrnB', 'TgroEL'],
    selectionMarkers: ['kanR (pK18mobsacB / sacB counter-selection)'],
    assemblyNotes: 'Low native HR in C. glutamicum typically requires 700-1000 bp upstream/downstream homology arms.'
  },
  bsubtilis: {
    hostId: 'bsubtilis',
    organism: 'Bacillus subtilis',
    editingSystem: 'Natural competence (Spizizen) + CRISPR-Cas9 / upp counter-selection',
    homologyArmBp: 800,
    pam: 'NGG',
    promoterConventions: ['P43', 'Pveg', 'PxylA (inducible)'],
    terminatorConventions: ['TrrnO', 'TgyrA'],
    selectionMarkers: ['specR', 'cmR', 'ermR', 'zeoR'],
    assemblyNotes: 'Long ~800 bp SOE-PCR flanking arms drive efficient natural transformation double-crossover integration.'
  },
  pputida: {
    hostId: 'pputida',
    organism: 'Pseudomonas putida',
    editingSystem: 'pEMG / I-SceI homing endonuclease or Ssr-mediated CRISPR-Cas9',
    homologyArmBp: 600,
    pam: 'NGG',
    promoterConventions: ['PEM7', 'P14g', 'Pm (3-MB inducible)'],
    terminatorConventions: ['T0 / rrnB T1'],
    selectionMarkers: ['kmR', 'gmR', 'pyrF counter-selection'],
    assemblyNotes: 'Use 500-750 bp homology arms (GC ~61% chassis; watch high primer Tm).'
  },
  ppastoris: {
    hostId: 'ppastoris',
    organism: 'Komagataella phaffii (Pichia pastoris)',
    editingSystem: 'Δku70 strain + CRISPR-Cas9 HR donor',
    homologyArmBp: 1000,
    pam: 'NGG',
    promoterConventions: ['PAOX1 (MeOH-inducible)', 'PGAP (constitutive)'],
    terminatorConventions: ['TAOX1'],
    selectionMarkers: ['Zeocin (Sh ble)', 'G418 (kanMX)'],
    assemblyNotes: 'High NHEJ background requires ~1000 bp arms (or Δku70 host background for 300-500 bp).'
  },
  custom: {
    hostId: 'custom',
    organism: 'Custom microbial chassis',
    editingSystem: 'CRISPR-Cas9 + double-crossover homologous recombination',
    homologyArmBp: 500,
    pam: 'NGG',
    promoterConventions: ['Native constitutive promoter', 'Inducible benchmark promoter'],
    terminatorConventions: ['Bidirectional intrinsic terminator'],
    selectionMarkers: ['Host-validated antibiotic or auxotrophic marker'],
    assemblyNotes: 'Defaulting to 500 bp homology arms; calibrate to host NHEJ/HR balance before DNA synthesis.'
  },
  agnostic: {
    hostId: 'agnostic',
    organism: 'Cross-host chassis',
    editingSystem: 'Standard CRISPR-Cas9 + HDR template',
    homologyArmBp: 500,
    pam: 'NGG',
    promoterConventions: ['Broad-host-range or chassis-matched promoter'],
    terminatorConventions: ['Rho-independent terminator'],
    selectionMarkers: ['Host-matched selection cassette'],
    assemblyNotes: 'Select target host before oligo ordering to finalize homology arm lengths.'
  }
}

export interface FastaRecord {
  id: string
  header: string
  sequence: string
}

export interface GuideCandidate {
  spacer: string
  pam: string
  strand: '+' | '-'
  cutPosition: number
  gcPercent: number
  score: number
}

export interface DesignedPrimer {
  name: string
  role: 'forward-verify' | 'reverse-verify' | 'arm-up-fwd' | 'arm-up-rev' | 'arm-down-fwd' | 'arm-down-rev'
  sequence: string
  lengthBp: number
  gcPercent: number
  tmCelsius: number
}

export interface HomologyArmsSpec {
  requiredBp: number
  upstreamArm?: string
  downstreamArm?: string
  upstreamBp: number
  downstreamBp: number
  /** 1-based start coordinate of the upstream homology arm within the provided locus sequence. */
  upstreamStart?: number
  /** 1-based end coordinate of the upstream homology arm within the provided locus sequence. */
  upstreamEnd?: number
  /** 1-based start coordinate of the downstream homology arm within the provided locus sequence. */
  downstreamStart?: number
  /** 1-based end coordinate of the downstream homology arm within the provided locus sequence. */
  downstreamEnd?: number
  /** External genomic flank (bp) reserved outside each arm for colony-PCR verification primers. */
  verifyOuterFlankBp?: number
  warning?: string
}

export interface TargetBuildSpec {
  target: string
  interventionType: Intervention['type']
  details: string
  sequenceRequired: boolean
  fastaHeader?: string
  sequenceLengthBp?: number
  sequence?: string
  guides: GuideCandidate[]
  homologyArms: HomologyArmsSpec
  primers: DesignedPrimer[]
  notes: string[]
}

export interface HostBuildPlan {
  campaignId: string
  designId: string
  designTitle: string
  hostRule: HostBuildRule
  generatedAt: number
  targets: TargetBuildSpec[]
  allSequencesProvided: boolean
}

const COMPLEMENT: Record<string, string> = {
  A: 'T',
  T: 'A',
  C: 'G',
  G: 'C',
  N: 'N',
  R: 'Y',
  Y: 'R',
  S: 'S',
  W: 'W',
  K: 'M',
  M: 'K',
  B: 'V',
  V: 'B',
  D: 'H',
  H: 'D'
}

export function reverseComplement(seq: string): string {
  const upper = seq.toUpperCase()
  let out = ''
  for (let i = upper.length - 1; i >= 0; i--) {
    out += COMPLEMENT[upper[i]] ?? 'N'
  }
  return out
}

export function gcPercent(seq: string): number {
  const s = seq.toUpperCase().replace(/[^ACGT]/g, '')
  if (!s.length) return 0
  let gc = 0
  for (const ch of s) {
    if (ch === 'G' || ch === 'C') gc++
  }
  return Number(((gc / s.length) * 100).toFixed(1))
}

/** Standard Marmur-Doty / Wallace salt-adjusted oligo melting temperature (°C). */
export function computeTm(seq: string): number {
  const s = seq.toUpperCase().replace(/[^ACGT]/g, '')
  if (!s.length) return 0
  let a = 0
  let t = 0
  let g = 0
  let c = 0
  for (const ch of s) {
    if (ch === 'A') a++
    else if (ch === 'T') t++
    else if (ch === 'G') g++
    else if (ch === 'C') c++
  }
  if (s.length < 14) {
    return Number((2 * (a + t) + 4 * (g + c)).toFixed(1))
  }
  return Number((64.9 + (41 * (g + c - 16.4)) / s.length).toFixed(1))
}

/** Parse FASTA entries cleanly, normalizing nucleotides and rejecting empty entries. */
export function parseFasta(rawText: string): FastaRecord[] {
  const text = rawText.trim()
  if (!text) return []
  const records: FastaRecord[] = []
  let header = ''
  let chunks: string[] = []

  const flush = () => {
    const seq = chunks.join('').toUpperCase().replace(/[^ACGTNRYSWKMBVDH]/g, '')
    if (header && seq.length > 0) {
      const id = header.split(/\s+/)[0] || header
      records.push({ id, header, sequence: seq })
    }
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith(';')) continue
    if (line.startsWith('>')) {
      flush()
      header = line.slice(1).trim()
      chunks = []
    } else {
      chunks.push(line)
    }
  }
  flush()

  // Allow plain un-headered single sequence only if no '>' headers existed and bases are long enough.
  if (!records.length && !text.includes('>')) {
    const plain = text.toUpperCase().replace(/[^ACGT]/g, '')
    if (plain.length >= 23) {
      records.push({ id: 'locus', header: 'locus', sequence: plain })
    }
  }
  return records
}

function hasHomopolymer(seq: string): boolean {
  return /AAAA|TTTT|CCCC|GGGG/.test(seq)
}

/** Scan both DNA strands for SpCas9 (20-nt + NGG) guides scored by GC% and homopolymer absence. */
export function scanCas9Guides(
  sequence: string,
  opts: { maxGuides?: number; targetGcRange?: [number, number] } = {}
): GuideCandidate[] {
  const seq = sequence.toUpperCase().replace(/[^ACGTN]/g, '')
  const maxGuides = opts.maxGuides ?? 5
  const [gcMin, gcMax] = opts.targetGcRange ?? [35, 65]
  if (seq.length < 23) return []

  const candidates: GuideCandidate[] = []

  // + strand: 20bp spacer followed by NGG
  for (let i = 0; i <= seq.length - 23; i++) {
    const spacer = seq.slice(i, i + 20)
    const pam = seq.slice(i + 20, i + 23)
    if (!/^[ACGT]{20}$/.test(spacer)) continue
    if (pam[1] !== 'G' || pam[2] !== 'G') continue
    const gc = gcPercent(spacer)
    let score = 100
    if (gc < gcMin) score -= (gcMin - gc) * 1.5
    if (gc > gcMax) score -= (gc - gcMax) * 1.5
    if (hasHomopolymer(spacer)) score -= 35
    if (spacer.endsWith('G') || spacer.endsWith('C')) score += 5
    candidates.push({
      spacer,
      pam,
      strand: '+',
      cutPosition: i + 17,
      gcPercent: gc,
      score: Number(score.toFixed(1))
    })
  }

  // - strand: CCN followed by 20bp reverse-complement spacer
  for (let i = 0; i <= seq.length - 23; i++) {
    const pamRc = seq.slice(i, i + 3)
    if (pamRc[0] !== 'C' || pamRc[1] !== 'C') continue
    const rawProtospacer = seq.slice(i + 3, i + 23)
    if (!/^[ACGT]{20}$/.test(rawProtospacer)) continue
    const spacer = reverseComplement(rawProtospacer)
    const pam = reverseComplement(pamRc)
    const gc = gcPercent(spacer)
    let score = 100
    if (gc < gcMin) score -= (gcMin - gc) * 1.5
    if (gc > gcMax) score -= (gc - gcMax) * 1.5
    if (hasHomopolymer(spacer)) score -= 35
    if (spacer.endsWith('G') || spacer.endsWith('C')) score += 5
    candidates.push({
      spacer,
      pam,
      strand: '-',
      cutPosition: i + 6,
      gcPercent: gc,
      score: Number(score.toFixed(1))
    })
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, maxGuides)
}

function tunePrimerLength(seqSlice: string, fromStart: boolean, targetTm = 60): string {
  let best = seqSlice.slice(0, 20)
  let bestDiff = Infinity
  for (let len = 18; len <= Math.min(26, seqSlice.length); len++) {
    const candidate = fromStart ? seqSlice.slice(0, len) : seqSlice.slice(seqSlice.length - len)
    const diff = Math.abs(computeTm(candidate) - targetTm)
    if (diff < bestDiff) {
      bestDiff = diff
      best = candidate
    }
  }
  return best
}

function makePrimer(
  name: string,
  role: DesignedPrimer['role'],
  sequence: string
): DesignedPrimer {
  return {
    name,
    role,
    sequence,
    lengthBp: sequence.length,
    gcPercent: gcPercent(sequence),
    tmCelsius: computeTm(sequence)
  }
}

const MIN_VERIFY_OUTER_FLANK_BP = 40
const IDEAL_VERIFY_OUTER_FLANK_BP = 100
const MIN_TARGET_CORE_BP = 30
const MIN_HOMOLOGY_ARM_BP = 24

/**
 * Design homology arms and external colony-PCR verification primers (~18-26 nt, Tm ~ 60°C)
 * strictly from real genomic sequence.
 *
 * Verification primers (`ver_F`, `ver_R`) are placed strictly OUTSIDE the donor homology
 * arms so colony PCR cannot amplify unintegrated donor DNA / plasmids. When the provided
 * sequence is too short to include external flanking regions outside the arms, verification
 * primers are intentionally omitted with an explicit biological warning rather than placed
 * inside the homology arms.
 */
export function designVerificationPrimers(
  targetName: string,
  sequence: string,
  armLength: number
): { primers: DesignedPrimer[]; arms: HomologyArmsSpec } {
  const seq = sequence.toUpperCase().replace(/[^ACGTN]/g, '')
  const slug = targetName.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'locus'
  const recommendedFullBp = 2 * armLength + 2 * MIN_VERIFY_OUTER_FLANK_BP + MIN_TARGET_CORE_BP

  if (seq.length < 80) {
    return {
      primers: [],
      arms: {
        requiredBp: armLength,
        upstreamBp: 0,
        downstreamBp: 0,
        warning: `Provided sequence (${seq.length} bp) is shorter than 80 bp; provide at least ${recommendedFullBp} bp of flanking genomic sequence.`
      }
    }
  }

  const minWithExternalVerify = 2 * MIN_HOMOLOGY_ARM_BP + 2 * MIN_VERIFY_OUTER_FLANK_BP + MIN_TARGET_CORE_BP
  const warnings: string[] = []
  let outerFlank = 0
  let armBp = 0

  if (seq.length >= recommendedFullBp) {
    outerFlank = Math.min(
      IDEAL_VERIFY_OUTER_FLANK_BP,
      Math.floor((seq.length - 2 * armLength - MIN_TARGET_CORE_BP) / 2)
    )
    armBp = armLength
  } else if (seq.length >= minWithExternalVerify) {
    outerFlank = MIN_VERIFY_OUTER_FLANK_BP
    armBp = Math.min(armLength, Math.floor((seq.length - 2 * outerFlank - MIN_TARGET_CORE_BP) / 2))
    if (armBp < armLength) {
      warnings.push(
        `Sequence accommodates ${armBp} bp homology arms plus ${outerFlank} bp external verification flanks (host rule prefers ${armLength} bp arms); provide >= ${recommendedFullBp} bp for full arms.`
      )
    }
  } else {
    outerFlank = 0
    armBp = Math.min(armLength, Math.floor((seq.length - MIN_TARGET_CORE_BP) / 2))
    warnings.push(
      `Sequence (${seq.length} bp) lacks external genomic flanking DNA outside the homology arms; colony-PCR verification primers were omitted to avoid amplifying unintegrated donor DNA (provide >= ${recommendedFullBp} bp).`
    )
  }

  const upStart0 = outerFlank
  const upEnd0 = upStart0 + armBp
  const dnEnd0 = seq.length - outerFlank
  const dnStart0 = dnEnd0 - armBp
  const upstreamArm = seq.slice(upStart0, upEnd0)
  const downstreamArm = seq.slice(dnStart0, dnEnd0)

  const primers: DesignedPrimer[] = []
  if (outerFlank >= MIN_VERIFY_OUTER_FLANK_BP) {
    const fwdRegion = seq.slice(0, Math.min(26, outerFlank))
    const revRegion = seq.slice(seq.length - Math.min(26, outerFlank))
    const fwdVerify = tunePrimerLength(fwdRegion, true)
    const revVerify = reverseComplement(tunePrimerLength(revRegion, false))
    primers.push(
      makePrimer(`${slug}_ver_F`, 'forward-verify', fwdVerify),
      makePrimer(`${slug}_ver_R`, 'reverse-verify', revVerify)
    )
  }

  if (upstreamArm.length >= MIN_HOMOLOGY_ARM_BP && downstreamArm.length >= MIN_HOMOLOGY_ARM_BP) {
    primers.push(
      makePrimer(`${slug}_armUp_F`, 'arm-up-fwd', tunePrimerLength(upstreamArm, true)),
      makePrimer(
        `${slug}_armUp_R`,
        'arm-up-rev',
        reverseComplement(tunePrimerLength(upstreamArm, false))
      ),
      makePrimer(`${slug}_armDn_F`, 'arm-down-fwd', tunePrimerLength(downstreamArm, true)),
      makePrimer(
        `${slug}_armDn_R`,
        'arm-down-rev',
        reverseComplement(tunePrimerLength(downstreamArm, false))
      )
    )
  }

  return {
    primers,
    arms: {
      requiredBp: armLength,
      upstreamArm,
      downstreamArm,
      upstreamBp: upstreamArm.length,
      downstreamBp: downstreamArm.length,
      upstreamStart: upStart0 + 1,
      upstreamEnd: upEnd0,
      downstreamStart: dnStart0 + 1,
      downstreamEnd: dnEnd0,
      verifyOuterFlankBp: outerFlank,
      warning: warnings.length ? warnings.join(' ') : undefined
    }
  }
}

function matchFastaForTarget(target: string, records: FastaRecord[]): FastaRecord | undefined {
  if (!records.length) return undefined
  const needle = target.trim().toLowerCase()
  return (
    records.find((r) => r.id.toLowerCase() === needle) ??
    records.find((r) => r.header.toLowerCase().includes(needle)) ??
    (records.length === 1 && records[0].id === 'locus' ? records[0] : undefined)
  )
}

/**
 * Compile a host-specific molecular build plan for a design.
 * Strictly deterministic: when locus FASTA sequences are absent, targets are flagged
 * `sequenceRequired: true` with host rules instead of fabricating DNA bases.
 */
export function designHostBuildPlan(
  campaign: Campaign,
  design: StrainDesign,
  fastaText = ''
): HostBuildPlan {
  const host = design.engineeringScope?.host ?? effectiveHost(campaign)
  const hostRule = HOST_BUILD_RULES[host.preset] ?? HOST_BUILD_RULES.custom
  const records = parseFasta(fastaText)

  const targets: TargetBuildSpec[] = []
  for (const iv of design.interventions) {
    const names = iv.targets.map((t) => t.trim()).filter(Boolean)
    const targetNames = names.length ? names : [iv.type]
    for (const targetName of targetNames) {
      const matched = matchFastaForTarget(targetName, records)
      if (!matched) {
        targets.push({
          target: targetName,
          interventionType: iv.type,
          details: iv.details,
          sequenceRequired: true,
          guides: [],
          homologyArms: {
            requiredBp: hostRule.homologyArmBp,
            upstreamBp: 0,
            downstreamBp: 0,
            warning: `Provide FASTA (> ${targetName} ...) with >= ${hostRule.homologyArmBp} bp flanking DNA to compute sgRNAs and primers.`
          },
          primers: [],
          notes: [
            `Host editing protocol: ${hostRule.editingSystem}`,
            `Required homology arm length: ${hostRule.homologyArmBp} bp per flank`,
            `Recommended parts: ${hostRule.promoterConventions[0]} / ${hostRule.terminatorConventions[0]}`
          ]
        })
        continue
      }

      const guides = scanCas9Guides(matched.sequence)
      const { primers, arms } = designVerificationPrimers(
        targetName,
        matched.sequence,
        hostRule.homologyArmBp
      )
      const notes = [
        `Matched FASTA >${matched.header} (${matched.sequence.length} bp)`,
        `Detected ${guides.length} SpCas9 (${hostRule.pam}) guide candidate(s)`
      ]
      if (arms.warning) notes.push(arms.warning)

      targets.push({
        target: targetName,
        interventionType: iv.type,
        details: iv.details,
        sequenceRequired: false,
        fastaHeader: matched.header,
        sequenceLengthBp: matched.sequence.length,
        sequence: matched.sequence,
        guides,
        homologyArms: arms,
        primers,
        notes
      })
    }
  }

  return {
    campaignId: campaign.id,
    designId: design.id,
    designTitle: design.title,
    hostRule,
    generatedAt: Date.now(),
    targets,
    allSequencesProvided: targets.length > 0 && targets.every((t) => !t.sequenceRequired)
  }
}

function formatGenBankOrigin(seq: string): string {
  const lower = seq.toLowerCase()
  const lines: string[] = []
  for (let i = 0; i < lower.length; i += 60) {
    const chunk = lower.slice(i, i + 60)
    const blocks: string[] = []
    for (let j = 0; j < chunk.length; j += 10) {
      blocks.push(chunk.slice(j, j + 10))
    }
    const idxStr = String(i + 1).padStart(9, ' ')
    lines.push(`${idxStr} ${blocks.join(' ')}`)
  }
  return lines.join('\n')
}

/** Export build pack in GenBank (.gb) format. Never emits fabricated ORIGIN bases. */
export function exportBuildPackGenBank(plan: HostBuildPlan): string {
  const blocks: string[] = []
  for (const t of plan.targets) {
    const locus = `${t.target.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 16) || 'LOCUS'}`
    if (t.sequenceRequired || !t.sequence) {
      blocks.push(
        [
          `LOCUS       ${locus.padEnd(16, ' ')}        0 bp    DNA     linear   SYN`,
          `DEFINITION  ${plan.designTitle} — target ${t.target} (${t.interventionType})`,
          `ACCESSION   ${plan.designId}_${locus}`,
          `ORGANISM    ${plan.hostRule.organism}`,
          `COMMENT     SEQUENCE_REQUIRED: Paste real FASTA sequence for "${t.target}"`,
          `            (>= ${plan.hostRule.homologyArmBp} bp flanking arms for ${plan.hostRule.editingSystem})`,
          `            before synthesis or oligo ordering.`,
          `FEATURES             Location/Qualifiers`,
          `ORIGIN`,
          `//`
        ].join('\n')
      )
      continue
    }

    const seqLen = t.sequence.length
    const featureLines: string[] = []
    const verF = t.primers.find((p) => p.role === 'forward-verify')
    const verR = t.primers.find((p) => p.role === 'reverse-verify')
    if (verF) {
      featureLines.push(
        `     primer_bind     1..${verF.lengthBp}`,
        `                     /label="${verF.name}"`,
        `                     /note="External colony-PCR forward verification primer (outside upstream arm)"`
      )
    }
    if (t.homologyArms.upstreamBp > 0) {
      const upStart = t.homologyArms.upstreamStart ?? 1
      const upEnd = t.homologyArms.upstreamEnd ?? t.homologyArms.upstreamBp
      featureLines.push(
        `     misc_feature    ${upStart}..${upEnd}`,
        `                     /label="${t.target}_up_arm"`,
        `                     /note="Upstream homology arm (${t.homologyArms.upstreamBp} bp)"`
      )
    }
    if (t.homologyArms.downstreamBp > 0) {
      const dnStart = t.homologyArms.downstreamStart ?? Math.max(1, seqLen - t.homologyArms.downstreamBp + 1)
      const dnEnd = t.homologyArms.downstreamEnd ?? seqLen
      featureLines.push(
        `     misc_feature    ${dnStart}..${dnEnd}`,
        `                     /label="${t.target}_dn_arm"`,
        `                     /note="Downstream homology arm (${t.homologyArms.downstreamBp} bp)"`
      )
    }
    if (verR) {
      const revStart = Math.max(1, seqLen - verR.lengthBp + 1)
      featureLines.push(
        `     primer_bind     complement(${revStart}..${seqLen})`,
        `                     /label="${verR.name}"`,
        `                     /note="External colony-PCR reverse verification primer (outside downstream arm)"`
      )
    }
    t.guides.slice(0, 2).forEach((g, idx) => {
      const start = Math.max(1, g.cutPosition - 16)
      const end = Math.min(seqLen, start + 22)
      const loc = g.strand === '-' ? `complement(${start}..${end})` : `${start}..${end}`
      featureLines.push(
        `     misc_RNA        ${loc}`,
        `                     /label="${t.target}_sgRNA_${idx + 1}"`,
        `                     /note="spacer=${g.spacer} PAM=${g.pam} score=${g.score}"`
      )
    })

    blocks.push(
      [
        `LOCUS       ${locus.padEnd(16, ' ')} ${String(seqLen).padStart(8, ' ')} bp    DNA     linear   SYN`,
        `DEFINITION  ${plan.designTitle} — ${t.target} (${t.interventionType})`,
        `ACCESSION   ${plan.designId}_${locus}`,
        `ORGANISM    ${plan.hostRule.organism}`,
        `COMMENT     Editing: ${plan.hostRule.editingSystem}`,
        `FEATURES             Location/Qualifiers`,
        ...featureLines,
        `ORIGIN`,
        formatGenBankOrigin(t.sequence),
        `//`
      ].join('\n')
    )
  }
  return blocks.join('\n\n')
}

/** Export build pack in SBOL 3.0 JSON-LD format (grounded only in provided sequences). */
export function exportBuildPackSbol3(plan: HostBuildPlan): string {
  const baseUri = `https://strain-co-scientist.local/campaigns/${plan.campaignId}/designs/${plan.designId}`
  const graph: Record<string, unknown>[] = []

  const designComp: Record<string, unknown> = {
    '@id': `${baseUri}/construct`,
    '@type': 'sbol:Component',
    'sbol:displayId': plan.designId,
    'sbol:name': plan.designTitle,
    'sbol:description': `Host=${plan.hostRule.organism}; System=${plan.hostRule.editingSystem}; ArmBp=${plan.hostRule.homologyArmBp}`,
    'sbol:type': 'https://identifiers.org/SBO:0000251',
    'sbol:hasFeature': plan.targets.map((t, i) => `${baseUri}/target/${i + 1}`)
  }
  graph.push(designComp)

  plan.targets.forEach((t, i) => {
    const targetUri = `${baseUri}/target/${i + 1}`
    const compUri = `${baseUri}/part/${i + 1}`
    const part: Record<string, unknown> = {
      '@id': compUri,
      '@type': 'sbol:Component',
      'sbol:displayId': t.target.replace(/[^a-zA-Z0-9_]+/g, '_'),
      'sbol:name': t.target,
      'sbol:description': `${t.interventionType}: ${t.details}`,
      'sbol:role': 'http://identifiers.org/so/SO:0000704',
      'scs:sequenceRequired': t.sequenceRequired,
      'scs:requiredHomologyArmBp': t.homologyArms.requiredBp
    }
    if (!t.sequenceRequired && t.sequence) {
      const seqUri = `${baseUri}/seq/${i + 1}`
      part['sbol:hasSequence'] = seqUri
      graph.push({
        '@id': seqUri,
        '@type': 'sbol:Sequence',
        'sbol:elements': t.sequence,
        'sbol:encoding': 'https://identifiers.org/edam:format_1207'
      })
    }
    graph.push(part)
    graph.push({
      '@id': targetUri,
      '@type': 'sbol:SubComponent',
      'sbol:instanceOf': compUri
    })
  })

  return JSON.stringify(
    {
      '@context': {
        sbol: 'http://sbols.org/v3#',
        scs: 'https://strain-co-scientist.local/ns#'
      },
      '@graph': graph
    },
    null,
    2
  )
}

/** Export FASTA of supplied locus sequences, candidate guides, and verification primers. */
export function exportBuildPackFasta(plan: HostBuildPlan): string {
  const entries: string[] = []
  for (const t of plan.targets) {
    if (t.sequenceRequired || !t.sequence) {
      entries.push(`; SEQUENCE_REQUIRED target=${t.target} host_arm_bp=${t.homologyArms.requiredBp}`)
      continue
    }
    entries.push(`>${t.target}_locus host=${plan.hostRule.hostId} len=${t.sequence.length}\n${t.sequence}`)
    t.guides.forEach((g, idx) => {
      entries.push(
        `>${t.target}_sgRNA_${idx + 1} strand=${g.strand} pam=${g.pam} cut=${g.cutPosition} gc=${g.gcPercent}%\n${g.spacer}`
      )
    })
    t.primers.forEach((p) => {
      entries.push(`>${p.name} role=${p.role} tm=${p.tmCelsius}C\n${p.sequence}`)
    })
  }
  return entries.join('\n')
}

function csvSafe(raw: string): string {
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw
  if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`
  return safe
}

/** Export oligo order sheet CSV covering primers and sgRNA spacer oligos (real sequences only). */
export function exportPrimerOrderCsv(plan: HostBuildPlan): string {
  const header = ['Name', 'Target', 'Role', 'Sequence_5_to_3', 'Length_bp', 'GC_pct', 'Tm_C', 'Notes']
  const rows: string[][] = [header]

  for (const t of plan.targets) {
    if (t.sequenceRequired) {
      rows.push([
        `${t.target}_SEQUENCE_REQUIRED`,
        t.target,
        t.interventionType,
        '',
        '0',
        '0',
        '0',
        `Paste real FASTA sequence (>=${t.homologyArms.requiredBp} bp flanks) before ordering primers.`
      ])
      continue
    }
    for (const p of t.primers) {
      rows.push([
        p.name,
        t.target,
        p.role,
        p.sequence,
        String(p.lengthBp),
        String(p.gcPercent),
        String(p.tmCelsius),
        `${plan.hostRule.organism} verification/arm primer`
      ])
    }
    t.guides.slice(0, 3).forEach((g, idx) => {
      rows.push([
        `${t.target}_sgRNA_${idx + 1}`,
        t.target,
        `sgRNA (${g.strand}, PAM ${g.pam})`,
        g.spacer,
        String(g.spacer.length),
        String(g.gcPercent),
        String(computeTm(g.spacer)),
        `Score ${g.score}; cut pos ${g.cutPosition}`
      ])
    })
  }

  return rows.map((row) => row.map(csvSafe).join(',')).join('\n')
}
