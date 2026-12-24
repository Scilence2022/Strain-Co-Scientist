import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { TEAM_API_PREFIX, TEAM_PROTOCOL_VERSION } from '../shared/teamWorkspace'
import { TeamDatabase, type TeamMigration } from './database'
import { authenticateTeamRequest, provisionDevDevices, teamAuthMigration, type TeamActor, type TeamDevDevice } from './auth'

export const TEAM_MAX_BODY_BYTES = 140 * 1024 * 1024
export const TEAM_DEFAULT_BODY_BYTES = 1024 * 1024
const LOOPBACK = '127.0.0.1'
const idPattern = /^[A-Za-z0-9_-]{1,128}$/

export interface TeamResponse { status: number; body: unknown }
export interface TeamContext {
  user: TeamActor
  params: Record<string, string>
  body: unknown
  db: TeamDatabase
  now: () => number
}
export interface TeamRoute {
  method: string
  path: string
  maxBodyBytes?: number
  handle: (context: TeamContext) => TeamResponse | Promise<TeamResponse>
}
export class TeamHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}
export interface TeamServiceOptions {
  databasePath: string
  devDevices: readonly TeamDevDevice[]
  routes?: readonly TeamRoute[]
  migrations?: readonly TeamMigration[]
  now?: () => number
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body)
  const bytes = Buffer.byteLength(json)
  if (bytes > TEAM_MAX_BODY_BYTES) throw new TeamHttpError(500, 'response_too_large', 'Response exceeds supported size')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Content-Length': bytes,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Connection: 'close'
  })
  res.end(json)
}
function errorResponse(res: ServerResponse, error: unknown): void {
  if (res.headersSent || res.destroyed) return
  const known = error instanceof TeamHttpError && error.status >= 400 && error.status <= 599
    ? error : error instanceof Error && error.name === 'ZodError'
      ? new TeamHttpError(400, 'invalid_request', 'Invalid request')
      : new TeamHttpError(500, 'internal_error', 'Request could not be completed')
  send(res, known.status, { error: { code: known.code, message: known.message } })
}
function matchRoute(routes: readonly TeamRoute[], method: string, pathname: string) {
  const parts = pathname.split('/')
  for (const route of routes) {
    if (method !== route.method) continue
    const template = route.path.split('/')
    if (template.length !== parts.length) continue
    const params: Record<string, string> = Object.create(null)
    let valid = true
    for (let i = 0; i < parts.length; i++) {
      if (template[i].startsWith(':')) {
        if (!idPattern.test(parts[i])) { valid = false; break }
        params[template[i].slice(1)] = parts[i]
      } else if (template[i] !== parts[i]) { valid = false; break }
    }
    if (valid) return { route, params }
  }
  return null
}
function bodyLimit(route: TeamRoute): number {
  const limit = route.maxBodyBytes ?? TEAM_DEFAULT_BODY_BYTES
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > TEAM_MAX_BODY_BYTES) throw new Error('Invalid team route body limit')
  return limit
}
function readBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const contentLength = req.headers['content-length']
  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > limit)) {
    throw new TeamHttpError(413, 'body_too_large', 'Request exceeds supported size')
  }
  if (!contentLength && !req.headers['transfer-encoding']) return Promise.resolve(undefined)
  if (contentLength === '0') return Promise.resolve(undefined)
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') throw new TeamHttpError(415, 'unsupported_encoding', 'Compressed request bodies are not supported')
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
    throw new TeamHttpError(415, 'unsupported_content_type', 'Expected application/json')
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0, settled = false
    const finish = (error?: Error, data?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      req.removeListener('data', onData)
      req.removeListener('end', onEnd)
      req.removeListener('aborted', onAbort)
      req.removeListener('error', onAbort)
      if (error) { req.pause(); reject(error) }
      else resolve(data)
    }
    const onData = (chunk: Buffer) => {
      total += chunk.length
      if (total > limit) { finish(new TeamHttpError(413, 'body_too_large', 'Request exceeds supported size')); return }
      chunks.push(chunk)
    }
    const onEnd = () => {
      try { finish(undefined, total ? JSON.parse(Buffer.concat(chunks, total).toString('utf8')) : undefined) }
      catch { finish(new TeamHttpError(400, 'invalid_json', 'Invalid JSON request')) }
    }
    const onAbort = () => finish(new TeamHttpError(400, 'incomplete_request', 'Incomplete request'))
    const timer = setTimeout(() => finish(new TeamHttpError(408, 'request_timeout', 'Request timed out')), 30000)
    req.on('data', onData)
    req.once('end', onEnd)
    req.once('aborted', onAbort)
    req.once('error', onAbort)
  })
}

