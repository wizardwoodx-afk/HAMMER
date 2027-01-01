import { describe, expect, it, vi } from 'vitest'
import {
  ProceedError,
  type ProceedEvent,
  type SpeechToTextPort
} from '@shared/proceeder/core'
import {
  VoiceSession,
  DEFAULT_VOICE_MIN_PARTIAL_BYTES,
  DEFAULT_VOICE_STREAM_INTERVAL_MS
} from './voiceSession'
import { createSpeechToText, type StreamingTranscriber } from './speechProviders'
import * as voiceIndex from './index'

function fakeStt(impl?: SpeechToTextPort['transcribe']): SpeechToTextPort {
  return {
    id: 'fake:test',
    transcribe:
      impl ??
      (async (audio, opts) => {
        expect(opts.mimeType).toBe('audio/webm')
        return { text: `heard ${audio.length} bytes` }
      })
  }
}

describe('voice index', () => {
  it('re-exports speech factories and VoiceSession', () => {
    expect(typeof voiceIndex.createSpeechToText).toBe('function')
    expect(typeof voiceIndex.createTextToSpeech).toBe('function')
    expect(typeof voiceIndex.createStreamingTranscriber).toBe('function')
    expect(typeof voiceIndex.VoiceSession).toBe('function')
  })
})

describe('VoiceSession', () => {
  it('runs a full push-to-talk cycle and emits transcript final then idle', async () => {
    const events: ProceedEvent[] = []
    const session = new VoiceSession({
      stt: fakeStt(),
      onEvent: (event) => events.push(event)
    })
    expect(session.state).toBe('idle')
    session.start()
    expect(session.state).toBe('listening')
    session.pushChunk(new Uint8Array([1, 2]))
    session.pushChunk(new Uint8Array([3]))
    const text = await session.stopAndTranscribe()
    expect(text).toBe('heard 3 bytes')
    expect(session.state).toBe('idle')
    expect(events).toEqual([
      { type: 'state', state: 'listening' },
      { type: 'state', state: 'thinking' },
      { type: 'transcript', text: 'heard 3 bytes', final: true },
      { type: 'state', state: 'idle' }
    ])
  })

  it('works with the demo STT provider end to end', async () => {
    const events: ProceedEvent[] = []
    const session = new VoiceSession({
      stt: createSpeechToText('demo:scripted'),
      onEvent: (event) => events.push(event)
    })
    session.start()
    session.pushChunk(new Uint8Array([7, 7]))
    await expect(session.stopAndTranscribe()).resolves.toBe('search for meeting notes')
    expect(events).toContainEqual({
      type: 'transcript',
      text: 'search for meeting notes',
      final: true
    })
  })

  it('empty audio fails with a typed voice-empty error and error state', async () => {
    const events: ProceedEvent[] = []
    const session = new VoiceSession({
      stt: fakeStt(),
      onEvent: (event) => events.push(event)
    })
    session.start()
    const error = await session.stopAndTranscribe().then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(ProceedError)
    expect((error as ProceedError).code).toBe('voice-empty')
    expect(session.state).toBe('error')
    expect(events.some((e) => e.type === 'error')).toBe(true)
  })

  it('overflow beyond maxBytes throws voice-too-large and lands in error', () => {
    const session = new VoiceSession({ stt: fakeStt(), maxBytes: 4 })
    session.start()
    session.pushChunk(new Uint8Array([1, 2, 3]))
    let caught: unknown
    try {
      session.pushChunk(new Uint8Array([4, 5]))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ProceedError)
    expect((caught as ProceedError).code).toBe('voice-too-large')
    expect(session.state).toBe('error')
  })

  it('exceeding maxDurationMs throws voice-too-long (checked on stop)', async () => {
    let now = 1_000
    const session = new VoiceSession({
      stt: fakeStt(),
      maxDurationMs: 100,
      now: () => now
    })
    session.start()
    session.pushChunk(new Uint8Array([1]))
    now = 5_000
    const error = await session.stopAndTranscribe().then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(ProceedError)
    expect((error as ProceedError).code).toBe('voice-too-long')
    expect(session.state).toBe('error')
  })

  it('pushChunk outside listening throws voice-state', () => {
    const session = new VoiceSession({ stt: fakeStt() })
    expect(() => session.pushChunk(new Uint8Array([1]))).toThrowError(
      expect.objectContaining({ code: 'voice-state' })
    )
  })

  it('cancel during processing aborts the STT call and returns to idle', async () => {
    const events: ProceedEvent[] = []
    const stt: SpeechToTextPort = {
      id: 'fake:hang',
      async transcribe(_audio, opts) {
        return new Promise((_resolve, reject) => {
          opts.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('aborted')
              err.name = 'AbortError'
              reject(err)
            },
            { once: true }
          )
        })
      }
    }
    const session = new VoiceSession({ stt, onEvent: (event) => events.push(event) })
    session.start()
    session.pushChunk(new Uint8Array([1]))
    const pending = session.stopAndTranscribe()
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(session.state).toBe('processing')
    session.cancel()
    await assertion
    expect(session.state).toBe('idle')
    expect(events[events.length - 1]).toEqual({ type: 'state', state: 'idle' })
  })

  it('cancel while listening discards audio and returns to idle', () => {
    const session = new VoiceSession({ stt: fakeStt() })
    session.start()
    session.pushChunk(new Uint8Array([1, 2]))
    session.cancel()
    expect(session.state).toBe('idle')
    expect(() => session.pushChunk(new Uint8Array([1]))).toThrowError(
      expect.objectContaining({ code: 'voice-state' })
    )
  })

  it('STT failures propagate and land in error state', async () => {
    const boom = new Error('STT provider exploded')
    const session = new VoiceSession({
      stt: fakeStt(async () => {
        throw boom
      })
    })
    session.start()
    session.pushChunk(new Uint8Array([1]))
    await expect(session.stopAndTranscribe()).rejects.toBe(boom)
    expect(session.state).toBe('error')
  })

  it('copies pushed chunks so caller mutation does not corrupt audio', async () => {
    const seenLengths: number[] = []
    const stt: SpeechToTextPort = {
      id: 'fake:copy',
      async transcribe(audio) {
        seenLengths.push(audio.length, audio[0] ?? -1)
        return { text: 'ok' }
      }
    }
    const session = new VoiceSession({ stt })
    session.start()
    const chunk = new Uint8Array([42])
    session.pushChunk(chunk)
    chunk[0] = 7
    await session.stopAndTranscribe()
    expect(seenLengths).toEqual([1, 42])
  })

  it('constructor requires a speech port', () => {
    expect(() => new VoiceSession({} as never)).toThrowError(
      expect.objectContaining({ code: 'voice-config' })
    )
    const transcribe = vi.fn(async () => ({ text: 'x' }))
    const byPort = new VoiceSession({ id: 'p', transcribe } as SpeechToTextPort)
    expect(byPort.state).toBe('idle')
  })
})

