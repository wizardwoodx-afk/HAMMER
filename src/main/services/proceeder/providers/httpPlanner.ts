/**
 * HTTP planner providers for Proceeder.
 *
 * Vendors: openai (Responses API), anthropic (Messages), gemini
 * (streamGenerateContent?alt=sse), openrouter and local (OpenAI-compatible
 * chat completions). `demo` and external CLI refs (canonical `cli`, plus the
 * legacy spellings in {@link CLI_PLANNER_ALIASES}) are routed to their
 * dedicated factories so {@link createPlannerProvider} is the single entry
 * point for every planner ref.
 *
 * Keys come only from the injected SecretResolver (or an explicit deps.apiKey
 * supplied by main-process wiring). Keys are never logged, never included in
 * error messages, and are scrubbed from any provider error text.
 */
import {
  ProceedError,
  parseModelRef,
  type PlannerProvider,
  type PlannerRequest,
  type ScreenFrame,
  type SecretResolver
} from '@shared/proceeder/core'
import {
  CLI_PLANNER_ALIASES,
  CLI_PLANNER_DEFAULT_MODEL,
  createCliPlanner,
  type CliPlannerDeps
} from './cliPlanner'
import { createDemoPlanner } from './demoPlanner'

export const PLANNER_PROTOCOL_TEXT = `You are the Proceeder planner. You control a desktop through the line protocol below.
Output exactly one command per line, and nothing else. No explanations, no markdown, no code fences.

CLICK x y [right|left] [n]
CLICK_REF e7
FILL_REF e3 "text"
TYPE "text"
PRESS ctrl+c
SCROLL up|down|left|right n
DRAG x1 y1 x2 y2
MOVE x y
FOCUS "title"
SCREENSHOT
ASK "question"
DONE "summary"

Coordinates are screen pixels. Use SCREENSHOT when you need to see the current screen before deciding.
When the task context lists desktop elements with refs (e0, e1, ...), prefer CLICK_REF/FILL_REF over coordinates: refs name the exact element and FILL_REF sets text fields in the background.
Use ASK "question" when you are blocked and need information from the user.
Use DONE "summary" as the final line when the task is complete.`

export const SUPPORTED_PLANNER_VENDORS = [
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'local',
  'cli',
  'demo'
] as const

export type PlannerVendor = (typeof SUPPORTED_PLANNER_VENDORS)[number]

export const HTTP_PLANNER_VENDORS = ['openai', 'anthropic', 'gemini', 'openrouter', 'local'] as const

const VENDOR_ALIASES: Record<string, PlannerVendor> = {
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
  'openai_compatible': 'local',
  // Canonical `cli` plus every persisted legacy spelling of the external CLI.
  ...CLI_PLANNER_ALIASES,
  demo: 'demo'
}

const DEFAULT_MODELS: Record<PlannerVendor, string> = {
  openai: 'gpt-5',
  anthropic: 'claude-sonnet-4-5',
  gemini: 'gemini-2.5-flash',
  openrouter: 'openai/gpt-4o-mini',
  local: 'llama3.1',
  cli: CLI_PLANNER_DEFAULT_MODEL,
  demo: 'scripted'
}

export const DEFAULT_PLANNER_BASE_URLS: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
  local: 'http://127.0.0.1:11434/v1'
}

export interface PlannerProviderDeps {
  secrets?: SecretResolver
  secretResolver?: SecretResolver
  /** Direct key supplied by main-process wiring; prefer `secrets`. Never logged. */
  apiKey?: string
  fetchFn?: typeof fetch
  timeoutMs?: number
  baseUrls?: Record<string, string>
  baseUrl?: string
  spawnFn?: CliPlannerDeps['spawnFn']
  spawnRunner?: CliPlannerDeps['spawnFn']
  runner?: CliPlannerDeps['spawnFn']
}

export interface ParsedPlannerRef {
  /** Original provider token from the ref (lower-cased), before alias canonicalisation. */
  rawProvider: string
  /** Canonical vendor. */
  provider: PlannerVendor
  model: string
  ref: string
}

