/**
 * Speech providers for Proceeder.
 *
 * STT: `openai` / `local` (OpenAI-compatible `/audio/transcriptions`
 * multipart), `gemini` (generateContent with inline audio), `webspeech`
 * (injected Web Speech recognition adapter), `demo` (fixed phrase).
 * TTS: `openai` / `local` (`/audio/speech` bytes to an injected audio sink),
 * `webspeech` (injected speechSynthesis-like sink), `os` (the operating
 * system's own speech engine through {@link createOsSpeechSynthesis}),
 * `demo` (no-op).
 *
 * Keys come only from the injected SecretResolver. No key value is ever
 * included in an error message.
 */
import {
  ProceedError,
  parseModelRef,
  type SpeechToTextPort,
  type TextToSpeechPort
} from '@shared/proceeder/core'
import { createOsSpeechSynthesis, type OsSpeechOptions } from './osSpeech'
import {
  abortErrorFor,
  combineAbortSignals,
  frameToBase64,
  normalizeBaseUrl,
  readResponseBodyText,
  resolveVendorSecret,
  scrubSecret,
  throwIfAborted,
  DEFAULT_PLANNER_BASE_URLS
} from '../providers/httpPlanner'

/* ------------------------------------------------------------------ */
/* Injected webspeech surfaces                                          */
/* ------------------------------------------------------------------ */

export interface WebSpeechRecognitionAlternativeLike {
  transcript: string
  confidence?: number
}

export interface WebSpeechRecognitionResultLike extends ArrayLike<WebSpeechRecognitionAlternativeLike> {
  isFinal?: boolean
}

export interface WebSpeechRecognitionEventLike {
  results: ArrayLike<WebSpeechRecognitionResultLike>
  resultIndex?: number
}

export interface WebSpeechRecognitionErrorEventLike {
  error: string
}

export interface WebSpeechRecognitionLike {
  start(): void | Promise<void>
  stop(): void | Promise<void>
  abort?(): void | Promise<void>
  continuous?: boolean
  interimResults?: boolean
  lang?: string
  onresult?: ((event: WebSpeechRecognitionEventLike) => void) | null
  onerror?: ((event: WebSpeechRecognitionErrorEventLike) => void) | null
  onend?: (() => void) | null
}

export type WebSpeechRecognitionFactory =
  | (() => WebSpeechRecognitionLike)
  | (new () => WebSpeechRecognitionLike)

export interface SpeechSynthesisLike {
  speak(text: string): void | Promise<void>
  cancel?(): void | Promise<void>
}

export type AudioSink = (bytes: Uint8Array, mimeType: string) => Promise<void> | void

export interface SpeechProviderDeps {
  secrets?: {
    resolve(name: string): Promise<string | null>
  }
  secretResolver?: {
    resolve(name: string): Promise<string | null>
  }
  apiKey?: string
  fetchFn?: typeof fetch
  timeoutMs?: number
  baseUrls?: Record<string, string>
  baseUrl?: string
  language?: string
  /** TTS voice for openai/local (default `alloy`). */
  voice?: string
  /** Required sink for openai/local TTS speech bytes. */
  audioSink?: AudioSink
  sink?: AudioSink
  onAudio?: AudioSink
  /** Injected webspeech recognition instance or factory. */
  recognition?: WebSpeechRecognitionLike
  recognitionFactory?: WebSpeechRecognitionFactory | WebSpeechRecognitionLike
  createRecognition?: WebSpeechRecognitionFactory | WebSpeechRecognitionLike
  webSpeechRecognitionFactory?: WebSpeechRecognitionFactory | WebSpeechRecognitionLike
  WebSpeechRecognition?: WebSpeechRecognitionFactory | WebSpeechRecognitionLike
  speechRecognition?: WebSpeechRecognitionFactory | WebSpeechRecognitionLike
  /** Injected webspeech synthesis sink (`speak(text)`). */
  speechSynthesis?: SpeechSynthesisLike
  synthesis?: SpeechSynthesisLike
  speakSink?: SpeechSynthesisLike
  /** Options for the `os` TTS vendor (platform/spawn/timeout injection). */
  osSpeech?: OsSpeechOptions
  /** Demo STT phrase override (default `search for meeting notes`). */
  demoText?: string
  demoTranscript?: string
  transcript?: string
}

