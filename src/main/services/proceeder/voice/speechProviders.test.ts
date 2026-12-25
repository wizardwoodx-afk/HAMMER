import { describe, expect, it, vi } from 'vitest'
import {
  createSpeechToText,
  createStreamingTranscriber,
  createTextToSpeech,
  type SpeechSynthesisLike,
  type WebSpeechRecognitionLike
} from './speechProviders'

const KEY = 'sk-speech-secret'

function resolverFor(map: Record<string, string>) {
  return {
    async resolve(name: string) {
      return map[name] ?? null
    }
  }
}

function jsonResponse(payload: unknown, status = 200): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload)
  }
}

class FakeRecognition implements WebSpeechRecognitionLike {
  continuous?: boolean
  interimResults?: boolean
  lang?: string
  onresult: WebSpeechRecognitionLike['onresult'] = null
  onerror: WebSpeechRecognitionLike['onerror'] = null
  onend: WebSpeechRecognitionLike['onend'] = null
  started = false

  start(): void {
    this.started = true
    const makeResult = (transcript: string, isFinal: boolean) => {
      const alt: any = { transcript, confidence: 0.9 }
      const result: any = [alt]
      result.isFinal = isFinal
      result.length = 1
      return result
    }
    queueMicrotask(() => {
      this.onresult?.({ results: [makeResult('see', false)], resultIndex: 0 } as any)
      this.onresult?.({ results: [makeResult('search for meeting notes', true)], resultIndex: 0 } as any)
    })
  }

  stop(): void {
    this.onend?.()
  }
}

describe('STT', () => {
  it('openai: sends multipart file + model and parses text', async () => {
    const calls: any[] = []
    const fetchFn = (async (url: unknown, init?: any) => {
      calls.push({ url: String(url), init })
      return jsonResponse({ text: 'search for meeting notes', language: 'en' })
    }) as unknown as typeof fetch
    const stt = createSpeechToText('openai:whisper-1', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn
    })
    const result = await stt.transcribe(new Uint8Array([1, 2, 3]), { mimeType: 'audio/webm' })
    expect(result).toEqual({ text: 'search for meeting notes', language: 'en' })
    expect(calls[0].url).toBe('https://api.openai.com/v1/audio/transcriptions')
    expect(calls[0].init.headers.authorization).toBe(`Bearer ${KEY}`)
    const form = calls[0].init.body as FormData
    expect(form).toBeInstanceOf(FormData)
    expect(form.get('model')).toBe('whisper-1')
    const file = form.get('file') as Blob
    expect(file).toBeTruthy()
    expect(file.type).toBe('audio/webm')
    expect((file as unknown as { name?: string }).name).toBe('audio.webm')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('local: works with no key at the configured base URL', async () => {
    const urls: string[] = []
    const fetchFn = (async (url: unknown, init?: any) => {
      urls.push(String(url))
      expect(init.headers.authorization).toBeUndefined()
      return jsonResponse({ text: 'hello local' })
    }) as unknown as typeof fetch
    const stt = createSpeechToText('local:whisper-local', {
      secrets: resolverFor({}),
      fetchFn,
      baseUrls: { local: 'http://127.0.0.1:9000/v1' }
    })
    await expect(
      stt.transcribe(new Uint8Array([9]), { mimeType: 'audio/wav' })
    ).resolves.toEqual({ text: 'hello local' })
    expect(urls[0]).toBe('http://127.0.0.1:9000/v1/audio/transcriptions')
  })

  it('gemini: sends inline_data audio and parses candidate text', async () => {
    const calls: any[] = []
    const fetchFn = (async (url: unknown, init?: any) => {
      calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) })
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: 'transcribed by gemini' }] } }]
      })
    }) as unknown as typeof fetch
    const stt = createSpeechToText('gemini:gemini-test', {
      secrets: resolverFor({ GEMINI_API_KEY: KEY }),
      fetchFn
    })
    const result = await stt.transcribe(new Uint8Array([4, 5]), { mimeType: 'audio/webm' })
    expect(result.text).toBe('transcribed by gemini')
    expect(calls[0].url).toContain(':generateContent')
    expect(calls[0].init.headers['x-goog-api-key']).toBe(KEY)
    const parts = calls[0].body.contents[0].parts
    expect(parts[0].inline_data.mime_type).toBe('audio/webm')
    expect(typeof parts[0].inline_data.data).toBe('string')
    expect(parts[1].text).toMatch(/transcribe/i)
  })

  it('webspeech: resolves on the final recognition result', async () => {
    const fake = new FakeRecognition()
    const stt = createSpeechToText('webspeech:default', {
      recognitionFactory: () => fake
    })
    const result = await stt.transcribe(new Uint8Array([1]), { mimeType: 'audio/webm' })
    expect(result.text).toBe('search for meeting notes')
    expect(fake.started).toBe(true)
  })

  it('webspeech: missing injected recognition fails with a typed error', async () => {
    const stt = createSpeechToText('webspeech:default', {})
    await expect(stt.transcribe(new Uint8Array([1]), { mimeType: 'audio/webm' })).rejects.toMatchObject({
      code: 'provider'
    })
  })

  it('demo: returns the fixed phrase', async () => {
    const stt = createSpeechToText('demo:scripted')
    await expect(stt.transcribe(new Uint8Array([1]), { mimeType: 'audio/webm' })).resolves.toEqual({
      text: 'search for meeting notes'
    })
  })

  it('missing openai key fails closed without leaking or calling fetch', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ text: 'x' })) as unknown as typeof fetch
    const stt = createSpeechToText('openai:whisper-1', { secrets: resolverFor({}), fetchFn })
    const error = await stt.transcribe(new Uint8Array([1]), { mimeType: 'audio/webm' }).then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toMatchObject({ code: 'provider' })
    expect((error as Error).message).toContain('missing')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('unknown STT vendor throws provider-unknown listing supported vendors', () => {
    let caught: any
    try {
      createSpeechToText('bogus:model')
    } catch (error) {
      caught = error
    }
    expect(caught.code).toBe('provider-unknown')
    expect(String(caught.message)).toContain('webspeech')
    expect(String(caught.message)).toContain('demo')
  })

  it('never resolves an STT vendor through the Object prototype chain', () => {
    for (const ref of ['constructor:model', 'toString:model', '__proto__:model']) {
      expect(() => createSpeechToText(ref)).toThrowError(
        expect.objectContaining({ code: 'provider-unknown' })
      )
    }
  })
})