function unknownVendorError(ref: string, rawProvider?: string): ProceedError {
  const shown = rawProvider ?? ref
  return new ProceedError(
    'provider-unknown',
    `Unknown Proceeder planner vendor "${shown}" in ref "${ref}". Supported vendors: ${SUPPORTED_PLANNER_VENDORS.join(', ')}.`
  )
}

/**
 * Own-property vendor lookup: indexing the plain alias map directly would
 * resolve `constructor`/`toString`/`__proto__` from Object.prototype and accept
 * them as vendors.
 */
function canonicalVendor(rawProvider: string): PlannerVendor | undefined {
  return Object.prototype.hasOwnProperty.call(VENDOR_ALIASES, rawProvider)
    ? VENDOR_ALIASES[rawProvider]
    : undefined
}

/**
 * Parse a planner ref. Uses core `parseModelRef` for `<vendor>:<model>` refs;
 * a bare vendor name (e.g. `demo`, `local`, `webspeech`-style refs without a
 * model) falls back to the vendor's default model.
 */
export function parsePlannerRef(ref: string): ParsedPlannerRef {
  const trimmed = ref.trim().replace(/:$/, '')
  if (!trimmed) throw unknownVendorError(ref)
  let rawProvider: string
  let model: string
  try {
    const parsed = parseModelRef(trimmed)
    rawProvider = parsed.provider
    model = parsed.model
  } catch {
    rawProvider = trimmed.toLowerCase()
    const canonical = canonicalVendor(rawProvider)
    if (!canonical) throw unknownVendorError(ref, rawProvider)
    return { rawProvider, provider: canonical, model: DEFAULT_MODELS[canonical], ref }
  }
  const canonical = canonicalVendor(rawProvider)
  if (!canonical) throw unknownVendorError(ref, rawProvider)
  return { rawProvider, provider: canonical, model, ref }
}

export function buildPlannerPrompt(req: {
  task: string
  mode: PlannerRequest['mode']
  history?: string[]
  frame?: ScreenFrame
  elements?: PlannerRequest['elements']
}): string {
  const parts = [PLANNER_PROTOCOL_TEXT, '', `Mode: ${req.mode}`, `Task: ${req.task}`]
  if (req.history && req.history.length > 0) {
    parts.push('', 'Previous steps:')
    for (const entry of req.history) parts.push(`- ${entry}`)
  }
  if (req.elements && req.elements.length > 0) {
    parts.push('', 'Desktop elements (prefer CLICK_REF/FILL_REF with these refs):')
    for (const el of req.elements.slice(0, 60)) {
      const label = `${el.ref} [${el.controlType || el.role || 'element'}] "${el.title}" (${el.bounds.x},${el.bounds.y})${el.enabled ? '' : ' disabled'}`
      parts.push(`- ${label}`)
    }
  }
  if (req.frame) {
    parts.push('', `Current screen frame: ${req.frame.width}x${req.frame.height} (image attached where the vendor supports vision).`)
  }
  return parts.join('\n')
}

/* ------------------------------------------------------------------ */
/* Small utilities (shared with deciderHttp via exports)               */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function makeAbortError(message: string): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

export interface CombinedAbortSignal {
  signal: AbortSignal
  cleanup(): void
  readonly timedOut: boolean
}

/**
 * Combine caller signals with a timeout via `AbortSignal.any([signal, AbortSignal.timeout(ms)])`
 * where the runtime provides them, falling back to a manual AbortController
 * bridge on older runtimes. `timedOut` distinguishes a timeout abort from a
 * caller abort for typed error messages.
 */
