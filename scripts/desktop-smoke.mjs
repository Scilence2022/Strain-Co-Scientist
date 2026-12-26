/** Native unpacked-package smoke test. No user profile, model or external tool is used. */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, openSync, closeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

export function findPackagedApp(root, platform = process.platform) {
  const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  const packages = folders.flatMap((folder) => {
    const directory = join(root, folder)
    if (platform === 'darwin' && /^mac(?:-[a-z0-9]+)?$/.test(folder)) {
      const app = join(directory, 'StrainForge AI.app', 'Contents')
      return [{ executable: join(app, 'MacOS', 'StrainForge AI'), resources: join(app, 'Resources') }]
    }
    if (platform === 'win32' && /^win(?:-[a-z0-9]+)?-unpacked$/.test(folder)) {
      return ['StrainForge AI.exe', 'strainforge-ai.exe'].map((name) => ({ executable: join(directory, name), resources: join(directory, 'resources') }))
    }
    if (platform === 'linux' && /^linux(?:-[a-z0-9]+)?-unpacked$/.test(folder)) {
      return [{ executable: join(directory, 'strainforge-ai'), resources: join(directory, 'resources') }]
    }
    return []
  }).filter((pkg) => existsSync(pkg.executable))
  assert.equal(packages.length, 1, `Expected exactly one native unpacked application in ${root}, found ${packages.length}`)
  const pkg = packages[0]
  assert.ok(existsSync(join(pkg.resources, 'app.asar')), 'Missing packaged application archive')
  assert.ok(existsSync(join(pkg.resources, 'scripts', 'metabolic_sidecar.py')), 'Missing packaged resource')
  return pkg
}

export function smokeArguments(profile, chromiumLog, disableSandbox = false) {
  return [
    `--user-data-dir=${profile}`,
    // Electron 45 supports an OS-assigned port and writes DevToolsActivePort
    // under sessionData. Do not reserve and rebind a socket (a race on Windows).
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--enable-logging=file',
    `--log-file=${chromiumLog}`,
    // CI-only option for isolated Linux runners without usable user namespaces.
    ...(disableSandbox ? ['--no-sandbox'] : [])
  ]
}

/** Chromium writes a port and unique browser endpoint to the isolated profile. */
export function parseDevToolsActivePort(content) {
  const [portText, browserPath] = content.trim().split(/\r?\n/)
  if (!/^\d+$/.test(portText) || !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(browserPath ?? '')) {
    throw new Error('Incomplete or malformed DevToolsActivePort file')
  }
  const port = Number(portText)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DevTools port')
  return { port, browserPath }
}

async function endpoint(port, path) {
  const response = await fetch(`http://127.0.0.1:${port}/${path}`, { signal: AbortSignal.timeout(2000) })
  if (!response.ok) throw new Error(`DevTools HTTP ${response.status}`)
  return response.json()
}

/** A single CDP request with a bounded timeout, using Node 22's native WebSocket. */
async function cdp(url, method, params = {}) {
  const socket = new WebSocket(url)
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`DevTools timed out: ${method}`)), 12000)
      const done = (callback, value) => {
        clearTimeout(timer)
        callback(value)
      }
      socket.addEventListener('open', () => {
        try { socket.send(JSON.stringify({ id: 1, method, params })) }
        catch (error) { done(reject, error) }
      }, { once: true })
      socket.addEventListener('message', (event) => {
        let message
        try { message = JSON.parse(event.data) }
        catch (error) { done(reject, error); return }
        if (message.id !== 1) return
        if (message.error) done(reject, new Error(JSON.stringify(message.error)))
        else done(resolve, message.result)
      })
      socket.addEventListener('error', () => done(reject, new Error('DevTools socket failed')), { once: true })
      socket.addEventListener('close', () => done(reject, new Error('DevTools socket closed')), { once: true })
    })
  } finally { socket.close() }
}

