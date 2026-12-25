/**
 * The Home engine's model port, backed by the app's configured provider.
 *
 * The engine talks to models through its own `ProviderAdapter` port
 * (`@co-think/contracts`): structured planning / next-action / summary inputs
 * in, validated proposals out, plus a progress stream. SelfImpulse already
 * owns one provider client (`backend/provider.ts`) with its endpoint
 * resolution, failover, air-gap guard and sensitivity routing; this adapter is
 * the thin translation between the two, so the engine spends the same key
 * through the same one place the main agent does.
 *
 * Nothing here is a second provider stack:
 * - no HTTP of its own, no credentials of its own, no retry policy of its own;
 * - the outbound guards run before every call (air gap + sensitivity), and the
 *   underlying provider re-checks them per failover candidate;
 * - cancellation is the engine's AbortSignal, bounded by a wall-clock cap;
 * - failures are typed `CoWorkError`s, never raw strings.
 *
 * Secrets never appear here: the provider client holds the key, and the
 * messages built from engine inputs carry only prompt text.
 */

import {
  ActionProposalSchema,
  CoWorkError,
  DEFAULT_CAPABILITY_MATRIX,
  extractJsonObject,
  parseActionProposalJson,
  PlanGenerationSchema,
  sanitizeText,
  toCoWorkError,
  type ActionInput,
  type ActionProposalResult,
  type ContextSummary,
  type ErrorCode,
  type ModelConfig,
  type ModelRequestMeta,
  type PlanProposal,
  type PlanningInput,
  type ProviderAdapter,
  type ProviderCapabilityMatrix,
  type StreamChunk,
  type SummaryInput,
  type UsageReport
} from '@co-think/contracts'
import { buildActionPrompt, buildPlanPrompt, buildSummaryPrompt, parsePlanJson, redactPrompt } from '@co-think/providers'
import { assertAirGapAllowed } from '../airGap'
import {
  assertSensitivityRoute,
  isLocalEndpoint,
  joinWireMessageText,
  type SensitivityDecider
} from '../backend/sensitivityGate'
import type { ProviderEvent, StreamOptions, WireMessage } from '../backend/provider'

/** The slice of the app provider this adapter needs (structurally `Provider`). */
export interface ChatStreamer {
  stream(messages: WireMessage[], options?: StreamOptions): AsyncGenerator<ProviderEvent, void, unknown>
}

export interface SelfImpulseAdapterOptions {
  /** The app's configured provider client (one key, one failover path). */
  readonly chat: ChatStreamer
  /** Endpoint the provider will reach; the air-gap and locality guards use it. */
  readonly baseUrl?: string
  /** Wire family of the configured provider, named in guard messages. */
  readonly providerKind?: 'anthropic' | 'openai'
  /** Sensitivity router, or null when unavailable (pure assessment fallback). */
  readonly sensitivityRouter?: SensitivityDecider | null
  /** Why the router is null, when known; carried into the fallback warning. */
  readonly sensitivityRouterError?: unknown
  /** Per-call wall clock cap; the engine config's timeout is bounded by it. */
  readonly timeoutMs?: number
  readonly now?: () => number
}

const DEFAULT_CALL_TIMEOUT_MS = 120_000
const MAX_CALL_TIMEOUT_MS = 300_000

/** A wall-clock cap that is always positive and never unbounded. */
export function boundedCallTimeout(configured?: number, ceiling?: number): number {
  const cap =
    typeof ceiling === 'number' && Number.isFinite(ceiling) && ceiling > 0
      ? Math.min(Math.floor(ceiling), MAX_CALL_TIMEOUT_MS)
      : MAX_CALL_TIMEOUT_MS
  const raw = configured ?? DEFAULT_CALL_TIMEOUT_MS
  if (!Number.isFinite(raw) || raw <= 0) return Math.min(DEFAULT_CALL_TIMEOUT_MS, cap)
  return Math.min(Math.max(1, Math.floor(raw)), cap)
}

function tokenCount(usage: Record<string, number>, ...keys: string[]): number {
  for (const key of keys) {
    const value = usage[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value)
  }
  return 0
}