export function combineAbortSignals(
  signals: Array<AbortSignal | undefined | null>,
  timeoutMs?: number,
  vendor = 'provider'
): CombinedAbortSignal {
  void vendor
  const present = signals.filter((s): s is AbortSignal => !!s)
  const anyFn = (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any
  const timeoutFn = (AbortSignal as { timeout?: (ms: number) => AbortSignal }).timeout

  if (typeof anyFn === 'function') {
    const sources: AbortSignal[] = [...present]
    let timeoutSignal: AbortSignal | undefined
    if (timeoutMs !== undefined && timeoutMs > 0 && typeof timeoutFn === 'function') {
      timeoutSignal = timeoutFn(timeoutMs)
      sources.push(timeoutSignal)
    }
    if (sources.length === 0) {
      const controller = new AbortController()
      return { signal: controller.signal, timedOut: false, cleanup: () => undefined }
    }
    const combined = AbortSignal.any(sources)
    return {
      signal: combined,
      get timedOut() {
        return timeoutSignal?.aborted ?? false
      },
      cleanup: () => undefined
    }
  }

  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const cleanups: Array<() => void> = []

  if (timeoutMs !== undefined && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    const t = timer as unknown as { unref?: () => void }
    if (typeof t.unref === 'function') t.unref()
  }

  for (const signal of present) {
    if (signal.aborted) {
      controller.abort()
      continue
    }
    const onAbort = (): void => controller.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    cleanups.push(() => signal.removeEventListener('abort', onAbort))
  }

  return {
    signal: controller.signal,
    get timedOut() {
      return timedOut
    },
    cleanup() {
      if (timer !== undefined) clearTimeout(timer)
      for (const fn of cleanups) fn()
    }
  }
}

export function abortErrorFor(
  combined: CombinedAbortSignal,
  cause: unknown,
  vendor: string,
  timeoutMs?: number
): Error {
  if (combined.timedOut) {
    return makeAbortError(`${vendor} request timed out after ${timeoutMs ?? 0}ms (aborted)`)
  }
  if (cause instanceof Error && cause.name === 'AbortError') return cause
  const reason = (combined.signal as AbortSignal & { reason?: unknown }).reason
  if (reason instanceof Error && reason.name === 'AbortError') return reason
  return makeAbortError(`${vendor} request aborted`)
}

export function throwIfAborted(signal: AbortSignal, vendor: string): void {
  if (signal.aborted) throw makeAbortError(`${vendor} request aborted`)
}

export function scrubSecret(text: string, secret?: string | null): string {
  if (!secret) return text
  return text.split(secret).join('[redacted]')
}

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return String(error)
  } catch {
    return 'unknown error'
  }
}

function secretNameCandidates(vendor: string): string[] {
  const upper = vendor.toUpperCase()
  const names = [`${upper}_API_KEY`]
  if (vendor === 'gemini') names.push('GOOGLE_API_KEY')
  names.push(vendor, `${vendor}_api_key`, `${vendor}-api-key`, `PROCEEDER_${upper}_API_KEY`, `${upper}`)
  return [...new Set(names)]
}

/**
 * Resolve a vendor key through the injected SecretResolver. Tries the
 * conventional env-style name first, then the bare vendor name, so both
 * env-backed and map-backed resolvers work. Returns null when unresolved.
 */
export async function resolveVendorSecret(
  deps: { secrets?: SecretResolver; secretResolver?: SecretResolver; apiKey?: string },
  vendor: string
): Promise<string | null> {
  if (deps.apiKey && deps.apiKey.trim()) return deps.apiKey.trim()
  const secrets = deps.secrets ?? deps.secretResolver
  if (!secrets) return null
  let sawError = false
  for (const name of secretNameCandidates(vendor)) {
    try {
      const value = await secrets.resolve(name)
      if (value && value.trim()) return value.trim()
    } catch {
      sawError = true
    }
  }
  void sawError
  return null
}

export function frameToBase64(frame: ScreenFrame): string {
  const bytes = frame.png
  const buf = (globalThis as { Buffer?: typeof Buffer }).Buffer
  if (buf) return buf.from(bytes).toString('base64')
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function frameToDataUrl(frame: ScreenFrame): string {
  return `data:image/png;base64,${frameToBase64(frame)}`
}

export function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '')
}