/** Local single-process development service; no public bind, CORS or production auth. */
export function createTeamService(options: TeamServiceOptions) {
  const routes: TeamRoute[] = [
    { method: 'GET', path: TEAM_API_PREFIX + '/me', handle: ({ user }) => ({ status: 200, body: user }) },
    ...(options.routes ?? [])
  ]
  const keys = new Set<string>()
  for (const route of routes) {
    if (!['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].includes(route.method) || !/^\/api\/v1\/(?:[a-zA-Z0-9_-]+|:[a-zA-Z0-9_-]+)(?:\/(?:[a-zA-Z0-9_-]+|:[a-zA-Z0-9_-]+))*$/.test(route.path)) throw new Error('Invalid team route')
    const key = route.method + ' ' + route.path.replace(/:[A-Za-z0-9_-]+/g, ':param')
    if (keys.has(key)) throw new Error('Duplicate team route')
    keys.add(key); bodyLimit(route)
  }
  const db = new TeamDatabase(options.databasePath, [teamAuthMigration, ...(options.migrations ?? [])])
  try { provisionDevDevices(db, options.devDevices) }
  catch { db.close(); throw new Error('Explicit unique development device provisioning required') }
  let active = 0
  let large = false
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 35000, headersTimeout: 10000 }, (req, res) => {
    void (async () => {
      let acquiredLarge = false, acquired = false
      try {
        // Only the explicit loopback host and non-browser requests are accepted.
        // Prevent DNS-rebinding and do not expose CORS to other origins.
        if (req.socket.remoteAddress !== LOOPBACK || !/^127\.0\.0\.1(?::\d{1,5})?$/.test(req.headers.host ?? '') || req.headers.origin) {
          throw new TeamHttpError(403, 'local_only', 'Local service only')
        }
        const method = req.method ?? ''
        const path = req.url ?? ''
        if (!path.startsWith('/') || /[?#%\\]/.test(path)) throw new TeamHttpError(400, 'invalid_path', 'Invalid request path')
        if (method === 'GET' && path === '/health') { send(res, 200, { status: 'ok', apiVersion: TEAM_PROTOCOL_VERSION }); return }
        const authHeaders = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === 'authorization')
        const user = authHeaders.length === 1 ? authenticateTeamRequest(db, req.headers.authorization) : null
        if (!user) throw new TeamHttpError(401, 'unauthorized', 'Authentication required')
        const matched = matchRoute(routes, method, path)
        if (!matched) throw new TeamHttpError(404, 'not_found', 'Resource not found')
        if (active >= 16) throw new TeamHttpError(503, 'busy', 'Service busy')
        active++; acquired = true
        const limit = bodyLimit(matched.route)
        if (limit > TEAM_DEFAULT_BODY_BYTES) {
          if (large) throw new TeamHttpError(503, 'busy', 'Large request already in progress')
          large = true; acquiredLarge = true
        }
        if (['GET', 'DELETE'].includes(method) && (req.headers['transfer-encoding'] || (req.headers['content-length'] && req.headers['content-length'] !== '0'))) {
          throw new TeamHttpError(400, 'unexpected_body', 'Request body not allowed')
        }
        const body = await readBody(req, limit)
        const current = authenticateTeamRequest(db, req.headers.authorization)
        if (!current || current.userId !== user.userId || current.deviceId !== user.deviceId) {
          throw new TeamHttpError(401, 'unauthorized', 'Authentication required')
        }
        const result = await matched.route.handle({ user, params: matched.params, body, db, now: options.now ?? Date.now })
        send(res, result.status, result.body)
      } catch (error) { errorResponse(res, error) }
      finally { if (acquiredLarge) large = false; if (acquired) active-- }
    })()
  })
  server.maxConnections = 32
  let closed = false
  return {
    server, db,
    listen(port = 0): Promise<{ host: string; port: number }> {
      if (closed || !Number.isInteger(port) || port < 0 || port > 65535) return Promise.reject(new Error('Invalid team service port'))
      return new Promise((resolve, reject) => {
        const failed = (error: Error) => reject(error)
        server.once('error', failed)
        server.listen(port, LOOPBACK, () => {
          server.removeListener('error', failed)
          const address = server.address()
          if (!address || typeof address === 'string') { reject(new Error('Team service did not bind loopback')); return }
          resolve({ host: LOOPBACK, port: address.port })
        })
      })
    },
    async close(): Promise<void> {
      if (closed) return
      closed = true
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      await stopped
      db.close()
    }
  }
}