/** Map a provider failure onto the engine's typed error taxonomy. */
export function classifyProviderFailure(message: string): ErrorCode {
  if (/\b(401|403)\b|unauthori[sz]ed|invalid api key|authentication|permission denied/i.test(message)) {
    return 'provider/auth-failed'
  }
  if (/\b(402|429)\b|rate limit|quota|credits|overloaded|temporarily unavailable/i.test(message)) {
    return 'provider/overloaded'
  }
  if (/timeout|timed out|etimedout/i.test(message)) return 'common/timeout'
  if (/abort/i.test(message)) return 'common/cancelled'
  return 'provider/request-failed'
}

/**
 * Normalize whatever the stream threw into a typed, secret-free error.
 * Cancellation and the wall-clock cap are told apart by which signal fired,
 * so a hung endpoint reads as a timeout and a user stop reads as cancelled.
 */
export function typedProviderError(
  error: unknown,
  signals: { user: AbortSignal; timeout: AbortSignal }
): CoWorkError {
  if (error instanceof CoWorkError) return error
  if (signals.user.aborted) {
    return new CoWorkError({
      code: 'common/cancelled',
      message: 'model call cancelled',
      userSafeMessage: 'The model call was cancelled.'
    })
  }
  if (signals.timeout.aborted) {
    return new CoWorkError({
      code: 'common/timeout',
      message: 'model call exceeded its wall clock cap',
      userSafeMessage: 'The model request timed out.'
    })
  }
  const message = sanitizeText(error instanceof Error ? error.message : String(error)).slice(0, 500)
  return new CoWorkError({ code: classifyProviderFailure(message), message, cause: error })
}

/**
 * The engine's model port over SelfImpulse's provider. Construct one per
 * booted engine and register it on the engine gateway; it holds the provider
 * client for the process lifetime.
 */
export class SelfImpulseProviderAdapter implements ProviderAdapter {
  readonly id = 'openai-compatible' as const
  readonly capabilities: ProviderCapabilityMatrix = DEFAULT_CAPABILITY_MATRIX['openai-compatible']
  private readonly options: SelfImpulseAdapterOptions
  private readonly now: () => number

  constructor(options: SelfImpulseAdapterOptions) {
    this.options = options
    this.now = options.now ?? Date.now
  }