function baseUrlFor(
  vendor: string,
  deps: PlannerProviderDeps
): string {
  const override = deps.baseUrls?.[vendor] ?? deps.baseUrls?.['default'] ?? deps.baseUrl
  return normalizeBaseUrl(override ?? DEFAULT_PLANNER_BASE_URLS[vendor] ?? '')
}

function statusOf(response: any): { status: number; ok: boolean } {
  const status = typeof response?.status === 'number' ? response.status : response?.ok ? 200 : 500
  const ok = typeof response?.ok === 'boolean' ? response.ok : status >= 200 && status < 300
  return { status, ok }
}

async function httpError(
  vendor: string,
  response: any,
  secret?: string | null
): Promise<ProceedError> {
  const { status } = statusOf(response)
  let detail = ''
  try {
    if (typeof response?.text === 'function') {
      detail = String(await response.text()).replace(/\s+/g, ' ').trim().slice(0, 300)
    }
  } catch {
    detail = ''
  }
  detail = scrubSecret(detail, secret)
  const suffix = detail ? `: ${detail}` : ''
  return new ProceedError('provider', `${vendor} request failed with status ${status}${suffix}`)
}

function decodeChunk(value: unknown, decoder: TextDecoder): string {
  if (typeof value === 'string') return value
  if (value instanceof Uint8Array) return decoder.decode(value, { stream: true })
  if (value instanceof ArrayBuffer) return decoder.decode(new Uint8Array(value), { stream: true })
  if (ArrayBuffer.isView(value)) {
    return decoder.decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength), { stream: true })
  }
  return ''
}

/** Read a whole response body as text (used by the decider and fallbacks). */
export async function readResponseBodyText(response: any): Promise<string> {
  const body = response?.body
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let out = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        out += decodeChunk(value, decoder)
      }
    } finally {
      out += decoder.decode()
      try {
        reader.releaseLock?.()
      } catch {
        /* ignore */
      }
    }
    return out
  }
  if (typeof body === 'string') return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    const decoder = new TextDecoder()
    let out = ''
    for await (const chunk of body as AsyncIterable<unknown>) out += decodeChunk(chunk, decoder)
    out += decoder.decode()
    return out
  }
  if (typeof response?.text === 'function') return String(await response.text())
  return ''
}

/* ------------------------------------------------------------------ */
/* SSE parsing                                                          */
/* ------------------------------------------------------------------ */

class SseParser {
  private buffer = ''
  private dataLines: string[] = []

  push(text: string): string[] {
    this.buffer += text
    const events: string[] = []
    let idx = this.buffer.indexOf('\n')
    while (idx >= 0) {
      let line = this.buffer.slice(0, idx)
      this.buffer = this.buffer.slice(idx + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      const dispatched = this.line(line)
      if (dispatched !== null) events.push(dispatched)
      idx = this.buffer.indexOf('\n')
    }
    return events
  }

  flush(): string[] {
    const events: string[] = []
    if (this.buffer.length > 0) {
      let line = this.buffer
      this.buffer = ''
      if (line.endsWith('\r')) line = line.slice(0, -1)
      const dispatched = this.line(line)
      if (dispatched !== null) events.push(dispatched)
    }
    const pending = this.dispatch()
    if (pending !== null) events.push(pending)
    return events
  }

  private line(line: string): string | null {
    if (line === '') return this.dispatch()
    if (line.startsWith(':')) return null
    if (line.startsWith('data:')) {
      let value = line.slice('data:'.length)
      if (value.startsWith(' ')) value = value.slice(1)
      this.dataLines.push(value)
      return null
    }
    if (/^(event|id|retry):/.test(line)) return null
    // Raw payload line (NDJSON-style fallback used by some mocks/gateways).
    this.dataLines.push(line)
    return this.dispatch()
  }

  private dispatch(): string | null {
    if (this.dataLines.length === 0) return null
    const payload = this.dataLines.join('\n')
    this.dataLines = []
    return payload
  }
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    let out = ''
    for (const part of content) {
      if (typeof part === 'string') out += part
      else if (isRecord(part)) {
        if (typeof part.text === 'string') out += part.text
        else if (typeof part.content === 'string') out += part.content
        else if (isRecord(part.delta) && typeof part.delta.text === 'string') out += part.delta.text
      }
    }
    return out
  }
  if (isRecord(content) && typeof content.text === 'string') return content.text
  return ''
}

