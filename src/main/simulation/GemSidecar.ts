import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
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

export interface GemSidecarOptions {
  dataDirectory?: string
  cwd?: string
  homeDir?: string
  env?: NodeJS.ProcessEnv
  resourcesPath?: string
  platform?: NodeJS.Platform
}

const SIDECAR_TIMEOUT_MS = 15_000
const SIDECAR_INSTALL_TIMEOUT_MS = 300_000
const MAX_CANDIDATE_PROBES = 12

/** Cached auto-detected Python path that verified COBRApy availability. */
let cachedAutoDetectedPython: string | null = null

export function clearSidecarPythonCache(): void {
  cachedAutoDetectedPython = null
}

/**
 * Location of the app-managed isolated Python virtual environment used for
 * one-click COBRApy installation.
 */
export function getManagedSidecarVenvDir(dataDirectory: string): string {
  return join(dataDirectory, 'sidecar-venv')
}

export function getVenvPythonPath(venvDir: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? join(venvDir, 'Scripts', 'python.exe')
    : join(venvDir, 'bin', 'python')
}

export function isGenericPythonCommand(cmd?: string): boolean {
  const trimmed = cmd?.trim()
  return !trimmed || /^(python3?|py)$/i.test(trimmed)
}

/**
 * Enrich child-process PATH so packaged macOS/Linux Electron apps (whose GUI
 * launchd PATH is often only `/usr/bin:/bin:/usr/sbin:/sbin`) can still locate
 * Homebrew, Conda/Anaconda/Miniforge, pyenv, and `uv` installations.
 */
export function buildSidecarEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir(),
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const env = { ...baseEnv }
  const currentPath = env.PATH ?? env.Path ?? ''
  const parts = currentPath.split(delimiter).filter(Boolean)
  const seen = new Set(parts)

  const extraDirs = platform === 'win32'
    ? [
        join(homeDir, '.local', 'bin'),
        join(homeDir, 'miniconda3', 'Scripts'),
        join(homeDir, 'anaconda3', 'Scripts')
      ]
    : [
        join(homeDir, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/opt/homebrew/sbin',
        '/usr/local/bin',
        '/opt/anaconda3/bin',
        '/opt/anaconda3/condabin',
        '/opt/miniconda3/bin',
        '/opt/miniforge3/bin',
        join(homeDir, 'miniconda3', 'bin'),
        join(homeDir, 'miniforge3', 'bin'),
        join(homeDir, 'mambaforge', 'bin'),
        join(homeDir, 'anaconda3', 'bin'),
        join(homeDir, '.pyenv', 'shims')
      ]

  for (const dir of extraDirs) {
    if (!seen.has(dir)) {
      parts.push(dir)
      seen.add(dir)
    }
  }
  env.PATH = parts.join(delimiter)
  return env
}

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

function listCondaEnvPythons(homeDir: string, platform: NodeJS.Platform): string[] {
  const roots = platform === 'win32'
    ? [
        join(homeDir, 'miniconda3'),
        join(homeDir, 'miniforge3'),
        join(homeDir, 'anaconda3'),
        join(homeDir, '.conda')
      ]
    : [
        '/opt/anaconda3',
        '/opt/miniconda3',
        '/opt/miniforge3',
        '/opt/homebrew/Caskroom/miniconda/base',
        '/opt/homebrew/Caskroom/miniforge/base',
        join(homeDir, 'anaconda3'),
        join(homeDir, 'miniconda3'),
        join(homeDir, 'miniforge3'),
        join(homeDir, 'mambaforge'),
        join(homeDir, '.conda')
      ]

  const priorityEnvs: string[] = []
  const otherEnvs: string[] = []
  const basePythons: string[] = []

  for (const root of roots) {
    if (!existsSync(root)) continue
    const envsDir = join(root, 'envs')
    if (existsSync(envsDir)) {
      try {
        const entries = readdirSync(envsDir, { withFileTypes: true })
        for (const entry of entries) {
          if (!entry.isDirectory()) continue
          const py = platform === 'win32'
            ? join(envsDir, entry.name, 'python.exe')
            : join(envsDir, entry.name, 'bin', 'python')
          if (!existsSync(py)) continue
          if (/cobra|strain|gem|fba|bio|metabolic/i.test(entry.name)) {
            priorityEnvs.push(py)
          } else {
            otherEnvs.push(py)
          }
        }
      } catch {
        // Ignore unreadable directories
      }
    }
    const basePy = platform === 'win32'
      ? join(root, 'python.exe')
      : join(root, 'bin', 'python3')
    if (existsSync(basePy)) {
      basePythons.push(basePy)
    }
  }

  return [...priorityEnvs, ...otherEnvs.slice(0, 4), ...basePythons]
}

