import type { LLMRequest, LLMResponse } from '../llm'

export class RequestBudgetExceeded extends Error {
  constructor() {
    super('Token budget cannot accommodate this model request; no request was sent')
    this.name = 'RequestBudgetExceeded'
  }
}

/** Conservative approximation, not a provider tokenizer. Count UTF-8 bytes plus
 * framing allowance rather than English chars/4, including non-Latin prompts. */
export function estimateInputTokens(req: LLMRequest): number {
  const nonempty = req.messages?.filter((turn) => turn.content.trim().length > 0) ?? []
  const turns = nonempty.length ? nonempty : [{ content: req.prompt }]
  return Buffer.byteLength(req.system, 'utf8') + turns.reduce(
    (n, turn) => n + Buffer.byteLength(turn.content, 'utf8') + 16, 64)
}

export function reportedBudgetTokens(response: LLMResponse, provider: string): number | undefined {
  const usage = response.usage
  if (response.usageReported === false || !usage) return undefined
  const counts = [usage.inputTokens, usage.outputTokens]
  if (provider === 'anthropic') counts.push(usage.cacheReadTokens ?? 0, usage.cacheCreationTokens ?? 0)
  // Anthropic's cached inputs are separate; OpenAI-compatible cached inputs
  // are already included in prompt_tokens.
  if (!counts.every((n) => Number.isFinite(n) && n >= 0)) return undefined
  return Math.ceil(counts.reduce((sum, n) => sum + n, 0))
}
