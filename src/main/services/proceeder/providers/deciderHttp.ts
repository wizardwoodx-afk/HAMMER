/**
 * HTTP decider (`DeciderPort`): non-streaming YES/NO judge over the planner
 * vendors' minimal request shapes. Fail-closed per core contract: any
 * network failure, timeout, HTTP error, missing key, or non-YES/NO answer
 * throws, and the engine stops.
 */
import {
  ProceedError,
  parseModelRef,
  type DeciderPort,
  type ScreenFrame,
  type SecretResolver
} from '@shared/proceeder/core'
import {
  abortErrorFor,
  combineAbortSignals,
  extractMessageText,
  frameToBase64,
  frameToDataUrl,
  normalizeBaseUrl,
  providerEventError,
  readResponseBodyText,
  resolveVendorSecret,
  scrubSecret,
  throwIfAborted,
  DEFAULT_PLANNER_BASE_URLS
} from './httpPlanner'
import {
  CLI_EXECUTABLE,
  CLI_PLANNER_ALIASES,
  CLI_PLANNER_DEFAULT_MODEL,
  CLI_PLANNER_VENDOR,
  cliExecArgs,
  createCliPlanner,
  type CliPlannerDeps
} from './cliPlanner'

export type DeciderVendor = 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'local' | 'cli' | 'demo'

export const SUPPORTED_DECIDER_VENDORS = [
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'local',
  'cli',
  'demo'
] as const

const VENDOR_ALIASES: Record<string, DeciderVendor> = {
  openai: 'openai',
  anthropic: 'anthropic',
  claude: 'anthropic',
  gemini: 'gemini',
  google: 'gemini',
  openrouter: 'openrouter',
  local: 'local',
  ollama: 'local',
  lmstudio: 'local',
  'lm-studio': 'local',
  'openai-compatible': 'local',
  // Canonical `cli` plus every persisted legacy spelling of the external CLI.
  ...CLI_PLANNER_ALIASES,
  demo: 'demo'
}

const DEFAULT_MODELS: Record<DeciderVendor, string> = {
  openai: 'gpt-5',
  anthropic: 'claude-sonnet-4-5',
  gemini: 'gemini-2.5-flash',
  openrouter: 'openai/gpt-4o-mini',
  local: 'llama3.1',
  cli: CLI_PLANNER_DEFAULT_MODEL,
  demo: 'scripted'
}

const KEY_REQUIRED: ReadonlySet<string> = new Set(['openai', 'anthropic', 'gemini', 'openrouter'])

export interface DeciderDeps {
  secrets?: SecretResolver
  secretResolver?: SecretResolver
  apiKey?: string
  fetchFn?: typeof fetch
  timeoutMs?: number
  baseUrls?: Record<string, string>
  baseUrl?: string
  spawnFn?: CliPlannerDeps['spawnFn']
  spawnRunner?: CliPlannerDeps['spawnFn']
  runner?: CliPlannerDeps['spawnFn']
}

function unknownVendorError(ref: string, shown: string): ProceedError {
  return new ProceedError(
    'provider-unknown',
    `Unknown Proceeder decider vendor "${shown}" in ref "${ref}". Supported vendors: ${SUPPORTED_DECIDER_VENDORS.join(', ')}.`
  )
}

export function parseDeciderRef(ref: string): { provider: DeciderVendor; model: string; ref: string } {
  const trimmed = ref.trim().replace(/:$/, '')
  if (!trimmed) throw unknownVendorError(ref, ref)
  // Own-property lookup: `constructor`/`toString` must not resolve from
  // Object.prototype as if they were vendors.
  const vendorAlias = (name: string): DeciderVendor | undefined =>
    Object.prototype.hasOwnProperty.call(VENDOR_ALIASES, name) ? VENDOR_ALIASES[name] : undefined
  try {
    const parsed = parseModelRef(trimmed)
    const canonical = vendorAlias(parsed.provider)
    if (!canonical) throw unknownVendorError(ref, parsed.provider)
    return { provider: canonical, model: parsed.model, ref }
  } catch (error) {
    if (error instanceof ProceedError) throw error
    const canonical = vendorAlias(trimmed.toLowerCase())
    if (!canonical) throw unknownVendorError(ref, trimmed.toLowerCase())
    return { provider: canonical, model: DEFAULT_MODELS[canonical], ref }
  }
}