/**
 * Build an ordered, deduplicated list of Python executables to probe.
 *
 * When the user specifies an explicit Python path or custom binary, only that
 * command is returned (never overridden). When blank or generic (`python3` /
 * `python`), managed venv, active venv/conda, project `.venv`, conda envs, and
 * common Homebrew/pyenv installations are checked in priority order.
 */
export function discoverCandidatePythonCommands(
  configuredCommand?: string,
  opts: GemSidecarOptions = {}
): string[] {
  const trimmed = configuredCommand?.trim() || ''
  if (trimmed && !isGenericPythonCommand(trimmed)) {
    return [trimmed]
  }

  const platform = opts.platform ?? process.platform
  const homeDir = opts.homeDir ?? homedir()
  const cwd = opts.cwd ?? process.cwd()
  const env = opts.env ?? process.env
  const candidates: string[] = []
  const seen = new Set<string>()
  const add = (cmd: string | undefined, requireExists = false) => {
    if (!cmd) return
    if (requireExists && !existsSync(cmd)) return
    if (!seen.has(cmd)) {
      seen.add(cmd)
      candidates.push(cmd)
    }
  }

  // 1. App-managed isolated sidecar venv (highest priority when generic)
  if (opts.dataDirectory) {
    add(getVenvPythonPath(getManagedSidecarVenvDir(opts.dataDirectory), platform), true)
  }

  // 2. Active virtual environment or conda environment
  if (env.VIRTUAL_ENV) {
    add(getVenvPythonPath(env.VIRTUAL_ENV, platform), true)
  }
  if (env.CONDA_PREFIX) {
    add(
      platform === 'win32'
        ? join(env.CONDA_PREFIX, 'python.exe')
        : join(env.CONDA_PREFIX, 'bin', 'python'),
      true
    )
  }

  // 3. Project-local virtual environments
  add(getVenvPythonPath(resolve(cwd, '.venv'), platform), true)
  add(getVenvPythonPath(resolve(cwd, 'venv'), platform), true)

  // 4. Configured generic command or default
  add(trimmed || (platform === 'win32' ? 'python' : 'python3'))
  if (platform === 'win32') {
    add('python')
    add('py')
  }

  // 5. Conda / Mamba / Miniforge / Anaconda environments
  for (const condaPy of listCondaEnvPythons(homeDir, platform)) {
    add(condaPy, true)
  }

  // 6. Common POSIX Python installations
  if (platform !== 'win32') {
    add('/opt/homebrew/bin/python3', true)
    add('/usr/local/bin/python3', true)
    add(join(homeDir, '.pyenv', 'shims', 'python3'), true)
  }

  return candidates.slice(0, MAX_CANDIDATE_PROBES)
}

