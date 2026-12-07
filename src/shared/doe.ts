import type { StrainDesign } from './domain'

export interface DoEFactor {
  name: string
  low: string
  high: string
  levels?: string[]
}

export interface DoERun {
  runNumber: number
  label: string
  isControl?: boolean
  assignments: Record<string, string>
}

export interface DoEMatrix {
  kind: 'single-factor' | 'plackett-burman' | 'promoter-rbs-grid'
  title: string
  factors: DoEFactor[]
  runs: DoERun[]
  notes: string
}

/**
 * Single-factor deconvolution DoE matrix for a multi-edit design:
 * parent control + one-at-a-time single edits + optional full stacked construct.
 */
export function generateSingleFactorDeconvolution(
  design: StrainDesign,
  opts: { includeParentControl?: boolean; includeFullCombo?: boolean } = {}
): DoEMatrix {
  const includeParent = opts.includeParentControl ?? true
  const includeFull = opts.includeFullCombo ?? true

  const factors: DoEFactor[] = []
  const seen = new Set<string>()
  for (const iv of design.interventions) {
    const targets = iv.targets.map((t) => t.trim()).filter(Boolean)
    const names = targets.length ? targets : [iv.details.trim().slice(0, 28) || iv.type]
    for (const target of names) {
      const name = `${target} (${iv.type})`
      if (seen.has(name)) continue
      seen.add(name)
      factors.push({ name, low: 'WT', high: iv.type })
    }
  }

  const runs: DoERun[] = []
  let runNumber = 1
  if (includeParent) {
    const base: Record<string, string> = {}
    factors.forEach((f) => { base[f.name] = f.low })
    runs.push({ runNumber: runNumber++, label: 'Parent / WT Control', isControl: true, assignments: base })
  }

  for (const activeFactor of factors) {
    const assignments: Record<string, string> = {}
    for (const f of factors) {
      assignments[f.name] = f.name === activeFactor.name ? f.high : f.low
    }
    runs.push({
      runNumber: runNumber++,
      label: `Single: ${activeFactor.name}`,
      assignments
    })
  }

  if (includeFull && factors.length > 1) {
    const full: Record<string, string> = {}
    factors.forEach((f) => { full[f.name] = f.high })
    runs.push({
      runNumber: runNumber++,
      label: `Full stack (${design.title.slice(0, 32)})`,
      assignments: full
    })
  }

  return {
    kind: 'single-factor',
    title: `Single-factor deconvolution — ${design.title}`,
    factors,
    runs,
    notes: 'Isolates marginal effect size and non-additive epistasis for each intervention in the stacked design.'
  }
}

const PB8_GENERATOR = [1, 1, 1, -1, 1, -1, -1]
const PB12_GENERATOR = [1, 1, -1, 1, 1, 1, -1, -1, -1, 1, -1]

/**
 * Screening matrix using Plackett-Burman orthogonal designs (PB-8 for 3..7 factors,
 * PB-12 for 8..11 factors) or full 2^k factorial when <= 2 factors.
 */
export function generatePlackettBurmanMatrix(factors: DoEFactor[]): DoEMatrix {
  const trimmed = factors.slice(0, 11)
  if (!trimmed.length) {
    return {
      kind: 'plackett-burman',
      title: 'Plackett-Burman screening matrix',
      factors: [],
      runs: [],
      notes: 'Add at least 1 factor to generate screening runs.'
    }
  }

  const runs: DoERun[] = []
  if (trimmed.length <= 2) {
    const total = 1 << trimmed.length
    for (let mask = 0; mask < total; mask++) {
      const assignments: Record<string, string> = {}
      trimmed.forEach((f, idx) => {
        const high = Boolean((mask >> idx) & 1)
        assignments[f.name] = high ? f.high : f.low
      })
      runs.push({
        runNumber: mask + 1,
        label: mask === 0 ? 'All-Low Control' : `Run-${mask + 1}`,
        isControl: mask === 0,
        assignments
      })
    }
    return {
      kind: 'plackett-burman',
      title: `Full 2^${trimmed.length} factorial screen`,
      factors: trimmed,
      runs,
      notes: `Full factorial over ${trimmed.length} factor(s).`
    }
  }

  const generator = trimmed.length <= 7 ? PB8_GENERATOR : PB12_GENERATOR
  const nCyclic = generator.length

  for (let row = 0; row < nCyclic; row++) {
    const assignments: Record<string, string> = {}
    trimmed.forEach((f, col) => {
      const sign = generator[(col - row + nCyclic) % nCyclic]
      assignments[f.name] = sign > 0 ? f.high : f.low
    })
    runs.push({
      runNumber: row + 1,
      label: `PB-${nCyclic + 1} Run ${row + 1}`,
      assignments
    })
  }
  const lowRow: Record<string, string> = {}
  trimmed.forEach((f) => { lowRow[f.name] = f.low })
  runs.push({
    runNumber: nCyclic + 1,
    label: `PB-${nCyclic + 1} All-Low Control`,
    isControl: true,
    assignments: lowRow
  })

  return {
    kind: 'plackett-burman',
    title: `Plackett-Burman PB-${nCyclic + 1} main-effects screen`,
    factors: trimmed,
    runs,
    notes: `Orthogonal main-effects screening across ${trimmed.length} factors in ${runs.length} runs.`
  }
}

