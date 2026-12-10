/**
 * Per-model capability registry.
 *
 * Context-window and max-output-token limits vary widely between the models a
 * user can route the agents through (Claude Opus, DeepSeek V4, …). Rather than
 * hard-coding a single ceiling, every LLM request derives its output budget
 * from the capabilities of the *specific* model that will serve it, so the
 * engine stays correct whether it is talking to a 128K-output Opus or a
 * 384K-output DeepSeek V4.
 *
 * Lives in `@shared` so the engine (clamping) and the renderer (Settings
 * display) read from a single source of truth.
 */

import type { AssistantEffort, LLMProvider } from './domain'

const EFFORT_BASIC = ['low', 'medium', 'high'] as const
const EFFORT_WITH_MAX = [...EFFORT_BASIC, 'max'] as const
const EFFORT_DEEPSEEK = ['low', 'high', 'max'] as const
const GPT_6_REASONING = /^gpt-(?:6\.2-(?:sol|astra)|6\.1-terra|6-luna)(?:-\d{4}-\d{2}-\d{2})?$/i
const GPT_REASONING = /^(?:gpt-5(?:-mini|-nano)?|o3(?:-mini)?|o4-mini)(?:-\d{4}-\d{2}-\d{2})?$/i
const CLAUDE_EFFORT = /^claude-(?:opus-(?:4-[678]|5(?:-5)?)|sonnet-(?:4-6|5(?:-5)?)|haiku-5-5|(?:fable|mythos)-5)(?:-|$)/i

/** Configurable effort levels for the provider and API used by the assistant. */
export function modelReasoningEfforts(provider: LLMProvider, model: string): readonly AssistantEffort[] {
  if (provider === 'anthropic' && CLAUDE_EFFORT.test(model)) return EFFORT_WITH_MAX
  if (provider === 'deepseek' && /^deepseek-(v4-pro|flash)$/i.test(model)) return EFFORT_DEEPSEEK
  if (provider === 'openai') {
    if (GPT_6_REASONING.test(model)) return EFFORT_WITH_MAX
    if (GPT_REASONING.test(model)) return EFFORT_BASIC
  }
  return []
}

export interface ModelCapabilities {
  /** Total context window (input + output) in tokens. */
  contextWindow: number
  /** Maximum tokens the model can emit in a single response. */
  maxOutput: number
}

interface RegistryEntry {
  /** Matched against the (case-insensitive) model id. */
  match: RegExp
  caps: ModelCapabilities
}

/**
 * Ordered most-specific first. The first entry whose pattern matches the model
 * id wins, so narrower patterns must precede broader ones.
 */
const REGISTRY: RegistryEntry[] = [
  // --- Anthropic Claude ---
  { match: /opus-4-8|opus-4\.8/i, caps: { contextWindow: 1_000_000, maxOutput: 128_000 } },
  { match: /opus-4-7|opus-4\.7/i, caps: { contextWindow: 1_000_000, maxOutput: 128_000 } },
  { match: /opus-4-6|opus-4\.6|opus-4-5|opus-4\.5/i, caps: { contextWindow: 1_000_000, maxOutput: 128_000 } },
  { match: /fable-5/i, caps: { contextWindow: 1_000_000, maxOutput: 128_000 } },
  { match: /sonnet-4-6|sonnet-4\.6|sonnet-4-5|sonnet-4\.5/i, caps: { contextWindow: 1_000_000, maxOutput: 64_000 } },
  { match: /haiku-4-5|haiku-4\.5/i, caps: { contextWindow: 200_000, maxOutput: 64_000 } },

  // --- DeepSeek V4 (V4-Pro and V4-Flash share the same window/output) ---
  { match: /deepseek.*v4|deepseek-(pro|flash)|v4-(pro|flash)/i, caps: { contextWindow: 1_000_000, maxOutput: 384_000 } },
  // Any other DeepSeek id falls back to the V4 envelope (the family the engine targets).
  { match: /deepseek/i, caps: { contextWindow: 1_000_000, maxOutput: 384_000 } },

  // --- OpenAI / GPT / o-series (including Zhongkeyu gateway aliases such as gpt-6.2-sol) ---
  { match: /gpt-6|gpt-5|o3|o4/i, caps: { contextWindow: 400_000, maxOutput: 65_536 } },
  { match: /gpt-4\.1|gpt-4o|o1/i, caps: { contextWindow: 200_000, maxOutput: 32_768 } },

  // --- Google Gemini ---
  { match: /gemini/i, caps: { contextWindow: 1_000_000, maxOutput: 65_536 } },

  // --- Qwen / GLM / Kimi / MiniMax ---
  { match: /qwen3|glm-5|glm-4\.5|kimi-k2|minimax/i, caps: { contextWindow: 256_000, maxOutput: 32_768 } }
]

/**
 * Conservative fallback for an unrecognised model id — small enough to be safe
 * on almost any provider, large enough not to truncate a single review.
 */
export const DEFAULT_CAPABILITIES: ModelCapabilities = {
  contextWindow: 200_000,
  maxOutput: 8_192
}

/** Resolve the capabilities for a model id (falls back to a safe default). */
export function modelCapabilities(modelId: string | undefined): ModelCapabilities {
  const id = (modelId ?? '').trim()
  if (id) {
    for (const entry of REGISTRY) {
      if (entry.match.test(id)) return entry.caps
    }
  }
  return DEFAULT_CAPABILITIES
}

/**
 * Clamp a desired output-token budget to what the model can actually emit.
 * A non-finite / non-positive `desired` falls back to the model's full ceiling.
 */
export function resolveMaxOutputTokens(modelId: string | undefined, desired: number): number {
  const cap = modelCapabilities(modelId).maxOutput
  const want = Number.isFinite(desired) && desired > 0 ? Math.floor(desired) : cap
  return Math.min(want, cap)
}
