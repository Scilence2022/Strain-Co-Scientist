import type { AgentRole, LLMProvider, ModelRef } from '@shared/domain'

export type Effort = 'low' | 'medium' | 'high' | 'max'

export interface ChatTurnMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ModelRequest {
  system: string
  /** The user turn. */
  prompt: string
  /** Optional multi-turn conversation history (overrides `prompt` when non-empty). */
  messages?: ChatTurnMessage[]
  /** Optional streaming text delta callback. */
  onDelta?: (delta: string) => void
  /**
   * Resolved model id to call. Set by the router from the agent's tier/override
   * ModelRef; a client falls back to its config default if absent.
   */
  model?: string
  /** Reasoning depth / token spend. */
  effort?: Effort
  /** Enable adaptive thinking (recommended for reasoning-heavy steps). */
  think?: boolean
  /** Upper bound on output tokens. */
  maxTokens?: number
  /** Request SSE streaming on OpenAI-compatible providers when supported. */
  stream?: boolean
  /** Override max transient retries (429/5xx). */
  maxRetries?: number
  /** Cancels the in-flight network request. */
  signal?: AbortSignal
}

export interface LLMRequest extends ModelRequest {
  /** The campaign agent whose settings select the model. */
  agent: AgentRole
}

/**
 * Per-provider configuration a single client instance is built from. The router
 * derives one of these per provider account from {@link AppSettings}.
 */
export interface ClientConfig {
  provider: LLMProvider
  apiKey: string
  /** Resolved base URL (override or catalogue default). */
  baseUrl?: string
  /** Completion deadline override for OpenAI-compatible providers. */
  timeoutSeconds?: number
  /** Sampling temperature (OpenAI-compatible only). */
  temperature: number
  /** Fallback output ceiling when a request doesn't supply its own. */
  maxTokensFallback: number
  /** Max retries for transient HTTP errors (defaults to 2). */
  maxRetries?: number
  /** Base backoff delay in ms for retries (defaults to 500; overridable in tests). */
  retryBaseDelayMs?: number
}

export interface LLMUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
}

export interface LLMResponse {
  text: string
  usage: LLMUsage
  /** False when a provider omitted token counts; zeros are not evidence of zero spend. */
  usageReported?: boolean
  model: string
  /**
   * Why generation stopped (e.g. 'end_turn', 'max_tokens', 'refusal' for
   * Anthropic; 'stop', 'length' for OpenAI-compatible). Surfaced so agents can
   * diagnose truncation when parsing yields nothing.
   */
  stopReason?: string
}

/** Provider-agnostic client used by all agents. */
export interface LLMClient {
  complete(req: LLMRequest): Promise<LLMResponse>
  /** Optional direct ModelRef call (implemented by LlmRouter). */
  completeWithModel?(ref: ModelRef, req: Omit<ModelRequest, 'model'>): Promise<LLMResponse>
  /**
   * A cheap health/connectivity check. The router resolves the model itself, so
   * `model` is optional at the interface boundary; concrete clients require one.
   */
  ping(model?: string): Promise<string>
}
