/**
 * OpenAI-compatible provider client with SSE streaming, tool calling and
 * automatic failover between the providers that hold credentials.
 */

import { isClientTimeout, isTransientMessage, retryDelayMs } from '../retry'
import { readJsonLimited } from '../util'
import { assertAirGapAllowed } from '../airGap'
import {
  assertSensitivityRoute,
  isLocalEndpoint,
  joinWireMessageText,
  type SensitivityDecider
} from './sensitivityGate'

/**
 * Bounded retry of a request that died before producing output. These are the
 * same bounds the rest of the app uses, so a provider blip is one bounded wait
 * rather than a failed turn the person has to start again.
 */
const DEFAULT_TRANSIENT_RETRIES = 3
const DEFAULT_TRANSIENT_RETRY_BASE_MS = 1_000
const TRANSIENT_RETRY_MAX_MS = 30_000

/** Sleep that gives up the moment the run is cancelled. */
function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error('aborted'))
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined
  const trimmed = header.trim()
  if (!trimmed) return undefined
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const ms = Math.round(Number(trimmed) * 1000)
    return Number.isFinite(ms) && ms >= 0 ? ms : undefined
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now())
  }
  return undefined
}

function httpErrorWithRetryAfter(status: number, text: string, retryAfter: string | null): Error {
  const err = new Error(`provider ${status}: ${text}`) as Error & { retryAfterMs?: number }
  const retryAfterMs = parseRetryAfterMs(retryAfter)
  if (retryAfterMs !== undefined) err.retryAfterMs = retryAfterMs
  return err
}

export interface ProviderDefinition {
  id: string
  name: string
  baseUrl: string
  apiKeyEnv: string[]
  defaultModel: string
  extraHeaders?: Record<string, string>
  note?: string
}

export interface AvailableProvider extends ProviderDefinition {
  hasKey: boolean
  keyEnv: string | null
  available: boolean
}

export interface ResolvedProviderConfig {
  providerId: string
  baseUrl: string
  apiKey: string
  model: string
  kind?: 'anthropic' | 'openai'
}

export interface ProviderSettings {
  providerId?: string
  baseUrl?: string
  apiKey?: string
  model?: string
  kind?: 'anthropic' | 'openai'
  extraHeaders?: Record<string, string>
  requestTimeoutMs?: number
  /** Retries of a request that failed before producing output. */
  transientRetries?: number
  transientRetryBaseMs?: number
  [key: string]: unknown
}

export interface ProviderAttempt {
  providerId: string
  baseUrl: string
  model: string
  apiKey?: string
}

/** An OpenAI-style function tool spec. */
export interface ProviderToolSpec {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: object
  }
}

export interface StreamOptions {
  tools?: ProviderToolSpec[]
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
}

export type ProviderEvent =
  | { type: 'text'; delta: string }
  | {
      type: 'tool_call'
      index: number
      id: string
      name: string
      args: string
      thoughtSignature?: string
    }
  | { type: 'tool_delta'; index: number; args: string }
  /**
   * Reasoning trace streamed by thinking endpoints (deepseek-reasoner sends it
   * as `reasoning_content`). Consumers that do not render a thinking surface
   * simply ignore it, so this stays additive to every provider path.
   */
  | { type: 'thinking'; delta: string }
  | { type: 'usage'; usage: Record<string, number> }
  | { type: 'done' }

export interface WireMessage {
  role: string
  content: string | null
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
    /** Google-only; see `ToolCall.thoughtSignature`. */
    extra_content?: { google?: { thought_signature?: string } }
  }>
  tool_call_id?: string
  [key: string]: unknown
}

/**
 * Gemini 3 rejects any replay that contains an unsigned function call, so a
 * transcript written before signatures were stored would fail on every later
 * turn. Signed calls are kept; unsigned ones and their tool results are
 * dropped, which loses that step's context but keeps the task usable.
 */
