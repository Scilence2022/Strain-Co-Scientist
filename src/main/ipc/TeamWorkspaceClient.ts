import { TeamDiscussionEntrySchema, TeamCommentRequestSchema, TeamReviewRequestSchema } from '@shared/teamReview'
import { z } from 'zod'
import { createHash, randomUUID } from 'node:crypto'
import { TextDecoder } from 'node:util'
import { MAX_SHARE_JSON_BYTES, previewProjectShare } from '../memory/ProjectShare'
import {
  TeamClientActorSchema, TeamClientTeamSchema, TeamClientProjectSchema, TeamClientMemberSchema,
  ProjectClientMemberSchema, TeamClientDraftSchema, TeamClientRevisionSchema, TeamClientId,
  type TeamClientReceipt, type TeamClientConnection
} from '@shared/teamWorkspaceClient'

const MAX_METADATA = 2 * 1024 * 1024
// The server wraps the already-encoded JSON package as a JSON string. Bound
// the transport separately (backslashes and quotes may double).
const MAX_PACKAGE_RESPONSE = MAX_SHARE_JSON_BYTES * 2 + MAX_METADATA
const errors = new Set(['CONFLICT', 'BASE_CONFLICT', 'STALE_BASE', 'REVISION_CONFLICT', 'AUTH_REQUIRED', 'UNAUTHORIZED',
  'FORBIDDEN', 'NOT_FOUND', 'INVALID_REQUEST', 'TOO_LARGE', 'RATE_LIMITED', 'VALIDATION_ERROR', 'UNSUPPORTED_VERSION'])

export class TeamClientError extends Error {
  constructor(readonly code: string) { super(code) }
}

/** Explicit literal loopback only. No DNS, remote insecure HTTP, embedded
 * credentials, path, query, redirect or token forwarding. */
export function approvedTeamOrigin(input: string): string {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/.exec(input)
  if (!match || Number(match[1]) > 65535) throw new TeamClientError('LOCAL_ORIGIN_REQUIRED')
  return `http://127.0.0.1:${Number(match[1])}`
}
const id = (value: string): string => {
  if (!TeamClientId.safeParse(value).success) throw new TeamClientError('INVALID_REQUEST')
  return encodeURIComponent(value)
}
type Session = { origin: string; token: string; controller: AbortController }
type PendingMutation = {
  kind: 'upload' | 'publish'; teamId: string; projectId: string; operationId: string;
  baseRevision: string | null; draftId?: string; packageSha?: string
}
export type PendingReconciliation = { pending: PendingMutation; confirmedId?: string }

/** Read bounded bytes from the response stream, including when the server
 * omits Content-Length or responds with compression. No body/error logging. */
async function boundedJson(response: Response, limit: number): Promise<unknown> {
  const length = response.headers.get('content-length')
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) {
    await response.body?.cancel().catch(() => {})
    throw new TeamClientError('RESPONSE_TOO_LARGE')
  }
  if (!response.body) throw new TeamClientError('INVALID_RESPONSE')
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let total = 0, text = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      total += chunk.value.byteLength
      if (total > limit) throw new TeamClientError('RESPONSE_TOO_LARGE')
      text += decoder.decode(chunk.value, { stream: true })
    }
    text += decoder.decode()
    return JSON.parse(text)
  } catch (error) {
    await reader.cancel().catch(() => {})
    if (error instanceof TeamClientError) throw error
    throw new TeamClientError('INVALID_RESPONSE')
  } finally { reader.releaseLock() }
}

