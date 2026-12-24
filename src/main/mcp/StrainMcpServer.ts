import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { McpExposureSettings } from '@shared/domain'
import type { McpServerStatus } from '@shared/ipc'
import { createStrainMcpServer, type StrainMcpAdapter } from './StrainMcpTools'

const MCP_PATH = '/mcp'
const MAX_BODY_BYTES = 2_000_000
const READ_TOOL_COUNT = 4
const WRITE_TOOL_COUNT = 5

type Session = {
  id?: string
  server: McpServer
  transport: StreamableHTTPServerTransport
}

function bearerMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith('Bearer ')) return false
  const supplied = Buffer.from(header.slice('Bearer '.length))
  const expected = Buffer.from(token)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

function loopbackHost(host: string | undefined): boolean {
  if (!host) return false
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(`http://${host}`).hostname)
  } catch {
    return false
  }
}

function allowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true
  try {
    const url = new URL(origin)
    return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  } catch {
    return false
  }
}

function httpError(res: ServerResponse, status: number, code: number, message: string): void {
  if (res.headersSent) {
    res.end()
    return
  }
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }))
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new Error('Request body exceeds 2 MB')
    chunks.push(buffer)
  }
  if (size === 0) return undefined
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export class StrainMcpServer {
  private httpServer: Server | null = null
  private sessions = new Map<string, Session>()
  private allSessions = new Set<Session>()
  private config: McpExposureSettings = { enabled: false, port: 3927, allowWrite: false }
  private operation: Promise<unknown> = Promise.resolve()
  private running = false
  private generation = 0
  private url: string | undefined
  private lastError: string | undefined

  constructor(private engine: StrainMcpAdapter) {}

  getStatus(): McpServerStatus {
    return {
      enabled: this.config.enabled,
      running: this.running,
      allowWrite: this.config.allowWrite,
      url: this.url,
      toolCount: READ_TOOL_COUNT + (this.config.allowWrite ? WRITE_TOOL_COUNT : 0),
      error: this.lastError
    }
  }

  configure(config: McpExposureSettings): Promise<void> {
    const next = this.operation.then(() => this.apply(structuredClone(config)))
    this.operation = next.catch(() => {})
    return next
  }

  private async apply(config: McpExposureSettings): Promise<void> {
    this.config = config
    await this.closeTransport()
    this.lastError = undefined
    if (!config.enabled) return
    if (!config.accessToken) {
      this.lastError = 'An access token is required. Save the MCP Server settings again to generate one.'
      return
    }

    const httpServer = createServer((req, res) => {
      void this.handleRequest(req, res).catch(() => {
        if (!res.headersSent) httpError(res, 500, -32603, 'Internal server error')
        else res.end()
      })
    })
    this.httpServer = httpServer
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error)
        httpServer.once('error', onError)
        httpServer.listen(config.port, '127.0.0.1', () => {
          httpServer.off('error', onError)
          resolve()
        })
      })
      const address = httpServer.address()
      const port = typeof address === 'object' && address ? address.port : config.port
      this.url = `http://127.0.0.1:${port}${MCP_PATH}`
      this.running = true
      httpServer.on('error', (error) => {
        this.lastError = error.message
        this.running = false
      })
    } catch (error) {
      this.httpServer = null
      this.lastError = error instanceof Error ? error.message : String(error)
      this.running = false
      await new Promise<void>((resolve) => httpServer.close(() => resolve()))
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const generation = this.generation
    const token = this.config.accessToken
    if (!this.running || !token) {
      httpError(res, 503, -32000, 'MCP server is not running')
      return
    }
    if (!loopbackHost(req.headers.host) || !allowedOrigin(req.headers.origin)) {
      httpError(res, 403, -32001, 'Forbidden host or origin')
      return
    }
    if (!bearerMatches(req.headers.authorization, token)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="StrainForge AI"')
      httpError(res, 401, -32002, 'A valid Bearer token is required')
      return
    }
    let path: string
    try {
      path = new URL(req.url ?? '/', `http://${req.headers.host}`).pathname
    } catch {
      httpError(res, 400, -32600, 'Invalid request URL')
      return
    }
    if (path !== MCP_PATH) {
      httpError(res, 404, -32004, 'Not found')
      return
    }
    if (!['POST', 'GET', 'DELETE'].includes(req.method ?? '')) {
      res.setHeader('Allow', 'POST, GET, DELETE')
      httpError(res, 405, -32005, 'Method not allowed')
      return
    }

    let body: unknown
    if (req.method === 'POST') {
      try {
        body = await readJson(req)
      } catch {
        httpError(res, 400, -32700, 'Invalid JSON or request body too large')
        return
      }
    }

    // The configuration may have been revoked or rotated while awaiting the request body.
    if (!this.running || generation !== this.generation) {
      httpError(res, 503, -32000, 'MCP configuration changed; reconnect')
      return
    }
    const sessionId = req.headers['mcp-session-id']
    const existing = typeof sessionId === 'string' ? this.sessions.get(sessionId) : undefined
    if (sessionId && !existing) {
      httpError(res, 404, -32004, 'MCP session not found')
      return
    }
    if (existing) {
      await existing.transport.handleRequest(req, res, body)
      return
    }
    if (req.method !== 'POST' || !isInitializeRequest(body)) {
      httpError(res, 400, -32600, 'Initialize a new MCP session first')
      return
    }

    const session = await this.createSession()
    try {
      if (!this.running || generation !== this.generation) {
        this.allSessions.delete(session)
        await session.server.close().catch(() => {})
        httpError(res, 503, -32000, 'MCP configuration changed; reconnect')
        return
      }
      await session.transport.handleRequest(req, res, body)
    } catch (error) {
      this.allSessions.delete(session)
      await session.server.close().catch(() => {})
      throw error
    }
  }

  private async createSession(): Promise<Session> {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        session.id = id
        this.sessions.set(id, session)
      },
      onsessionclosed: (id) => {
        this.sessions.delete(id)
      }
    })
    const server = createStrainMcpServer(this.engine, this.config.allowWrite)
    const session: Session = { server, transport }
    transport.onclose = () => {
      if (session.id) this.sessions.delete(session.id)
      this.allSessions.delete(session)
    }
    this.allSessions.add(session)
    try {
      await server.connect(transport)
      return session
    } catch (error) {
      this.allSessions.delete(session)
      throw error
    }
  }

  private async closeTransport(): Promise<void> {
    ++this.generation
    this.running = false
    this.url = undefined
    const sessions = [...this.allSessions]
    this.sessions.clear()
    this.allSessions.clear()
    await Promise.all(sessions.map((session) => session.server.close().catch(() => {})))
    const httpServer = this.httpServer
    this.httpServer = null
    if (!httpServer) return
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve())
      httpServer.closeAllConnections()
    })
  }

  async close(): Promise<void> {
    const next = this.operation.then(async () => {
      this.config = { ...this.config, enabled: false }
      await this.closeTransport()
      this.lastError = undefined
    })
    this.operation = next.catch(() => {})
    return next
  }
}
