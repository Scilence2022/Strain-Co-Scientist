import type { QuantPrediction, ResultOutcome, StrainDesign, StrainInstance } from './domain'
import type { RecordResultInput } from './ipc'

export interface ParsedTable {
  delimiter: ',' | '\t'
  headers: string[]
  rows: Record<string, string>[]
}

export interface WelchTTestResult {
  tStat: number
  df: number
  pValue: number
}

export interface BatchImportGroup {
  key: string
  designId?: string
  designTitle?: string
  strainId?: string
  strainLabel: string
  controlStrain?: string
  metric?: QuantPrediction['metric']
  unit?: string
  assay?: string
  conditions?: string
  samplingPoint?: string
  runLabel?: string
  n: number
  mean: number
  sd: number
  controlN: number
  controlMean?: number
  controlSd?: number
  relativeChange?: number
  carbonYield?: number
  specificProductivity?: number
  welch?: WelchTTestResult
  suggestedOutcome: ResultOutcome
  observations: string
}

export interface BatchImportPreview {
  delimiter: ',' | '\t'
  totalRows: number
  groups: BatchImportGroup[]
  records: RecordResultInput[]
  warnings: string[]
  unmatchedRows: number
}

function splitDelimitedLine(line: string, delimiter: ',' | '\t'): string[] {
  const fields: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
      continue
    }
    if (!inQuotes && ch === delimiter) {
      fields.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  fields.push(current.trim())
  return fields
}

/** Parse CSV or TSV with RFC-4180 quote handling and delimiter auto-detection. */
export function parseTabularData(rawText: string): ParsedTable {
  const lines = rawText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
  if (!lines.length) {
    return { delimiter: ',', headers: [], rows: [] }
  }
  const first = lines[0]
  const tabCount = (first.match(/\t/g) ?? []).length
  const commaCount = (first.match(/,/g) ?? []).length
  const delimiter: ',' | '\t' = tabCount > commaCount ? '\t' : ','

  const headers = splitDelimitedLine(first, delimiter)
  const rows: Record<string, string>[] = []
  for (let i = 1; i < lines.length; i++) {
    const cols = splitDelimitedLine(lines[i], delimiter)
    const row: Record<string, string> = {}
    headers.forEach((h, idx) => {
      row[h] = cols[idx] ?? ''
    })
    rows.push(row)
  }
  return { delimiter, headers, rows }
}

// ---------------------------------------------------------------------------
// Welch's two-tailed t-test (Lanczos logGamma + Lentz regularized beta)
// ---------------------------------------------------------------------------

function logGamma(z: number): number {
  const cof = [
    76.18009172947146,
    -86.50532032941677,
    24.01409824083091,
    -1.231739572450155,
    0.1208650973866179e-2,
    -0.5395239384953e-5
  ]
  let x = z
  let y = z
  let tmp = x + 5.5
  tmp -= (x + 0.5) * Math.log(tmp)
  let ser = 1.000000000190015
  for (let j = 0; j < cof.length; j++) {
    y += 1
    ser += cof[j] / y
  }
  return -tmp + Math.log((2.5066282746310005 * ser) / x)
}

function betacf(a: number, b: number, x: number): number {
  const maxIter = 200
  const eps = 3e-12
  const fpmin = 1e-30
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < fpmin) d = fpmin
  d = 1 / d
  let h = d
  for (let m = 1; m <= maxIter; m++) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < fpmin) d = fpmin
    c = 1 + aa / c
    if (Math.abs(c) < fpmin) c = fpmin
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < fpmin) d = fpmin
    c = 1 + aa / c
    if (Math.abs(c) < fpmin) c = fpmin
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < eps) break
  }
  return h
}

function regularizedBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  )
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b
}

function meanAndVar(nums: number[]): { mean: number; variance: number; sd: number } {
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length
  const variance =
    nums.length > 1
      ? nums.reduce((sum, x) => sum + (x - mean) ** 2, 0) / (nums.length - 1)
      : 0
  return { mean, variance, sd: Math.sqrt(Math.max(0, variance)) }
}

/**
 * Compute Welch's two-sample unequal-variance two-tailed t-test.
 * Returns `undefined` when either group has fewer than 2 finite samples.
 */
