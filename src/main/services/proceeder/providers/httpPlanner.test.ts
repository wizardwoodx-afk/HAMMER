import { describe, expect, it, vi } from 'vitest'
import {
  ProceedError,
  type PlannerRequest,
  type ScreenFrame,
  type SecretResolver
} from '@shared/proceeder/core'
import { createPlannerProvider, parsePlannerRef } from './httpPlanner'
import * as providersIndex from './index'
import { CommandParser } from '../engine/commandParser'

const KEY = 'sk-test-secret-value'

function resolverFor(map: Record<string, string>): SecretResolver {
  return {
    async resolve(name: string) {
      return map[name] ?? null
    }
  }
}

const frame: ScreenFrame = {
  id: 'frame-1',
  width: 640,
  height: 360,
  png: new Uint8Array([137, 80, 78, 71]),
  hash: 'abc',
  takenAt: 1
}

function makeReq(overrides: Partial<PlannerRequest> = {}): PlannerRequest {
  return {
    task: 'search for meeting notes',
    mode: 'drive',
    signal: new AbortController().signal,
    ...overrides
  }
}

function sseResponse(chunks: string[]): any {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  })
}

function sseChunks(events: unknown[], splitAt?: number[]): string[] {
  const joined = events
    .map((event) => (event === '[DONE]' ? 'data: [DONE]\r\n\r\n' : `data: ${JSON.stringify(event)}\r\n\r\n`))
    .join('')
  if (!splitAt || splitAt.length === 0) return [joined]
  const chunks: string[] = []
  let prev = 0
  for (const point of splitAt) {
    chunks.push(joined.slice(prev, point))
    prev = point
  }
  chunks.push(joined.slice(prev))
  return chunks.filter((c) => c.length > 0)
}

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

interface CapturedCall {
  url: string
  init: any
  body: any
}

function capturingFetch(responseFactory: () => any) {
  const calls: CapturedCall[] = []
  const fetchFn = (async (url: unknown, init?: any) => {
    const rawBody = init?.body
    let body: any = rawBody
    if (typeof rawBody === 'string') {
      try {
        body = JSON.parse(rawBody)
      } catch {
        body = rawBody
      }
    }
    calls.push({ url: String(url), init, body })
    return responseFactory()
  }) as unknown as typeof fetch
  return { calls, fetchFn }
}

