import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { findPackagedApp, rendererTarget, smokeArguments, parseDevToolsActivePort, smokeEnvironment } from './desktop-smoke.mjs'

function withFixture(fn) {
  const root = mkdtempSync(join(tmpdir(), 'strainforge-smoke-harness-test-'))
  try { fn(root) }
  finally { rmSync(root, { recursive: true, force: true }) }
}
function file(path) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '')
}
function fakePackage(root, executable, resources) {
  file(join(root, executable))
  file(join(root, resources, 'app.asar'))
  file(join(root, resources, 'scripts', 'metabolic_sidecar.py'))
}

test('finds native Linux, macOS and Windows packages and rejects other platforms', () => withFixture((root) => {
  const linux = 'linux-unpacked/strainforge-ai'
  const mac = 'mac-arm64/StrainForge AI.app/Contents/MacOS/StrainForge AI'
  const windows = 'win-unpacked/StrainForge AI.exe'
  fakePackage(root, linux, 'linux-unpacked/resources')
  fakePackage(root, mac, 'mac-arm64/StrainForge AI.app/Contents/Resources')
  fakePackage(root, windows, 'win-unpacked/resources')
  assert.equal(findPackagedApp(root, 'linux').executable, join(root, linux))
  assert.equal(findPackagedApp(root, 'darwin').executable, join(root, mac))
  assert.equal(findPackagedApp(root, 'win32').executable, join(root, windows))
  assert.throws(() => findPackagedApp(root, 'freebsd'), /exactly one/)
}))

test('fails closed for missing, ambiguous, or incomplete packages', () => withFixture((root) => {
  assert.throws(() => findPackagedApp(root, 'linux'), /found 0/)
  file(join(root, 'linux-unpacked/strainforge-ai'))
  assert.throws(() => findPackagedApp(root, 'linux'), /Missing packaged application archive/)
  file(join(root, 'linux-unpacked/resources/app.asar'))
  assert.throws(() => findPackagedApp(root, 'linux'), /Missing packaged resource/)
  file(join(root, 'linux-arm64-unpacked/strainforge-ai'))
  assert.throws(() => findPackagedApp(root, 'linux'), /found 2/)
}))

test('isolates the profile and enables sandbox bypass only when explicitly requested', () => {
  assert.deepEqual(smokeArguments('/tmp/synthetic profile', '/tmp/log file'), [
    '--user-data-dir=/tmp/synthetic profile', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--enable-logging=file', '--log-file=/tmp/log file'
  ])
  assert.equal(smokeArguments('/tmp/synthetic profile', '/tmp/log file', true).at(-1), '--no-sandbox')
})

test('accepts only a packaged local renderer target', () => {
  const targets = [
    { type: 'page', url: 'http://example.invalid/out/renderer/index.html', webSocketDebuggerUrl: 'external' },
    { type: 'worker', url: 'file:///app.asar/out/renderer/index.html', webSocketDebuggerUrl: 'worker' },
    { type: 'page', url: 'file:///unrelated.html', webSocketDebuggerUrl: 'unrelated' },
    { type: 'page', url: 'file:///app.asar/out/renderer/index.html', webSocketDebuggerUrl: 'renderer' }
  ]
  assert.equal(rendererTarget(targets), 'renderer')
  assert.equal(rendererTarget(targets.slice(0, 3)), undefined)
})

test('uses the isolated Chromium handshake instead of a re-bound reserved port', () => {
  const endpoint = { port: 53412, browserPath: '/devtools/browser/2b35fdcd-6fd8-420b-b63c-a3577a1b5f6b' }
  assert.deepEqual(parseDevToolsActivePort('53412\n' + endpoint.browserPath + '\n'), endpoint)
  assert.deepEqual(parseDevToolsActivePort('53412\r\n' + endpoint.browserPath + '\r\n'), endpoint)
  for (const input of ['53412', '0\n/devtools/browser/id', '65536\n/devtools/browser/id', '53412\nhttp://evil.invalid']) {
    assert.throws(() => parseDevToolsActivePort(input))
  }
})

test('preserves Windows account profile and clears development overrides', () => {
  const env = { USERPROFILE: 'C:\\Users\\runner', HOME: 'C:\\Users\\runner', ELECTRON_RENDERER_URL: 'http://localhost:3000', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect' }
  const windows = smokeEnvironment(env, '/temporary/home', 'win32')
  assert.deepEqual(windows, { USERPROFILE: env.USERPROFILE, HOME: env.HOME })
  const linux = smokeEnvironment(env, '/temporary/home', 'linux')
  assert.equal(linux.HOME, '/temporary/home')
  assert.equal(linux.USERPROFILE, env.USERPROFILE)
  assert.equal(linux.XDG_CONFIG_HOME, join('/temporary/home', 'config'))
})
