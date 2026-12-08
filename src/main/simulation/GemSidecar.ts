import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AppSettings, HostPresetId, SimulationEvidence } from '@shared/domain'
import type { PathwayReaction } from '@shared/engineering'
import type { SimulationSidecarTestResult } from '@shared/ipc'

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
 * Resolve the path to `scripts/metabolic_sidecar.py` across custom overrides,
 * packaged Electron `process.resourcesPath`, local workspace dev runs, and
 * bundled output directories.
 */
export function resolveSidecarScriptPath(
  customPath?: string,
  opts: { resourcesPath?: string; cwd?: string; moduleDir?: string } = {}
): string | null {
  const custom = customPath?.trim()
  if (custom) {
    return existsSync(custom) ? custom : null
  }
  const resourcesPath = opts.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const cwd = opts.cwd ?? process.cwd()
  const moduleDir =
    opts.moduleDir ??
    (typeof __dirname === 'string'
      ? __dirname
      : dirname(fileURLToPath(import.meta.url)))

  const candidates = [
    ...(resourcesPath ? [join(resourcesPath, 'scripts', 'metabolic_sidecar.py')] : []),
    resolve(cwd, 'scripts', 'metabolic_sidecar.py'),
    resolve(moduleDir, '..', '..', 'scripts', 'metabolic_sidecar.py'),
    resolve(moduleDir, '..', '..', '..', 'scripts', 'metabolic_sidecar.py')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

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

  const scriptPath = resolveSidecarScriptPath(simConfig.sidecarScriptPath)
  if (!scriptPath) return null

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

/**
 * Probe the configured Python command, sidecar script, COBRApy package, and
 * any configured host SBML/JSON model files without modifying application state.
 */
export async function testGemSidecar(
  simConfig?: AppSettings['simulation']
): Promise<SimulationSidecarTestResult> {
  const pythonCommand = simConfig?.pythonCommand?.trim() || 'python3'
  const scriptPath = resolveSidecarScriptPath(simConfig?.sidecarScriptPath)
  if (!scriptPath) {
    return {
      ok: false,
      pythonCommand,
      message: simConfig?.sidecarScriptPath?.trim()
        ? `Sidecar script not found: ${simConfig.sidecarScriptPath.trim()}`
        : 'Built-in scripts/metabolic_sidecar.py could not be located.'
    }
  }

  const modelPaths: Record<string, string> = {}
  for (const [host, raw] of Object.entries(simConfig?.modelPaths ?? {})) {
    const trimmed = raw?.trim()
    if (trimmed) modelPaths[host] = trimmed
  }

  const payload = JSON.stringify({ mode: 'probe', modelPaths })

  return new Promise<SimulationSidecarTestResult>((resolveResult) => {
    let settled = false
    const finish = (res: SimulationSidecarTestResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveResult(res)
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(pythonCommand, [scriptPath], { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (err) {
      finish({
        ok: false,
        pythonCommand,
        scriptPath,
        message: err instanceof Error ? err.message : String(err)
      })
      return
    }

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      finish({
        ok: false,
        pythonCommand,
        scriptPath,
        message: `Sidecar probe timed out after ${SIDECAR_TIMEOUT_MS / 1000}s.`
      })
    }, SIDECAR_TIMEOUT_MS)

    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
      if (stdout.length > 512_000) {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        finish({ ok: false, pythonCommand, scriptPath, message: 'Sidecar output exceeded limit.' })
      }
    })
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', (err) => {
      finish({
        ok: false,
        pythonCommand,
        scriptPath,
        message: `Could not launch "${pythonCommand}": ${err.message}`
      })
    })
    child.on('close', (code) => {
      if (code !== 0 || !stdout.trim()) {
        finish({
          ok: false,
          pythonCommand,
          scriptPath,
          message: stderr.trim() || `Sidecar exited with code ${code ?? 'unknown'}.`
        })
        return
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as {
          ok?: boolean
          error?: string
          cobraVersion?: string
          checkedModels?: Record<string, { path: string; ok: boolean; detail: string }>
        }
        if (!parsed.ok) {
          finish({
            ok: false,
            pythonCommand,
            scriptPath,
            message: parsed.error || 'COBRApy is not available in this Python environment.'
          })
          return
        }
        const checkedModels = parsed.checkedModels ?? {}
        const failedModels = Object.entries(checkedModels).filter(([, m]) => !m.ok)
        finish({
          ok: failedModels.length === 0,
          pythonCommand,
          scriptPath,
          cobraVersion: parsed.cobraVersion,
          checkedModels,
          message: failedModels.length === 0
            ? `COBRApy ${parsed.cobraVersion ?? ''} ready${Object.keys(checkedModels).length ? ` (${Object.keys(checkedModels).length} model(s) verified)` : ''}.`.trim()
            : `COBRApy ${parsed.cobraVersion ?? ''} found, but ${failedModels.length} model file(s) failed to load.`
        })
      } catch {
        finish({
          ok: false,
          pythonCommand,
          scriptPath,
          message: 'Sidecar returned invalid JSON response.'
        })
      }
    })

    try {
      child.stdin?.write(payload)
      child.stdin?.end()
    } catch (err) {
      finish({
        ok: false,
        pythonCommand,
        scriptPath,
        message: err instanceof Error ? err.message : String(err)
      })
    }
  })
}
