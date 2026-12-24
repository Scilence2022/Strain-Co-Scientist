import { modelReasoningEfforts, resolveMaxOutputTokens } from '@shared/models'
import type { ClientConfig, LLMClient, LLMResponse, LLMUsage, ModelRequest } from './types'
import { getProvider, resolveBaseUrl, type ProviderDefinition } from '@shared/providers'
import type { LLMProvider } from '@shared/domain'

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504])
const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET'
])
const DEFAULT_MAX_RETRIES = 2
const DEFAULT_RETRY_BASE_DELAY_MS = 500
const MAX_RETRY_DELAY_MS = 15_000

function isRetryableTransportError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  if (err instanceof TypeError) return true
  const code = (err as { code?: unknown }).code
  if (typeof code === 'string' && RETRYABLE_NETWORK_CODES.has(code)) return true
  const cause = (err as { cause?: unknown }).cause
  if (cause && cause !== err) return isRetryableTransportError(cause)
  return false
}

/**
 * Provider/model-specific request parameter overrides isolated from transport
 * logic so gateway quirks don't scatter inline across `complete()`.
 */
function providerRequestExtras(provider: LLMProvider, model: string): Record<string, unknown> {
  // The Zhongkeyu gateway enables thinking by default on this alias, which can
  // consume the entire output budget before bounded JSON requests emit text.
  if (provider === 'zhongkeyu' && model === 'deepseek-v4.1-flash') {
    return { thinking: { type: 'disabled' }, reasoning_effort: 'none' }
  }
  return {}
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined
  const seconds = Number(header.trim())
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.round(seconds * 1000))
  }
  const timestamp = Date.parse(header)
  if (Number.isFinite(timestamp)) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, timestamp - Date.now()))
  }
  return undefined
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    signal.throwIfAborted()
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function usageReported(raw: any): boolean {
  return [raw?.prompt_tokens, raw?.completion_tokens].every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0)
}

function extractUsage(raw: any): LLMUsage {
  const cached = raw?.prompt_tokens_details?.cached_tokens ?? raw?.prompt_cache_hit_tokens
  return {
    inputTokens: raw?.prompt_tokens ?? 0,
    outputTokens: raw?.completion_tokens ?? 0,
    ...(typeof cached === 'number' && Number.isFinite(cached) ? { cacheReadTokens: cached } : {})
  }
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text
        }
        return ''
      })
      .join('')
  }
  return ''
}

async function readSseCompletion(
  res: Response,
  model: string,
  onDelta?: (delta: string) => void
): Promise<LLMResponse> {
  if (!res.body) throw new Error('LLM returned an empty event stream')
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  let stopReason: string | undefined
  let doneSeen = false
  let reported = false
  let usage: LLMUsage = { inputTokens: 0, outputTokens: 0 }

  const consumeLine = (line: string) => {
    if (doneSeen) return
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return
    const payload = trimmed.slice(5).trim()
    if (payload === '[DONE]') {
      doneSeen = true
      return
    }
    if (!payload) return
    let chunk: any
    try {
      chunk = JSON.parse(payload)
    } catch {
      return
    }
    const choice = chunk?.choices?.[0]
    const piece = extractTextContent(choice?.delta?.content ?? choice?.message?.content)
    if (piece.length > 0) {
      text += piece
      onDelta?.(piece)
    }
    if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
      stopReason = choice.finish_reason
    }
    if (chunk?.usage) {
      usage = extractUsage(chunk.usage)
      reported = usageReported(chunk.usage)
    }
  }

  try {
    while (!doneSeen) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) consumeLine(line)
    }
    buffer += decoder.decode()
    if (buffer) {
      for (const line of buffer.split(/\r?\n/)) consumeLine(line)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }

  if (!doneSeen && !stopReason) throw new Error('LLM event stream ended before the response completed')
  if (!text.trim()) throw new Error('LLM returned no text content')
  return { text, model, stopReason, usage, ...(!reported ? { usageReported: false } : {}) }
}

/**
 * OpenAI-compatible chat-completions client.
 *
 * Drives every non-Anthropic provider in the catalogue. Built from a
 * {@link ClientConfig} for a single provider account; the model id for each
 * request is supplied by the router via `req.model`. Supports SSE streaming,
 * bounded retries with exponential backoff on transient 429/5xx responses, and
 * cache-hit token accounting where reported by the provider.
 */
export class OpenAICompatibleClient implements LLMClient {
  private cfg: ClientConfig
  private provider: ProviderDefinition | undefined
  private baseUrl: string
  /** Provider-specific extra headers (e.g. OpenRouter's HTTP-Referer). */
  private extraHeaders: Record<string, string>

  constructor(cfg: ClientConfig) {
    this.cfg = cfg
    this.provider = getProvider(cfg.provider)
    this.baseUrl = resolveBaseUrl(this.provider ?? ({ baseUrl: '' } as ProviderDefinition), cfg.baseUrl)
    this.extraHeaders = this.buildHeaders()
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {}
    if (this.cfg.provider === 'openrouter') {
      // OpenRouter attribution headers (recommended for higher rate limits).
      headers['HTTP-Referer'] = 'https://github.com/strainforge-ai'
      headers['X-Title'] = 'StrainForge AI'
    }
    return headers
  }