export function welchTTest(treatment: number[], control: number[]): WelchTTestResult | undefined {
  const a = treatment.filter(Number.isFinite)
  const b = control.filter(Number.isFinite)
  if (a.length < 2 || b.length < 2) return undefined
  const statsA = meanAndVar(a)
  const statsB = meanAndVar(b)
  const se2 = statsA.variance / a.length + statsB.variance / b.length
  if (se2 <= 0) {
    if (statsA.mean === statsB.mean) {
      return { tStat: 0, df: a.length + b.length - 2, pValue: 1 }
    }
    return undefined
  }
  const tStat = (statsA.mean - statsB.mean) / Math.sqrt(se2)
  const num = se2 * se2
  const den =
    (statsA.variance / a.length) ** 2 / (a.length - 1) +
    (statsB.variance / b.length) ** 2 / (b.length - 1)
  const df = den > 0 ? num / den : a.length + b.length - 2
  const x = df / (df + tStat * tStat)
  const pValue = Math.min(1, Math.max(0, regularizedBeta(x, df / 2, 0.5)))
  return { tStat, df, pValue }
}

// ---------------------------------------------------------------------------
// Flexible column mapping + group aggregation
// ---------------------------------------------------------------------------

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
}

function pickField(row: Record<string, string>, aliases: string[]): string | undefined {
  for (const [k, v] of Object.entries(row)) {
    const norm = normalizeHeader(k)
    if (aliases.includes(norm) && v.trim() !== '') return v.trim()
  }
  return undefined
}

function parseOptionalNumber(raw?: string): number | undefined {
  if (!raw) return undefined
  const cleaned = raw.replace(/,/g, '').trim()
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : undefined
}

function parseMetric(raw?: string): QuantPrediction['metric'] | undefined {
  const s = raw?.trim().toLowerCase()
  if (!s) return undefined
  if (s === 'titer' || s === 'rate' || s === 'yield' || s === 'tolerance' || s === 'other') return s
  return undefined
}

function isTruthControl(flag?: string, strain?: string): boolean {
  if (flag) {
    const f = flag.trim().toLowerCase()
    if (['1', 'true', 'yes', 'y', 'control', 'ctrl'].includes(f)) return true
  }
  if (strain) {
    const s = strain.trim().toLowerCase()
    if (['wt', 'wildtype', 'wild-type', 'control', 'ctrl', 'parent'].includes(s)) return true
  }
  return false
}

function suggestOutcome(relativeChange?: number, welch?: WelchTTestResult): ResultOutcome {
  if (relativeChange === undefined) return 'inconclusive'
  if (relativeChange >= 0.1) {
    if (!welch || welch.pValue < 0.05) return 'confirmed'
    return 'partial'
  }
  if (relativeChange >= 0.02) return 'partial'
  if (relativeChange <= -0.05) return 'refuted'
  return 'inconclusive'
}

interface InternalRow {
  designId?: string
  designTitle?: string
  strainId?: string
  strainLabel: string
  controlStrain?: string
  isControl: boolean
  measured: number
  baseline?: number
  unit?: string
  metric?: QuantPrediction['metric']
  substrate?: number
  od600?: number
  timeHours?: number
  conditions?: string
  assay?: string
  runLabel?: string
  samplingPoint?: string
  notes?: string
}

/**
 * Parse a tabular CSV/TSV assay batch, pair replicates against matched controls,
 * run Welch's t-test, compute optional carbon yield / specific productivity,
 * and build ready-to-save {@link RecordResultInput} objects.
 */