export function dropUnsignedToolTurns(messages: WireMessage[]): WireMessage[] {
  const dropped = new Set<string>()
  const out: WireMessage[] = []
  for (const message of messages) {
    if (message.role === 'assistant' && message.tool_calls?.length) {
      const signed = message.tool_calls.filter(
        (call) => call.extra_content?.google?.thought_signature
      )
      if (signed.length !== message.tool_calls.length) {
        for (const call of message.tool_calls) {
          if (!call.extra_content?.google?.thought_signature) dropped.add(call.id)
        }
        if (signed.length) out.push({ ...message, tool_calls: signed })
        continue
      }
    }
    if (message.role === 'tool' && message.tool_call_id && dropped.has(message.tool_call_id)) {
      continue
    }
    out.push(message)
  }
  return out
}

function readEnvConfig(): { baseUrl: string; apiKey: string; model: string } {
  const base = process.env.OPENAI_BASE_URL || process.env.OPENAI_API_BASE || ''
  const key = process.env.OPENAI_API_KEY || ''
  const model = process.env.OPENAI_MODEL || ''
  return { baseUrl: base.replace(/\/+$/, ''), apiKey: key, model }
}

/**
 * Credentials are endpoint-bound. A provider edit must not silently reuse a
 * stored key against a new origin, path or query (including an environment
 * fallback).
 */
export function sameProviderEndpoint(left?: string, right?: string): boolean {
  const normalize = (value?: string): string => {
    const raw = value?.trim() ?? ''
    if (!raw) return ''
    try {
      const url = new URL(raw)
      /* The fragment never reaches the server, so it is not part of the
       * identity. The query is: `?api-version=` routes to a different
       * deployment on the same host. */
      url.hash = ''
      return `${url.origin.toLowerCase()}${url.pathname.replace(/\/+$/, '')}${url.search}`
    } catch {
      return raw.replace(/\/+$/, '')
    }
  }
  return normalize(left) === normalize(right)
}

/**
 * Providers the backend can talk to out of the box. Each is OpenAI-compatible,
 * so one client implementation covers them all.
 */
export const BUILTIN_PROVIDERS: ProviderDefinition[] = [
  {
    id: 'subscription',
    name: 'Subscription Account',
    baseUrl: 'https://api.githubcopilot.com',
    apiKeyEnv: [],
    defaultModel: 'gpt-4o',
    extraHeaders: { 'Copilot-Integration-Id': 'knight', 'Editor-Version': 'vscode/1.95.0' },
    note: 'Uses the token from your own account.'
  },
  {
    id: 'gemini',
    name: 'Cloud Provider',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKeyEnv: ['GEMINI_API_KEY_1', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'GEMINI_API_KEY'],
    defaultModel: 'models/gemini-2.5-flash'
  },
  {
    id: 'mistral',
    name: 'Fast Cloud Provider',
    baseUrl: 'https://api.mistral.ai/v1',
    apiKeyEnv: ['MISTRAL_API_KEY_3', 'MISTRAL_API_KEY_1', 'MISTRAL_API_KEY'],
    defaultModel: 'codestral-2508'
  },
  {
    id: 'cohere',
    name: 'Enterprise Cloud',
    baseUrl: 'https://api.cohere.com/compatibility/v1',
    apiKeyEnv: ['COHERE_API_KEY', 'COHERE_API_KEY_2'],
    defaultModel: 'command-a-03-2025'
  },
  {
    id: 'cerebras',
    name: 'Accelerated Cloud',
    baseUrl: 'https://api.cerebras.ai/v1',
    apiKeyEnv: ['CEREBRAS_API_KEY_2', 'CEREBRAS_API_KEY_5', 'CEREBRAS_API_KEY'],
    defaultModel: 'gpt-oss-120b'
  },
  {
    id: 'deepseek',
    name: 'Backbone Endpoint',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnv: ['DEEPSEEK_API_KEY'],
    defaultModel: 'deepseek-chat'
  },
  {
    id: 'openai',
    name: 'Environment Endpoint',
    baseUrl: '',
    apiKeyEnv: ['OPENAI_API_KEY'],
    defaultModel: ''
  }
]

