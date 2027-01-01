/**
 * VoiceSession: push-to-talk FSM around a SpeechToTextPort.
 *
 * States: idle -> listening -> processing -> idle (success) | error.
 * Audio chunks accumulate while listening; maxDurationMs and maxBytes are
 * enforced with typed ProceedErrors, and empty audio/transcripts fail
 * closed. `cancel()` aborts the in-flight transcription and returns to
 * idle. Duration is checked on pushChunk/stopAndTranscribe (push-to-talk
 * clients call stop on release), using an injectable clock for tests.
 *
 * Streaming partials (opt-in): with `streamIntervalMs > 0`, pushChunk
 * periodically fires a background "partial" transcription of the audio
 * accumulated so far and emits `{ type: 'transcript', text, final: false }`
 * for non-empty text that differs from the previous partial. The first
 * partial fires as soon as `minPartialBytes` have accumulated; later
 * partials additionally require `streamIntervalMs` elapsed since the
 * previous partial attempt started, and only one partial is ever in
 * flight. Partials are chunked re-transcriptions of the growing buffer
 * (see `createStreamingTranscriber` in speechProviders.ts), never token
 * streaming. A failing partial never throws out of pushChunk and never
 * kills the session: it is recorded on `lastPartialError` and reported
 * to the optional `onPartialError` callback. `stopAndTranscribe()` and
 * `cancel()` abort any in-flight partial (per-partial AbortController)
 * and discard its result; the final transcription is unaffected. With
 * streaming off (the default, interval 0) behaviour is exactly the
 * pre-streaming push-to-talk cycle.
 */
import {
  ProceedError,
  type ProceedEvent,
  type SpeechToTextPort
} from '@shared/proceeder/core'
import type { StreamingTranscriber } from './speechProviders'

export type VoiceSessionState = 'idle' | 'listening' | 'processing' | 'error'

export interface VoiceSessionDeps {
  stt?: SpeechToTextPort
  speechToText?: SpeechToTextPort
  transcribePort?: SpeechToTextPort
  provider?: SpeechToTextPort
  onEvent?: (event: ProceedEvent) => void
  onTranscript?: (text: string) => void
  maxDurationMs?: number
  maxBytes?: number
  mimeType?: string
  now?: () => number
  /** Streaming partial interval in ms; 0 (default) disables partials. */
  streamIntervalMs?: number
  /** Minimum newly-accumulated bytes before a partial is attempted. */
  minPartialBytes?: number
  /** Called with a failed partial's error; defaults to swallow+record. */
  onPartialError?: (error: unknown) => void
  /**
   * Optional partials source (see createStreamingTranscriber). When
   * omitted, partials go through the STT port: its `transcribePartial`
   * method if it has one, otherwise `transcribe`.
   */
  streamingTranscriber?: StreamingTranscriber
  /** Alias for streamingTranscriber. */
  streamTranscriber?: StreamingTranscriber
}

/** Alias kept for callers that name the deps object `...Options`. */
export type VoiceSessionOptions = VoiceSessionDeps

export const DEFAULT_VOICE_MAX_DURATION_MS = 60_000
export const DEFAULT_VOICE_MAX_BYTES = 25 * 1024 * 1024
export const DEFAULT_VOICE_STREAM_INTERVAL_MS = 0
export const DEFAULT_VOICE_MIN_PARTIAL_BYTES = 8192

function isSpeechToTextPort(value: unknown): value is SpeechToTextPort {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as { transcribe?: unknown }).transcribe === 'function'
  )
}

function makeAbortError(message: string): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

function isStreamingTranscriber(value: unknown): value is StreamingTranscriber {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as { transcribePartial?: unknown }).transcribePartial === 'function'
  )
}

/** Adapt a partials-only source to the full transcribe port (final pass). */
function streamingAsSpeechToText(streaming: StreamingTranscriber): SpeechToTextPort {
  return {
    id: streaming.id ?? 'streaming:partial',
    async transcribe(audio, opts) {
      const text = await streaming.transcribePartial(audio, opts.mimeType, opts.signal)
      return { text }
    }
  }
}

export class VoiceSession {
  private stt: SpeechToTextPort
  private readonly onEvent?: (event: ProceedEvent) => void
  private readonly onTranscript?: (text: string) => void
  private readonly maxDurationMs: number
  private readonly maxBytes: number
  private readonly mimeType: string
  private readonly now: () => number
  private readonly streamIntervalMs: number
  private readonly minPartialBytes: number
  private readonly onPartialError?: (error: unknown) => void
  private readonly streamingTranscriber: StreamingTranscriber | null

