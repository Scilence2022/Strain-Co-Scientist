import { describe, expect, it } from 'vitest'
import { computeCalibration, signedMeasured } from '../src/main/engine/learn/Calibration'
import { evidenceGradeFor, type ExperimentalResult } from '../src/shared/domain'
import { selectCalibrationPairs } from '../src/shared/calibration'
import { design } from './fixtures'

function result(id: string, metric: 'titer' | 'yield', at: number): ExperimentalResult {
  return { id, campaignId: 'campaign1', designId: 'design1', createdAt: at, outcome: 'confirmed', metric, measuredValue: 15, baselineValue: 10, observations: 'Test observation', author: 'Test', status: 'recorded', unit: 'units', controlStrain: 'reference', conditions: 'context', assay: 'method', samplingPoint: 'point' }
}
describe('prediction calibration', () => {
  it('uses the latest comparable result when a newer result measures another metric', () => {
    const d = design()
    d.quantPrediction = { metric: 'titer', direction: 'increase', relativeChange: 0.5, baselineNote: 'reference | context', confidence: 0.8 }
    const profile = computeCalibration('campaign1', 1, 10, [d], [result('r1', 'titer', 1), result('r2', 'yield', 2)])
    expect(profile).toMatchObject({ nPairs: 1, signedBias: 0, meanAbsError: 0, brier: 0.04, spearman: null, excluded: { 'metric-mismatch': 1 } })
  })

  it('excludes disputed and nonfinite measurements', () => {
    const d = design()
    d.quantPrediction = { metric: 'titer', direction: 'increase', relativeChange: 0.5, baselineNote: 'reference | context' }
    const r = result('r1', 'titer', 1)
    r.status = 'disputed'
    expect(computeCalibration('campaign1', 1, 10, [d], [r])).toMatchObject({ nPairs: 0, signedBias: null, meanAbsError: null, spearman: null, excluded: { inactive: 1 } })
    expect(signedMeasured({ ...r, measuredValue: Infinity })).toBeUndefined()
    expect(signedMeasured({ ...r, baselineValue: 0 })).toBeUndefined()
  })
})

describe('record evidence, explicit comparability and non-estimability', () => {
  const predicted = () => ({ ...design(), quantPrediction: { metric: 'titer' as const, direction: 'increase' as const, relativeChange: 0.5, baselineNote: 'reference | context' } })
  it('never masks refutation with support; excludes disputed records and distinguishes inconclusive evidence', () => {
    const a = result('a', 'titer', 1)
    const b = { ...result('b', 'titer', 2), outcome: 'refuted' as const }
    expect(evidenceGradeFor([a, b])).toBe('measured-conflicted')
    expect(evidenceGradeFor([a, { ...b, status: 'disputed' }])).toBe('measured-confirmed')
    expect(evidenceGradeFor([{ ...a, outcome: 'inconclusive' }])).toBe('measured-insufficient')
    expect(evidenceGradeFor([{ ...a, targetId: 'target' }, b])).toBe('measured-refuted')
    expect(evidenceGradeFor([{ ...a, targetId: 'target' }, b], 'target')).toBe('measured-confirmed')
  })
  it('rejects conflicting units, wrong baseline context, and missing metadata without modifying raw records', () => {
    const a = result('a', 'titer', 1)
    const b = { ...result('b', 'titer', 2), unit: 'different unit' }
    const c = { ...result('c', 'titer', 3), conditions: 'different context' }
    const d = { ...result('d', 'titer', 4), unit: undefined }
    const records = [a, b, c, d]
    const original = structuredClone(records)
    const selection = selectCalibrationPairs([predicted()], records)
    expect(selection.pairs).toHaveLength(0)
    expect(selection.excluded).toEqual({ 'context-conflict': 2, 'baseline-mismatch': 1, 'missing-context': 1 })
    expect(records).toEqual(original)
  })
  it('shows rank correlation as not estimable with tied predictions, rather than zero', () => {
    const d = predicted()
    const second = { ...d, id: 'design2' }
    const records = [result('a', 'titer', 1), { ...result('b', 'titer', 2), designId: second.id, measuredValue: 12 }]
    expect(computeCalibration('campaign1', 1, 10, [d, second], records)).toMatchObject({
      nPairs: 2, spearman: null, comparisonVersion: 1
    })
  })
  it('does not silently pick between contrary active outcomes', () => {
    const a = result('a', 'titer', 1)
    const b = { ...result('b', 'titer', 2), outcome: 'refuted' as const }
    expect(selectCalibrationPairs([predicted()], [a, b])).toMatchObject({ pairs: [], excluded: { 'context-conflict': 2 } })
  })
})