function resolveSidecarPythonForRun(
  simConfig: AppSettings['simulation'] | undefined,
  opts: GemSidecarOptions = {}
): string {
  const trimmed = simConfig?.pythonCommand?.trim()
  if (trimmed && !isGenericPythonCommand(trimmed)) {
    return trimmed
  }
  const platform = opts.platform ?? process.platform
  if (opts.dataDirectory) {
    const managed = getVenvPythonPath(getManagedSidecarVenvDir(opts.dataDirectory), platform)
    if (existsSync(managed)) return managed
  }
  if (cachedAutoDetectedPython && existsSync(cachedAutoDetectedPython)) {
    return cachedAutoDetectedPython
  }
  const env = opts.env ?? process.env
  if (env.VIRTUAL_ENV) {
    const activeVenv = getVenvPythonPath(env.VIRTUAL_ENV, platform)
    if (existsSync(activeVenv)) return activeVenv
  }
  const cwd = opts.cwd ?? process.cwd()
  const localVenv = getVenvPythonPath(resolve(cwd, '.venv'), platform)
  if (existsSync(localVenv)) return localVenv
  return trimmed || (platform === 'win32' ? 'python' : 'python3')
}

function quoteForShellHint(cmd: string): string {
  return /\s/.test(cmd) ? `"${cmd}"` : cmd
}

function buildInstallHint(pythonExecutable: string | undefined, pythonCommand: string): string {
  const target = quoteForShellHint(pythonExecutable || pythonCommand)
  return `${target} -m pip install cobra`
}

interface SingleProbeOutcome {
  result: SimulationSidecarTestResult
  cobraLoaded: boolean
  launched: boolean
}