export function parseYesNoAnswer(text: string, vendor: string): boolean {
  const trimmed = text.trim()
  if (/^yes$/i.test(trimmed)) return true
  if (/^no$/i.test(trimmed)) return false
  throw new ProceedError(
    'provider',
    `decider ${vendor} returned a non-YES/NO answer: ${trimmed.replace(/\s+/g, ' ').slice(0, 120)}`
  )
}

function buildDeciderPrompt(question: string): string {
  return `Answer with exactly YES or exactly NO, nothing else.\nQuestion: ${question}`
}

function baseUrlFor(vendor: string, deps: DeciderDeps): string {
  const override = deps.baseUrls?.[vendor] ?? deps.baseUrls?.['default'] ?? deps.baseUrl
  return normalizeBaseUrl(override ?? DEFAULT_PLANNER_BASE_URLS[vendor] ?? '')
}

export class HttpDecider implements DeciderPort {
  readonly id: string
  readonly vendor: DeciderVendor
  readonly model: string
  private readonly deps: DeciderDeps

  constructor(ref: string, deps: DeciderDeps = {}) {
    const parsed = parseDeciderRef(ref)
    this.id = ref
    this.vendor = parsed.provider
    this.model = parsed.model
    this.deps = deps
  }

  async judge(question: string, frame?: ScreenFrame, signal?: AbortSignal): Promise<boolean> {
    const vendor = this.vendor
    if (signal?.aborted) throwIfAborted(signal, vendor)

    if (vendor === 'demo') {
      // Scripted offline decider: deterministic affirmative so demo runs can
      // complete their journaling without a network judge.
      return true
    }

    if (vendor === 'cli') {
      return this.judgeViaCli(question, signal)
    }

    const fetchFn = this.deps.fetchFn ?? globalThis.fetch
    if (typeof fetchFn !== 'function') {
      throw new ProceedError('provider', `${vendor} decider requires a fetch implementation`)
    }
    const timeoutMs = this.deps.timeoutMs ?? 15_000

    let key: string | null = null
    if (vendor !== 'local') {
      key = await resolveVendorSecret(this.deps, vendor)
      if (!key && KEY_REQUIRED.has(vendor)) {
        throw new ProceedError(
          'provider',
          `${vendor} API key is missing. Configure it through the SecretResolver (no key value was provided).`
        )
      }
    } else {
      try {
        key = await resolveVendorSecret(this.deps, vendor)
      } catch {
        key = null
      }
    }
    if (signal?.aborted) throwIfAborted(signal, vendor)

    const combined = combineAbortSignals([signal], timeoutMs, vendor)
    try {
      const { url, headers, body } = this.buildRequest(question, frame, key)
      let response: any
      try {
        response = await fetchFn(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: combined.signal
        })
      } catch (error) {
        if (combined.signal.aborted) throw abortErrorFor(combined, error, vendor, timeoutMs)
        const message = error instanceof Error ? error.message : String(error)
        throw new ProceedError(
          'provider',
          `${vendor} decider request failed: ${scrubSecret(message.slice(0, 300), key)}`
        )
      }

      const status = typeof response?.status === 'number' ? response.status : response?.ok ? 200 : 500
      const ok = typeof response?.ok === 'boolean' ? response.ok : status >= 200 && status < 300
      if (!ok) {
        let detail = ''
        try {
          if (typeof response?.text === 'function') {
            detail = String(await response.text()).replace(/\s+/g, ' ').trim().slice(0, 300)
          }
        } catch {
          detail = ''
        }
        throw new ProceedError(
          'provider',
          `${vendor} decider request failed with status ${status}${detail ? `: ${scrubSecret(detail, key)}` : ''}`
        )
      }

      let payload: unknown
      if (typeof response?.json === 'function') {
        try {
          payload = await response.json()
        } catch {
          const text = await readResponseBodyText(response)
          payload = text ? JSON.parse(text) : null
        }
      } else {
        const text = await readResponseBodyText(response)
        if (!text.trim()) {
          throw new ProceedError('provider', `${vendor} decider returned an empty response`)
        }
        try {
          payload = JSON.parse(text)
        } catch {
          payload = text
        }
      }

      const eventError = providerEventError(payload)
      if (eventError) {
        throw new ProceedError(
          'provider',
          `${vendor} decider stream error: ${scrubSecret(eventError.replace(/\s+/g, ' ').slice(0, 300), key)}`
        )
      }
      const answer = extractMessageText(payload, vendor)
      return parseYesNoAnswer(answer, vendor)
    } catch (error) {
      if (combined.signal.aborted && !(error instanceof ProceedError && error.code === 'provider' && /status|non-YES/.test(error.message))) {
        throw abortErrorFor(combined, error, vendor, timeoutMs)
      }
      throw error
    } finally {
      combined.cleanup()
    }
  }

  private async judgeViaCli(question: string, signal?: AbortSignal): Promise<boolean> {
    const prompt = buildDeciderPrompt(question)
    const runner = this.deps.spawnFn ?? this.deps.spawnRunner ?? this.deps.runner
    if (runner) {
      if (signal?.aborted) throwIfAborted(signal, 'cli')
      const controller = new AbortController()
      const onAbort = (): void => controller.abort()
      signal?.addEventListener('abort', onAbort, { once: true })
      const timeoutMs = this.deps.timeoutMs ?? 30_000
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      ;(timer as unknown as { unref?: () => void }).unref?.()
      try {
        const raw: any = await runner(CLI_EXECUTABLE, cliExecArgs(this.model, prompt), {
          signal: controller.signal
        })
        // A runner that ignored the abort must not turn a stopped run into
        // a decided answer: the caller's cancellation wins.
        if (controller.signal.aborted) throwIfAborted(controller.signal, 'cli')
        const out = typeof raw === 'string' ? raw : String(raw?.stdout ?? '')
        return parseYesNoAnswer(out, 'cli')
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
    }
    const planner = createCliPlanner(`${CLI_PLANNER_VENDOR}:${this.model}`, {
      timeoutMs: this.deps.timeoutMs
    })
    let out = ''
    for await (const line of planner.plan({
      task: prompt,
      mode: 'dry-run',
      signal: signal ?? new AbortController().signal
    })) {
      out += `${line}\n`
    }
    return parseYesNoAnswer(out, 'cli')
  }

  private buildRequest(
    question: string,
    frame: ScreenFrame | undefined,
    key: string | null
  ): { url: string; headers: Record<string, string>; body: Record<string, unknown> } {
    const vendor = this.vendor
    const model = this.model
    const prompt = buildDeciderPrompt(question)
    const baseUrl = baseUrlFor(vendor, this.deps)
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    let url = ''
    let body: Record<string, unknown> = {}

    if (vendor === 'openai') {
      url = `${baseUrl}/responses`
      if (key) headers.authorization = `Bearer ${key}`
      const content: Array<Record<string, unknown>> = [{ type: 'input_text', text: prompt }]
      if (frame) content.push({ type: 'input_image', image_url: frameToDataUrl(frame) })
      body = { model, stream: false, input: [{ role: 'user', content }] }
    } else if (vendor === 'anthropic') {
      url = `${baseUrl}/messages`
      if (key) headers['x-api-key'] = key
      headers['anthropic-version'] = '2023-06-01'
      const content: unknown = frame
        ? [
            { type: 'text', text: prompt },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: frameToBase64(frame) } }
          ]
        : prompt
      body = { model, max_tokens: 16, stream: false, messages: [{ role: 'user', content }] }
    } else if (vendor === 'gemini') {
      url = `${baseUrl}/models/${model}:generateContent`
      if (key) headers['x-goog-api-key'] = key
      const parts: Array<Record<string, unknown>> = [{ text: prompt }]
      if (frame) parts.push({ inline_data: { mime_type: 'image/png', data: frameToBase64(frame) } })
      body = { contents: [{ role: 'user', parts }] }
    } else {
      url = `${baseUrl}/chat/completions`
      if (key) headers.authorization = `Bearer ${key}`
      let userContent: unknown
      if (frame && vendor === 'openrouter') {
        userContent = [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: frameToDataUrl(frame) } }
        ]
      } else if (frame) {
        userContent = `${prompt}\n[Screen frame omitted: the local provider is text-only. Frame size ${frame.width}x${frame.height}.]`
      } else {
        userContent = prompt
      }
      body = {
        model,
        stream: false,
        messages: [{ role: 'user', content: userContent }]
      }
    }
    return { url, headers, body }
  }
}

export function createDecider(ref: string, deps: DeciderDeps = {}): DeciderPort {
  return new HttpDecider(ref, deps)
}

export const createHttpDecider = createDecider