describe('TTS', () => {
  it('openai: posts speech request and delivers bytes to the audio sink', async () => {
    const received: Array<{ bytes: Uint8Array; mime: string }> = []
    const calls: any[] = []
    const fetchFn = (async (url: unknown, init?: any) => {
      calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) })
      return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name === 'content-type' ? 'audio/mpeg' : null) },
        arrayBuffer: async () => new Uint8Array([10, 20, 30]).buffer,
        text: async () => ''
      }
    }) as unknown as typeof fetch
    const tts = createTextToSpeech('openai:gpt-4o-mini-tts', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn,
      async audioSink(bytes, mime) {
        received.push({ bytes: new Uint8Array(bytes), mime })
      }
    })
    await tts.speak('hello there')
    expect(calls[0].url).toBe('https://api.openai.com/v1/audio/speech')
    expect(calls[0].body).toEqual({ model: 'gpt-4o-mini-tts', voice: 'alloy', input: 'hello there' })
    expect(received).toEqual([{ bytes: new Uint8Array([10, 20, 30]), mime: 'audio/mpeg' }])
  })

  it('openai: missing audioSink throws a typed error before any network call', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({})) as unknown as typeof fetch
    const tts = createTextToSpeech('openai:gpt-4o-mini-tts', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn
    })
    await expect(tts.speak('hi')).rejects.toMatchObject({ code: 'provider' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('webspeech: speaks through the injected synthesis sink', async () => {
    const spoken: string[] = []
    const synth: SpeechSynthesisLike = {
      speak(text: string) {
        spoken.push(text)
      }
    }
    const tts = createTextToSpeech('webspeech:default', { speechSynthesis: synth })
    await tts.speak('spoken words')
    expect(spoken).toEqual(['spoken words'])
  })

  it('demo: speak resolves as a no-op', async () => {
    const tts = createTextToSpeech('demo:scripted')
    await expect(tts.speak('anything')).resolves.toBeUndefined()
  })

  it('unknown TTS vendor throws provider-unknown', () => {
    expect(() => createTextToSpeech('bogus:model')).toThrowError(
      expect.objectContaining({ code: 'provider-unknown' })
    )
    for (const ref of ['constructor:model', 'toString:model', '__proto__:model']) {
      expect(() => createTextToSpeech(ref)).toThrowError(
        expect.objectContaining({ code: 'provider-unknown' })
      )
    }
  })
})

describe('createStreamingTranscriber', () => {
  it('demo: returns the demo phrase as a partial string', async () => {
    const streaming = createStreamingTranscriber('demo:scripted')
    expect(streaming.id).toBe('demo:scripted')
    await expect(streaming.transcribePartial(new Uint8Array([1, 2]), 'audio/webm')).resolves.toBe(
      'search for meeting notes'
    )
  })

  it('accepts the opts-object calling form too', async () => {
    const streaming = createStreamingTranscriber('demo:scripted')
    await expect(
      streaming.transcribePartial(new Uint8Array([1]), { mimeType: 'audio/webm' })
    ).resolves.toBe('search for meeting notes')
  })

  it('honours an already-aborted signal', async () => {
    const streaming = createStreamingTranscriber('demo:scripted')
    const controller = new AbortController()
    controller.abort()
    await expect(
      streaming.transcribePartial(new Uint8Array([1]), 'audio/webm', controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('openai: delegates to the STT port (multipart window over the buffer)', async () => {
    const calls: any[] = []
    const fetchFn = (async (url: unknown, init?: any) => {
      calls.push({ url: String(url), init })
      return jsonResponse({ text: 'partial transcript so far' })
    }) as unknown as typeof fetch
    const streaming = createStreamingTranscriber('openai:whisper-1', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn
    })
    const text = await streaming.transcribePartial(new Uint8Array([1, 2, 3]), 'audio/webm')
    expect(text).toBe('partial transcript so far')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.openai.com/v1/audio/transcriptions')
    const form = calls[0].init.body as FormData
    expect(form.get('model')).toBe('whisper-1')
    const file = form.get('file') as Blob
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('webspeech: delegates to the webspeech STT adapter', async () => {
    const fake = new FakeRecognition()
    const streaming = createStreamingTranscriber('webspeech:default', {
      recognitionFactory: () => fake
    })
    await expect(streaming.transcribePartial(new Uint8Array([1]), 'audio/webm')).resolves.toBe(
      'search for meeting notes'
    )
    expect(fake.started).toBe(true)
  })

  it('unknown vendor throws provider-unknown at construction', () => {
    expect(() => createStreamingTranscriber('bogus:model')).toThrowError(
      expect.objectContaining({ code: 'provider-unknown' })
    )
  })
})