function probeSinglePython(
  pythonCommand: string,
  scriptPath: string,
  modelPaths: Record<string, string>,
  env: NodeJS.ProcessEnv
): Promise<SingleProbeOutcome> {
  const payload = JSON.stringify({ mode: 'probe', modelPaths })

  return new Promise<SingleProbeOutcome>((resolveResult) => {
    let settled = false
    const finish = (outcome: SingleProbeOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveResult(outcome)
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(pythonCommand, [scriptPath], { stdio: ['pipe', 'pipe', 'pipe'], env })
    } catch (err) {
      finish({
        cobraLoaded: false,
        launched: false,
        result: {
          ok: false,
          pythonCommand,
          scriptPath,
          message: err instanceof Error ? err.message : String(err)
        }
      })
      return
    }

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      finish({
        cobraLoaded: false,
        launched: true,
        result: {
          ok: false,
          pythonCommand,
          scriptPath,
          message: `Sidecar probe timed out after ${SIDECAR_TIMEOUT_MS / 1000}s.`
        }
      })
    }, SIDECAR_TIMEOUT_MS)

    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
      if (stdout.length > 512_000) {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        finish({
          cobraLoaded: false,
          launched: true,
          result: { ok: false, pythonCommand, scriptPath, message: 'Sidecar output exceeded limit.' }
        })
      }
    })
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', (err) => {
      finish({
        cobraLoaded: false,
        launched: false,
        result: {
          ok: false,
          pythonCommand,
          scriptPath,
          message: `Could not launch "${pythonCommand}": ${err.message}`
        }
      })
    })
    child.on('close', (code) => {
      if (code !== 0 || !stdout.trim()) {
        finish({
          cobraLoaded: false,
          launched: true,
          result: {
            ok: false,
            pythonCommand,
            scriptPath,
            message: stderr.trim() || `Sidecar exited with code ${code ?? 'unknown'}.`
          }
        })
        return
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as {
          ok?: boolean
          error?: string
          errorCode?: string
          cobraVersion?: string
          pythonExecutable?: string
          pythonVersion?: string
          checkedModels?: Record<string, { path: string; ok: boolean; detail: string }>
        }
        const pythonExecutable = typeof parsed.pythonExecutable === 'string' && parsed.pythonExecutable.trim()
          ? parsed.pythonExecutable.trim()
          : undefined
        const pythonVersion = typeof parsed.pythonVersion === 'string' && parsed.pythonVersion.trim()
          ? parsed.pythonVersion.trim()
          : undefined

        if (!parsed.ok) {
          const errorMsg = parsed.error || 'COBRApy is not available in this Python environment.'
          const missingCobra =
            parsed.errorCode === 'MISSING_COBRA' ||
            /no module named ['"]?cobra['"]?/i.test(errorMsg)
          finish({
            cobraLoaded: false,
            launched: true,
            result: {
              ok: false,
              pythonCommand,
              ...(pythonExecutable ? { pythonExecutable } : {}),
              ...(pythonVersion ? { pythonVersion } : {}),
              scriptPath,
              ...(missingCobra
                ? {
                    missingCobra: true,
                    suggestedCommand: buildInstallHint(pythonExecutable, pythonCommand)
                  }
                : {}),
              message: errorMsg
            }
          })
          return
        }
        const checkedModels = parsed.checkedModels ?? {}
        const failedModels = Object.entries(checkedModels).filter(([, m]) => !m.ok)
        finish({
          cobraLoaded: true,
          launched: true,
          result: {
            ok: failedModels.length === 0,
            pythonCommand,
            ...(pythonExecutable ? { pythonExecutable } : {}),
            ...(pythonVersion ? { pythonVersion } : {}),
            scriptPath,
            cobraVersion: parsed.cobraVersion,
            checkedModels,
            message: failedModels.length === 0
              ? `COBRApy ${parsed.cobraVersion ?? ''} ready${Object.keys(checkedModels).length ? ` (${Object.keys(checkedModels).length} model(s) verified)` : ''}.`.trim()
              : `COBRApy ${parsed.cobraVersion ?? ''} found, but ${failedModels.length} model file(s) failed to load.`
          }
        })
      } catch {
        finish({
          cobraLoaded: false,
          launched: true,
          result: {
            ok: false,
            pythonCommand,
            scriptPath,
            message: 'Sidecar returned invalid JSON response.'
          }
        })
      }
    })

    try {
      child.stdin?.write(payload)
      child.stdin?.end()
    } catch (err) {
      finish({
        cobraLoaded: false,
        launched: true,
        result: {
          ok: false,
          pythonCommand,
          scriptPath,
          message: err instanceof Error ? err.message : String(err)
        }
      })
    }
  })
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
  signal?: AbortSignal,
  opts: GemSidecarOptions = {}
): Promise<SimulationEvidence | null> {
  if (!simConfig?.enabled) return null
  const modelPath = simConfig.modelPaths?.[request.host]?.trim()
  if (!modelPath || !existsSync(modelPath)) return null

  const scriptPath = resolveSidecarScriptPath(simConfig.sidecarScriptPath, opts)
  if (!scriptPath) return null

  const pythonCmd = resolveSidecarPythonForRun(simConfig, opts)
  const env = buildSidecarEnv(opts.env, opts.homeDir, opts.platform)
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
      child = spawn(pythonCmd, [scriptPath], { stdio: ['pipe', 'pipe', 'pipe'], env })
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
 *
 * When `pythonCommand` is blank or generic (`python3` / `python`), also probes
 * managed/project/conda/Homebrew environments and selects the first Python
 * interpreter that can import `cobra`.
 */
export async function testGemSidecar(
  simConfig?: AppSettings['simulation'],
  opts: GemSidecarOptions = {}
): Promise<SimulationSidecarTestResult> {
  const configured = simConfig?.pythonCommand?.trim() || ''
  const defaultCommand = (opts.platform ?? process.platform) === 'win32' ? 'python' : 'python3'
  const requestedCommand = configured || defaultCommand
  const scriptPath = resolveSidecarScriptPath(simConfig?.sidecarScriptPath, opts)
  if (!scriptPath) {
    return {
      ok: false,
      pythonCommand: requestedCommand,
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

  const env = buildSidecarEnv(opts.env, opts.homeDir, opts.platform)
  const candidates = discoverCandidatePythonCommands(configured, opts)
  const genericRequest = isGenericPythonCommand(configured)

  let primaryFailure: SimulationSidecarTestResult | null = null
  const seenExecutables = new Set<string>()

  for (const candidate of candidates) {
    const outcome = await probeSinglePython(candidate, scriptPath, modelPaths, env)
    const resolvedExec = outcome.result.pythonExecutable
    if (resolvedExec && seenExecutables.has(resolvedExec) && !outcome.cobraLoaded) {
      continue
    }
    if (resolvedExec) seenExecutables.add(resolvedExec)

    if (outcome.cobraLoaded) {
      if (genericRequest) {
        cachedAutoDetectedPython = outcome.result.pythonExecutable || candidate
      }
      const autoDetected = genericRequest && candidate !== requestedCommand
      return {
        ...outcome.result,
        ...(autoDetected ? { autoDetected: true } : {})
      }
    }

    if (!primaryFailure) {
      primaryFailure = outcome.result
    } else if (outcome.result.missingCobra && !primaryFailure.missingCobra) {
      primaryFailure = outcome.result
    }
  }

  return primaryFailure ?? {
    ok: false,
    pythonCommand: requestedCommand,
    scriptPath,
    message: `Could not launch "${requestedCommand}".`
  }
}

interface CommandExecResult {
  code: number | null
  stdout: string
  stderr: string
  error?: string
}

function execCommand(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): Promise<CommandExecResult> {
  return new Promise((resolveResult) => {
    let settled = false
    const finish = (res: CommandExecResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveResult(res)
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env })
    } catch (err) {
      finish({ code: null, stdout: '', stderr: '', error: err instanceof Error ? err.message : String(err) })
      return
    }

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      finish({ code: null, stdout, stderr, error: `Command timed out after ${Math.round(timeoutMs / 1000)}s.` })
    }, timeoutMs)

    let stdout = ''
    let stderr = ''
    const MAX_LOG = 128_000
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < MAX_LOG) stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < MAX_LOG) stderr += String(chunk)
    })
    child.on('error', (err) => {
      finish({ code: null, stdout, stderr, error: err.message })
    })
    child.on('close', (code) => {
      finish({ code, stdout, stderr })
    })
  })
}