describe('http planner vendors', () => {
  it('openai: streams Responses deltas across split chunks and sends input_image', async () => {
    const events = [
      { type: 'response.output_text.delta', delta: 'SCREENSHOT\n' },
      { type: 'response.output_text.delta', delta: 'DONE "ok"\n' },
      '[DONE]'
    ]
    const { calls, fetchFn } = capturingFetch(() => sseResponse(sseChunks(events, [13, 41, 42, 90])))
    const provider = createPlannerProvider('openai:gpt-test', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn
    })
    const chunks = await collect(provider.plan(makeReq({ frame })))
    expect(chunks.join('')).toBe('SCREENSHOT\nDONE "ok"\n')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/responses')
    expect(calls[0]!.init.method).toBe('POST')
    expect(calls[0]!.init.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(calls[0]!.body.model).toBe('gpt-test')
    expect(calls[0]!.body.stream).toBe(true)
    const content = calls[0]!.body.input[0].content
    expect(content[0].type).toBe('input_text')
    expect(content[0].text).toContain('CLICK x y')
    expect(content[0].text).toContain('search for meeting notes')
    expect(content[1].type).toBe('input_image')
    expect(String(content[1].image_url)).toMatch(/^data:image\/png;base64,/)
  })

  it('openai: whole-message completion snapshots terminate the final line', async () => {
    // No delta events and no trailing newline in the snapshot text: the
    // provider must terminate the final line so the engine parser executes
    // it on push() rather than waiting for end-of-stream flush().
    const events = [
      {
        type: 'response.completed',
        response: {
          output: [{ content: [{ type: 'output_text', text: 'SCREENSHOT\nDONE "whole"' }] }]
        }
      }
    ]
    const { fetchFn } = capturingFetch(() => sseResponse(sseChunks(events)))
    const provider = createPlannerProvider('openai:gpt-test', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn
    })
    const chunks = await collect(provider.plan(makeReq()))
    expect(chunks.join('')).toBe('SCREENSHOT\nDONE "whole"\n')
    const parser = new CommandParser()
    const commands: unknown[] = []
    for (const chunk of chunks) {
      for (const parsed of parser.push(chunk)) commands.push(parsed.command)
    }
    expect(parser.flush()).toEqual([])
    expect(commands).toEqual([
      { kind: 'screenshot' },
      { kind: 'done', summary: 'whole' }
    ])
  })

  it('cancels the response body when the consumer stops the stream early', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"choices":[{"delta":{"content":"CLICK 1 2\\n"}}]}\n\n')
        )
      },
      cancel() {
        cancelled = true
      }
    })
    const fetchFn = (async () => new Response(stream, { status: 200 })) as unknown as typeof fetch
    const provider = createPlannerProvider('local:llama-test', { fetchFn })
    for await (const chunk of provider.plan(makeReq())) {
      expect(chunk).toContain('CLICK')
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(cancelled).toBe(true)
  })

  it('anthropic: parses content_block_delta and sends base64 image source', async () => {
    const events = [
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'CLICK 10 20\n' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'DONE "x"\n' } }
    ]
    const { calls, fetchFn } = capturingFetch(() => sseResponse(sseChunks(events, [7, 80])))
    const provider = createPlannerProvider('anthropic:claude-test', {
      secrets: resolverFor({ anthropic: KEY }),
      fetchFn
    })
    const chunks = await collect(provider.plan(makeReq({ frame })))
    expect(chunks.join('')).toBe('CLICK 10 20\nDONE "x"\n')
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages')
    expect(calls[0]!.init.headers['x-api-key']).toBe(KEY)
    expect(calls[0]!.init.headers['anthropic-version']).toBe('2023-06-01')
    expect(calls[0]!.body.max_tokens).toBe(1024)
    expect(calls[0]!.body.stream).toBe(true)
    const content = calls[0]!.body.messages[0].content
    expect(content[0].type).toBe('text')
    expect(content[1].type).toBe('image')
    expect(content[1].source).toEqual({
      type: 'base64',
      media_type: 'image/png',
      data: Buffer.from(frame.png).toString('base64')
    })
  })

  it('gemini: parses candidates text and sends inline_data image', async () => {
    const events = [
      { candidates: [{ content: { parts: [{ text: 'SCREENSHOT\n' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'DONE "g"\n' }] } }] }
    ]
    const { calls, fetchFn } = capturingFetch(() => sseResponse(sseChunks(events, [5, 60])))
    const provider = createPlannerProvider('gemini:gemini-test', {
      secrets: resolverFor({ GEMINI_API_KEY: KEY }),
      fetchFn
    })
    const chunks = await collect(provider.plan(makeReq({ frame })))
    expect(chunks.join('')).toBe('SCREENSHOT\nDONE "g"\n')
    expect(calls[0]!.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse'
    )
    expect(calls[0]!.init.headers['x-goog-api-key']).toBe(KEY)
    const parts = calls[0]!.body.contents[0].parts
    expect(parts[0].text).toContain('TYPE "text"')
    expect(parts[1].inline_data).toEqual({
      mime_type: 'image/png',
      data: Buffer.from(frame.png).toString('base64')
    })
  })

  it('openrouter: parses choices delta and sends image_url data URL', async () => {
    const events = [
      { choices: [{ delta: { content: 'MOVE 5 6\n' } }] },
      { choices: [{ delta: { content: 'DONE "r"\n' } }] },
      '[DONE]'
    ]
    const { calls, fetchFn } = capturingFetch(() => sseResponse(sseChunks(events, [11, 55])))
    const provider = createPlannerProvider('openrouter:vendor/model-test', {
      secrets: resolverFor({ OPENROUTER_API_KEY: KEY }),
      fetchFn
    })
    const chunks = await collect(provider.plan(makeReq({ frame })))
    expect(chunks.join('')).toBe('MOVE 5 6\nDONE "r"\n')
    expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/chat/completions')
    expect(calls[0]!.init.headers.authorization).toBe(`Bearer ${KEY}`)
    const content = calls[0]!.body.messages[1].content
    expect(content[0].type).toBe('text')
    expect(content[1].type).toBe('image_url')
    expect(String(content[1].image_url.url)).toMatch(/^data:image\/png;base64,/)
  })

  it('local: works with no key, honours baseUrls override, and notes text-only frame', async () => {
    const events = [{ choices: [{ delta: { content: 'SCREENSHOT\nDONE "local"\n' } }] }, '[DONE]']
    const { calls, fetchFn } = capturingFetch(() => sseResponse(sseChunks(events)))
    const provider = createPlannerProvider('local:llama-test', {
      secrets: resolverFor({}),
      fetchFn,
      baseUrls: { local: 'http://127.0.0.1:1234/v1/' }
    })
    const chunks = await collect(provider.plan(makeReq({ frame })))
    expect(chunks.join('')).toBe('SCREENSHOT\nDONE "local"\n')
    expect(calls[0]!.url).toBe('http://127.0.0.1:1234/v1/chat/completions')
    expect(calls[0]!.init.headers.authorization).toBeUndefined()
    const userContent = String(calls[0]!.body.messages[1].content)
    expect(userContent).toContain('640x360')
    expect(userContent).toContain('text-only')
  })

  it('missing key fails closed with a typed error that contains no key material', async () => {
    const fetchFn = vi.fn(async () => sseResponse([''])) as unknown as typeof fetch
    const provider = createPlannerProvider('openai:gpt-test', {
      secrets: resolverFor({}),
      fetchFn
    })
    const error = await collect(provider.plan(makeReq())).then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(ProceedError)
    expect((error as ProceedError).code).toBe('provider')
    expect((error as Error).message).toContain('openai')
    expect((error as Error).message).toContain('missing')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('HTTP errors carry status and vendor but scrub echoed secrets', async () => {
    const body = JSON.stringify({ error: `invalid key ${KEY}` })
    const { fetchFn } = capturingFetch(() => ({
      ok: false,
      status: 401,
      text: async () => body
    }))
    const provider = createPlannerProvider('openai:gpt-test', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn
    })
    const error = await collect(provider.plan(makeReq())).then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(ProceedError)
    expect((error as ProceedError).code).toBe('provider')
    expect((error as Error).message).toContain('401')
    expect((error as Error).message).toContain('openai')
    expect((error as Error).message).not.toContain(KEY)
  })

  it('pre-aborted signal rejects without calling fetch', async () => {
    const fetchFn = vi.fn(async () => sseResponse([''])) as unknown as typeof fetch
    const controller = new AbortController()
    controller.abort()
    const provider = createPlannerProvider('openai:gpt-test', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn
    })
    await expect(collect(provider.plan(makeReq({ signal: controller.signal })))).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('in-flight abort propagates to the fetch signal', async () => {
    let seenSignal: AbortSignal | undefined
    const fetchFn = (async (_url: unknown, init?: any) => {
      seenSignal = init?.signal as AbortSignal
      return new Promise((_resolve, reject) => {
        init?.signal.addEventListener(
          'abort',
          () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          },
          { once: true }
        )
      })
    }) as unknown as typeof fetch
    const controller = new AbortController()
    const provider = createPlannerProvider('openai:gpt-test', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn
    })
    const streamed = collect(provider.plan(makeReq({ signal: controller.signal })))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(seenSignal).toBeDefined()
    controller.abort()
    await expect(streamed).rejects.toMatchObject({ name: 'AbortError' })
    expect(seenSignal!.aborted).toBe(true)
  })

  it('timeout aborts a hanging request with a typed abort error', async () => {
    const fetchFn = (async (_url: unknown, init?: any) => {
      return new Promise((_resolve, reject) => {
        init?.signal.addEventListener(
          'abort',
          () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          },
          { once: true }
        )
      })
    }) as unknown as typeof fetch
    const provider = createPlannerProvider('openai:gpt-test', {
      secrets: resolverFor({ OPENAI_API_KEY: KEY }),
      fetchFn,
      timeoutMs: 20
    })
    const error = await collect(provider.plan(makeReq())).then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).name).toBe('AbortError')
    expect((error as Error).message).toContain('timed out')
  })

  it('unknown vendor throws provider-unknown listing supported vendors', () => {
    let caught: unknown
    try {
      createPlannerProvider('bogus:model-x', { secrets: resolverFor({}) })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ProceedError)
    expect((caught as ProceedError).code).toBe('provider-unknown')
    const message = (caught as Error).message
    expect(message).toContain('bogus')
    for (const vendor of ['openai', 'anthropic', 'gemini', 'openrouter', 'local', 'cli', 'demo']) {
      expect(message).toContain(vendor)
    }
  })

  it('legacy CLI vendor spellings still parse to the canonical cli vendor', () => {
    for (const ref of ['cli:m', 'codex-cli:m', 'codex:m', 'codexcli:m', 'chatgpt:m']) {
      expect(parsePlannerRef(ref).provider).toBe('cli')
    }
  })

  it('never resolves a vendor through the Object prototype chain', () => {
    for (const ref of ['constructor:model-x', 'toString:model-x', '__proto__:model-x', 'hasOwnProperty:model-x']) {
      expect(() => parsePlannerRef(ref)).toThrowError(
        expect.objectContaining({ code: 'provider-unknown' })
      )
      expect(() => createPlannerProvider(ref)).toThrowError(
        expect.objectContaining({ code: 'provider-unknown' })
      )
    }
  })
})

