import { createHash } from 'node:crypto'
import type { CalibrationProfile, ExperimentalResult } from '@shared/domain'
export { computeCalibration, signedPrediction, signedMeasured } from '@shared/calibration'

/**
 * A short natural-language calibration note for agent prompts — names the
 * systematic biases the model should correct for. Empty string when there's
 * nothing notable yet.
 */
export function calibrationNote(profile: CalibrationProfile | undefined): string {
  if (!profile || profile.nPairs === 0 || profile.signedBias === null) return ''
  const lines: string[] = []
  const dir = profile.signedBias > 0 ? 'over-predicting' : 'under-predicting'
  if (Math.abs(profile.signedBias) >= 0.05) {
    lines.push(
      `Across ${profile.nPairs} measured design(s) you have been ${dir} the relative effect by ~${Math.round(
        Math.abs(profile.signedBias) * 100
      )} percentage points on average — adjust predicted magnitudes accordingly.`
    )
  }
  const worst = Object.entries(profile.biasByInterventionType)
    .filter(([, v]) => Math.abs(v as number) >= 0.1)
    .sort((a, b) => Math.abs(b[1] as number) - Math.abs(a[1] as number))
    .slice(0, 3)
  for (const [type, v] of worst) {
    lines.push(
      `${type} interventions are ${
        (v as number) > 0 ? 'over' : 'under'
      }-predicted by ~${Math.round(Math.abs(v as number) * 100)} pts.`
    )
  }
  if (profile.spearman !== null && profile.spearman < 0.3 && profile.nPairs >= 3) {
    lines.push(
      `Predicted vs measured ranking correlation is weak (Spearman ${profile.spearman}); your relative ordering of designs is not yet tracking reality.`
    )
  }
  return lines.join(' ')
}

export function resultFingerprint(results: ExperimentalResult[]): string {
  const states = results.map((r) => [r.id, r.status, r.updatedAt ?? r.createdAt])
  return createHash('sha256').update(JSON.stringify(states)).digest('hex')
}