export type SpeechToTextDeps = SpeechProviderDeps
export type TextToSpeechDeps = SpeechProviderDeps

export const SUPPORTED_STT_VENDORS = ['openai', 'local', 'gemini', 'webspeech', 'demo'] as const
export const SUPPORTED_TTS_VENDORS = ['openai', 'local', 'webspeech', 'os', 'demo'] as const

type SttVendor = (typeof SUPPORTED_STT_VENDORS)[number]
type TtsVendor = (typeof SUPPORTED_TTS_VENDORS)[number]

const STT_ALIASES: Record<string, SttVendor> = {
  openai: 'openai',
  whisper: 'openai',
  'openai-whisper': 'openai',
  local: 'local',
  'local-whisper': 'local',
  gemini: 'gemini',
  google: 'gemini',
  webspeech: 'webspeech',
  'web-speech': 'webspeech',
  speechrecognition: 'webspeech',
  browser: 'webspeech',
  demo: 'demo'
}

const TTS_ALIASES: Record<string, TtsVendor> = {
  openai: 'openai',
  tts: 'openai',
  'openai-tts': 'openai',
  local: 'local',
  webspeech: 'webspeech',
  'web-speech': 'webspeech',
  speechsynthesis: 'webspeech',
  browser: 'webspeech',
  os: 'os',
  system: 'os',
  native: 'os',
  windows: 'os',
  say: 'os',
  demo: 'demo'
}

const STT_DEFAULT_MODELS: Record<SttVendor, string> = {
  openai: 'whisper-1',
  local: 'whisper-1',
  gemini: 'gemini-2.5-flash',
  webspeech: 'default',
  demo: 'scripted'
}

const TTS_DEFAULT_MODELS: Record<TtsVendor, string> = {
  openai: 'gpt-4o-mini-tts',
  local: 'gpt-4o-mini-tts',
  webspeech: 'default',
  os: 'default',
  demo: 'scripted'
}

function parseSpeechRef(
  ref: string,
  kind: 'stt' | 'tts'
): { vendor: string; model: string } {
  const supported = kind === 'stt' ? SUPPORTED_STT_VENDORS : SUPPORTED_TTS_VENDORS
  const aliases = kind === 'stt' ? STT_ALIASES : TTS_ALIASES
  const defaults = kind === 'stt' ? STT_DEFAULT_MODELS : TTS_DEFAULT_MODELS
  const trimmed = ref.trim().replace(/:$/, '')
  const unknown = (shown: string): ProceedError =>
    new ProceedError(
      'provider-unknown',
      `Unknown Proceeder ${kind === 'stt' ? 'STT' : 'TTS'} vendor "${shown}" in ref "${ref}". Supported vendors: ${supported.join(', ')}.`
    )
  if (!trimmed) throw unknown(ref)
  // Own-property lookup: `constructor`/`toString` must not resolve from
  // Object.prototype as if they were vendors.
  const aliasOf = (name: string): string | undefined =>
    Object.prototype.hasOwnProperty.call(aliases, name) ? aliases[name] : undefined
  try {
    const parsed = parseModelRef(trimmed)
    const canonical = aliasOf(parsed.provider)
    if (!canonical) throw unknown(parsed.provider)
    return { vendor: canonical, model: parsed.model }
  } catch (error) {
    if (error instanceof ProceedError) throw error
    const canonical = aliasOf(trimmed.toLowerCase())
    if (!canonical) throw unknown(trimmed.toLowerCase())
    return { vendor: canonical, model: defaults[canonical as never] }
  }
}

function baseUrlForSpeech(vendor: string, deps: SpeechProviderDeps): string {
  const override =
    deps.baseUrls?.[vendor] ?? deps.baseUrls?.['speech'] ?? deps.baseUrls?.['stt'] ?? deps.baseUrls?.['tts'] ?? deps.baseUrls?.['default'] ?? deps.baseUrl
  const fallback =
    vendor === 'openai'
      ? 'https://api.openai.com/v1'
      : vendor === 'gemini'
        ? 'https://generativelanguage.googleapis.com/v1beta'
        : (DEFAULT_PLANNER_BASE_URLS['local'] as string)
  return normalizeBaseUrl(override ?? fallback)
}