async function flushPartials(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.resolve()
}

describe('VoiceSession streaming partials', () => {
  it('defaults: streaming off and minPartialBytes 8192', () => {
    expect(DEFAULT_VOICE_STREAM_INTERVAL_MS).toBe(0)
    expect(DEFAULT_VOICE_MIN_PARTIAL_BYTES).toBe(8192)
  })

  it('emits growing partials during a long utterance, final stays correct', async () => {
    const events: ProceedEvent[] = []
    const calls: number[] = []
    let now = 1_000
    const stt: SpeechToTextPort = {
      id: 'fake:growing',
      async transcribe(audio) {
        calls.push(audio.length)
        return { text: `heard ${audio.length} bytes` }
      }
    }
    const session = new VoiceSession({
      stt,
      onEvent: (event) => events.push(event),
      streamIntervalMs: 100,
      minPartialBytes: 4,
      now: () => now
    })
    session.start()
    // First partial: eligible as soon as minPartialBytes accumulate.
    session.pushChunk(new Uint8Array([1, 2, 3, 4]))
    await flushPartials()
    expect(events).toContainEqual({ type: 'transcript', text: 'heard 4 bytes', final: false })

    // Enough new bytes but interval not yet elapsed: no new partial.
    session.pushChunk(new Uint8Array([5, 6, 7, 8]))
    await flushPartials()
    expect(calls).toEqual([4])

    // Interval elapsed + enough bytes: second partial over grown buffer.
    now = 1_150
    session.pushChunk(new Uint8Array([9]))
    await flushPartials()
    expect(calls).toEqual([4, 9])
    expect(session.lastPartialText).toBe('heard 9 bytes')

    // One more byte (below minPartialBytes) only affects the final pass.
    session.pushChunk(new Uint8Array([10]))
    const text = await session.stopAndTranscribe()
    expect(text).toBe('heard 10 bytes')
    expect(calls).toEqual([4, 9, 10])
    expect(events).toEqual([
      { type: 'state', state: 'listening' },
      { type: 'transcript', text: 'heard 4 bytes', final: false },
      { type: 'transcript', text: 'heard 9 bytes', final: false },
      { type: 'state', state: 'thinking' },
      { type: 'transcript', text: 'heard 10 bytes', final: true },
      { type: 'state', state: 'idle' }
    ])
  })

  it('no partials when streaming is off (explicit interval 0)', async () => {
    const events: ProceedEvent[] = []
    const calls: number[] = []
    const session = new VoiceSession({
      stt: fakeStt(async (audio) => {
        calls.push(audio.length)
        return { text: `heard ${audio.length} bytes` }
      }),
      onEvent: (event) => events.push(event),
      streamIntervalMs: 0,
      minPartialBytes: 1
    })
    session.start()
    session.pushChunk(new Uint8Array([1, 2, 3]))
    await flushPartials()
    session.pushChunk(new Uint8Array([4, 5, 6, 7]))
    await flushPartials()
    await expect(session.stopAndTranscribe()).resolves.toBe('heard 7 bytes')
    expect(calls).toEqual([7])
    expect(events.filter((e) => e.type === 'transcript')).toEqual([
      { type: 'transcript', text: 'heard 7 bytes', final: true }
    ])
  })

  it('default minPartialBytes suppresses partials for short audio', async () => {
    const events: ProceedEvent[] = []
    const session = new VoiceSession({
      stt: fakeStt(),
      onEvent: (event) => events.push(event),
      streamIntervalMs: 1
    })
    session.start()
    session.pushChunk(new Uint8Array([1, 2, 3]))
    await flushPartials()
    expect(events.some((e) => e.type === 'transcript')).toBe(false)
    await session.stopAndTranscribe()
    expect(events.filter((e) => e.type === 'transcript')).toEqual([
      { type: 'transcript', text: 'heard 3 bytes', final: true }
    ])
  })

  it('a failing partial does not throw, emit error, or kill the session', async () => {
    const events: ProceedEvent[] = []
    const boom = new Error('partial provider exploded')
    let call = 0
    const stt: SpeechToTextPort = {
      id: 'fake:flaky-partial',
      async transcribe(audio) {
        call++
        if (call === 1) throw boom
        return { text: `heard ${audio.length} bytes` }
      }
    }
    // Even a throwing consumer callback must not break capture.
    const onPartialError = vi.fn(() => {
      throw new Error('consumer bug')
    })
    let now = 0
    const session = new VoiceSession({
      stt,
      onEvent: (event) => events.push(event),
      streamIntervalMs: 1,
      minPartialBytes: 2,
      onPartialError,
      now: () => now
    })
    session.start()
    expect(() => session.pushChunk(new Uint8Array([1, 2]))).not.toThrow()
    await flushPartials()
    expect(onPartialError).toHaveBeenCalledTimes(1)
    expect(onPartialError).toHaveBeenCalledWith(boom)
    expect(session.lastPartialError).toBe(boom)
    expect(session.state).toBe('listening')
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(events.some((e) => e.type === 'transcript')).toBe(false)

    // Session survives: a later partial and the final pass both work.
    now = 100
    session.pushChunk(new Uint8Array([3, 4]))
    await flushPartials()
    expect(events).toContainEqual({ type: 'transcript', text: 'heard 4 bytes', final: false })
    await expect(session.stopAndTranscribe()).resolves.toBe('heard 4 bytes')
    expect(session.state).toBe('idle')
  })

  it('cancel during listening aborts the in-flight partial', async () => {
    const events: ProceedEvent[] = []
    let partialAborted = false
    const stt: SpeechToTextPort = {
      id: 'fake:hanging-partial',
      transcribe(_audio, opts) {
        return new Promise((_resolve, reject) => {
          opts.signal?.addEventListener(
            'abort',
            () => {
              partialAborted = true
              const err = new Error('aborted')
              err.name = 'AbortError'
              reject(err)
            },
            { once: true }
          )
        })
      }
    }
    const session = new VoiceSession({
      stt,
      onEvent: (event) => events.push(event),
      streamIntervalMs: 1,
      minPartialBytes: 2
    })
    session.start()
    session.pushChunk(new Uint8Array([1, 2]))
    expect(session.hasPartialInFlight).toBe(true)
    session.cancel()
    expect(partialAborted).toBe(true)
    expect(session.state).toBe('idle')
    await flushPartials()
    expect(events.some((e) => e.type === 'transcript')).toBe(false)
    expect(session.lastPartialError).toBeNull()
  })

  it('stopAndTranscribe cancels a hanging partial and still returns the final text', async () => {
    const events: ProceedEvent[] = []
    const calls: number[] = []
    const stt: SpeechToTextPort = {
      id: 'fake:partial-then-final',
      transcribe(audio, opts) {
        calls.push(audio.length)
        if (calls.length === 1) {
          // Partial pass: hang until aborted.
          return new Promise((_resolve, reject) => {
            opts.signal?.addEventListener(
              'abort',
              () => {
                const err = new Error('aborted')
                err.name = 'AbortError'
                reject(err)
              },
              { once: true }
            )
          })
        }
        return Promise.resolve({ text: `final ${audio.length} bytes` })
      }
    }
    const session = new VoiceSession({
      stt,
      onEvent: (event) => events.push(event),
      streamIntervalMs: 1,
      minPartialBytes: 2
    })
    session.start()
    session.pushChunk(new Uint8Array([1, 2, 3, 4, 5, 6]))
    expect(session.hasPartialInFlight).toBe(true)
    await expect(session.stopAndTranscribe()).resolves.toBe('final 6 bytes')
    expect(calls).toEqual([6, 6])
    await flushPartials()
    expect(events.filter((e) => e.type === 'transcript')).toEqual([
      { type: 'transcript', text: 'final 6 bytes', final: true }
    ])
    expect(session.state).toBe('idle')
  })

  it('empty and duplicate partial texts are not emitted', async () => {
    const events: ProceedEvent[] = []
    const replies = ['', 'same partial', 'same partial', 'final text']
    let call = 0
    const stt: SpeechToTextPort = {
      id: 'fake:empty-dup',
      async transcribe() {
        const text = replies[call] ?? 'final text'
        call++
        return { text }
      }
    }
    let now = 0
    const session = new VoiceSession({
      stt,
      onEvent: (event) => events.push(event),
      streamIntervalMs: 10,
      minPartialBytes: 2,
      now: () => now
    })
    session.start()
    session.pushChunk(new Uint8Array([1, 2]))
    await flushPartials()
    now = 100
    session.pushChunk(new Uint8Array([3, 4]))
    await flushPartials()
    now = 200
    session.pushChunk(new Uint8Array([5, 6]))
    await flushPartials()
    await expect(session.stopAndTranscribe()).resolves.toBe('final text')
    expect(events.filter((e) => e.type === 'transcript')).toEqual([
      { type: 'transcript', text: 'same partial', final: false },
      { type: 'transcript', text: 'final text', final: true }
    ])
  })

  it('prefers an injected streamingTranscriber for partials, STT for the final', async () => {
    const events: ProceedEvent[] = []
    const sttCalls: number[] = []
    const partialCalls: number[] = []
    const stt: SpeechToTextPort = {
      id: 'fake:final-only',
      async transcribe(audio) {
        sttCalls.push(audio.length)
        return { text: `stt ${audio.length} bytes` }
      }
    }
    const streamingTranscriber: StreamingTranscriber = {
      id: 'fake:streaming',
      async transcribePartial(audio) {
        partialCalls.push(audio.length)
        return `partial ${audio.length} bytes`
      }
    }
    let now = 0
    const session = new VoiceSession({
      stt,
      streamingTranscriber,
      onEvent: (event) => events.push(event),
      streamIntervalMs: 1,
      minPartialBytes: 2,
      now: () => now
    })
    session.start()
    session.pushChunk(new Uint8Array([1, 2]))
    await flushPartials()
    now = 100
    session.pushChunk(new Uint8Array([3, 4]))
    await flushPartials()
    await expect(session.stopAndTranscribe()).resolves.toBe('stt 4 bytes')
    expect(partialCalls).toEqual([2, 4])
    expect(sttCalls).toEqual([4])
    expect(events.filter((e) => e.type === 'transcript')).toEqual([
      { type: 'transcript', text: 'partial 2 bytes', final: false },
      { type: 'transcript', text: 'partial 4 bytes', final: false },
      { type: 'transcript', text: 'stt 4 bytes', final: true }
    ])
  })

  it('uses stt.transcribePartial when the STT port itself is streaming-capable', async () => {
    const events: ProceedEvent[] = []
    const stt = {
      id: 'fake:duck-streaming',
      async transcribe(audio: Uint8Array) {
        return { text: `final ${audio.length}` }
      },
      async transcribePartial(audio: Uint8Array) {
        return `duck partial ${audio.length}`
      }
    } as SpeechToTextPort & StreamingTranscriber
    const session = new VoiceSession({
      stt,
      onEvent: (event) => events.push(event),
      streamIntervalMs: 1,
      minPartialBytes: 2,
      now: () => 0
    })
    session.start()
    session.pushChunk(new Uint8Array([7, 8]))
    await flushPartials()
    await expect(session.stopAndTranscribe()).resolves.toBe('final 2')
    expect(events.filter((e) => e.type === 'transcript')).toEqual([
      { type: 'transcript', text: 'duck partial 2', final: false },
      { type: 'transcript', text: 'final 2', final: true }
    ])
  })
})