function traverseOutput(output: unknown): string {
  if (!Array.isArray(output)) return ''
  let out = ''
  for (const item of output) {
    if (!isRecord(item)) continue
    if (Array.isArray(item.content)) out += contentToText(item.content)
    else if (typeof item.text === 'string') out += item.text
  }
  return out
}

export function providerEventError(event: unknown): string | null {
  if (!isRecord(event)) return null
  const err = event.error
  if (typeof err === 'string' && err.trim()) return err
  if (isRecord(err)) {
    const msg = err.message ?? err.type ?? err.status
    if (typeof msg === 'string' && msg.trim()) return msg
    if (msg !== undefined) return String(msg)
  }
  if (event.type === 'error') {
    const msg = event.message ?? (isRecord(event.error) ? event.error.message : undefined)
    if (typeof msg === 'string' && msg.trim()) return msg
    return 'stream error'
  }
  return null
}

export interface ExtractedStreamText {
  text: string
  /** True when the text is a whole-message snapshot rather than a delta. */
  whole: boolean
}

/** Extract streamed text from one vendor SSE event (tolerant of generic shapes). */
export function extractStreamDeltaText(event: unknown, vendor: string): ExtractedStreamText {
  const empty: ExtractedStreamText = { text: '', whole: false }
  if (typeof event === 'string') return { text: event, whole: false }
  if (Array.isArray(event)) {
    let out = ''
    for (const item of event) out += extractStreamDeltaText(item, vendor).text
    return { text: out, whole: false }
  }
  if (!isRecord(event)) return empty
  const type = typeof event.type === 'string' ? event.type : ''

  if (vendor === 'openai') {
    if (type === 'response.output_text.delta') {
      if (typeof event.delta === 'string') return { text: event.delta, whole: false }
      const text = contentToText(event.delta)
      if (text) return { text, whole: false }
    }
    if (type === 'response.output_text.done' && typeof event.text === 'string') {
      return { text: event.text, whole: true }
    }
    if (type === 'response.completed') {
      const text = traverseOutput(event.response?.output)
      if (text) return { text, whole: true }
    }
  }

  if (vendor === 'anthropic' && type === 'content_block_delta') {
    const text = contentToText(event.delta)
    if (text) return { text, whole: false }
    if (typeof event.delta === 'string') return { text: event.delta, whole: false }
  }

  if (vendor === 'gemini' && Array.isArray(event.candidates)) {
    let out = ''
    for (const cand of event.candidates) {
      if (isRecord(cand)) out += contentToText(cand.content?.parts ?? cand.content)
    }
    if (out) return { text: out, whole: false }
  }

  if ((vendor === 'openrouter' || vendor === 'local') && Array.isArray(event.choices)) {
    let out = ''
    for (const choice of event.choices) {
      if (!isRecord(choice)) continue
      out += contentToText(choice.delta?.content ?? choice.delta ?? choice.text ?? '')
    }
    if (out) return { text: out, whole: false }
  }

  // Generic fallbacks (also cover simplified gateways/mocks).
  if (typeof event.delta === 'string' && type.includes('delta')) {
    return { text: event.delta, whole: false }
  }
  if (type === 'content_block_delta' && isRecord(event.delta)) {
    const text = contentToText(event.delta)
    if (text) return { text, whole: false }
  }
  if (Array.isArray(event.choices)) {
    let out = ''
    let whole = false
    for (const choice of event.choices) {
      if (!isRecord(choice)) continue
      if (choice.delta) out += contentToText(choice.delta.content ?? choice.delta)
      else if (choice.message) {
        out += contentToText(choice.message.content)
        whole = true
      } else if (typeof choice.text === 'string') out += choice.text
    }
    if (out) return { text: out, whole }
  }
  if (Array.isArray(event.candidates)) {
    let out = ''
    for (const cand of event.candidates) {
      if (isRecord(cand)) out += contentToText(cand.content?.parts ?? cand.content)
    }
    if (out) return { text: out, whole: false }
  }
  if (typeof event.output_text === 'string' && event.output_text) {
    return { text: event.output_text, whole: true }
  }
  if (Array.isArray(event.output)) {
    const text = traverseOutput(event.output)
    if (text) return { text, whole: true }
  }
  if (type === 'response.completed' && isRecord(event.response)) {
    const text = traverseOutput(event.response.output)
    if (text) return { text, whole: true }
  }
  if (Array.isArray(event.content)) {
    const text = contentToText(event.content)
    if (text) return { text, whole: !type.includes('delta') }
  }
  if (typeof event.text === 'string' && event.text && type.includes('done')) {
    return { text: event.text, whole: true }
  }
  return empty
}