export function parseExperimentalBatch(
  rawText: string,
  opts: {
    campaignId: string
    designs: StrainDesign[]
    strains?: StrainInstance[]
    defaultAuthor?: string
  }
): BatchImportPreview {
  const parsed = parseTabularData(rawText)
  if (!parsed.rows.length) {
    return {
      delimiter: parsed.delimiter,
      totalRows: 0,
      groups: [],
      records: [],
      warnings: ['No tabular rows found. Include a header row and at least one data row.'],
      unmatchedRows: 0
    }
  }

  const designById = new Map(opts.designs.map((d) => [d.id, d]))
  const designByTitle = new Map(opts.designs.map((d) => [d.title.trim().toLowerCase(), d]))
  const strainById = new Map((opts.strains ?? []).map((s) => [s.id, s]))
  const strainByLabel = new Map((opts.strains ?? []).map((s) => [s.label.trim().toLowerCase(), s]))

  const warnings: string[] = []
  let unmatchedRows = 0

  const parsedRows: InternalRow[] = []
  parsed.rows.forEach((raw, idx) => {
    const measured = parseOptionalNumber(
      pickField(raw, ['measured', 'measuredvalue', 'value', 'titer', 'yield', 'rate'])
    )
    if (measured === undefined) {
      warnings.push(`Row ${idx + 2}: missing numeric measured value — skipped.`)
      return
    }
    const rawDesignRef = pickField(raw, ['designid', 'design', 'designtitle', 'strategy'])
    const rawStrainId = pickField(raw, ['strainid'])
    const rawStrainLabel = pickField(raw, ['strain', 'strainlabel', 'sample', 'construct']) ?? ''
    const isCtrlFlag = pickField(raw, ['iscontrol', 'ctrl'])
    const controlStrain = pickField(raw, ['control', 'controlstrain'])
    const isControl = isTruthControl(isCtrlFlag, rawStrainLabel)

    let matchedStrain = rawStrainId ? strainById.get(rawStrainId) : undefined
    if (!matchedStrain && rawStrainLabel) {
      matchedStrain = strainByLabel.get(rawStrainLabel.toLowerCase())
    }

    let matchedDesign = rawDesignRef ? designById.get(rawDesignRef) : undefined
    if (!matchedDesign && rawDesignRef) {
      matchedDesign = designByTitle.get(rawDesignRef.toLowerCase())
    }
    if (!matchedDesign && matchedStrain?.designId) {
      matchedDesign = designById.get(matchedStrain.designId)
    }

    if (!isControl && !matchedDesign) {
      unmatchedRows++
    }

    parsedRows.push({
      designId: matchedDesign?.id,
      designTitle: matchedDesign?.title,
      strainId: matchedStrain?.id,
      strainLabel: rawStrainLabel || matchedStrain?.label || matchedDesign?.title || `Row-${idx + 2}`,
      controlStrain,
      isControl,
      measured,
      baseline: parseOptionalNumber(pickField(raw, ['baseline', 'baselinevalue', 'controlvalue'])),
      unit: pickField(raw, ['unit', 'units']),
      metric: parseMetric(pickField(raw, ['metric', 'phenotype'])),
      substrate: parseOptionalNumber(pickField(raw, ['substrate', 'substrateconsumed', 'glucoseconsumed'])),
      od600: parseOptionalNumber(pickField(raw, ['od600', 'od', 'biomass'])),
      timeHours: parseOptionalNumber(pickField(raw, ['time', 'timeh', 'timehours', 'durationh'])),
      conditions: pickField(raw, ['conditions', 'condition', 'medium', 'media']),
      assay: pickField(raw, ['assay', 'method']),
      runLabel: pickField(raw, ['run', 'runlabel', 'batch']),
      samplingPoint: pickField(raw, ['samplingpoint', 'timepoint']),
      notes: pickField(raw, ['observations', 'notes', 'note', 'comment'])
    })
  })

  // Index control rows by (conditions|assay|metric) and also by strainLabel inside context.
  const controlBuckets = new Map<string, InternalRow[]>()
  for (const row of parsedRows) {
    if (!row.isControl) continue
    const ctxKey = `${(row.conditions ?? '').toLowerCase()}|${(row.assay ?? '').toLowerCase()}|${row.metric ?? ''}`
    const list = controlBuckets.get(ctxKey) ?? []
    list.push(row)
    controlBuckets.set(ctxKey, list)
  }

  // Group non-control rows by (designId || strainLabel, conditions, assay, metric)
  const treatmentGroups = new Map<string, InternalRow[]>()
  for (const row of parsedRows) {
    if (row.isControl) continue
    const groupKey = [
      row.designId ?? row.strainLabel.toLowerCase(),
      row.strainLabel.toLowerCase(),
      (row.conditions ?? '').toLowerCase(),
      (row.assay ?? '').toLowerCase(),
      row.metric ?? ''
    ].join('|')
    const list = treatmentGroups.get(groupKey) ?? []
    list.push(row)
    treatmentGroups.set(groupKey, list)
  }

  const groups: BatchImportGroup[] = []
  const records: RecordResultInput[] = []

  for (const [key, rows] of treatmentGroups) {
    const first = rows[0]
    const values = rows.map((r) => r.measured)
    const { mean, sd } = meanAndVar(values)

    const ctxKey = `${(first.conditions ?? '').toLowerCase()}|${(first.assay ?? '').toLowerCase()}|${first.metric ?? ''}`
    let matchedControls = controlBuckets.get(ctxKey) ?? []
    if (!matchedControls.length && first.controlStrain) {
      const targetCtrl = first.controlStrain.trim().toLowerCase()
      matchedControls = parsedRows.filter(
        (r) => r.isControl && r.strainLabel.trim().toLowerCase() === targetCtrl
      )
    }
    const controlValues = matchedControls.map((r) => r.measured)
    const explicitBaselines = rows
      .map((r) => r.baseline)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))

    const ctrlStats = controlValues.length ? meanAndVar(controlValues) : undefined
    const controlMean = ctrlStats
      ? ctrlStats.mean
      : explicitBaselines.length
        ? explicitBaselines.reduce((a, b) => a + b, 0) / explicitBaselines.length
        : undefined
    const controlSd = ctrlStats?.sd

    const relativeChange =
      controlMean !== undefined && controlMean !== 0
        ? (mean - controlMean) / controlMean
        : undefined
    const welch = controlValues.length >= 2 && values.length >= 2
      ? welchTTest(values, controlValues)
      : undefined

    const substrates = rows.map((r) => r.substrate).filter((v): v is number => typeof v === 'number' && v > 0)
    const ods = rows.map((r) => r.od600).filter((v): v is number => typeof v === 'number' && v > 0)
    const times = rows.map((r) => r.timeHours).filter((v): v is number => typeof v === 'number' && v > 0)
    const carbonYield = substrates.length
      ? mean / (substrates.reduce((a, b) => a + b, 0) / substrates.length)
      : undefined
    const specificProductivity =
      ods.length && times.length
        ? mean /
          ((ods.reduce((a, b) => a + b, 0) / ods.length) *
            (times.reduce((a, b) => a + b, 0) / times.length))
        : undefined

    const suggested = suggestOutcome(relativeChange, welch)
    const obsParts: string[] = [
      `Batch mean ${mean.toFixed(3)} ± ${sd.toFixed(3)}${first.unit ? ` ${first.unit}` : ''} (n=${values.length})`
    ]
    if (controlMean !== undefined) {
      obsParts.push(`control ${controlMean.toFixed(3)}`)
    }
    if (welch) {
      obsParts.push(`Welch t=${welch.tStat.toFixed(2)}, df=${welch.df.toFixed(1)}, p=${welch.pValue.toExponential(2)}`)
    }
    if (carbonYield !== undefined) {
      obsParts.push(`carbon yield=${carbonYield.toFixed(3)}`)
    }
    if (specificProductivity !== undefined) {
      obsParts.push(`specific productivity=${specificProductivity.toFixed(4)} /OD·h`)
    }
    const extraNotes = rows.map((r) => r.notes).filter(Boolean).slice(0, 2).join('; ')
    if (extraNotes) obsParts.push(extraNotes)
    const observations = obsParts.join(' · ')

    groups.push({
      key,
      designId: first.designId,
      designTitle: first.designTitle,
      strainId: first.strainId,
      strainLabel: first.strainLabel,
      controlStrain: first.controlStrain ?? matchedControls[0]?.strainLabel,
      metric: first.metric,
      unit: first.unit,
      assay: first.assay,
      conditions: first.conditions,
      samplingPoint: first.samplingPoint,
      runLabel: first.runLabel,
      n: values.length,
      mean,
      sd,
      controlN: controlValues.length,
      controlMean,
      controlSd,
      relativeChange,
      carbonYield,
      specificProductivity,
      welch,
      suggestedOutcome: suggested,
      observations
    })

    if (first.designId) {
      records.push({
        campaignId: opts.campaignId,
        designId: first.designId,
        strainId: first.strainId,
        outcome: suggested,
        metric: first.metric,
        measuredValue: Number(mean.toFixed(4)),
        baselineValue: controlMean !== undefined ? Number(controlMean.toFixed(4)) : undefined,
        unit: first.unit,
        replicates: values.length,
        observations,
        author: opts.defaultAuthor ?? 'Batch CSV import',
        runLabel: first.runLabel,
        strainLabel: first.strainLabel,
        controlStrain: first.controlStrain ?? matchedControls[0]?.strainLabel,
        assay: first.assay,
        samplingPoint: first.samplingPoint,
        conditions: first.conditions
      })
    }
  }

  if (unmatchedRows > 0) {
    warnings.push(`${unmatchedRows} treatment row(s) did not match a campaign design by id/title and will be skipped on import.`)
  }

  return {
    delimiter: parsed.delimiter,
    totalRows: parsedRows.length,
    groups,
    records,
    warnings,
    unmatchedRows
  }
}
