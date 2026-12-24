import { createHash, timingSafeEqual } from 'node:crypto'
import { constants, openSync, fstatSync, readSync, closeSync } from 'node:fs'
import { z } from 'zod'
import { TeamIdentifierSchema, type TeamActor } from '../shared/teamWorkspace'
export type { TeamActor } from '../shared/teamWorkspace'
import type { TeamDatabase, TeamMigration } from './database'

const id = TeamIdentifierSchema
const token = z.string().regex(/^[A-Za-z0-9_-]{32,256}$/)
const deviceSchema = z.strictObject({ userId: id, deviceId: id, token })
const devicesSchema = z.array(deviceSchema).min(1).max(256)
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest()
export type TeamDevDevice = z.infer<typeof deviceSchema>

export const teamAuthMigration: TeamMigration = {
  id: 'team-auth-dev-v1',
  up(sqlite) {
    sqlite.exec(`CREATE TABLE team_auth_devices (
      user_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      token_hash BLOB NOT NULL UNIQUE,
      revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0,1)),
      PRIMARY KEY (user_id, device_id)
    ) STRICT`)
  }
}

/** The explicit local provisioning list is authoritative; missing devices are revoked.
 * Persist only hashes of high-entropy unique tokens; no shared or anonymous token.
 */
export function provisionDevDevices(db: TeamDatabase, input: unknown): void {
  const devices = devicesSchema.parse(input)
  const actorKeys = new Set<string>(), hashes = new Set<string>()
  const values = devices.map(device => {
    const key = device.userId + ':' + device.deviceId
    const hash = digest(device.token)
    if (actorKeys.has(key) || hashes.has(hash.toString('hex'))) throw new Error('Duplicate device or token in local provisioning list')
    actorKeys.add(key); hashes.add(hash.toString('hex'))
    return { userId: device.userId, deviceId: device.deviceId, hash }
  })
  db.transaction(() => {
    // Retain absent identities as revoked to preserve membership provenance.
    db.sqlite.prepare('UPDATE team_auth_devices SET revoked = 1').run()
    for (const device of values) {
      const existing = db.sqlite.prepare('SELECT user_id,device_id FROM team_auth_devices WHERE token_hash=?').get(device.hash)
      if (existing && (existing.user_id !== device.userId || existing.device_id !== device.deviceId)) throw new Error('A provisioned token cannot be assigned to another device')
      db.sqlite.prepare(`INSERT INTO team_auth_devices(user_id, device_id, token_hash, revoked)
        VALUES (?, ?, ?, 0) ON CONFLICT(user_id,device_id) DO UPDATE SET token_hash=excluded.token_hash,revoked=0`).run(device.userId, device.deviceId, device.hash)
    }
  })
}

export function authenticateTeamRequest(db: TeamDatabase, authorization: string | undefined): TeamActor | null {
  if (!authorization?.startsWith('Bearer ')) return null
  const supplied = authorization.slice(7)
  if (!token.safeParse(supplied).success) return null
  const hash = digest(supplied)
  let actor: TeamActor | null = null
  const rows = db.sqlite.prepare('SELECT user_id,device_id,token_hash FROM team_auth_devices WHERE revoked=0').all()
  for (const row of rows) {
    const stored = Buffer.from(row.token_hash as Uint8Array)
    if (stored.length === hash.length && timingSafeEqual(stored, hash)) actor = { userId: String(row.user_id), deviceId: String(row.device_id) }
  }
  return actor
}

/** Read an explicitly specified private config file; never log contents or parser errors. */
export function readDevDevices(path: string): TeamDevDevice[] {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 2 || stat.size > 65536 ||
      (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) throw new Error('Invalid device provisioning file permissions or size')
    const data = Buffer.alloc(stat.size)
    if (readSync(fd, data, 0, data.length, 0) !== data.length || fstatSync(fd).size !== stat.size) throw new Error('Device provisioning file changed')
    try { return devicesSchema.parse(JSON.parse(data.toString('utf8'))) }
    catch { throw new Error('Invalid device provisioning file') }
    finally { data.fill(0) }
  } finally { closeSync(fd) }
}