async function queryPythonVersion(
  pythonCmd: string,
  env: NodeJS.ProcessEnv
): Promise<{ major: number; minor: number; executable: string } | null> {
  const res = await execCommand(
    pythonCmd,
    ['-c', 'import json,sys; print(json.dumps({"major": sys.version_info[0], "minor": sys.version_info[1], "executable": sys.executable}))'],
    env,
    8_000
  )
  if (res.code !== 0 || !res.stdout.trim()) return null
  try {
    const parsed = JSON.parse(res.stdout.trim()) as { major?: number; minor?: number; executable?: string }
    if (typeof parsed.major === 'number' && typeof parsed.minor === 'number' && typeof parsed.executable === 'string') {
      return { major: parsed.major, minor: parsed.minor, executable: parsed.executable }
    }
    return null
  } catch {
    return null
  }
}

async function selectBestBasePython(
  configuredCommand: string | undefined,
  opts: GemSidecarOptions,
  env: NodeJS.ProcessEnv
): Promise<string | null> {
  const candidates = discoverCandidatePythonCommands(configuredCommand, { ...opts, dataDirectory: undefined })
  let best: { cmd: string; score: number } | null = null
  for (const candidate of candidates) {
    const info = await queryPythonVersion(candidate, env)
    if (!info) continue
    if (info.major < 3 || (info.major === 3 && info.minor < 9)) continue
    // Prefer Python >= 3.10 over older 3.9 (e.g. Apple Xcode CLT python3)
    const score = info.major * 100 + info.minor
    if (!best || score > best.score) {
      best = { cmd: info.executable || candidate, score }
    }
    if (info.major === 3 && info.minor >= 11) break
  }
  return best?.cmd ?? null
}

function summarizeInstallFailure(prefix: string, res: CommandExecResult): string {
  const raw = (res.error || res.stderr || res.stdout || '').trim()
  if (!raw) return `${prefix} (exit code ${res.code ?? 'unknown'}).`
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const tail = lines.slice(-3).join(' | ')
  const clipped = tail.length > 260 ? `${tail.slice(0, 257)}…` : tail
  return `${prefix}: ${clipped}`
}