function keyFor(provider: ProviderDefinition): { key: string; env: string | null } {
  for (const env of provider.apiKeyEnv || []) {
    if (process.env[env]) return { key: process.env[env] as string, env }
  }
  return { key: '', env: null }
}

export function availableProviders(): AvailableProvider[] {
  return BUILTIN_PROVIDERS.map((provider) => {
    const { key, env } = keyFor(provider)
    return {
      ...provider,
      hasKey: Boolean(key),
      keyEnv: env,
      // SubscriptionAccount's key comes from the user's GitHub token, not an env var.
      available: provider.id === 'subscription' ? true : Boolean(key) || !provider.apiKeyEnv?.length
    }
  })
}

/** Pick the provider configuration to use, honouring explicit user settings first. */
export function resolveConfig(settings: ProviderSettings = {}): ResolvedProviderConfig {
  if (settings.baseUrl) {
    const env = readEnvConfig()
    return {
      providerId: settings.providerId || 'custom',
      baseUrl: settings.baseUrl.replace(/\/+$/, ''),
      apiKey: settings.apiKey || (sameProviderEndpoint(settings.baseUrl, env.baseUrl) ? env.apiKey : ''),
      model: settings.model || env.model || '',
      kind: settings.kind
    }
  }
  const list = availableProviders()
  const preferred = list.find((p) => p.id === settings.providerId && p.available)
  const chosen = preferred || list.find((p) => p.available)
  if (!chosen) {
    const env = readEnvConfig()
    return {
      providerId: 'openai',
      baseUrl: env.baseUrl,
      apiKey: env.apiKey,
      model: env.model,
      kind: settings.kind
    }
  }
  const { key } = keyFor(chosen)
  return {
    providerId: chosen.id,
    baseUrl: chosen.baseUrl,
    apiKey: key,
    model: settings.model || chosen.defaultModel,
    kind: settings.kind
  }
}

export interface TierConfig {
  thinking: boolean
  effort: string | null
  visibility: boolean
  context: number
  multiplier: string
}

export const DEFAULT_TIER_CONFIG: Record<string, TierConfig> = {
  auto: { thinking: false, effort: null, visibility: true, context: 200000, multiplier: '1x' },
  swift: { thinking: false, effort: null, visibility: true, context: 200000, multiplier: '0.5x' },
  balanced: { thinking: false, effort: null, visibility: true, context: 400000, multiplier: '1x' },
  deep: { thinking: true, effort: 'high', visibility: true, context: 1000000, multiplier: '2x' },
  agentic: { thinking: true, effort: 'maximum', visibility: true, context: 1000000, multiplier: '1.5x' },
  lean: { thinking: false, effort: null, visibility: true, context: 128000, multiplier: '0.25x' }
}

export interface ModelTier {
  id: string
  name: string
  desc: string
  env: string[]
}

export const MODEL_TIERS: ModelTier[] = [
  {
    id: 'auto',
    name: 'Auto',
    desc: 'Picks the tier that fits the task and the credits you have left.',
    env: ['OPENAI_MODEL']
  },
  {
    id: 'swift',
    name: 'Swift',
    desc: 'Short answers, fewest tokens, nothing wasted on deliberation.',
    env: ['SELFIMPULSE_FAST_MODEL', 'SELFIMPULSE_FAST_MODEL']
  },
  {
    id: 'balanced',
    name: 'Balanced',
    desc: 'The everyday tier: capable, but not spending credits on extra thinking.',
    env: ['SELFIMPULSE_BALANCED_MODEL', 'SELFIMPULSE_BALANCED_MODEL']
  },
  {
    id: 'deep',
    name: 'Deep',
    desc: 'Reasons before answering. Use it when the answer has to be right.',
    env: ['SELFIMPULSE_ULTIMATE_MODEL', 'SELFIMPULSE_ULTIMATE_MODEL']
  },
  {
    id: 'agentic',
    name: 'Agentic',
    desc: 'Maximum reasoning depth, for the tasks that need the whole budget.',
    env: ['SELFIMPULSE_CANTUS_MODEL', 'SELFIMPULSE_CANTUS_MODEL']
  },
  {
    id: 'lean',
    name: 'Lean',
    desc: 'The cheapest thing that still finishes the job.',
    env: ['SELFIMPULSE_EFFICIENT_MODEL', 'SELFIMPULSE_EFFICIENT_MODEL']
  }
]

