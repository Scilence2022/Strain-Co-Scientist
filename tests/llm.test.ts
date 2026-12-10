import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnthropicClient } from '../src/main/llm/AnthropicClient'
import { OpenAICompatibleClient } from '../src/main/llm/OpenAICompatibleClient'
import { listModels, LlmRouter } from '../src/main/llm'
import { DEFAULT_SETTINGS } from '../src/shared/domain'
import { effectiveModelIds, getProvider, getProviderProfile } from '../src/shared/providers'
import { ipcArguments, settingsSchema } from '../src/shared/validation'

const request = { agent: 'generation' as const, system: 'Test', prompt: 'Test', model: 'test-model' }
function client(overrides: Partial<ConstructorParameters<typeof OpenAICompatibleClient>[0]> = {}) {
  return new OpenAICompatibleClient({
    provider: 'local',
    apiKey: '',
    baseUrl: 'http://localhost:11434/v1',
    temperature: 0.5,
    maxTokensFallback: 1000,
    retryBaseDelayMs: 0,
    ...overrides
  })
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
describe('LLM request reliability', () => {
  it('sends the selected thinking effort using the provider’s conversational parameters', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({
      choices: [{ message: { content: 'Ready' } }]
    })))
    vi.stubGlobal('fetch', fetch)
    const messages = [{ role: 'user' as const, content: 'Test' }]

    await client({ provider: 'openai' }).complete({ ...request, model: 'gpt-6.2-sol', messages, effort: 'max' })
    const openAIBody = JSON.parse(String(fetch.mock.lastCall?.[1].body))
    expect(openAIBody).toMatchObject({ reasoning_effort: 'max', max_completion_tokens: 1000 })
    expect(openAIBody).not.toHaveProperty('temperature')
    expect(openAIBody).not.toHaveProperty('max_tokens')

    await client({ provider: 'deepseek' }).complete({ ...request, model: 'deepseek-v4-pro', messages, effort: 'low' })
    expect(JSON.parse(String(fetch.mock.lastCall?.[1].body))).toMatchObject({ reasoning_effort: 'low', max_tokens: 1000 })

    await client({ provider: 'deepseek' }).complete({ ...request, model: 'deepseek-v4-pro', effort: 'low' })
    expect(JSON.parse(String(fetch.mock.lastCall?.[1].body))).not.toHaveProperty('reasoning_effort')
  })

  it('uses a bounded abortable request and supports keyless local servers', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const fetch = vi.fn(async (_url, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal)
      expect(init.headers).not.toHaveProperty('Authorization')
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Ready' }, finish_reason: 'stop' }] }))
    })
    vi.stubGlobal('fetch', fetch)
    expect(await client().complete(request)).toMatchObject({ text: 'Ready', stopReason: 'stop' })
    expect(timeout).toHaveBeenCalledWith(120_000)
  })

  it('allows more time for large completions and identifies a deadline during body reads', async () => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const response = new Response()
    vi.spyOn(response, 'json').mockImplementation(async () => {
      deadline.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
      throw new DOMException('Aborted while reading the response', 'AbortError')
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))

    const controller = new AbortController()
    await expect(client().complete({ ...request, maxTokens: 22_000, signal: controller.signal }))
      .rejects.toThrow(`${getProvider('local')!.label} (test-model) timed out after 300 seconds`)
    expect(timeout).toHaveBeenCalledWith(300_000)
  })

  it('propagates cancellation to the network request', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => {
      await new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true }))
    }))
    const controller = new AbortController()
    const result = client().complete({ ...request, signal: controller.signal })
    const reason = new Error('Campaign paused')
    controller.abort(reason)
    await expect(result).rejects.toBe(reason)
  })

  it('rejects empty and error responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('{"choices":[]}')).mockResolvedValueOnce(new Response('Rate limited', { status: 429 })))
    await expect(client().complete(request)).rejects.toThrow('no text content')
    await expect(client().complete(request)).rejects.toThrow('429')
  })

  it('does not call a disabled provider', async () => {
    const settings = structuredClone(DEFAULT_SETTINGS)
    settings.llm.providers.anthropic!.enabled = false
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await expect(new LlmRouter(settings).complete(request)).rejects.toThrow('disabled')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('retries transient 429/503 responses and succeeds when a later attempt recovers', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('Rate limited', { status: 429, headers: { 'retry-after': '0' } }))
      .mockResolvedValueOnce(new Response('Gateway down', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: 'Recovered' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 80 } }
      })))
    vi.stubGlobal('fetch', fetch)
    const res = await client({ maxRetries: 2, retryBaseDelayMs: 0 }).complete(request)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(res).toMatchObject({
      text: 'Recovered',
      stopReason: 'stop',
      usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 80 }
    })
  })

  it('retries transient fetch network errors and succeeds when a later attempt recovers', async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockRejectedValueOnce(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: 'Recovered after network drop' }, finish_reason: 'stop' }]
      })))
    vi.stubGlobal('fetch', fetch)
    const res = await client({ maxRetries: 2, retryBaseDelayMs: 0 }).complete(request)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(res.text).toBe('Recovered after network drop')
  })

  it('does not retry a stream drop after partial deltas were already emitted', async () => {
    const encoder = new TextEncoder()
    const brokenStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Partial "},"finish_reason":null}]}\n\n'))
      },
      pull() {
        throw new TypeError('terminated')
      }
    })
    const fetch = vi.fn().mockResolvedValue(new Response(brokenStream, {
      headers: { 'content-type': 'text/event-stream; charset=utf-8' }
    }))
    vi.stubGlobal('fetch', fetch)
    const deltas: string[] = []
    await expect(client({ maxRetries: 2, retryBaseDelayMs: 0 }).complete({
      ...request,
      stream: true,
      onDelta: (d) => deltas.push(d)
    })).rejects.toThrow('terminated')
    expect(deltas).toEqual(['Partial '])
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('rejects clean EOF before a terminal event while preserving emitted deltas', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(
      'data: {"choices":[{"delta":{"content":"Unfinished"},"finish_reason":null}]}\n\n',
      { headers: { 'content-type': 'text/event-stream' } }
    ))
    vi.stubGlobal('fetch', fetch)
    const onDelta = vi.fn()
    await expect(client().complete({ ...request, stream: true, onDelta })).rejects.toThrow('ended before')
    expect(onDelta).toHaveBeenCalledWith('Unfinished')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('aborts promptly while waiting on retry backoff', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('Rate limited', { status: 429, headers: { 'retry-after': '10' } })))
    const controller = new AbortController()
    const pending = client({ maxRetries: 2, retryBaseDelayMs: 5000 }).complete({ ...request, signal: controller.signal })
    const reason = new Error('User paused')
    setTimeout(() => controller.abort(reason), 10)
    await expect(pending).rejects.toBe(reason)
  })

  it('parses OpenAI-compatible SSE streams and collects final usage', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"Hello "},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{"content":"world"},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":42,"completion_tokens":18,"prompt_cache_hit_tokens":20}}\n\n',
      'data: [DONE]\n\n'
    ].join('')
    const fetch = vi.fn(async (_url, init: RequestInit) => {
      const payload = JSON.parse(String(init.body))
      expect(payload.stream).toBe(true)
      expect(payload.stream_options).toEqual({ include_usage: true })
      return new Response(sse, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
    })
    vi.stubGlobal('fetch', fetch)
    const res = await client().complete({ ...request, stream: true })
    expect(res).toEqual({
      text: 'Hello world',
      model: 'test-model',
      stopReason: 'stop',
      usage: { inputTokens: 42, outputTokens: 18, cacheReadTokens: 20 }
    })
  })

  it('sends Anthropic system prompts with ephemeral cache_control and captures cache token usage', async () => {
    const anthropic = new AnthropicClient({
      provider: 'anthropic',
      apiKey: 'test-key',
      temperature: 0.7,
      maxTokensFallback: 4000
    })
    const streamSpy = vi.fn().mockReturnValue({
      finalMessage: async () => ({
        model: 'claude-sonnet-4-6',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Cached reply' }],
        usage: {
          input_tokens: 200,
          output_tokens: 50,
          cache_read_input_tokens: 150,
          cache_creation_input_tokens: 40
        }
      })
    })
    ;(anthropic as any).client = { messages: { stream: streamSpy } }
    const res = await anthropic.complete({
      model: 'claude-sonnet-4-6',
      system: 'Shared system preamble',
      prompt: 'User task'
    })
    expect(streamSpy).toHaveBeenCalledOnce()
    expect(streamSpy.mock.calls[0][0].system).toEqual([
      { type: 'text', text: 'Shared system preamble', cache_control: { type: 'ephemeral' } }
    ])
    expect(res).toEqual({
      text: 'Cached reply',
      model: 'claude-sonnet-4-6',
      stopReason: 'end_turn',
      usage: { inputTokens: 200, outputTokens: 50, cacheReadTokens: 150, cacheCreationTokens: 40 }
    })
  })
})