/** Extract the full text from a non-streamed vendor response (decider use). */
export function extractMessageText(event: unknown, vendor?: string): string {
  void vendor
  if (typeof event === 'string') return event
  if (Array.isArray(event)) {
    let out = ''
    for (const item of event) out += extractMessageText(item)
    return out
  }
  if (!isRecord(event)) return ''
  if (typeof event.output_text === 'string' && event.output_text) return event.output_text
  if (Array.isArray(event.output)) {
    const text = traverseOutput(event.output)
    if (text) return text
  }
  if (Array.isArray(event.choices)) {
    let out = ''
    for (const choice of event.choices) {
      if (!isRecord(choice)) continue
      if (choice.message) out += contentToText(choice.message.content)
      else if (choice.delta) out += contentToText(choice.delta.content ?? choice.delta)
      else if (typeof choice.text === 'string') out += choice.text
    }
    if (out) return out
  }
  if (Array.isArray(event.candidates)) {
    let out = ''
    for (const cand of event.candidates) {
      if (isRecord(cand)) out += contentToText(cand.content?.parts ?? cand.content)
    }
    if (out) return out
  }
  if (Array.isArray(event.content)) {
    const text = contentToText(event.content)
    if (text) return text
  }
  if (isRecord(event.response)) return extractMessageText(event.response)
  if (typeof event.text === 'string') return event.text
  return ''
}

/* ------------------------------------------------------------------ */
/* Provider                                                             */
/* ------------------------------------------------------------------ */

const KEY_REQUIRED: ReadonlySet<string> = new Set(['openai', 'anthropic', 'gemini', 'openrouter'])

