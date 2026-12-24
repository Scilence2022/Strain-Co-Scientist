import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { createTeamService, TeamHttpError, type TeamRoute } from '../src/team-server/service'
import { TeamDatabase, type TeamMigration } from '../src/team-server/database'
import { readDevDevices } from '../src/team-server/auth'

const roots: string[] = []
const services: ReturnType<typeof createTeamService>[] = []
const devices = [
  { userId: 'alice', deviceId: 'desktop-a', token: randomBytes(32).toString('base64url') },
  { userId: 'bob', deviceId: 'desktop-b', token: randomBytes(32).toString('base64url') }
]
const fixtureMigration: TeamMigration = { id: 'fixture-v1', up(sqlite) { sqlite.exec('CREATE TABLE fixture(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, value TEXT NOT NULL) STRICT') } }
const fixtureRoutes: TeamRoute[] = [
  { method: 'POST', path: '/api/v1/fixture/:recordId', maxBodyBytes: 128, handle({ db, body, params, user }) {
    if (!body || typeof body !== 'object' || typeof (body as { value?: unknown }).value !== 'string') throw new TeamHttpError(400, 'invalid_request', 'Invalid request')
    db.transaction(() => {
      db.sqlite.prepare('INSERT INTO fixture VALUES (?, ?, ?)').run(params.recordId, user.userId, (body as {value:string}).value)
    })
    return { status: 201, body: { ok: true } }
  } },
  { method: 'GET', path: '/api/v1/fixture/:recordId', handle({ db, params, user }) {
    const row = db.sqlite.prepare('SELECT value FROM fixture WHERE id=? AND owner_id=?').get(params.recordId, user.userId)
    if (!row) throw new TeamHttpError(404, 'not_found', 'Resource not found')
    return { status: 200, body: row }
  } },
  { method: 'POST', path: '/api/v1/fail', handle() { throw new Error('Private synthetic failure details') } }
]
async function folder() {
  const root = await mkdtemp(join(tmpdir(), 'strain-team-service-'))
  roots.push(root); return root
}
async function server(path: string, active = devices) {
  const service = createTeamService({ databasePath: path, devDevices: active, routes: fixtureRoutes, migrations: [fixtureMigration] })
  services.push(service)
  const { host, port } = await service.listen()
  expect(host).toBe('127.0.0.1')
  return { service, url: `http://${host}:${port}` }
}
const auth = (index = 0) => ({ Authorization: 'Bearer ' + devices[index].token })
afterEach(async () => {
  for (const service of services.splice(0)) await service.close()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

it('actual HTTP server binds only loopback, requires distinct provisioned authentication, and persists records across restart', async () => {
  const root = await folder()
  const path = join(root, 'team.db')
  const first = await server(path)
  expect(await (await fetch(first.url + '/health')).json()).toEqual({ status: 'ok', apiVersion: 1 })
  expect((await fetch(first.url + '/api/v1/me')).status).toBe(401)
  expect((await fetch(first.url + '/api/v1/me', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401)
  expect(await (await fetch(first.url + '/api/v1/me', { headers: auth() })).json()).toEqual({ userId: 'alice', deviceId: 'desktop-a' })
  expect(await (await fetch(first.url + '/api/v1/me', { headers: auth(1) })).json()).toEqual({ userId: 'bob', deviceId: 'desktop-b' })
  const create = await fetch(first.url + '/api/v1/fixture/record-1', { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ value: 'synthetic' }) })
  expect(create.status).toBe(201)
  expect((await fetch(first.url + '/api/v1/fixture/record-1', { headers: auth(1) })).status).toBe(404)
  expect((await fetch(first.url + '/api/v1/me', { headers: { ...auth(), Origin: 'http://untrusted.invalid' } })).status).toBe(403)
  await first.service.close()
  const reopened = await server(path, [devices[0]])
  expect(await (await fetch(reopened.url + '/api/v1/fixture/record-1', { headers: auth() })).json()).toEqual({ value: 'synthetic' })
  expect((await fetch(reopened.url + '/api/v1/me', { headers: auth(1) })).status).toBe(401)
  expect(reopened.service.db.sqlite.prepare('SELECT revoked FROM team_auth_devices WHERE user_id=?').get('bob')).toMatchObject({ revoked: 1 })
  const bytes = await readFile(path)
  for (const device of devices) expect(bytes.includes(Buffer.from(device.token))).toBe(false)
})

it('rejects oversized, malformed, unauthorized and untrusted-body requests without exposing private errors', async () => {
  const { url } = await server(join(await folder(), 'team.db'))
  const post = (body: string, headers: Record<string,string> = {}) => fetch(url + '/api/v1/fixture/record-2', {
    method: 'POST', headers: { ...auth(), 'Content-Type':'application/json', ...headers }, body
  })
  expect((await post(JSON.stringify({value:'x'.repeat(200)}))).status).toBe(413)
  expect((await post('{')).status).toBe(400)
  expect((await post('example', {'Content-Type':'text/plain'})).status).toBe(415)
  expect((await post('example', {'Content-Encoding':'gzip'})).status).toBe(415)
  expect((await fetch(url + '/api/v1/fixture/record-2', {headers:auth()})).status).toBe(404)
  const failure = await fetch(url + '/api/v1/fail', {method:'POST',headers:auth()})
  expect(failure.status).toBe(500)
  expect(await failure.json()).toEqual({error:{code:'internal_error',message:'Request could not be completed'}})
})

it('schema migration and mutations are transactional and unsupported schema fails closed', async () => {
  const path = join(await folder(), 'team.db')
  const db = new TeamDatabase(path, [fixtureMigration])
  try {
    expect(() => new TeamDatabase(path, [fixtureMigration])).toThrow()
    expect(() => db.transaction(() => {
      db.sqlite.prepare('INSERT INTO fixture VALUES (?,?,?)').run('one','alice','fixture')
      throw new Error('simulated')
    })).toThrow('simulated')
    expect(db.sqlite.prepare('SELECT * FROM fixture').all()).toEqual([])
  } finally { db.close() }
  expect(() => new TeamDatabase(path, [])).toThrow('unsupported migration')
  const reopened = new TeamDatabase(path, [fixtureMigration])
  reopened.close()
})

it('requires explicit unique tokens and an owner-only config file', async () => {
  const root = await folder()
  expect(() => createTeamService({databasePath:join(root,'empty.db'),devDevices:[]})).toThrow('provisioning')
  expect(() => createTeamService({databasePath:join(root,'duplicate.db'),devDevices:[devices[0], {...devices[1],token:devices[0].token}]})).toThrow('provisioning')
  const path = join(root, 'devices.json')
  await writeFile(path, JSON.stringify(devices), {mode:0o600})
  expect(readDevDevices(path)).toEqual(devices)
  await writeFile(path, '{')
  expect(() => readDevDevices(path)).toThrow('Invalid device provisioning file')
})