  private currentState: VoiceSessionState = 'idle'
  private chunks: Uint8Array[] = []
  private totalBytes = 0
  private startedAt = 0
  private controller: AbortController | null = null
  private cancelled = false
  /* Streaming-partials bookkeeping (inert while streaming is off). */
  private bytesSincePartial = 0
  private emittedPartialText = ''
  private lastPartialAt: number | null = null
  private partialController: AbortController | null = null
  private partialGeneration = 0
  private partialError: unknown = null

  constructor(deps: VoiceSessionDeps)
  constructor(stt: SpeechToTextPort, deps?: Omit<VoiceSessionDeps, 'stt' | 'speechToText' | 'transcribePort' | 'provider'>)
  constructor(stt: SpeechToTextPort, onEvent: (event: ProceedEvent) => void)
  constructor(
    first: VoiceSessionDeps | SpeechToTextPort,
    second:
      | Omit<VoiceSessionDeps, 'stt' | 'speechToText' | 'transcribePort' | 'provider'>
      | ((event: ProceedEvent) => void) = {}
  ) {
    const secondDeps: Omit<VoiceSessionDeps, 'stt' | 'speechToText' | 'transcribePort' | 'provider'> =
      typeof second === 'function' ? { onEvent: second } : second
    const streamingOnly =
      !isSpeechToTextPort(first) && isStreamingTranscriber(first) ? first : null
    const deps: VoiceSessionDeps = isSpeechToTextPort(first)
      ? { ...secondDeps, stt: first }
      : streamingOnly
        ? {
            ...secondDeps,
            stt: streamingAsSpeechToText(streamingOnly),
            streamingTranscriber: streamingOnly
          }
        : { ...first, ...secondDeps }
    let stt = deps.stt ?? deps.speechToText ?? deps.transcribePort ?? deps.provider
    let streamingTranscriber: StreamingTranscriber | null =
      deps.streamingTranscriber ?? deps.streamTranscriber ?? null
    if (stt && typeof stt.transcribe !== 'function' && isStreamingTranscriber(stt)) {
      // A partials-only source was passed where an STT port was expected:
      // its final pass is the same transcribePartial call.
      streamingTranscriber ??= stt as unknown as StreamingTranscriber
      stt = streamingAsSpeechToText(stt as unknown as StreamingTranscriber)
    }
    if (!stt || typeof stt.transcribe !== 'function') {
      throw new ProceedError(
        'voice-config',
        'VoiceSession requires a SpeechToTextPort (pass { stt } or a port as the first argument).'
      )
    }
    this.stt = stt
    this.streamingTranscriber = streamingTranscriber
    this.onEvent = deps.onEvent
    this.onTranscript = deps.onTranscript
    this.maxDurationMs = deps.maxDurationMs ?? DEFAULT_VOICE_MAX_DURATION_MS
    this.maxBytes = deps.maxBytes ?? DEFAULT_VOICE_MAX_BYTES
    this.mimeType = deps.mimeType ?? 'audio/webm'
    this.now = deps.now ?? (() => Date.now())
    this.streamIntervalMs = deps.streamIntervalMs ?? DEFAULT_VOICE_STREAM_INTERVAL_MS
    this.minPartialBytes = Math.max(0, deps.minPartialBytes ?? DEFAULT_VOICE_MIN_PARTIAL_BYTES)
    this.onPartialError = deps.onPartialError
  }

  get state(): VoiceSessionState {
    return this.currentState
  }

  /** Backwards-friendly state accessor mirroring the session sub-state names. */
  getState(): VoiceSessionState {
    return this.currentState
  }

  /** Last partial-transcription error (swallowed; never fatal), or null. */
  get lastPartialError(): unknown {
    return this.partialError
  }

  /** Whether a background partial transcription is currently in flight. */
  get hasPartialInFlight(): boolean {
    return this.partialController !== null
  }

  /** Latest emitted partial text for this utterance ('' when none yet). */
  get lastPartialText(): string {
    return this.emittedPartialText
  }

  start(): void {
    if (this.currentState === 'listening') return
    if (this.currentState === 'processing') {
      throw new ProceedError('voice-state', 'Cannot start voice capture while processing a transcription.')
    }
    this.abortInFlightPartial()
    this.bytesSincePartial = 0
    this.emittedPartialText = ''
    this.partialError = null
    this.lastPartialAt = null
    this.chunks = []
    this.totalBytes = 0
    this.cancelled = false
    this.controller = new AbortController()
    this.startedAt = this.now()
    this.currentState = 'listening'
    this.emit({ type: 'state', state: 'listening' })
  }