function buildRequest(opts: {
  vendor: PlannerVendor
  model: string
  req: PlannerRequest
  baseUrl: string
  key: string | null
}): { url: string; headers: Record<string, string>; body: Record<string, unknown> } {
  const { vendor, model, req, baseUrl, key } = opts
  const prompt = buildPlannerPrompt(req)
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  let url = ''
  let body: Record<string, unknown> = {}

  if (vendor === 'openai') {
    url = `${baseUrl}/responses`
    if (key) headers.authorization = `Bearer ${key}`
    const content: Array<Record<string, unknown>> = [{ type: 'input_text', text: prompt }]
    if (req.frame) content.push({ type: 'input_image', image_url: frameToDataUrl(req.frame) })
    body = {
      model,
      stream: true,
      instructions: PLANNER_PROTOCOL_TEXT,
      input: [{ role: 'user', content }]
    }
  } else if (vendor === 'anthropic') {
    url = `${baseUrl}/messages`
    if (key) headers['x-api-key'] = key
    headers['anthropic-version'] = '2023-06-01'
    const content: unknown = req.frame
      ? [
          { type: 'text', text: prompt },
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: frameToBase64(req.frame) }
          }
        ]
      : prompt
    body = {
      model,
      max_tokens: 1024,
      stream: true,
      system: PLANNER_PROTOCOL_TEXT,
      messages: [{ role: 'user', content }]
    }
  } else if (vendor === 'gemini') {
    url = `${baseUrl}/models/${model}:streamGenerateContent?alt=sse`
    if (key) headers['x-goog-api-key'] = key
    const parts: Array<Record<string, unknown>> = [{ text: prompt }]
    if (req.frame) {
      parts.push({ inline_data: { mime_type: 'image/png', data: frameToBase64(req.frame) } })
    }
    body = {
      systemInstruction: { parts: [{ text: PLANNER_PROTOCOL_TEXT }] },
      contents: [{ role: 'user', parts }]
    }
  } else {
    // openrouter / local: OpenAI-compatible chat completions.
    url = `${baseUrl}/chat/completions`
    if (key) headers.authorization = `Bearer ${key}`
    let userContent: unknown
    if (req.frame && vendor === 'openrouter') {
      userContent = [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: frameToDataUrl(req.frame) } }
      ]
    } else if (req.frame) {
      // Local endpoints are treated as text-only per contract.
      userContent = `${prompt}\n[Screen frame omitted: the local provider is text-only. Frame size ${req.frame.width}x${req.frame.height}.]`
    } else {
      userContent = prompt
    }
    body = {
      model,
      stream: true,
      messages: [
        { role: 'system', content: PLANNER_PROTOCOL_TEXT },
        { role: 'user', content: userContent }
      ]
    }
  }
  return { url, headers, body }
}

async function* iterateChunks(response: any): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  const body = response?.body
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader()
    let finished = false
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          finished = true
          break
        }
        const text = decodeChunk(value, decoder)
        if (text) yield text
      }
    } finally {
      if (finished) {
        const rest = decoder.decode()
        if (rest) yield rest
      } else {
        // The consumer stopped early (run terminal/stop): cancel the body so
        // the HTTP connection is released instead of leaking until GC.
        // Never yield here - a yield during return() would suspend the close.
        try {
          await reader.cancel()
        } catch {
          /* the stream may already be errored or closed */
        }
      }
      try {
        reader.releaseLock?.()
      } catch {
        /* ignore */
      }
    }
    return
  }
  if (typeof body === 'string') {
    if (body) yield body
    return
  }
  if (body instanceof Uint8Array) {
    yield decoder.decode(body)
    return
  }
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    for await (const chunk of body as AsyncIterable<unknown>) {
      const text = decodeChunk(chunk, decoder)
      if (text) yield text
    }
    const rest = decoder.decode()
    if (rest) yield rest
    return
  }
  if (typeof response?.text === 'function') {
    const text = String(await response.text())
    if (text) yield text
    return
  }
  // Last resort: a mock exposing json() only.
  if (typeof response?.json === 'function') {
    const json = await response.json()
    yield `data: ${JSON.stringify(json)}\n\n`
  }
}

export class HttpPlannerProvider implements PlannerProvider {
  readonly id: string
  readonly vendor: PlannerVendor
  readonly model: string
  private readonly deps: PlannerProviderDeps

  constructor(ref: string, deps: PlannerProviderDeps = {}) {
    const parsed = parsePlannerRef(ref)
    if (parsed.provider === 'demo' || parsed.provider === 'cli') {
      // Construction through the unified factory is preferred; keep the
      // class usable by failing loudly with guidance.
      throw new ProceedError(
        'provider-unknown',
        `Vendor "${parsed.provider}" is not an HTTP planner vendor. Use createPlannerProvider("${ref}") or the dedicated demo/CLI factory.`
      )
    }
    this.id = ref
    this.vendor = parsed.provider
    this.model = parsed.model
    this.deps = deps
  }