export const THINKING_EFFORTS = ['low', 'medium', 'high', 'extra-high', 'maximum']

export function tierModel(tier: ModelTier, fallbackModel: string): string {
  for (const env of tier.env || []) {
    if (process.env[env]) return process.env[env] as string
  }
  return fallbackModel
}

export class Provider {
  settings: ProviderSettings
  lastUsed: string | null = null
  onAttempt: ((cfg: ProviderAttempt) => void) | undefined
  /** Observer for the bounded same-endpoint retries below. Never awaited. */
  onRetry:
    | ((info: { attempt: number; delayMs: number; providerId: string; error: string }) => void)
    | undefined

  constructor(settings: ProviderSettings) {
    this.settings = settings
  }

  config(): ResolvedProviderConfig {
    const resolved = resolveConfig(this.settings)
    return {
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      model: resolved.model,
      providerId: resolved.providerId,
      kind: resolved.kind
    }
  }

  /**
   * Ordered list of endpoints to try. The configured one first, then every other
   * provider whose credentials are present — so a rate-limited or out-of-credit
   * provider degrades into the next working one instead of failing the run.
   */
  candidates(): ResolvedProviderConfig[] {
    const primary = this.config()
    const out: ResolvedProviderConfig[] = []
    /* The configured endpoint is tried first whether or not it has a key. A
     * keyless endpoint is the normal case for a local server (Ollama, LM Studio,
     * vLLM), and requiring a key here meant that on a machine with any other
     * provider's credentials in the environment the person's own endpoint was
     * never called at all — the run silently went to a different vendor. */
    if (primary.baseUrl) out.push(primary)
    for (const provider of availableProviders()) {
      if (provider.id === primary.providerId) continue
      const { key } = keyFor(provider)
      if (!provider.baseUrl || !key) continue
      out.push({
        providerId: provider.id,
        baseUrl: provider.baseUrl,
        apiKey: key,
        model: provider.defaultModel,
        kind: 'openai'
      })
    }
    if (!out.length && primary.baseUrl) out.push(primary)
    return out
  }