function extensionForMime(mimeType: string): string {
  const mime = (mimeType || 'audio/webm').split(';')[0]!.trim().toLowerCase()
  switch (mime) {
    case 'audio/wav':
    case 'audio/x-wav':
    case 'audio/wave':
      return 'wav'
    case 'audio/mpeg':
    case 'audio/mp3':
      return 'mp3'
    case 'audio/ogg':
      return 'ogg'
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/x-m4a':
      return 'm4a'
    case 'audio/flac':
      return 'flac'
    case 'audio/aac':
      return 'aac'
    default:
      return 'webm'
  }
}

async function requireKey(
  deps: SpeechProviderDeps,
  vendor: string,
  required: boolean,
  label: string
): Promise<string | null> {
  if (!required) {
    try {
      return await resolveVendorSecret(deps, vendor)
    } catch {
      return null
    }
  }
  const key = await resolveVendorSecret(deps, vendor)
  if (!key) {
    throw new ProceedError(
      'provider',
      `${vendor} ${label} API key is missing. Configure it through the SecretResolver (no key value was provided).`
    )
  }
  return key
}

async function httpFailure(
  vendor: string,
  label: string,
  response: any,
  secret?: string | null
): Promise<ProceedError> {
  const status = typeof response?.status === 'number' ? response.status : response?.ok ? 200 : 500
  let detail = ''
  try {
    if (typeof response?.text === 'function') {
      detail = String(await response.text()).replace(/\s+/g, ' ').trim().slice(0, 300)
    }
  } catch {
    detail = ''
  }
  detail = scrubSecret(detail, secret)
  return new ProceedError(
    'provider',
    `${vendor} ${label} request failed with status ${status}${detail ? `: ${detail}` : ''}`
  )
}

async function parseJsonResponse(response: any): Promise<any> {
  if (typeof response?.json === 'function') {
    try {
      return await response.json()
    } catch {
      const text = await readResponseBodyText(response)
      return text ? JSON.parse(text) : null
    }
  }
  const text = await readResponseBodyText(response)
  if (!text.trim()) return null
  return JSON.parse(text)
}

function isOk(response: any): boolean {
  if (typeof response?.ok === 'boolean') return response.ok
  const status = typeof response?.status === 'number' ? response.status : 200
  return status >= 200 && status < 300
}

function fetchImpl(deps: SpeechProviderDeps, vendor: string, label: string): typeof fetch {
  const fetchFn = deps.fetchFn ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    throw new ProceedError('provider', `${vendor} ${label} requires a fetch implementation`)
  }
  return fetchFn
}

/* ------------------------------------------------------------------ */
/* STT                                                                  */
/* ------------------------------------------------------------------ */

function createRecognitionInstance(deps: SpeechProviderDeps): WebSpeechRecognitionLike | null {
  const direct =
    deps.recognition ??
    deps.recognitionFactory ??
    deps.createRecognition ??
    deps.webSpeechRecognitionFactory ??
    deps.WebSpeechRecognition ??
    deps.speechRecognition
  const globalAny = globalThis as any
  const candidate: unknown =
    direct ?? globalAny.SpeechRecognition ?? globalAny.webkitSpeechRecognition ?? null

  if (candidate && typeof candidate === 'object' && typeof (candidate as any).start === 'function') {
    return candidate as WebSpeechRecognitionLike
  }
  if (typeof candidate === 'function') {
    try {
      const instance = (candidate as () => unknown)()
      if (instance && typeof (instance as any).start === 'function') {
        return instance as WebSpeechRecognitionLike
      }
    } catch {
      /* fall through to construction */
    }
    try {
      const instance = new (candidate as new () => unknown)()
      if (instance && typeof (instance as any).start === 'function') {
        return instance as WebSpeechRecognitionLike
      }
    } catch {
      /* no usable constructor */
    }
  }
  return null
}