export class TeamWorkspaceClient {
  private session?: Session
  private connection?: TeamClientConnection
  // Bounded transient unresolved receipts, scoped by selected origin + actor.
  // Never persist credentials, package contents or operation logs.
  private pending = new Map<string, PendingMutation>()
  private pendingKey(): string {
    if (!this.connection) throw new TeamClientError('DISCONNECTED')
    return JSON.stringify([this.connection.origin, this.connection.actor.userId, this.connection.actor.deviceId])
  }
  private operation(intent: Omit<PendingMutation, 'operationId'>) {
    const key = this.pendingKey()
    const unresolved = this.pending.get(key)
    if (unresolved) {
      const { operationId, ...previous } = unresolved
      if (JSON.stringify(previous) !== JSON.stringify(intent)) throw new TeamClientError('RECONCILE_REQUIRED')
      return { key, pending: unresolved, retry: true }
    }
    if (this.pending.size >= 32) throw new TeamClientError('RECONCILE_REQUIRED')
    return { key, pending: { ...intent, operationId: randomUUID() }, retry: false }
  }
  async reconcilePending(teamId: string, projectId: string): Promise<PendingReconciliation | null> {
    const key = this.pendingKey()
    const pending = this.pending.get(key)
    if (!pending) return null
    if (pending.teamId !== teamId || pending.projectId !== projectId) throw new TeamClientError('RECONCILE_REQUIRED')
    const records = pending.kind === 'upload' ? await this.listDrafts(teamId, projectId) : await this.listRevisions(teamId, projectId)
    if (this.pendingKey() !== key || this.pending.get(key) !== pending) throw new TeamClientError('RECONCILE_REQUIRED')
    const found = records.find(record => record.operationId === pending.operationId)
    return { pending: structuredClone(pending), confirmedId: found?.id }
  }
  acknowledgePending(operationId: string): void {
    const key = this.pendingKey()
    if (this.pending.get(key)?.operationId !== operationId) throw new TeamClientError('RECONCILE_REQUIRED')
    this.pending.delete(key)
  }
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  status(): TeamClientConnection | null { return this.connection ? structuredClone(this.connection) : null }
  disconnect(): void {
    this.session?.controller.abort()
    this.session = undefined
    this.connection = undefined
  }
  async connect(origin: string, token: string): Promise<TeamClientConnection> {
    const approved = approvedTeamOrigin(origin)
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new TeamClientError('INVALID_REQUEST')
    this.disconnect()
    const candidate: Session = { origin: approved, token, controller: new AbortController() }
    this.session = candidate
    try {
      const actor = await this.request('/me', TeamClientActorSchema, undefined, 'GET', MAX_METADATA, candidate)
      if (this.session !== candidate) throw new TeamClientError('DISCONNECTED')
      this.connection = { origin: approved, actor }
      return this.status()!
    } catch (error) {
      if (this.session === candidate) this.disconnect()
      throw error
    }
  }