  async complete(req: ModelRequest): Promise<LLMResponse> {
    const model = req.model ?? ''
    // Adaptive output budget: clamp to the model's real max-output ceiling
    // (e.g. DeepSeek V4 emits up to 384K tokens, far above Claude's 128K).
    const maxTokens = resolveMaxOutputTokens(model, req.maxTokens ?? this.cfg.maxTokensFallback)
    const wantsStream = req.stream ?? (Boolean(req.onDelta) || maxTokens >= 8_000)
    const turns = req.messages?.length
      ? req.messages.filter((m) => m.content.trim().length > 0)
      : [{ role: 'user' as const, content: req.prompt }]
    const effortOptions = modelReasoningEfforts(this.cfg.provider, model)
    const openAIReasoning = this.cfg.provider === 'openai' && effortOptions.length > 0
    // Keep the existing DeepSeek settings for standalone research-worker calls.
    const useEffort = effortOptions.length > 0 && (openAIReasoning || req.messages?.length)
    const effort = req.effort && (effortOptions.includes(req.effort) ? req.effort : 'high')
    const body = {
      model,
      ...providerRequestExtras(this.cfg.provider, model),
      ...(openAIReasoning ? { max_completion_tokens: maxTokens } : {
        max_tokens: maxTokens,
        temperature: this.cfg.temperature
      }),
      ...(useEffort && effort ? { reasoning_effort: effort } : {}),
      ...(wantsStream ? { stream: true, stream_options: { include_usage: true } } : {}),
      messages: [
        { role: 'system', content: req.system },
        ...(turns.length ? turns : [{ role: 'user' as const, content: req.prompt }])
      ]
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.extraHeaders
    }
    // Local servers (Ollama) often run without auth — omit the header rather
    // than send an empty string, which some servers reject.
    if (this.cfg.apiKey.trim()) {
      headers['Authorization'] = `Bearer ${this.cfg.apiKey}`
    }
    // Completions with large outputs may take several minutes.
    const defaultTimeout = Math.max(this.provider?.completionTimeoutSeconds ?? 120, maxTokens >= 8_000 ? 300 : 120)
    const timeoutMs = (this.cfg.timeoutSeconds ?? defaultTimeout) * 1000
    const deadline = AbortSignal.timeout(timeoutMs)
    const signal = req.signal ? AbortSignal.any([req.signal, deadline]) : deadline
    const providerLabel = this.provider?.label ?? this.cfg.provider
    const maxRetries = Math.max(0, req.maxRetries ?? this.cfg.maxRetries ?? DEFAULT_MAX_RETRIES)
    const baseDelayMs = Math.max(0, this.cfg.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS)

    let lastError: Error | undefined
    const computeBackoff = (attempt: number, retryAfter?: number): number =>
      retryAfter ?? Math.min(
        MAX_RETRY_DELAY_MS,
        Math.round(baseDelayMs * (2 ** attempt) * (0.75 + Math.random() * 0.5))
      )
    try {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        let emittedDelta = false
        const trackDelta = req.onDelta
          ? (delta: string) => {
              emittedDelta = true
              req.onDelta?.(delta)
            }
          : undefined
        try {
          const res = await fetch(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal
          })
          if (!res || typeof res.ok !== 'boolean') {
            if (lastError) throw lastError
            throw new Error(`LLM request failed (${providerLabel}): invalid HTTP response`)
          }
          if (!res.ok) {
            const errText = await res.text().catch(() => {
              signal.throwIfAborted()
              return ''
            })
            const detail = errText || res.statusText
            const safeDetail = this.cfg.apiKey ? detail.replaceAll(this.cfg.apiKey, '[redacted]') : detail
            const error = new Error(`LLM request failed (${providerLabel} ${res.status}): ${safeDetail}`)
            if (RETRYABLE_STATUSES.has(res.status) && attempt < maxRetries) {
              lastError = error
              const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'))
              await sleepAbortable(computeBackoff(attempt, retryAfter), signal)
              continue
            }
            throw error
          }

          const contentType = res.headers.get('content-type')?.toLowerCase() ?? ''
          if (contentType.includes('text/event-stream')) {
            return await readSseCompletion(res, model, trackDelta)
          }

          const json: any = await res.json()
          const text = extractTextContent(json.choices?.[0]?.message?.content)
          if (!text.trim()) {
            throw new Error('LLM returned no text content')
          }
          trackDelta?.(text)
          return {
            text,
            model,
            stopReason: json.choices?.[0]?.finish_reason ?? undefined,
            usage: extractUsage(json.usage),
            ...(!usageReported(json.usage) ? { usageReported: false } : {})
          }
        } catch (err) {
          if (!signal.aborted && !emittedDelta && attempt < maxRetries && isRetryableTransportError(err)) {
            lastError = err instanceof Error ? err : new Error(String(err))
            await sleepAbortable(computeBackoff(attempt), signal)
            continue
          }
          throw err
        }
      }
      throw lastError ?? new Error(`LLM request failed (${providerLabel})`)
    } catch (err) {
      if (deadline.aborted && signal.reason === deadline.reason) {
        throw new Error(`LLM request to ${providerLabel} (${model}) timed out after ${timeoutMs / 1000} seconds`, { cause: err })
      }
      throw err
    }
  }

  async ping(model = ''): Promise<string> {
    const res = await this.complete({
      model,
      system: 'You are a connectivity probe.',
      prompt: 'Reply with the single word: ready',
      maxTokens: 16,
      effort: 'low',
      stream: false,
      maxRetries: 0
    })
    return res.text.trim()
  }
}