async function transcribeWebSpeech(
  deps: SpeechProviderDeps,
  opts: { signal?: AbortSignal }
): Promise<{ text: string; language?: string }> {
  if (opts.signal?.aborted) throwIfAborted(opts.signal, 'webspeech')
  const recognition = createRecognitionInstance(deps)
  if (!recognition) {
    throw new ProceedError(
      'provider',
      'webspeech STT requires an injected WebSpeechRecognitionFactory/recognition (no SpeechRecognition constructor was available).'
    )
  }
  const timeoutMs = deps.timeoutMs ?? 15_000

  return new Promise<{ text: string; language?: string }>((resolvePromise, rejectPromise) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      try {
        const maybe = recognition.abort?.() ?? recognition.stop()
        if (maybe && typeof (maybe as any).catch === 'function') (maybe as any).catch(() => undefined)
      } catch {
        /* ignore */
      }
      const err = new Error('webspeech request aborted')
      err.name = 'AbortError'
      rejectPromise(err)
    }
    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
    }
    const settleResolve = (text: string): void => {
      if (settled) return
      settled = true
      cleanup()
      resolvePromise(deps.language ? { text, language: deps.language } : { text })
    }
    const settleReject = (error: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      rejectPromise(error)
    }

    recognition.continuous = false
    recognition.interimResults = true
    if (deps.language) recognition.lang = deps.language

    recognition.onresult = (event) => {
      try {
        const results = event.results
        const startIndex = typeof event.resultIndex === 'number' ? event.resultIndex : 0
        for (let i = startIndex; i < results.length; i++) {
          const result = results[i]!
          if (result.isFinal === false) continue
          const alternative = result[0]
          const transcript = alternative?.transcript ?? ''
          if (transcript) {
            settleResolve(transcript)
            return
          }
          if (result.isFinal) {
            settleResolve('')
            return
          }
        }
      } catch (error) {
        settleReject(
          error instanceof ProceedError
            ? error
            : new ProceedError('provider', `webspeech recognition result error: ${String(error)}`)
        )
      }
    }
    recognition.onerror = (event) => {
      const code = typeof event?.error === 'string' ? event.error : 'unknown'
      settleReject(new ProceedError('provider', `webspeech recognition error: ${code}`))
    }
    recognition.onend = () => {
      settleReject(
        new ProceedError('provider', 'webspeech recognition ended without a final result')
      )
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        try {
          const maybe = recognition.abort?.() ?? recognition.stop()
          if (maybe && typeof (maybe as any).catch === 'function') (maybe as any).catch(() => undefined)
        } catch {
          /* ignore */
        }
        const err = new Error(`webspeech recognition timed out after ${timeoutMs}ms (aborted)`)
        err.name = 'AbortError'
        rejectPromise(err)
      }, timeoutMs)
      ;(timer as unknown as { unref?: () => void }).unref?.()
    }

    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort()
        return
      }
      opts.signal.addEventListener('abort', onAbort, { once: true })
    }

    try {
      const started = recognition.start()
      if (started && typeof (started as any).catch === 'function') {
        ;(started as any).catch((error: unknown) =>
          settleReject(
            error instanceof ProceedError
              ? error
              : new ProceedError('provider', `webspeech recognition failed to start: ${String(error)}`)
          )
        )
      }
    } catch (error) {
      settleReject(
        new ProceedError('provider', `webspeech recognition failed to start: ${String(error)}`)
      )
    }
  })
}