/** Full Cartesian factorial matrix scanning Promoter x RBS expression strength for a locus. */
export function generatePromoterRbsGrid(
  promoters: string[],
  rbsList: string[],
  targetGene = 'pathway'
): DoEMatrix {
  const cleanP = promoters.map((s) => s.trim()).filter(Boolean)
  const cleanR = rbsList.map((s) => s.trim()).filter(Boolean)
  const pList = cleanP.length ? cleanP : ['P_low', 'P_med', 'P_high']
  const rList = cleanR.length ? cleanR : ['RBS_weak', 'RBS_med', 'RBS_strong']

  const factors: DoEFactor[] = [
    { name: `${targetGene} Promoter`, low: pList[0], high: pList[pList.length - 1], levels: pList },
    { name: `${targetGene} RBS`, low: rList[0], high: rList[rList.length - 1], levels: rList }
  ]

  const runs: DoERun[] = []
  let num = 1
  for (const p of pList) {
    for (const r of rList) {
      runs.push({
        runNumber: num++,
        label: `${targetGene}: ${p} + ${r}`,
        isControl: num === 2 && p === pList[0] && r === rList[0],
        assignments: {
          [factors[0].name]: p,
          [factors[1].name]: r
        }
      })
    }
  }
  return {
    kind: 'promoter-rbs-grid',
    title: `Promoter × RBS grid — ${targetGene}`,
    factors,
    runs,
    notes: `Cartesian tuning library (${pList.length} promoters × ${rList.length} RBSs = ${runs.length} constructs).`
  }
}

function escapeCsvCell(raw: string): string {
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw
  if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`
  return safe
}

/** Format DoE runs × biological replicates into a standard 96-well plate layout CSV. */
export function exportPlateMapCsv(
  matrix: DoEMatrix,
  opts: { replicates?: number; includeBlankControl?: boolean } = {}
): string {
  const replicates = Math.max(1, Math.min(12, Math.round(opts.replicates ?? 3)))
  const includeBlank = opts.includeBlankControl ?? true

  interface PlateSlot {
    run: string
    label: string
    control: string
    replicate: string
    assignments: Record<string, string>
  }

  const slots: PlateSlot[] = []
  for (const run of matrix.runs) {
    for (let rep = 1; rep <= replicates; rep++) {
      slots.push({
        run: String(run.runNumber),
        label: run.label,
        control: run.isControl ? 'control' : 'treatment',
        replicate: String(rep),
        assignments: run.assignments
      })
    }
  }
  if (includeBlank) {
    for (let rep = 1; rep <= replicates; rep++) {
      slots.push({
        run: 'BLANK',
        label: 'Media Blank',
        control: 'blank',
        replicate: String(rep),
        assignments: {}
      })
    }
  }

  const rowsLetters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
  const factorHeaders = matrix.factors.map((f) => f.name)
  const header = ['Plate', 'Well', 'Run', 'Label', 'Control', 'Replicate', ...factorHeaders]
  const lines = [header.map(escapeCsvCell).join(',')]

  slots.forEach((slot, idx) => {
    const plateNum = Math.floor(idx / 96) + 1
    const pos = idx % 96
    const rowIdx = Math.floor(pos / 12)
    const colIdx = (pos % 12) + 1
    const well = `${rowsLetters[rowIdx]}${String(colIdx).padStart(2, '0')}`
    const row = [
      `Plate-${plateNum}`,
      well,
      slot.run,
      slot.label,
      slot.control,
      slot.replicate,
      ...factorHeaders.map((name) => slot.assignments[name] ?? '')
    ]
    lines.push(row.map(escapeCsvCell).join(','))
  })

  return lines.join('\n')
}