  pushChunk(bytes: Uint8Array): void {
    if (this.currentState !== 'listening') {
      throw new ProceedError(
        'voice-state',
        `pushChunk requires the listening state (current state: ${this.currentState}).`
      )
    }
    if (!(bytes instanceof Uint8Array)) {
      throw new ProceedError('voice-state', 'pushChunk requires a Uint8Array audio chunk.')
    }
    if (bytes.length === 0) return
    this.assertWithinDuration()
    if (this.totalBytes + bytes.length > this.maxBytes) {
      const message = `Voice audio exceeds the maximum size of ${this.maxBytes} bytes.`
      this.abortInFlightPartial()
      this.chunks = []
      this.totalBytes = 0
      this.currentState = 'error'
      this.emit({ type: 'error', message })
      this.emit({ type: 'state', state: 'error' })
      throw new ProceedError('voice-too-large', message)
    }
    // Copy: callers (recorder buffers) may reuse/mutate their arrays.
    this.chunks.push(new Uint8Array(bytes))
    this.totalBytes += bytes.length
    this.bytesSincePartial += bytes.length
    // Streaming partials are fire-and-forget from here: maybeStartPartial
    // never throws (validation errors above still do, as before), so a
    // partial-provider failure can never break audio capture.
    this.maybeStartPartial()
  }

  async stopAndTranscribe(): Promise<string> {
    if (this.currentState !== 'listening') {
      throw new ProceedError(
        'voice-state',
        `stopAndTranscribe requires the listening state (current state: ${this.currentState}).`
      )
    }
    // The final pass supersedes any in-flight partial: abort it (its
    // result is generation-guarded and will be discarded), then
    // transcribe the full audio exactly as when streaming is off.
    this.abortInFlightPartial()
    this.assertWithinDuration()

    const audio = this.assembleAudio()
    if (audio.length === 0) {
      const message = 'Cannot transcribe empty audio: no voice chunks were captured.'
      this.currentState = 'error'
      this.emit({ type: 'error', message })
      this.emit({ type: 'state', state: 'error' })
      throw new ProceedError('voice-empty', message)
    }

    this.cancelled = false
    const controller = this.controller ?? new AbortController()
    this.controller = controller
    this.currentState = 'processing'
    // Internal FSM state is `processing`; the shared ProceedRunState has no
    // such member, so the emitted engine state is `thinking`.
    this.emit({ type: 'state', state: 'thinking' })

    let result: { text: string; language?: string }
    try {
      result = await this.stt.transcribe(audio, {
        mimeType: this.mimeType,
        signal: controller.signal
      })
    } catch (error) {
      if (this.cancelled || controller.signal.aborted) {
        // cancel() already moved the session to idle and emitted.
        this.currentState = 'idle'
        this.chunks = []
        this.totalBytes = 0
        this.controller = null
        if (error instanceof Error && error.name === 'AbortError') throw error
        throw makeAbortError('voice transcription aborted')
      }
      const message = error instanceof Error ? error.message : String(error)
      this.chunks = []
      this.totalBytes = 0
      this.controller = null
      this.currentState = 'error'
      this.emit({ type: 'error', message })
      this.emit({ type: 'state', state: 'error' })
      throw error
    }

    if (this.cancelled) {
      this.currentState = 'idle'
      this.chunks = []
      this.totalBytes = 0
      this.controller = null
      throw makeAbortError('voice transcription aborted')
    }

    const text = result?.text ?? ''
    if (!text || !text.trim()) {
      const message = 'Voice transcription returned no text.'
      this.chunks = []
      this.totalBytes = 0
      this.controller = null
      this.currentState = 'error'
      this.emit({ type: 'error', message })
      this.emit({ type: 'state', state: 'error' })
      throw new ProceedError('voice-empty', message)
    }

    this.chunks = []
    this.totalBytes = 0
    this.controller = null
    this.emit({ type: 'transcript', text, final: true })
    this.onTranscript?.(text)
    this.currentState = 'idle'
    this.emit({ type: 'state', state: 'idle' })
    return text
  }

  /** Alias for stopAndTranscribe (push-to-talk release handlers). */
  async stop(): Promise<string> {
    return this.stopAndTranscribe()
  }