  async plan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): Promise<PlanProposal> {
    const prompt = redactPrompt(buildPlanPrompt(input), config.dataPolicy.redactionLevel)
    const { text } = await this.completePrompt(prompt, meta, config)
    const plan = parsePlanJson(text)
    return {
      plan,
      rationaleSummary: plan.steps.map((step) => step.title).join(' → '),
      rawText: text
    }
  }

  async nextAction(input: ActionInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ActionProposalResult> {
    const prompt = redactPrompt(buildActionPrompt(input), config.dataPolicy.redactionLevel)
    const { text } = await this.completePrompt(prompt, meta, config)
    const parsed = parseActionProposalJson(extractJsonObject(text) ?? text)
    if (!parsed.ok) {
      throw new CoWorkError({
        code: 'provider/schema-violation',
        message: `action proposal failed schema: ${parsed.issues.join('; ')}`.slice(0, 500),
        userSafeMessage: 'The model returned an action in an unexpected format. It was rejected.'
      })
    }
    const check = ActionProposalSchema.safeParse(parsed.proposal)
    if (!check.success) {
      throw new CoWorkError({
        code: 'provider/schema-violation',
        message: 'action proposal revalidation failed',
        userSafeMessage: 'The model returned an action in an unexpected format. It was rejected.'
      })
    }
    return { proposal: check.data, rawText: text }
  }

  async summarize(input: SummaryInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ContextSummary> {
    const prompt = redactPrompt(buildSummaryPrompt(input), config.dataPolicy.redactionLevel)
    const { text } = await this.completePrompt(prompt, meta, config)
    return {
      text,
      preservedSourceIds: input.items.map((item) => item.id),
      tokenEstimate: Math.ceil(text.length / 4)
    }
  }

  async *streamPlan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): AsyncIterable<StreamChunk> {
    const prompt = redactPrompt(buildPlanPrompt(input), config.dataPolicy.redactionLevel)
    const started = this.now()
    let text = ''
    let inputTokens = 0
    let outputTokens = 0
    try {
      for await (const event of this.streamPrompt(prompt, meta, config)) {
        if (event.type === 'text') {
          text += event.delta
          yield { type: 'text', text: event.delta }
        } else if (event.type === 'usage') {
          inputTokens = tokenCount(event.usage, 'prompt_tokens', 'input_tokens')
          outputTokens = tokenCount(event.usage, 'completion_tokens', 'output_tokens')
          yield {
            type: 'usage',
            report: this.usageReport(meta, config, inputTokens, outputTokens, this.now() - started)
          }
        }
        // thinking / tool events are not part of the Home port: the
        // engine's proposals are parsed from the COMPLETE text JSON.
      }
    } catch (error) {
      // `streamPrompt` already maps provider faults onto the typed taxonomy;
      // this keeps anything raised while consuming the stream honest too.
      const typed = toCoWorkError(error, 'provider/request-failed')
      yield { type: 'error', errorCode: typed.code, message: typed.userSafeMessage }
      return
    }
    // Only the complete text may be validated into a proposal - never a
    // partial prefix from mid-stream.
    if (text.trim().length > 0) {
      try {
        PlanGenerationSchema.parse(JSON.parse(extractJsonObject(text) ?? text))
      } catch {
        yield {
          type: 'error',
          errorCode: 'provider/schema-violation',
          message: 'streamed plan failed schema validation'
        }
      }
    }
    yield { type: 'done' }
  }

  estimateCostMicros(_model: string, _inputTokens: number, _outputTokens: number): number | null {
    // The app's configured model is arbitrary; a price table would invent a
    // cost. The engine records the provider's token counts and marks the cost
    // unknown instead.
    return null
  }

  /* ---------------------------------------------------------------- *
   * Internals
   * ---------------------------------------------------------------- */

  private async completePrompt(
    prompt: { system: string; user: string },
    meta: ModelRequestMeta,
    config: ModelConfig
  ): Promise<{ text: string }> {
    let text = ''
    for await (const event of this.streamPrompt(prompt, meta, config)) {
      if (event.type === 'text') text += event.delta
    }
    return { text }
  }

  /**
   * The one outbound path: guards, cancellation + wall-clock cap, provider
   * stream. Every port method above funnels through here.
   */
  private async *streamPrompt(
    prompt: { system: string; user: string },
    meta: ModelRequestMeta,
    config: ModelConfig
  ): AsyncGenerator<ProviderEvent, void, unknown> {
    if (meta.signal.aborted) {
      throw new CoWorkError({
        code: 'common/cancelled',
        message: 'model call cancelled before it started',
        userSafeMessage: 'The model call was cancelled.'
      })
    }
    const messages: WireMessage[] = [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user }
    ]
    this.assertOutboundAllowed(messages)
    const timeout = AbortSignal.timeout(boundedCallTimeout(config.timeoutMs, this.options.timeoutMs))
    const signal = AbortSignal.any([meta.signal, timeout])
    try {
      yield* this.options.chat.stream(messages, {
        signal,
        maxTokens: Math.min(meta.maxOutputTokens, config.maxOutputTokens),
        temperature: config.temperature ?? undefined
      })
    } catch (error) {
      throw typedProviderError(error, { user: meta.signal, timeout })
    }
  }

  /**
   * The same outbound guards the app applies to model calls: Air-Gapped
   * Sovereign Mode first, then sensitivity routing against the configured
   * endpoint's locality. Both refusals are typed as policy blocks so the run
   * loop reports them as refusals rather than transient provider faults.
   * `Provider.streamWith` re-checks per failover candidate.
   */
  private assertOutboundAllowed(messages: readonly WireMessage[]): void {
    try {
      assertAirGapAllowed(this.options.baseUrl, this.options.providerKind)
      assertSensitivityRoute(joinWireMessageText(messages), {
        isLocal: isLocalEndpoint(this.options.baseUrl),
        router: this.options.sensitivityRouter ?? null,
        routerError: this.options.sensitivityRouterError
      })
    } catch (error) {
      const message = sanitizeText(error instanceof Error ? error.message : String(error)).slice(0, 500)
      throw new CoWorkError({
        code: 'provider/policy-blocked',
        message,
        userSafeMessage: message
      })
    }
  }

  private usageReport(
    meta: ModelRequestMeta,
    config: ModelConfig,
    inputTokens: number,
    outputTokens: number,
    durationMs: number
  ): UsageReport {
    return {
      provider: this.id,
      model: config.model,
      purpose: meta.purpose,
      inputTokens,
      outputTokens,
      estimatedCostMicros: this.estimateCostMicros(config.model, inputTokens, outputTokens),
      isEstimate: true,
      durationMs,
      rawReport: null
    }
  }
}