/**
 * Create an isolated Python virtual environment under `<dataDirectory>/sidecar-venv`
 * and install `cobra` (COBRApy), preferring `uv` when available and falling back
 * to `python -m venv` + `pip install cobra`. Returns the verified probe result.
 */
export async function installGemSidecar(
  simConfig: AppSettings['simulation'] | undefined,
  opts: GemSidecarOptions & { dataDirectory: string }
): Promise<SimulationSidecarTestResult> {
  const platform = opts.platform ?? process.platform
  const scriptPath = resolveSidecarScriptPath(simConfig?.sidecarScriptPath, opts)
  const venvDir = getManagedSidecarVenvDir(opts.dataDirectory)
  const venvPython = getVenvPythonPath(venvDir, platform)
  if (!scriptPath) {
    return {
      ok: false,
      pythonCommand: venvPython,
      message: simConfig?.sidecarScriptPath?.trim()
        ? `Sidecar script not found: ${simConfig.sidecarScriptPath.trim()}`
        : 'Built-in scripts/metabolic_sidecar.py could not be located.'
    }
  }

  const env = buildSidecarEnv(opts.env, opts.homeDir, platform)
  mkdirSync(opts.dataDirectory, { recursive: true })

  // Check if `uv` is available for fast, reliable isolated environment setup
  const uvCheck = await execCommand('uv', ['--version'], env, 5_000)
  const hasUv = uvCheck.code === 0

  let installed = false
  let installError = ''

  if (hasUv) {
    let venvReady = existsSync(venvPython)
    if (!venvReady) {
      const basePython = await selectBestBasePython(simConfig?.pythonCommand, opts, env)
      const venvArgs = basePython ? ['venv', '--seed', venvDir, '--python', basePython] : ['venv', '--seed', venvDir]
      const createRes = await execCommand('uv', venvArgs, env, 90_000)
      venvReady = createRes.code === 0 && existsSync(venvPython)
      if (!venvReady) {
        installError = summarizeInstallFailure('Failed to create sidecar virtual environment with uv', createRes)
      }
    }
    if (venvReady) {
      const pipRes = await execCommand('uv', ['pip', 'install', '--python', venvPython, 'cobra'], env, SIDECAR_INSTALL_TIMEOUT_MS)
      if (pipRes.code === 0) {
        installed = true
      } else {
        installError = summarizeInstallFailure('Failed to install COBRApy via uv', pipRes)
      }
    }
  }

  if (!installed) {
    const basePython = await selectBestBasePython(simConfig?.pythonCommand, opts, env)
    if (!basePython) {
      return {
        ok: false,
        pythonCommand: simConfig?.pythonCommand?.trim() || (platform === 'win32' ? 'python' : 'python3'),
        scriptPath,
        missingCobra: true,
        message: installError || 'No compatible Python (>= 3.9) interpreter was found on this system.'
      }
    }

    if (!existsSync(venvPython)) {
      const createRes = await execCommand(basePython, ['-m', 'venv', venvDir], env, 90_000)
      if (createRes.code !== 0 || !existsSync(venvPython)) {
        return {
          ok: false,
          pythonCommand: basePython,
          scriptPath,
          missingCobra: true,
          suggestedCommand: buildInstallHint(basePython, basePython),
          message: summarizeInstallFailure('Failed to create Python virtual environment', createRes)
        }
      }
    }

    const pipRes = await execCommand(venvPython, ['-m', 'pip', 'install', 'cobra'], env, SIDECAR_INSTALL_TIMEOUT_MS)
    if (pipRes.code !== 0) {
      return {
        ok: false,
        pythonCommand: venvPython,
        scriptPath,
        missingCobra: true,
        suggestedCommand: buildInstallHint(venvPython, venvPython),
        message: summarizeInstallFailure('Failed to install COBRApy via pip', pipRes)
      }
    }
  }

  cachedAutoDetectedPython = venvPython
  return testGemSidecar({ ...simConfig, enabled: simConfig?.enabled ?? true, pythonCommand: venvPython }, opts)
}