  cancel(): void {
    // Abort any in-flight partial first; its result is discarded.
    this.abortInFlightPartial()
    if (this.currentState === 'idle') return
    this.cancelled = true
    try {
      this.controller?.abort()
    } catch {
      /* ignore */
    }
    this.chunks = []
    this.totalBytes = 0
    this.controller = null
    this.currentState = 'idle'
    this.emit({ type: 'state', state: 'idle' })
  }

  private assertWithinDuration(): void {
    if (this.maxDurationMs <= 0) return
    const elapsed = this.now() - this.startedAt
    if (elapsed > this.maxDurationMs) {
      const message = `Voice capture exceeds the maximum duration of ${this.maxDurationMs}ms.`
      this.abortInFlightPartial()
      this.chunks = []
      this.totalBytes = 0
      this.currentState = 'error'
      this.emit({ type: 'error', message })
      this.emit({ type: 'state', state: 'error' })
      throw new ProceedError('voice-too-long', message)
    }
  }

  /* ---------------------------------------------------------------- */
  /* Streaming partials                                                */
  /* ---------------------------------------------------------------- */

  /**
   * Start a background partial transcription when streaming is on, at
   * least minPartialBytes have accumulated since the last attempt, the
   * interval since the last attempt has elapsed (the first attempt of
   * an utterance is eligible as soon as the byte threshold is met),
   * and no partial is already in flight. Never throws.
   */
  private maybeStartPartial(): void {
    try {
      if (this.streamIntervalMs <= 0) return
      if (this.currentState !== 'listening') return
      if (this.partialController) return
      if (this.bytesSincePartial < this.minPartialBytes) return
      const nowMs = this.now()
      if (this.lastPartialAt !== null && nowMs - this.lastPartialAt < this.streamIntervalMs) {
        return
      }
      const audio = this.assembleAudio()
      if (audio.length === 0) return
      const controller = new AbortController()
      this.partialController = controller
      const generation = this.partialGeneration
      this.bytesSincePartial = 0
      this.lastPartialAt = nowMs
      void this.runPartial(audio, controller, generation)
    } catch (error) {
      this.recordPartialError(error)
    }
  }

  private async runPartial(
    audio: Uint8Array,
    controller: AbortController,
    generation: number
  ): Promise<void> {
    try {
      const text = await this.transcribePartialAudio(audio, controller.signal)
      // Discard results from a partial that stop/cancel/an error path
      // superseded while it was in flight — even if the provider
      // ignored the abort signal and resolved anyway.
      if (generation !== this.partialGeneration) return
      if (controller.signal.aborted) return
      if (this.currentState !== 'listening') return
      if (this.partialController !== controller) return
      if (!text || !text.trim()) return
      if (text === this.emittedPartialText) return
      this.emittedPartialText = text
      this.emit({ type: 'transcript', text, final: false })
    } catch (error) {
      if (generation !== this.partialGeneration) return
      if (controller.signal.aborted) return
      if (this.currentState !== 'listening') return
      this.recordPartialError(error)
    } finally {
      if (this.partialController === controller) this.partialController = null
    }
  }

  private async transcribePartialAudio(audio: Uint8Array, signal: AbortSignal): Promise<string> {
    const streaming =
      this.streamingTranscriber ??
      (isStreamingTranscriber(this.stt) ? (this.stt as unknown as StreamingTranscriber) : null)
    if (streaming) {
      return streaming.transcribePartial(audio, this.mimeType, signal)
    }
    const result = await this.stt.transcribe(audio, { mimeType: this.mimeType, signal })
    return result?.text ?? ''
  }

  private recordPartialError(error: unknown): void {
    this.partialError = error
    try {
      this.onPartialError?.(error)
    } catch {
      /* A consumer callback must never kill capture. */
    }
  }

  /** Abort + invalidate the in-flight partial (if any). Emits nothing. */
  private abortInFlightPartial(): void {
    this.partialGeneration++
    const controller = this.partialController
    this.partialController = null
    if (controller) {
      try {
        controller.abort()
      } catch {
        /* ignore */
      }
    }
  }

  private assembleAudio(): Uint8Array {
    const out = new Uint8Array(this.totalBytes)
    let offset = 0
    for (const chunk of this.chunks) {
      out.set(chunk, offset)
      offset += chunk.length
    }
    return out
  }

  private emit(event: ProceedEvent): void {
    this.onEvent?.(event)
  }
}