export function createSpeechToText(ref: string, deps: SpeechProviderDeps = {}): SpeechToTextPort {
  const { vendor, model } = parseSpeechRef(ref, 'stt')
  const id = ref

  if (vendor === 'demo') {
    return {
      id,
      async transcribe(_audio, opts) {
        throwIfAborted(opts.signal ?? new AbortController().signal, 'demo')
        const text = deps.demoText ?? deps.demoTranscript ?? deps.transcript ?? 'search for meeting notes'
        return { text }
      }
    }
  }

  if (vendor === 'webspeech') {
    return {
      id,
      async transcribe(_audio, opts) {
        return transcribeWebSpeech(deps, { ...(opts.signal ? { signal: opts.signal } : {}) })
      }
    }
  }

  if (vendor === 'gemini') {
    return {
      id,
      async transcribe(audio, opts) {
        throwIfAborted(opts.signal ?? new AbortController().signal, 'gemini')
        const fetchFn = fetchImpl(deps, 'gemini', 'STT')
        const timeoutMs = deps.timeoutMs ?? 30_000
        const key = await requireKey(deps, 'gemini', true, 'STT')
        const combined = combineAbortSignals([opts.signal], timeoutMs, 'gemini')
        try {
          const baseUrl = baseUrlForSpeech('gemini', deps)
          const url = `${baseUrl}/models/${model}:generateContent`
          const headers: Record<string, string> = { 'content-type': 'application/json' }
          if (key) headers['x-goog-api-key'] = key
          const base64 = frameToBase64({ png: audio } as any)
          const body = {
            contents: [
              {
                role: 'user',
                parts: [
                  { inline_data: { mime_type: opts.mimeType, data: base64 } },
                  { text: 'Transcribe this audio exactly as spoken. Return only the transcription.' }
                ]
              }
            ]
          }
          let response: any
          try {
            response = await fetchFn(url, {
              method: 'POST',
              headers,
              body: JSON.stringify(body),
              signal: combined.signal
            })
          } catch (error) {
            if (combined.signal.aborted) throw abortErrorFor(combined, error, 'gemini', timeoutMs)
            const message = error instanceof Error ? error.message : String(error)
            throw new ProceedError('provider', `gemini STT request failed: ${scrubSecret(message.slice(0, 300), key)}`)
          }
          if (!isOk(response)) throw await httpFailure('gemini', 'STT', response, key)
          let payload: any
          try {
            payload = await parseJsonResponse(response)
          } catch {
            throw new ProceedError('provider', 'gemini STT returned malformed JSON')
          }
          const parts = payload?.candidates?.[0]?.content?.parts
          let text = ''
          if (Array.isArray(parts)) {
            for (const part of parts) {
              if (part && typeof part.text === 'string') text += part.text
            }
          }
          if (typeof text !== 'string') {
            throw new ProceedError('provider', 'gemini STT returned no transcription text')
          }
          return { text }
        } finally {
          combined.cleanup()
        }
      }
    }
  }

  // openai / local multipart transcriptions
  const required = vendor === 'openai'
  return {
    id,
    async transcribe(audio, opts) {
      throwIfAborted(opts.signal ?? new AbortController().signal, vendor)
      const fetchFn = fetchImpl(deps, vendor, 'STT')
      const timeoutMs = deps.timeoutMs ?? 30_000
      const key = await requireKey(deps, vendor, required, 'STT')
      const combined = combineAbortSignals([opts.signal], timeoutMs, vendor)
      try {
        const baseUrl = baseUrlForSpeech(vendor, deps)
        const url = `${baseUrl}/audio/transcriptions`
        const headers: Record<string, string> = {}
        if (key) headers.authorization = `Bearer ${key}`
        const form = new FormData()
        const bytes = new Uint8Array(audio)
        const blob = new Blob([bytes], { type: opts.mimeType })
        form.append('file', blob, `audio.${extensionForMime(opts.mimeType)}`)
        form.append('model', model)
        const language = deps.language
        if (language) form.append('language', language)
        let response: any
        try {
          response = await fetchFn(url, {
            method: 'POST',
            headers,
            body: form,
            signal: combined.signal
          })
        } catch (error) {
          if (combined.signal.aborted) throw abortErrorFor(combined, error, vendor, timeoutMs)
          const message = error instanceof Error ? error.message : String(error)
          throw new ProceedError('provider', `${vendor} STT request failed: ${scrubSecret(message.slice(0, 300), key)}`)
        }
        if (!isOk(response)) throw await httpFailure(vendor, 'STT', response, key)
        let payload: any
        try {
          payload = await parseJsonResponse(response)
        } catch {
          throw new ProceedError('provider', `${vendor} STT returned malformed JSON`)
        }
        if (!payload || typeof payload.text !== 'string') {
          throw new ProceedError('provider', `${vendor} STT returned no transcription text`)
        }
        const result: { text: string; language?: string } = { text: payload.text }
        if (typeof payload.language === 'string') result.language = payload.language
        return result
      } finally {
        combined.cleanup()
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Streaming partials (chunked re-transcription)                        */
/* ------------------------------------------------------------------ */

/**
 * Partial-transcription source for streaming voice UI.
 *
 * Honesty note: this is *chunked-partial* transcription, not token
 * streaming. `VoiceSession` accumulates a growing audio buffer and
 * re-transcribes the current copy from the start on each partial, so
 * every provider call is a windowed request over a larger buffer
 * (cost/latency grow with utterance length). True token-streaming STT
 * (e.g. a live-transcribe realtime API) plugs in behind this same
 * interface when a provider supports it, without changing callers:
 * only `transcribePartial`'s implementation would start a session and
 * yield interim text instead of re-sending the whole buffer.
 */
export interface StreamingTranscriber {
  readonly id?: string
  transcribePartial(audio: Uint8Array, mimeType: string, signal?: AbortSignal): Promise<string>
  transcribePartial(
    audio: Uint8Array,
    opts: { mimeType: string; signal?: AbortSignal }
  ): Promise<string>
}

/** Alias mirroring the naming of SpeechToTextPort/TextToSpeechPort. */
export type StreamingTranscriberPort = StreamingTranscriber

/**
 * Build a StreamingTranscriber for `ref` by delegating to the regular
 * STT port (`createSpeechToText(ref, deps)`), returning its text.
 *
 * WebSpeech note: the webspeech adapter already requests interim
 * results from the recognition engine but only resolves on a final
 * result, and it ignores the audio bytes (recognition is live). A
 * partial call therefore re-runs that adapter and returns its next
 * final text rather than a true interim event — kept deliberately
 * simple behind this interface; an interim-capable factory can be
 * adapted here later without touching VoiceSession.
 */
export function createStreamingTranscriber(
  ref: string,
  deps: SpeechProviderDeps = {}
): StreamingTranscriber {
  const stt = createSpeechToText(ref, deps)
  const transcribePartial = async (
    audio: Uint8Array,
    mimeOrOpts: string | { mimeType: string; signal?: AbortSignal },
    maybeSignal?: AbortSignal
  ): Promise<string> => {
    const mimeType =
      typeof mimeOrOpts === 'string' ? mimeOrOpts : mimeOrOpts?.mimeType
    const signal =
      typeof mimeOrOpts === 'string' ? maybeSignal : (mimeOrOpts?.signal ?? maybeSignal)
    if (signal?.aborted) {
      // Match the STT ports' abort shape (err.name === 'AbortError').
      throwIfAborted(signal, stt.id)
    }
    const result = await stt.transcribe(audio, {
      mimeType: mimeType || 'audio/webm',
      ...(signal ? { signal } : {})
    })
    return result?.text ?? ''
  }
  return {
    id: ref,
    transcribePartial: transcribePartial as StreamingTranscriber['transcribePartial']
  }
}

/* ------------------------------------------------------------------ */
/* TTS                                                                  */
/* ------------------------------------------------------------------ */

function createSynthesisInstance(deps: SpeechProviderDeps): SpeechSynthesisLike | null {
  const direct = deps.speechSynthesis ?? deps.synthesis ?? deps.speakSink
  if (direct && typeof direct.speak === 'function') return direct
  const globalAny = globalThis as any
  const globalSynth = globalAny.speechSynthesis
  if (globalSynth && typeof globalSynth.speak === 'function') {
    return globalSynth as SpeechSynthesisLike
  }
  return null
}

async function speakWebSpeech(deps: SpeechProviderDeps, text: string): Promise<void> {
  const synth = createSynthesisInstance(deps)
  if (!synth) {
    throw new ProceedError(
      'provider',
      'webspeech TTS requires an injected SpeechSynthesisLike (speak(text)) or a global speechSynthesis.'
    )
  }
  try {
    await synth.speak(text)
  } catch (error) {
    // Real browser speechSynthesis expects an utterance object, not raw text.
    const Utterance = (globalThis as any).SpeechSynthesisUtterance
    if (typeof Utterance !== 'function') throw error
    const utterance = new Utterance(text)
    await (synth.speak as (u: unknown) => void | Promise<void>)(utterance)
  }
}

export function createTextToSpeech(ref: string, deps: SpeechProviderDeps = {}): TextToSpeechPort {
  const { vendor, model } = parseSpeechRef(ref, 'tts')
  const id = ref

  if (vendor === 'demo') {
    return {
      id,
      async speak(_text, opts) {
        if (opts?.signal) throwIfAborted(opts.signal, 'demo')
      }
    }
  }

  if (vendor === 'webspeech') {
    return {
      id,
      async speak(text, opts) {
        if (opts?.signal) throwIfAborted(opts.signal, 'webspeech')
        await speakWebSpeech(deps, text)
        if (opts?.signal) throwIfAborted(opts.signal, 'webspeech')
      }
    }
  }

  if (vendor === 'os') {
    return {
      id,
      async speak(text, opts) {
        const signal = opts?.signal
        if (signal) throwIfAborted(signal, 'os')
        const synth = deps.speechSynthesis ?? createOsSpeechSynthesis(deps.osSpeech ?? {})
        const onAbort = (): void => {
          try {
            void synth.cancel?.()
          } catch {
            /* The player is already gone; the abort below is the outcome. */
          }
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        try {
          await synth.speak(text)
        } finally {
          signal?.removeEventListener('abort', onAbort)
        }
        // An abort that landed while the player was finishing still wins.
        if (signal) throwIfAborted(signal, 'os')
      }
    }
  }

  // openai / local TTS -> audio sink
  const required = vendor === 'openai'
  return {
    id,
    async speak(text, opts) {
      if (opts?.signal) throwIfAborted(opts.signal, vendor)
      const sink = deps.audioSink ?? deps.sink ?? deps.onAudio
      if (!sink) {
        throw new ProceedError(
          'provider',
          `${vendor} TTS requires an injected audioSink (bytes, mimeType) => Promise<void> to receive speech audio.`
        )
      }
      const fetchFn = fetchImpl(deps, vendor, 'TTS')
      const timeoutMs = deps.timeoutMs ?? 30_000
      const key = await requireKey(deps, vendor, required, 'TTS')
      const combined = combineAbortSignals([opts?.signal], timeoutMs, vendor)
      try {
        const baseUrl = baseUrlForSpeech(vendor, deps)
        const url = `${baseUrl}/audio/speech`
        const headers: Record<string, string> = { 'content-type': 'application/json' }
        if (key) headers.authorization = `Bearer ${key}`
        let response: any
        try {
          response = await fetchFn(url, {
            method: 'POST',
            headers,
            body: JSON.stringify({ model, voice: deps.voice ?? 'alloy', input: text }),
            signal: combined.signal
          })
        } catch (error) {
          if (combined.signal.aborted) throw abortErrorFor(combined, error, vendor, timeoutMs)
          const message = error instanceof Error ? error.message : String(error)
          throw new ProceedError('provider', `${vendor} TTS request failed: ${scrubSecret(message.slice(0, 300), key)}`)
        }
        if (!isOk(response)) throw await httpFailure(vendor, 'TTS', response, key)
        let bytes: Uint8Array
        if (typeof response?.arrayBuffer === 'function') {
          bytes = new Uint8Array(await response.arrayBuffer())
        } else {
          bytes = new Uint8Array(await readResponseBodyText(response).then((t) => new TextEncoder().encode(t)))
        }
        let mimeType = 'audio/mpeg'
        try {
          const headerValue =
            typeof response?.headers?.get === 'function' ? response.headers.get('content-type') : null
          if (headerValue) mimeType = String(headerValue).split(';')[0]!.trim() || mimeType
        } catch {
          /* keep default */
        }
        await sink(bytes, mimeType)
      } finally {
        combined.cleanup()
      }
    }
  }
}