async function evaluate(url, expression) {
  const result = await cdp(url, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}

export function rendererTarget(targets) {
  return targets.find((target) => target.type === 'page' && target.url.startsWith('file:') &&
    target.url.endsWith('/out/renderer/index.html') && target.webSocketDebuggerUrl)?.webSocketDebuggerUrl
}

async function readyTarget(app) {
  const deadline = Date.now() + 60000
  let lastError = 'DevToolsActivePort not present'
  while (Date.now() < deadline) {
    if (app.finished) throw new Error(`Application exited during startup: ${app.result}`)
    try {
      if (!app.port) {
        const { port, browserPath } = parseDevToolsActivePort(readFileSync(app.portFile, 'utf8'))
        const version = await endpoint(port, 'json/version')
        if (new URL(version.webSocketDebuggerUrl).pathname !== browserPath) {
          throw new Error('DevTools browser endpoint does not match the isolated profile')
        }
        app.port = port
        console.log(`DevTools became available for the isolated profile (port ${port})`)
      }
      const url = rendererTarget(await endpoint(app.port, 'json/list'))
      if (url && await evaluate(url, "Boolean(document.title === 'StrainForge AI' && document.querySelector('.app main') && document.querySelector('.topbar') && window.api?.listProjects)")) return url
      lastError = url ? 'renderer shell or preload bridge not ready' : 'packaged renderer target not visible'
    } catch (error) {
      lastError = error.code === 'ENOENT' && !app.port ? 'DevToolsActivePort not present' : String(error.cause ?? error)
    }
    await sleep(500)
  }
  throw new Error(`Renderer did not become ready: ${lastError}. Isolated profile entries: ${readdirSync(app.profile).join(', ') || '(empty)'}`)
}

export function smokeEnvironment(env, isolated, platform = process.platform) {
  const result = { ...env }
  // On Windows, USERPROFILE is tied to the current Windows account and its
  // known folders. Replacing it can break native OS initialization. The
  // explicit user-data-dir argument is the application-data isolation there.
  if (platform !== 'win32') {
    Object.assign(result, { HOME: isolated, XDG_CONFIG_HOME: join(isolated, 'config'), XDG_CACHE_HOME: join(isolated, 'cache') })
  }
  // Prevent development-only variables from changing which renderer is loaded.
  delete result.ELECTRON_RENDERER_URL
  delete result.ELECTRON_RUN_AS_NODE
  delete result.NODE_OPTIONS
  return result
}

async function launch(pkg, profile, logfile, isolated, disableSandbox) {
  const portFile = join(profile, 'DevToolsActivePort')
  // Remove stale handshake data only after the previous test process stopped.
  rmSync(portFile, { force: true })
  const fd = openSync(logfile, 'w')
  const env = smokeEnvironment(process.env, isolated)
  let child
  try {
    child = spawn(pkg.executable, smokeArguments(profile, logfile + '.chromium', disableSandbox), {
      env, cwd: dirname(pkg.executable), stdio: ['ignore', fd, fd], detached: process.platform !== 'win32', windowsHide: false
    })
  } finally { closeSync(fd) }
  const app = { child, profile, portFile, port: undefined, finished: false, result: '' }
  app.exit = new Promise((resolve) => {
    const finish = (result) => {
      app.finished = true
      app.result = result
      resolve()
    }
    child.once('error', (error) => finish(String(error)))
    child.once('exit', (code, signal) => finish(`${code ?? signal}`))
  })
  return app
}

async function stop(app) {
  if (app.finished) return
  // Attempt a browser close first; it may not quit the native app on every OS.
  try {
    if (!app.port) throw new Error('Debugger not connected')
    const version = await endpoint(app.port, 'json/version')
    if (version.webSocketDebuggerUrl) await cdp(version.webSocketDebuggerUrl, 'Browser.close')
  } catch { /* The socket can close as the application exits. */ }
  await Promise.race([app.exit, sleep(3000)])
  if (app.finished) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(app.child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 })
  else {
    try { process.kill(-app.child.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  await Promise.race([app.exit, sleep(3000)])
  if (!app.finished && process.platform !== 'win32') {
    try { process.kill(-app.child.pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
    await Promise.race([app.exit, sleep(3000)])
  }
  assert.ok(app.finished, 'Could not stop the isolated test application')
}

export async function runSmoke(root = resolve('release/desktop-smoke')) {
  const pkg = findPackagedApp(resolve(root))
  const sandboxDisabled = process.platform === 'linux' && process.env.STRAINFORGE_SMOKE_NO_SANDBOX === '1'
  const fixture = mkdtempSync(join(tmpdir(), 'strainforge-desktop-smoke-'))
  const profile = join(fixture, 'profile')
  const home = join(fixture, 'home')
  const projectFolder = join(fixture, 'project')
  const logs = [join(fixture, 'first.log'), join(fixture, 'restart.log')]
  mkdirSync(profile)
  mkdirSync(home)
  let app
  try {
    app = await launch(pkg, profile, logs[0], home, sandboxDisabled)
    const url = await readyTarget(app)
    assert.deepEqual(await evaluate(url, 'window.api.listProjects()'), [], 'Fresh isolated profile must have no projects')
    assert.ok(existsSync(join(profile, 'data', 'strain-co-scientist.db')), 'Application did not open SQLite in the isolated profile')
    const input = { title: 'Desktop smoke fixture', productTarget: 'Synthetic metadata only', folderPath: projectFolder }
    const project = await evaluate(url, `window.api.createProject(${JSON.stringify(input)})`)
    assert.equal(project.title, input.title)
    assert.equal(realpathSync(project.folderPath), realpathSync(projectFolder))
    assert.equal(JSON.parse(readFileSync(join(projectFolder, 'project.json'), 'utf8')).id, project.id)

    await stop(app)
    app = undefined
    app = await launch(pkg, profile, logs[1], home, sandboxDisabled)
    const restarted = await readyTarget(app)
    const projects = await evaluate(restarted, 'window.api.listProjects()')
    assert.equal(projects.length, 1)
    assert.equal(projects[0].id, project.id)
    assert.equal(projects[0].title, input.title)
    console.log(`Native package smoke passed on ${process.platform}/${process.arch}: renderer, preload IPC, SQLite, project manifest and restart persistence`)
  } catch (error) {
    for (const log of logs.flatMap((file) => [file, file + '.chromium'])) {
      if (existsSync(log)) console.error(`${log}:\n${readFileSync(log, 'utf8').slice(-12000)}`)
    }
    throw error
  } finally {
    // Never remove a fixture still in use by a test process.
    if (app) await stop(app)
    rmSync(fixture, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runSmoke(process.argv[2] ? resolve(process.argv[2]) : undefined).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
