// Smoke the actual compiled service, not a mocked HTTP server. Synthetic
// credentials and disposable data only; no model/tools or external services.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const root = await realpath(await mkdtemp(join(tmpdir(), 'strain-team-cli-smoke-')))
const token = randomBytes(32).toString('hex')
const auth = join(root, 'devices.json')
let child
try {
  await writeFile(auth, JSON.stringify([{ userId: 'smoke-user', deviceId: 'smoke-device', token }]), { mode: 0o600 })
  child = spawn(process.execPath, ['out-team/cli.cjs'], {
    env: { ...process.env, STRAINFORGE_TEAM_MODE: 'development', STRAINFORGE_TEAM_DB: join(root, 'team.sqlite'),
      STRAINFORGE_TEAM_DEV_AUTH_FILE: auth, STRAINFORGE_TEAM_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-4096) })
  // Drain diagnostic output without echoing arbitrary service content.
  child.stderr.resume()
  let origin
  for (let attempts = 0; attempts < 150; attempts++) {
    const match = output.match(/Development team service listening on http:\/\/127\.0\.0\.1:(\d+)/)
    if (match) { origin = 'http://127.0.0.1:' + match[1]; break }
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Compiled team service exited before readiness')
    await delay(100)
  }
  assert.ok(origin, 'Compiled team service did not become ready')
  const call = async (path, { body, auth = true } = {}) => {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(auth ? { Authorization: 'Bearer ' + token } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000)
    })
    assert.ok(response.ok, `Compiled service route ${path}: HTTP ${response.status}`)
    return response.json()
  }
  assert.deepEqual(await call('/health', { auth: false }), { status: 'ok', apiVersion: 1 })
  assert.deepEqual(await call('/api/v1/me'), { userId: 'smoke-user', deviceId: 'smoke-device' })
  const { team } = await call('/api/v1/teams', { body: { name: 'Synthetic team' } })
  assert.ok(team.id)
  const { project } = await call(`/api/v1/teams/${team.id}/projects`, { body: { name: 'Synthetic project' } })
  assert.ok(project.id)
  assert.deepEqual(await call(`/api/v1/teams/${team.id}/projects/${project.id}/revisions`), { revisions: [] })
  console.log('Compiled team service: health, device identity, team, project and revision routes passed')
} finally {
  if (child) {
    child.kill('SIGTERM')
    for (let attempts = 0; attempts < 50 && child.exitCode === null && child.signalCode === null; attempts++) await delay(100)
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await new Promise(resolve => child.once('close', resolve))
    }
  }
  await rm(root, { recursive: true, force: true })
}