  headers(cfg: ResolvedProviderConfig): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      ...(this.settings.extraHeaders || {})
    }
  }

  async listModels(): Promise<Array<{ id: string; label: string }>> {
    const cfg = this.config()
    if (!cfg.baseUrl) throw new Error('No provider base URL configured')
    const res = await fetch(`${cfg.baseUrl}/models`, { headers: this.headers(cfg) })
    if (!res.ok) {
      throw new Error(`models request failed: ${res.status} ${(await res.text()).slice(0, 200)}`)
    }
    const json = await readJsonLimited<{
      data?: Array<{ id?: string; name?: string }>
      models?: Array<{ id?: string; name?: string }>
    }>(res, 2_000_000)
    return (json.data || json.models || []).slice(0, 500).map((model) => ({
      id: model.id || model.name || '',
      label: model.id || model.name || ''
    }))
  }

  /**
   * Streams a chat completion. Yields events:
   *   { type: "text", delta }
   *   { type: "tool_call", index, id, name, args }
   *   { type: "tool_delta", index, args }
   *   { type: "usage", usage }
   *   { type: "done" }
   */
  async *stream(
    messages: WireMessage[],
    options: StreamOptions = {}
  ): AsyncGenerator<ProviderEvent, void, unknown> {
    const candidates = this.candidates()
    if (!candidates.length) {
      throw new Error('No provider is configured and no API key was found in the environment')
    }

    const retries = Math.max(0, Math.floor(this.settings.transientRetries ?? DEFAULT_TRANSIENT_RETRIES))
    const baseDelay = Math.max(0, this.settings.transientRetryBaseMs ?? DEFAULT_TRANSIENT_RETRY_BASE_MS)

    let lastError: Error | null = null
    for (const cfg of candidates) {
      let failover = false
      /* A request that died before the world changed is safe to repeat, so the
       * endpoint is retried on the same terms as the rest of the app: bounded
       * attempts, bounded backoff, abortable. A request that already produced
       * output is never repeated, here or anywhere else. */
      for (let attempt = 1; ; attempt += 1) {
        let yielded = false
        try {
          this.onAttempt?.(cfg)
          yield* this.streamWith(
            cfg.model ? cfg : { ...cfg, model: candidates[0].model },
            messages,
            {
              ...options,
              onFirst: () => {
                yielded = true
              }
            }
          )
          this.lastUsed = cfg.providerId
          return
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error))
          // Nothing may be repeated once the stream has produced output: a
          // second attempt would duplicate the text the person already saw.
          if (yielded || options.signal?.aborted) break
          if (attempt <= retries && isTransientMessage(lastError.message) && !isClientTimeout(lastError)) {
            const hinted = (lastError as Error & { retryAfterMs?: number }).retryAfterMs
            const computedDelay = retryDelayMs(attempt, {
              initialDelayMs: baseDelay,
              maxDelayMs: TRANSIENT_RETRY_MAX_MS,
              multiplier: 2,
              // Retry timing is observable behaviour; keep it deterministic.
              jitter: 0
            })
            const delayMs =
              typeof hinted === 'number' && Number.isFinite(hinted)
                ? Math.min(TRANSIENT_RETRY_MAX_MS, Math.max(0, hinted))
                : computedDelay
            this.onRetry?.({
              attempt,
              delayMs,
              providerId: cfg.providerId,
              error: lastError.message
            })
            await sleepWithSignal(delayMs, options.signal)
            continue
          }
          // Out of retries, or a fault not worth repeating. Only an endpoint
          // that refused on grounds hands the turn to a different vendor.
          failover = Provider.retriable(lastError)
          break
        }
      }
      if (!failover) break
    }
    throw lastError || new Error('provider failed')
  }

  /**
   * Whether to try a *different* endpoint after this one refused.
   *
   * Deliberately narrower than the retry predicate above. A local network fault
   * will probably affect every endpoint, and moving a person's prompt to another
   * vendor because their own server was briefly unreachable is not a decision the
   * failover should make on its own. This stays about the endpoint's answer: out
   * of credit, rate limited, or a server-side fault.
   */
  static retriable(error: unknown): boolean {
    const message = String((error as { message?: string })?.message || '')
    const code = String((error as { code?: string })?.code || '')
    return (
      /\b(402|408|425|429|500|502|503|504)\b/.test(message) ||
      /quota|credits|rate limit|temporarily|overloaded|ENOTFOUND|ECONNREFUSED|ERR_NETWORK/i.test(
        `${message} ${code}`
      )
    )
  }

  private async *streamWith(
    cfg: ResolvedProviderConfig,
    messages: WireMessage[],
    options: StreamOptions & { onFirst?: () => void }
  ): AsyncGenerator<ProviderEvent, void, unknown> {
    /* Sensitivity routing, enforced here — the one method every outbound
       wire format (OpenAI-compatible, Anthropic, the Google re-ask) passes
       through, and per candidate: a failover endpoint is checked against
       its own locality rather than inheriting the primary's verdict. The
       shared router singleton is loaded the same way the dispatch seam
       loads it; if it cannot be loaded the gate falls back to the pure
       assessment (S3 blocks, anything else warns and proceeds — see
       `sensitivityGate.ts`). The router ledgers counts/bytes only; the
       joined payload text is never logged. */
    let sensitivityRouter: SensitivityDecider | null = null
    let sensitivityRouterError: unknown
    try {
      sensitivityRouter = (await import('../services/agentSystems')).sensitivityRouter
    } catch (error) {
      sensitivityRouterError = error
    }
    assertSensitivityRoute(joinWireMessageText(messages), {
      isLocal: isLocalEndpoint(cfg.baseUrl),
      router: sensitivityRouter,
      routerError: sensitivityRouterError
    })

    /* Air-Gapped Sovereign Mode, enforced on the path that actually runs turns.
       `agent/providers/index.ts` has the same check for the vision/utility
       callers, but the main turn loop reaches the model through this method, so
       without the guard here the mode was advertised and never enforced. */
    assertAirGapAllowed(cfg.baseUrl, cfg.kind)

    // Reasoning models routinely spend over a minute before the first token,
    // so the ceiling is generous and streaming keeps the UI live meanwhile.
    const timeout = AbortSignal.timeout(this.settings.requestTimeoutMs || 180000)
    const signal = options.signal
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout

    // Anthropic has its own wire format; the same event contract comes out.
    if (cfg.kind === 'anthropic') {
      const { streamAnthropic } = await import('./anthropic')
      for await (const event of streamAnthropic({
        apiKey: cfg.apiKey,
        baseUrl: cfg.baseUrl || undefined,
        model: cfg.model,
        messages,
        tools: options.tools,
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        signal: combined
      })) {
        if (event.type === 'text') options.onFirst?.()
        yield event
      }
      return
    }

    const google = /googleapis\.com/.test(cfg.baseUrl)
    const requestBody = (withTemperature: boolean) => ({
      model: cfg.model,
      messages: google ? dropUnsignedToolTurns(messages) : messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(withTemperature && options.temperature !== undefined
        ? { temperature: options.temperature }
        : {}),
      ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
      ...(options.tools && options.tools.length
        ? { tools: options.tools, tool_choice: 'auto' }
        : {})
    })
    const post = (withTemperature: boolean) =>
      fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.headers(cfg),
        body: JSON.stringify(requestBody(withTemperature)),
        signal: combined
      })

    let res = await post(true)
    if (!res.ok) {
      const text = (await res.text()).slice(0, 400)
      /* Some OpenAI-compatible endpoints pin temperature (e.g. SubQ rejects
         anything but 1). The caller's 0.2 is a preference, not a requirement:
         retry once without it instead of failing the whole turn. */
      if (res.status === 400 && options.temperature !== undefined && /temperature/i.test(text)) {
        res = await post(false)
        if (!res.ok) {
          const retryText = (await res.text()).slice(0, 400)
          throw httpErrorWithRetryAfter(res.status, retryText, res.headers?.get?.('retry-after') ?? null)
        }
      } else {
        throw httpErrorWithRetryAfter(res.status, text, res.headers?.get?.('retry-after') ?? null)
      }
    }
    if (!res.body) throw new Error('provider returned an empty body')

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let sawDone = false
    let sawFinishReason = false
    let emittedAnyDelta = false
    const toolCalls = new Map<
      number,
      { index: number; id: string; name: string; args: string; signature?: string }
    >()

    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (payload === '[DONE]') {
          sawDone = true
          continue
        }
        let json: {
          choices?: Array<{
            finish_reason?: string | null
            stop_reason?: string | null
            delta?: {
              content?: string
              /** deepseek-reasoner streams its chain of thought here. */
              reasoning_content?: string
              extra_content?: { google?: { thought_signature?: string } }
              tool_calls?: Array<{
                index?: number
                id?: string
                function?: { name?: string; arguments?: string }
                extra_content?: { google?: { thought_signature?: string } }
                thought_signature?: string
              }>
            }
          }>
          usage?: Record<string, number>
        }
        try {
          json = JSON.parse(payload)
        } catch {
          continue
        }
        const choice = json.choices?.[0]
        if (choice?.finish_reason || choice?.stop_reason) {
          sawFinishReason = true
        }
        const delta = choice?.delta
        if (delta?.content) {
          emittedAnyDelta = true
          options.onFirst?.()
          yield { type: 'text', delta: delta.content }
        }
        if (delta?.reasoning_content) {
          yield { type: 'thinking', delta: delta.reasoning_content }
        }
        if (delta?.tool_calls) {
          for (const toolCall of delta.tool_calls) {
            const index = toolCall.index ?? 0
            if (!toolCalls.has(index)) {
              toolCalls.set(index, {
                index,
                id: toolCall.id ?? '',
                name: toolCall.function?.name ?? '',
                args: ''
              })
            }
            const record = toolCalls.get(index)!
            if (toolCall.id) record.id = toolCall.id
            if (toolCall.function?.name) record.name = toolCall.function.name
            // Google has shipped the signature on the tool call, on the delta,
            // and under a flat snake_case key across API revisions. Take it
            // wherever it appears; without it Gemini 3 rejects the replay.
            const signature =
              toolCall.extra_content?.google?.thought_signature ||
              toolCall.thought_signature ||
              delta.extra_content?.google?.thought_signature
            if (signature) record.signature = signature
            if (toolCall.function?.arguments) {
              record.args += toolCall.function.arguments
              yield { type: 'tool_delta', index, args: toolCall.function.arguments }
            }
          }
        }
        if (json.usage) yield { type: 'usage', usage: json.usage }
      }
    }

    /* Gemini's streaming shape has dropped the signature in some revisions.
     * The next request cannot be replayed without it, so when a tool call came
     * back unsigned, ask once more without streaming and lift the signature
     * from that answer. Text has already been streamed, so it is not resent. */
    if (google && toolCalls.size && [...toolCalls.values()].some((call) => !call.signature)) {
      try {
        const { stream_options: _streamOptions, ...rest } = requestBody(true)
        const reaskDeadline = AbortSignal.timeout(this.settings.requestTimeoutMs || 180000)
        const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: this.headers(cfg),
          body: JSON.stringify({ ...rest, stream: false }),
          signal: options.signal
            ? AbortSignal.any([options.signal, reaskDeadline])
            : reaskDeadline
        })
        if (res.ok) {
          const json = (await res.json()) as {
            choices?: Array<{
              message?: {
                tool_calls?: Array<{
                  id?: string
                  function?: { name?: string; arguments?: string }
                  extra_content?: { google?: { thought_signature?: string } }
                  thought_signature?: string
                }>
              }
            }>
          }
          const signed = json.choices?.[0]?.message?.tool_calls ?? []
          for (const [index, record] of toolCalls) {
            const match =
              signed.find((call) => call.id && call.id === record.id) ??
              (signed.length === toolCalls.size ? signed[index] : undefined)
            if (!match) continue
            if (match.id) record.id = match.id
            if (match.function?.name) record.name = match.function.name
            if (match.function?.arguments) record.args = match.function.arguments
            const signature =
              match.extra_content?.google?.thought_signature || match.thought_signature
            if (signature) record.signature = signature
          }
        }
      } catch {
        // Keep the unsigned calls: the turn still runs, only the replay degrades.
      }
    }

    if (!sawDone && !sawFinishReason) {
      const truncated = new Error(
        'provider stream ended unexpectedly before completion (missing [DONE] sentinel)'
      ) as Error & { partialStreamed?: boolean; truncated?: boolean }
      truncated.truncated = true
      if (emittedAnyDelta) truncated.partialStreamed = true
      throw truncated
    }

    for (const call of toolCalls.values()) {
      yield {
        type: 'tool_call',
        id: call.id,
        name: call.name,
        args: call.args,
        index: call.index,
        ...(call.signature ? { thoughtSignature: call.signature } : {})
      }
    }
    yield { type: 'done' }
  }

  async complete(messages: WireMessage[], options: StreamOptions = {}): Promise<string> {
    let out = ''
    for await (const event of this.stream(messages, options)) {
      if (event.type === 'text') out += event.delta
    }
    return out
  }
}