  async *plan(req: PlannerRequest): AsyncIterable<string> {
    const vendor = this.vendor
    throwIfAborted(req.signal, vendor)
    const fetchFn = this.deps.fetchFn ?? globalThis.fetch
    if (typeof fetchFn !== 'function') {
      throw new ProceedError('provider', `${vendor} planner requires a fetch implementation`)
    }
    const timeoutMs = this.deps.timeoutMs ?? 60_000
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
      // Local: no key required; resolve opportunistically, tolerate failure.
      try {
        key = await resolveVendorSecret(this.deps, vendor)
      } catch {
        key = null
      }
    }
    throwIfAborted(req.signal, vendor)

    const combined = combineAbortSignals([req.signal], timeoutMs, vendor)
    try {
      const { url, headers, body } = buildRequest({
        vendor,
        model: this.model,
        req,
        baseUrl: baseUrlFor(vendor, this.deps),
        key
      })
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
        throw new ProceedError(
          'provider',
          `${vendor} request failed: ${scrubSecret(errorMessageOf(error).slice(0, 300), key)}`
        )
      }
      const { status, ok } = statusOf(response)
      if (!ok) throw await httpError(vendor, response, key)
      void status

      const parser = new SseParser()
      let seenDelta = false
      const handlePayload = (payload: string): string | null => {
        const trimmed = payload.trim()
        if (trimmed === '[DONE]') return null
        let event: unknown
        try {
          event = JSON.parse(trimmed)
        } catch {
          // Non-JSON payloads from simplified gateways are passed through;
          // broken JSON objects are dropped rather than crashing the stream.
          if (trimmed.startsWith('{') || trimmed.startsWith('[')) return null
          return trimmed || null
        }
        const errText = providerEventError(event)
        if (errText) {
          throw new ProceedError(
            'provider',
            `${vendor} stream error: ${scrubSecret(errText.replace(/\s+/g, ' ').slice(0, 300), key)}`
          )
        }
        const extracted = extractStreamDeltaText(event, vendor)
        if (!extracted.text) return null
        if (extracted.whole && seenDelta) return null
        if (!extracted.whole) seenDelta = true
        // Delta text is yielded verbatim (the model owns line termination,
        // exactly as in a raw SSE stream). Whole-message snapshots are
        // end-of-stream text, so terminate the final line: the engine
        // executes completed lines as chunks arrive instead of relying on
        // its end-of-stream flush() for the last line.
        if (extracted.whole && !extracted.text.endsWith('\n')) return `${extracted.text}\n`
        return extracted.text
      }

      for await (const chunk of iterateChunks(response)) {
        throwIfAborted(combined.signal, vendor)
        for (const payload of parser.push(chunk)) {
          if (payload.trim() === '[DONE]') return
          const text = handlePayload(payload)
          if (text) yield text
        }
      }
      for (const payload of parser.flush()) {
        if (payload.trim() === '[DONE]') return
        const text = handlePayload(payload)
        if (text) yield text
      }
    } catch (error) {
      if (combined.signal.aborted) {
        throw abortErrorFor(combined, error, vendor, timeoutMs)
      }
      throw error
    } finally {
      combined.cleanup()
    }
  }
}

/**
 * Unified planner factory. Routes `demo` and external CLI refs (canonical
 * `cli`, plus the legacy spellings in {@link CLI_PLANNER_ALIASES}) to their
 * dedicated factories and HTTP vendors to {@link HttpPlannerProvider}.
 * Throws `ProceedError('provider-unknown', ...)` listing supported vendors
 * for anything else.
 */
export function createPlannerProvider(
  ref: string,
  deps: PlannerProviderDeps = {}
): PlannerProvider {
  const parsed = parsePlannerRef(ref)
  if (parsed.provider === 'demo') {
    return createDemoPlanner(ref)
  }
  if (parsed.provider === 'cli') {
    return createCliPlanner(ref, {
      spawnFn: deps.spawnFn ?? deps.spawnRunner ?? deps.runner,
      timeoutMs: deps.timeoutMs
    })
  }
  return new HttpPlannerProvider(ref, deps)
}

/** Alias kept for callers that import the HTTP entry point name. */
export const createHttpPlannerProvider = createPlannerProvider