  private async request<T>(route: string, schema: z.ZodType<T>, body?: unknown, method = 'GET',
    limit = MAX_METADATA, expected?: Session): Promise<T> {
    const current = this.session
    if (!current || (expected && expected !== current) || (!expected && !this.connection)) throw new TeamClientError('DISCONNECTED')
    const controller = current.controller
    let response: Response
    try {
      response = await this.fetcher(current.origin + '/api/v1' + route, {
        method, redirect: 'error', credentials: 'omit',
        headers: { Authorization: 'Bearer ' + current.token, Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
      })
      if (this.session !== current || controller.signal.aborted) throw new TeamClientError('DISCONNECTED')
      if (!response.ok) {
        if (method !== 'GET' && response.status >= 500) {
          await response.body?.cancel().catch(() => {})
          throw new TeamClientError('MUTATION_OUTCOME_UNKNOWN')
        }
        // Only stable known error codes; never expose arbitrary server text.
        let code: string = response.status === 409 ? 'CONFLICT' : response.status === 401 ? 'UNAUTHORIZED'
          : response.status === 403 ? 'FORBIDDEN' : response.status === 404 ? 'NOT_FOUND' : 'REQUEST_FAILED'
        try {
          const result = await boundedJson(response, 16 * 1024)
          const body = z.object({ error: z.object({ code: z.string().max(50) }) }).safeParse(result)
          if (body.success && errors.has(body.data.error.code)) code = body.data.error.code
        } catch { /* retain status category */ }
        throw new TeamClientError(code)
      }
      const parsed = schema.safeParse(await boundedJson(response, limit))
      if (!parsed.success) throw new TeamClientError(method === 'GET' ? 'INVALID_RESPONSE' : 'MUTATION_OUTCOME_UNKNOWN')
      if (this.session !== current || controller.signal.aborted) throw new TeamClientError('DISCONNECTED')
      return parsed.data
    } catch (error) {
      if (error instanceof TeamClientError) {
        if (method !== 'GET' && ['DISCONNECTED', 'INVALID_RESPONSE', 'RESPONSE_TOO_LARGE'].includes(error.code)) {
          throw new TeamClientError('MUTATION_OUTCOME_UNKNOWN')
        }
        throw error
      }
      if (method !== 'GET') throw new TeamClientError('MUTATION_OUTCOME_UNKNOWN')
      if (controller.signal.aborted) throw new TeamClientError('DISCONNECTED')
      throw new TeamClientError('CONNECTION_FAILED')
    }
  }
  async listTeams() { return (await this.request('/teams', z.object({ teams: z.array(TeamClientTeamSchema).max(10_000) }))).teams }
  async createTeam(name: string) { return (await this.request('/teams', z.object({ team: TeamClientTeamSchema }), { name }, 'POST')).team }
  async listProjects(teamId: string) { return (await this.request(`/teams/${id(teamId)}/projects`, z.object({ projects: z.array(TeamClientProjectSchema).max(10_000) }))).projects.filter(p => p.teamId === teamId) }
  async createProject(teamId: string, name: string) {
    const { project } = await this.request(`/teams/${id(teamId)}/projects`, z.object({ project: TeamClientProjectSchema }), { name }, 'POST')
    if (project.teamId !== teamId) throw new TeamClientError('INVALID_RESPONSE')
    return project
  }
  private path(teamId: string, projectId: string) { return `/teams/${id(teamId)}/projects/${id(projectId)}` }
  async listTeamMembers(teamId: string) {
    return (await this.request(`/teams/${id(teamId)}/members`, z.object({ members: z.array(TeamClientMemberSchema).max(10_000) }))).members.filter(m => m.teamId === teamId)
  }
  async listProjectMembers(teamId: string, projectId: string) {
    return (await this.request(this.path(teamId, projectId) + '/members', z.object({ members: z.array(ProjectClientMemberSchema).max(10_000) }))).members.filter(m => m.teamId === teamId && m.projectId === projectId)
  }
  async setTeamMember(teamId: string, userId: string, role: string | null) {
    const path = `/teams/${id(teamId)}/members/${id(userId)}`
    if (role === null) { await this.request(path, z.object({ removed: z.literal(true) }), undefined, 'DELETE'); return }
    const result = await this.request(path, z.object({ member: TeamClientMemberSchema }), { role }, 'PUT')
    if (result.member.teamId !== teamId || result.member.userId !== userId) throw new TeamClientError('INVALID_RESPONSE')
  }
  async setProjectMember(teamId: string, projectId: string, userId: string, role: string | null) {
    const path = this.path(teamId, projectId) + `/members/${id(userId)}`
    if (role === null) { await this.request(path, z.object({ removed: z.literal(true) }), undefined, 'DELETE'); return }
    const result = await this.request(path, z.object({ member: ProjectClientMemberSchema }), { role }, 'PUT')
    if (result.member.teamId !== teamId || result.member.projectId !== projectId || result.member.userId !== userId) throw new TeamClientError('INVALID_RESPONSE')
  }
  async listDrafts(teamId: string, projectId: string) {
    return (await this.request(this.path(teamId, projectId) + '/drafts', z.object({ drafts: z.array(TeamClientDraftSchema).max(10_000) }))).drafts.filter(d => d.teamId === teamId && d.projectId === projectId)
  }
  async listRevisions(teamId: string, projectId: string) {
    return (await this.request(this.path(teamId, projectId) + '/revisions', z.object({ revisions: z.array(TeamClientRevisionSchema).max(10_000) }))).revisions.filter(d => d.teamId === teamId && d.projectId === projectId)
  }
  async uploadDraft(teamId: string, projectId: string, baseRevision: string | null, packageText: string) {
    if (baseRevision !== null) id(baseRevision)
    if (Buffer.byteLength(packageText) > MAX_SHARE_JSON_BYTES) throw new TeamClientError('RESPONSE_TOO_LARGE')
    const { key, pending, retry } = this.operation({ kind: 'upload', teamId, projectId, baseRevision,
      packageSha: createHash('sha256').update(packageText, 'utf8').digest('hex') })
    // Reserve the operation before the outbound request, allowing exact
    // byte-identical retries to reuse the ID; a different proposal is blocked.
    this.pending.set(key, pending)
    try {
      const { draft } = await this.request(this.path(teamId, projectId) + '/drafts', z.object({ draft: TeamClientDraftSchema }), {
        baseRevision, operationId: pending.operationId, package: packageText, reviewed: true
      }, 'POST')
      if (draft.teamId !== teamId || draft.projectId !== projectId || draft.baseRevision !== baseRevision ||
        draft.operationId !== pending.operationId) throw new TeamClientError('MUTATION_OUTCOME_UNKNOWN')
      try { this.verifyPackage(packageText, draft.receipt) } catch { throw new TeamClientError('MUTATION_OUTCOME_UNKNOWN') }
      this.pending.delete(key)
      return draft
    } catch (error) {
      if (!(error instanceof TeamClientError) || error.code === 'MUTATION_OUTCOME_UNKNOWN') throw error
      if (!retry) this.pending.delete(key)
      throw error
    }
  }
  async discussion(teamId:string, projectId:string, type:'draft'|'revision', targetId:string) {
    const scope = this.path(teamId,projectId) + '/' + (type==='draft'?'drafts':'revisions') + '/' + id(targetId)
    const { entries } = await this.request(scope+'/discussion',z.strictObject({entries:z.array(TeamDiscussionEntrySchema).max(200)}))
    if (entries.some(e=>e.teamId!==teamId||e.projectId!==projectId||e.targetType!==type||e.targetId!==targetId)) throw new TeamClientError('INVALID_RESPONSE')
    return entries
  }
  async appendDiscussion(teamId:string, projectId:string, type:'draft'|'revision',targetId:string,input:{operationId:string;text:string;decision:'approve'|'request-changes'|'note'|null;baseRevision:string|null}) {
    const review=input.decision!==null
    if (review && type!=='draft') throw new TeamClientError('INVALID_REQUEST')
    const common={operationId:input.operationId,text:input.text,confirmed:true as const}
    const body=review?TeamReviewRequestSchema.parse({...common,decision:input.decision,expectedRevision:1,baseRevision:input.baseRevision}):TeamCommentRequestSchema.parse(common)
    const actor=this.connection?.actor.userId
    const scope=this.path(teamId,projectId)+'/'+(type==='draft'?'drafts':'revisions')+'/'+id(targetId)
    const {entry}=await this.request(scope+(review?'/reviews':'/comments'),z.strictObject({entry:TeamDiscussionEntrySchema}),body,'POST')
    if (entry.teamId!==teamId||entry.projectId!==projectId||entry.targetType!==type||entry.targetId!==targetId||entry.createdBy!==actor||entry.operationId!==input.operationId||entry.text!==body.text||entry.decision!==input.decision||entry.kind!==(review?'review':'comment')||entry.baseRevision!==(review?input.baseRevision:null)) throw new TeamClientError('MUTATION_OUTCOME_UNKNOWN')
    return entry
  }
  async fetchDraft(teamId: string, projectId: string, draftId: string) {
    const result = await this.request(this.path(teamId, projectId) + `/drafts/${id(draftId)}/package`,
      z.object({ draft: TeamClientDraftSchema, package: z.string().max(MAX_SHARE_JSON_BYTES) }), undefined, 'GET', MAX_PACKAGE_RESPONSE)
    if (result.draft.teamId !== teamId || result.draft.projectId !== projectId || result.draft.id !== draftId) throw new TeamClientError('INVALID_RESPONSE')
    this.verifyPackage(result.package, result.draft.receipt)
    return result
  }
  async publishDraft(teamId: string, projectId: string, draftId: string, baseRevision: string | null, receipt: TeamClientReceipt) {
    const { key, pending, retry } = this.operation({ kind: 'publish', teamId, projectId, baseRevision, draftId, packageSha: receipt.sha256 })
    this.pending.set(key, pending)
    try {
      const { revision } = await this.request(this.path(teamId, projectId) + `/drafts/${id(draftId)}/publish`, z.object({ revision: TeamClientRevisionSchema }), {
        baseRevision, operationId: pending.operationId, expectedRevision: 1, reviewed: true
      }, 'POST')
      if (revision.teamId !== teamId || revision.projectId !== projectId || revision.parentRevisionId !== baseRevision ||
        revision.operationId !== pending.operationId || JSON.stringify(revision.receipt) !== JSON.stringify(receipt)) throw new TeamClientError('MUTATION_OUTCOME_UNKNOWN')
      this.pending.delete(key)
      return revision
    } catch (error) {
      if (!(error instanceof TeamClientError) || error.code === 'MUTATION_OUTCOME_UNKNOWN') throw error
      if (!retry) this.pending.delete(key)
      throw error
    }
  }
  async fetchRevision(teamId: string, projectId: string, revisionId: string) {
    const result = await this.request(this.path(teamId, projectId) + `/revisions/${id(revisionId)}/package`,
      z.object({ revision: TeamClientRevisionSchema, package: z.string().max(MAX_SHARE_JSON_BYTES) }), undefined, 'GET', MAX_PACKAGE_RESPONSE)
    if (result.revision.id !== revisionId || result.revision.teamId !== teamId || result.revision.projectId !== projectId) throw new TeamClientError('INVALID_RESPONSE')
    this.verifyPackage(result.package, result.revision.receipt)
    return result
  }
  private verifyPackage(raw: string, receipt: TeamClientReceipt): void {
    if (Buffer.byteLength(raw) !== receipt.bytes || receipt.bytes > MAX_SHARE_JSON_BYTES ||
      createHash('sha256').update(raw, 'utf8').digest('hex') !== receipt.sha256) throw new TeamClientError('PACKAGE_INTEGRITY')
    try {
      const preview = previewProjectShare(raw)
      if (preview.packageId !== receipt.packageId || preview.originProjectId !== receipt.originProjectId || preview.revisionId !== receipt.revisionId) throw new Error()
    } catch { throw new TeamClientError('PACKAGE_INTEGRITY') }
  }
}
