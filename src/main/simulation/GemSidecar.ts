import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { AppSettings, HostPresetId, SimulationEvidence } from '@shared/domain'
import type { PathwayReaction } from '@shared/engineering'

export interface GemSidecarRequest {
  host: HostPresetId
  modelPath: string
  knockouts: string[]
  knockdowns: string[]
  overexpressions: string[]
  carbonSource?: string
  productTarget: string
  reactions?: PathwayReaction[]
}

const SIDECAR_TIMEOUT_MS = 15_000

/**
 * Optional Python COBRApy / eQuilibrator GEM sidecar adapter.
 *
 * When enabled and configured with a host GEM model file (SBML/JSON), runs
 * `scripts/metabolic_sidecar.py` over stdio JSON. Returns `null` on missing
 * configuration, missing Python, or timeout so `MetabolicVerifier` falls back
 * transparently to the built-in `core-ts` solver.
 */
export async function runGemSidecar(
  simConfig: AppSettings['simulation'] | undefined,
  request: Omit<GemSidecarRequest, 'modelPath'>,
  signal?: AbortSignal
): Promise<SimulationEvidence | null> {
  if (!simConfig?.enabled) return null
  const modelPath = simConfig.modelPaths?.[request.host]?.trim()
  if (!modelPath || !existsSync(modelPath)) return null

  const scriptPath = simConfig.sidecarScriptPath?.trim() || resolve(process.cwd(), 'scripts/metabolic_sidecar.py')
  if (!existsSync(scriptPath)) return null

  const pythonCmd = simConfig.pythonCommand?.trim() || 'python3'
  const payload = JSON.stringify({ ...request, modelPath })

  return new Promise<SimulationEvidence | null>((resolveResult) => {
    let settled = false
    const finish = (val: SimulationEvidence | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolveResult(val)
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(pythonCmd, [scriptPath], { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch {
      finish(null)
      return
    }

    const onAbort = () => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      finish(null)
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      finish(null)
    }, SIDECAR_TIMEOUT_MS)

    let stdout = ''
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
      if (stdout.length > 512_000) {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        finish(null)
      }
    })
    child.on('error', () => finish(null))
    child.on('close', (code) => {
      if (code !== 0 || !stdout.trim()) {
        finish(null)
        return
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as Partial<SimulationEvidence>
        if (!parsed || !['feasible', 'caution', 'infeasible'].includes(String(parsed.verdict))) {
          finish(null)
          return
        }
        finish({
          backend: 'cobrapy-gem',
          modelId: String(parsed.modelId || `${request.host}-gem`),
          computedAt: Date.now(),
          verdict: parsed.verdict as SimulationEvidence['verdict'],
          growthRatio: typeof parsed.growthRatio === 'number' ? parsed.growthRatio : undefined,
          essentialityAlerts: Array.isArray(parsed.essentialityAlerts) ? parsed.essentialityAlerts.map(String) : [],
          theoreticalYield: parsed.theoreticalYield,
          cofactorBalance: parsed.cofactorBalance,
          mdfKjMol: typeof parsed.mdfKjMol === 'number' ? parsed.mdfKjMol : undefined,
          bottleneckReactions: Array.isArray(parsed.bottleneckReactions) ? parsed.bottleneckReactions.map(String) : undefined,
          notes: Array.isArray(parsed.notes) ? parsed.notes.map(String) : []
        })
      } catch {
        finish(null)
      }
    })

    try {
      child.stdin?.write(payload)
      child.stdin?.end()
    } catch {
      finish(null)
    }
  })
}