describe('providers index', () => {
  it('re-exports the unified factories', () => {
    expect(typeof providersIndex.createPlannerProvider).toBe('function')
    expect(typeof providersIndex.createCliPlanner).toBe('function')
    expect(typeof providersIndex.createDemoPlanner).toBe('function')
    expect(typeof providersIndex.createDecider).toBe('function')
  })
})

describe('demo planner', () => {
  it('email tasks produce a Mail script', async () => {
    const provider = createPlannerProvider('demo:scripted')
    const lines = await collect(provider.plan(makeReq({ task: 'check my email inbox' })))
    expect(lines[0]).toBe('SCREENSHOT\n')
    expect(lines).toContain('FOCUS "Mail"\n')
    expect(lines.some((line) => line.startsWith('CLICK '))).toBe(true)
    expect(lines.some((line) => line.startsWith('TYPE '))).toBe(true)
    expect(lines[lines.length - 1]).toContain('DONE ')
  })

  it('default task is SCREENSHOT then DONE', async () => {
    const provider = createPlannerProvider('demo:scripted')
    const lines = await collect(provider.plan(makeReq({ task: 'xyzzy frobnicate' })))
    expect(lines).toEqual(['SCREENSHOT\n', 'DONE "Demo plan complete"\n'])
  })

  it('search tasks type the extracted phrase and press Enter', async () => {
    const provider = createPlannerProvider('demo:scripted')
    const lines = await collect(provider.plan(makeReq({ task: 'search for quarterly budget' })))
    expect(lines).toContain('TYPE "quarterly budget"\n')
    expect(lines).toContain('PRESS Enter\n')
  })

  it('streams newline-terminated lines through the real CommandParser', async () => {
    const provider = createPlannerProvider('demo:scripted')
    const parser = new CommandParser()
    const commands: unknown[] = []
    for await (const chunk of provider.plan(makeReq({ task: 'check my email inbox' }))) {
      // Every streamed chunk is a completed protocol line.
      expect(chunk.endsWith('\n')).toBe(true)
      for (const parsed of parser.push(chunk)) commands.push(parsed.command)
    }
    // Nothing left buffered: execution did not depend on flush().
    expect(parser.flush()).toEqual([])
    expect(commands).toEqual([
      { kind: 'screenshot' },
      { kind: 'focus', title: 'Mail' },
      { kind: 'click', x: 640, y: 360, button: 'left', count: 1 },
      { kind: 'type', text: 'search for meeting notes' },
      { kind: 'done', summary: 'Demo plan complete: opened Mail' }
    ])
  })
})