describe('Zhongkeyu provider', () => {
  const provider = getProvider('zhongkeyu')!
  const endpoint = 'https://zhongkeyu.com/v1'
  const profileId = '90159352-a284-4516-9b5d-5b15ae7616da'

  it('discovers token-scoped model IDs and routes completions through the documented API', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [
        { id: 'test-chat' }, { id: 'test-chat' }, { id: 'another-chat' }
      ] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: 'Ready' } }] })))
    vi.stubGlobal('fetch', fetch)
    expect(await listModels(provider.id, 'fixture-key', provider.baseUrl))
      .toMatchObject({ ok: true, models: ['another-chat', 'test-chat'] })
    expect(fetch.mock.calls[0]).toEqual([`${endpoint}/models`, {
      headers: { Authorization: 'Bearer fixture-key' }, signal: expect.any(AbortSignal)
    }])

    const settings = structuredClone(DEFAULT_SETTINGS)
    settings.llm.providers.zhongkeyu = { enabled: true, apiKey: ' fixture-key ' }
    settings.llm.tiers.highTier = { provider: 'zhongkeyu', model: 'test-chat' }
    expect(settingsSchema.safeParse(settings).success).toBe(true)
    expect(await new LlmRouter(settings).complete(request)).toMatchObject({ model: 'test-chat', text: 'Ready' })
    const [url, init] = fetch.mock.calls[1]
    expect(url).toBe(`${endpoint}/chat/completions`)
    expect(init.headers).toMatchObject({ Authorization: 'Bearer fixture-key' })
    expect(JSON.parse(init.body).model).toBe('test-chat')
  })

  it('reserves the output budget for final text on the Zhongkeyu Flash alias', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{"choices":[{"message":{"content":"ready"}}]}'))
    vi.stubGlobal('fetch', fetch)
    const settings = structuredClone(DEFAULT_SETTINGS)
    settings.llm.providers.zhongkeyu = { enabled: true, apiKey: 'fixture-key' }
    settings.llm.tiers.fastTier = { provider: 'zhongkeyu', model: 'deepseek-v4.1-flash' }
    await expect(new LlmRouter(settings).ping()).resolves.toBe('ready')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      thinking: { type: 'disabled' }, reasoning_effort: 'none', max_tokens: 16
    })
  })

  it('keeps keys, endpoints, catalogs and deadlines distinct for the same model ID', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response('{"choices":[{"message":{"content":"ready"}}]}'))
    vi.stubGlobal('fetch', fetch)
    const settings = structuredClone(DEFAULT_SETTINGS)
    const account = settings.llm.providers.zhongkeyu = {
      enabled: true,
      apiKey: 'default-fixture-key',
      fetchedModels: ['shared-model', 'default-model'],
      profiles: {
        [profileId]: {
          name: 'Other account', apiKey: 'other-fixture-key', baseUrl: 'https://other.example/v1',
          fetchedModels: ['shared-model', 'other-model'], selectedModels: ['other-model'], timeoutSeconds: 240
        }
      }
    }
    settings.llm.tiers.highTier = { provider: 'zhongkeyu', model: 'shared-model' }
    settings.llm.tiers.fastTier = { provider: 'zhongkeyu', profileId, model: 'shared-model' }

    expect(effectiveModelIds(provider, getProviderProfile(account))).toEqual(['shared-model', 'default-model'])
    expect(effectiveModelIds(provider, getProviderProfile(account, profileId))).toEqual(['other-model'])
    const router = new LlmRouter(settings)
    await router.complete({ ...request, maxTokens: 6000 })
    await router.ping()
    await router.complete(request)
    expect(fetch.mock.calls.map(([url, init]) => [url, (init.headers as Record<string, string>).Authorization])).toEqual([
      [`${endpoint}/chat/completions`, 'Bearer default-fixture-key'],
      ['https://other.example/v1/chat/completions', 'Bearer other-fixture-key'],
      [`${endpoint}/chat/completions`, 'Bearer default-fixture-key']
    ])
    expect(timeout.mock.calls).toEqual([[300_000], [240_000], [300_000]])
    await expect(router.completeWithModel({ provider: 'zhongkeyu', model: 'shared-model', profileId: crypto.randomUUID() }, request))
      .rejects.toThrow('API key configuration for Zhongkeyu (中科云) is missing')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('explains discovery authentication errors without exposing the response body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('fixture-key', { status: 401 })))
    const result = await listModels(provider.id, 'fixture-key', endpoint)
    expect(result).toMatchObject({ ok: false, models: [] })
    expect(result.message).toContain('Check the API key')
    expect(result.message).not.toContain('fixture-key')
  })

  it('accepts both saved and draft credentials and validates draft endpoints', () => {
    expect(ipcArguments.listProviderModels.safeParse(['zhongkeyu']).success).toBe(true)
    expect(ipcArguments.listProviderModels.safeParse(['zhongkeyu', { apiKey: 'key', baseUrl: endpoint }]).success).toBe(true)
    expect(ipcArguments.listProviderModels.safeParse(['zhongkeyu', { apiKey: 'key', baseUrl: 'file:///tmp' }]).success).toBe(false)
  })

  it('respects a cleared shortlist without dropping the discovered catalog', () => {
    const fetchedModels = ['test-chat']
    expect(effectiveModelIds(provider, { fetchedModels })).toEqual(fetchedModels)
    expect(effectiveModelIds(provider, { fetchedModels, selectedModels: [] })).toEqual([])
  })
})
