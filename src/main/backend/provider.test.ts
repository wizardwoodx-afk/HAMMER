import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Provider,
  dropUnsignedToolTurns,
  sameProviderEndpoint,
  type WireMessage
} from './provider'

/* Air-Gapped Sovereign Mode is fail-closed: with no initialized settings
 * store in a unit process the guard refuses every cloud endpoint. These
 * tests are about wire behavior, so the guard is stubbed open here; the
 * fail-closed rule itself is covered in src/main/airGap.test.ts. */
vi.mock('../airGap', () => ({
  isAirGapEnforced: () => false,
  assertAirGapAllowed: () => undefined
}))

type Call = NonNullable<WireMessage['tool_calls']>[number]

function signedCall(id: string, signature = `sig-${id}`): Call {
  return {
    id,
    type: 'function',
    function: { name: 'search', arguments: JSON.stringify({ q: id }) },
    extra_content: { google: { thought_signature: signature } }
  }
}

function unsignedCall(id: string): Call {
  return { id, type: 'function', function: { name: 'search', arguments: JSON.stringify({ q: id }) } }
}

/** A developer machine can carry a dozen vendors' keys; these tests need a clean
 * environment so the configured endpoint is the only thing in play. */
function clearAmbientKeys(): void {
  for (const key of Object.keys(process.env)) {
    if (/_API_KEY|_API_BASE|^(OPENAI|ANTHROPIC|GEMINI_|MISTRAL_|COHERE_|CEREBRAS_|DEEPSEEK_)/.test(key)) {
      delete process.env[key]
    }
  }
}

function toolResult(callId: string): WireMessage {
  return { role: 'tool', content: `result of ${callId}`, tool_call_id: callId }
}

describe('sameProviderEndpoint', () => {
  it('is true for identical URLs so an unchanged endpoint keeps its stored key', () => {
    expect(sameProviderEndpoint('https://api.mistral.ai/v1', 'https://api.mistral.ai/v1')).toBe(true)
  })

  it('is true across trailing-slash differences because that is a cosmetic edit', () => {
    expect(sameProviderEndpoint('https://api.mistral.ai/v1', 'https://api.mistral.ai/v1/')).toBe(true)
    expect(sameProviderEndpoint('https://api.mistral.ai', 'https://api.mistral.ai/')).toBe(true)
    expect(sameProviderEndpoint(' https://api.mistral.ai/v1 ', 'https://api.mistral.ai/v1')).toBe(
      true
    )
  })

  it('is true across host case differences because hosts are case-insensitive server identity', () => {
    expect(sameProviderEndpoint('https://API.MISTRAL.AI/v1', 'https://api.mistral.ai/v1')).toBe(true)
  })

  it('is false for a query change and true for a fragment-only change', () => {
    expect(sameProviderEndpoint('https://a.example/v1?api-key=old', 'https://a.example/v1')).toBe(false)
    expect(sameProviderEndpoint('https://a.example/v1?a=1', 'https://a.example/v1?b=2')).toBe(false)
    expect(sameProviderEndpoint('https://a.example/v1?api-version=2', 'https://a.example/v1?api-version=1')).toBe(false)
    expect(sameProviderEndpoint('https://a.example/v1#frag', 'https://a.example/v1')).toBe(true)
  })

  it('is false for a path change so an edited route never receives the old key', () => {
    expect(sameProviderEndpoint('https://a.example/v1', 'https://a.example/v2')).toBe(false)
    expect(sameProviderEndpoint('https://a.example', 'https://a.example/v1')).toBe(false)
  })

  it('is false for a path case change because the parsed-URL branch keeps pathname case', () => {
    expect(sameProviderEndpoint('https://a.example/V1', 'https://a.example/v1')).toBe(false)
  })

  it('is false for a different origin so a key can never follow the URL to another host', () => {
    expect(sameProviderEndpoint('https://a.example/v1', 'https://b.example/v1')).toBe(false)
  })

  it('is false for a scheme downgrade and a non-default port change, true for a redundant default port', () => {
    expect(sameProviderEndpoint('https://a.example/v1', 'http://a.example/v1')).toBe(false)
    expect(sameProviderEndpoint('https://a.example/v1', 'https://a.example:8443/v1')).toBe(false)
    expect(sameProviderEndpoint('https://a.example:443/v1', 'https://a.example/v1')).toBe(true)
  })

  it('is true only when both sides are missing, and false when one side has an endpoint', () => {
    expect(sameProviderEndpoint(undefined, undefined)).toBe(true)
    expect(sameProviderEndpoint('', '   ')).toBe(true)
    expect(sameProviderEndpoint('https://a.example/v1', undefined)).toBe(false)
    expect(sameProviderEndpoint('https://a.example/v1', '')).toBe(false)
  })

  it('falls back to a trimmed, case-sensitive text match for non-URL strings', () => {
    expect(sameProviderEndpoint('LocalProxy', 'localproxy')).toBe(false)
    expect(sameProviderEndpoint('localproxy', 'localproxy/')).toBe(true)
    expect(sameProviderEndpoint('localproxy', 'otherproxy')).toBe(false)
  })

  it('is false for a hostname-only string compared against the full URL (mixed branches)', () => {
    expect(sameProviderEndpoint('a.example/v1', 'https://a.example/v1')).toBe(false)
  })
})

describe('dropUnsignedToolTurns', () => {
  it('passes an all-signed transcript through with the original message objects untouched', () => {
    const assistant: WireMessage = {
      role: 'assistant',
      content: null,
      tool_calls: [signedCall('call_a'), signedCall('call_b')]
    }
    const messages: WireMessage[] = [
      { role: 'system', content: 'rules' },
      assistant,
      toolResult('call_a'),
      toolResult('call_b')
    ]
    const out = dropUnsignedToolTurns(messages)
    expect(out).toHaveLength(4)
    expect(out[1]).toBe(assistant)
    expect(out[1].tool_calls).toBe(assistant.tool_calls)
  })

  it('keeps the signed call in a mixed assistant turn and drops only the unsigned call', () => {
    const assistant: WireMessage = {
      role: 'assistant',
      content: 'thinking',
      tool_calls: [signedCall('call_a'), unsignedCall('call_b')],
      latency_ms: 42
    }
    const out = dropUnsignedToolTurns([
      assistant,
      toolResult('call_a'),
      toolResult('call_b')
    ])
    expect(out).toHaveLength(2)
    expect(out[0].tool_calls).toEqual([signedCall('call_a')])
    expect(out[0].content).toBe('thinking')
    expect(out[0].latency_ms).toBe(42)
    expect(out[1].tool_call_id).toBe('call_a')
  })

  it('removes an assistant message whose calls are all unsigned instead of emitting an empty tool_calls array', () => {
    const out = dropUnsignedToolTurns([
      { role: 'user', content: 'go' },
      { role: 'assistant', content: null, tool_calls: [unsignedCall('call_a')] },
      toolResult('call_a'),
      { role: 'user', content: 'and now?' }
    ])
    expect(out).toHaveLength(2)
    expect(out.some((m) => m.role === 'assistant')).toBe(false)
    expect(out.some((m) => m.tool_calls && m.tool_calls.length === 0)).toBe(false)
    expect(out[1].content).toBe('and now?')
  })

  it('treats an empty-string signature as unsigned so a blank field cannot smuggle a rejection', () => {
    const out = dropUnsignedToolTurns([
      { role: 'assistant', content: null, tool_calls: [signedCall('call_a', '')] },
      toolResult('call_a')
    ])
    expect(out).toHaveLength(0)
  })

  it('keeps tool messages that have no tool_call_id or reference an unknown call', () => {
    const noId: WireMessage = { role: 'tool', content: 'loose' }
    const unknownId = toolResult('call_ghost')
    const out = dropUnsignedToolTurns([noId, unknownId])
    expect(out).toEqual([noId, unknownId])
  })

  it('preserves ordering and unrelated turns across a multi-turn mixed transcript', () => {
    const messages: WireMessage[] = [
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'hello', tool_calls: undefined },
      { role: 'assistant', content: null, tool_calls: [signedCall('keep_1'), unsignedCall('drop_1')] },
      toolResult('keep_1'),
      toolResult('drop_1'),
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: null, tool_calls: [unsignedCall('drop_2')] },
      toolResult('drop_2'),
      { role: 'assistant', content: null, tool_calls: [signedCall('keep_2')] },
      toolResult('keep_2'),
      { role: 'assistant', content: 'final answer' }
    ]
    const out = dropUnsignedToolTurns(messages)
    expect(out.map((m) => `${m.role}:${m.role === 'tool' ? m.tool_call_id : (m.content ?? 'calls')}`)).toEqual([
      'system:rules',
      'user:u1',
      'assistant:hello',
      'assistant:calls',
      'tool:keep_1',
      'user:u2',
      'assistant:calls',
      'tool:keep_2',
      'assistant:final answer'
    ])
    expect(out[3].tool_calls).toEqual([signedCall('keep_1')])
    expect(out[6].tool_calls).toEqual([signedCall('keep_2')])
  })

  it('leaves an assistant message with an empty tool_calls array in place, filtering only non-empty ones', () => {
    const empty: WireMessage = { role: 'assistant', content: 'x', tool_calls: [] }
    const out = dropUnsignedToolTurns([empty])
    expect(out).toEqual([empty])
  })
})

describe('stream call site gates dropUnsignedToolTurns on Google endpoints', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  async function capturedBody(baseUrl: string, messages: WireMessage[]): Promise<{
    messages: WireMessage[]
  }> {
    const fetchMock = vi.fn(async (_input: unknown, init?: unknown) => {
      calls.push((init as { body: string }).body)
      let sent = false
      const doneChunk = new TextEncoder().encode('data: [DONE]\n\n')
      return {
        ok: true,
        body: {
          getReader: () => ({
            read: async () =>
              sent
                ? { done: true, value: undefined }
                : ((sent = true), { done: false, value: doneChunk })
          })
        }
      }
    })
    const calls: string[] = []
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({ baseUrl, apiKey: 'test-key', model: 'test-model' })
    for await (const event of provider.stream(messages)) void event
    expect(calls).toHaveLength(1)
    return JSON.parse(calls[0])
  }

  it('drops the unsigned call before sending when the base URL is a Google endpoint', async () => {
    const body = await capturedBody('https://generativelanguage.googleapis.com/v1beta/openai', [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: null, tool_calls: [unsignedCall('call_a')] },
      toolResult('call_a')
    ])
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }])
  })

  it('sends the unsigned call untouched for a non-Google provider, which tolerates replay', async () => {
    const messages: WireMessage[] = [
      { role: 'assistant', content: null, tool_calls: [unsignedCall('call_a')] },
      toolResult('call_a')
    ]
    const body = await capturedBody('https://api.openai.com/v1', messages)
    expect(body.messages).toHaveLength(2)
    expect(body.messages[0].tool_calls).toHaveLength(1)
  })
})

describe('Provider.candidates', () => {
  const saved = { ...process.env }

  afterEach(() => {
    process.env = { ...saved }
  })

  it('offers the configured endpoint first even when it has no key of its own', () => {
    /* A local server needs no key. Requiring one here meant that on a machine
     * with any other provider's credentials in the environment, the person's
     * own endpoint was never called and the turn went to a different vendor. */
    clearAmbientKeys()
    process.env.GEMINI_API_KEY_1 = 'ambient-key'
    const provider = new Provider({
      providerId: 'local',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
      kind: 'openai'
    })

    const candidates = provider.candidates()
    expect(candidates[0]).toMatchObject({
      providerId: 'local',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model'
    })
  })

  it('keeps the configured endpoint even when it is the only one available', () => {
    clearAmbientKeys()
    const provider = new Provider({
      providerId: 'local',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model'
    })

    const candidates = provider.candidates()
    expect(candidates).toHaveLength(1)
    expect(candidates[0].baseUrl).toBe('http://127.0.0.1:1234/v1')
  })
})

describe('Provider.stream retries', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** A response the client can read; `status` 200 streams one token and ends. */
  function okResponse() {
    const chunk = new TextEncoder().encode(
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'hi' } }] })}\n\ndata: [DONE]\n\n`
    )
    return {
      ok: true,
      status: 200,
      body: {
        getReader: () => {
          let sent = false
          return {
            read: async () => (sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: chunk }))
          }
        }
      }
    }
  }

  function statusResponse(status: number) {
    return { ok: false, status, text: async () => `mock ${status}` }
  }

  async function drain(provider: Provider) {
    const events = []
    for await (const event of provider.stream([{ role: 'user', content: 'hi' }])) events.push(event)
    return events
  }

  it('retries a 504 a bounded number of times before failing the turn', async () => {
    clearAmbientKeys()
    const fetchMock = vi.fn(async () => statusResponse(504))
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({
      providerId: 'local',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
      transientRetries: 2,
      transientRetryBaseMs: 1
    })

    await expect(drain(provider)).rejects.toThrow(/504/)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('never retries a client-side read timeout', async () => {
    clearAmbientKeys()
    const fetchMock = vi.fn(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({
      providerId: 'local',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
      transientRetries: 3,
      transientRetryBaseMs: 1
    })

    await expect(drain(provider)).rejects.toThrow(/timeout/i)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('recovers when a retry succeeds, without duplicating output', async () => {
    clearAmbientKeys()
    let calls = 0
    const fetchMock = vi.fn(async () => {
      calls += 1
      return calls < 3 ? statusResponse(503) : okResponse()
    })
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({
      providerId: 'local',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
      transientRetries: 3,
      transientRetryBaseMs: 1
    })

    const events = await drain(provider)
    expect(calls).toBe(3)
    expect(events.filter((event) => event.type === 'text')).toHaveLength(1)
  })

  it('does not retry a refusal on grounds', async () => {
    clearAmbientKeys()
    const fetchMock = vi.fn(async () => statusResponse(401))
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({
      providerId: 'local',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
      transientRetries: 3,
      transientRetryBaseMs: 1
    })

    await expect(drain(provider)).rejects.toThrow(/401/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries once without temperature when the endpoint pins it', async () => {
    clearAmbientKeys()
    const bodies: string[] = []
    let calls = 0
    const fetchMock = vi.fn(async (_input: unknown, init?: { body?: string }) => {
      bodies.push(String(init?.body ?? ''))
      calls += 1
      return calls === 1
        ? {
            ok: false,
            status: 400,
            text: async () =>
              `{"error":{"message":"Unsupported value: 'temperature' must be 1.","type":"invalid_request_error"}}`
          }
        : okResponse()
    })
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({
      providerId: 'subq',
      baseUrl: 'https://api.subq.ai/v1',
      apiKey: 'test-key',
      model: 'subq-savant-1.4'
    })

    const events = []
    for await (const event of provider.stream([{ role: 'user', content: 'hi' }], { temperature: 0.2 })) {
      events.push(event)
    }

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(bodies[0]).temperature).toBe(0.2)
    expect(JSON.parse(bodies[1]).temperature).toBeUndefined()
    expect(events.filter((event) => event.type === 'text')).toHaveLength(1)
  })

  it('does not strip temperature for a 400 that is not about it', async () => {
    clearAmbientKeys()
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 400,
      text: async () => '{"error":{"message":"invalid model"}}'
    }))
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({
      providerId: 'subq',
      baseUrl: 'https://api.subq.ai/v1',
      apiKey: 'test-key',
      model: 'subq-savant-1.4'
    })

    await expect(async () => {
      for await (const event of provider.stream([{ role: 'user', content: 'hi' }], { temperature: 0.2 })) void event
    }).rejects.toThrow(/400/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('Provider.stream sensitivity routing', () => {
  const saved = { ...process.env }

  afterEach(() => {
    vi.unstubAllGlobals()
    process.env = { ...saved }
  })

  /** A 200 response streaming one token, as in the retry suite above. */
  function okResponse() {
    const chunk = new TextEncoder().encode(
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'hi' } }] })}\n\ndata: [DONE]\n\n`
    )
    return {
      ok: true,
      status: 200,
      body: {
        getReader: () => {
          let sent = false
          return {
            read: async () =>
              sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: chunk })
          }
        }
      }
    }
  }

  async function drain(provider: Provider, messages: WireMessage[]) {
    const events = []
    for await (const event of provider.stream(messages)) events.push(event)
    return events
  }

  /* Fixtures the sensitivity recognisers classify reliably (S3 credential,
     S2 pii) — the same shapes as `services/sensitivityRouter.test.ts`. */
  const S3_PAYLOAD = `deploy key sk-${'aB3_'.repeat(5)} now`
  const S2_PAYLOAD = 'mail ada@example.com'

  it('blocks an S3 payload to a cloud provider before any provider call', async () => {
    clearAmbientKeys()
    const fetchMock = vi.fn(async () => okResponse())
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({
      providerId: 'test-cloud',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
      model: 'test-model'
    })

    await expect(drain(provider, [{ role: 'user', content: S3_PAYLOAD }])).rejects.toThrow(
      /Sensitivity routing blocked this request \(S3 credential\): credential\/financial material must not reach a cloud model endpoint\. Use a local model, or remove the material\./
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('lets an S0 payload proceed to a cloud provider', async () => {
    clearAmbientKeys()
    const fetchMock = vi.fn(async () => okResponse())
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({
      providerId: 'test-cloud',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
      model: 'test-model'
    })

    const events = await drain(provider, [{ role: 'user', content: 'hi' }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(events.filter((event) => event.type === 'text')).toHaveLength(1)
  })

  it('blocks a local-route S2 payload to a cloud provider before any provider call', async () => {
    clearAmbientKeys()
    const fetchMock = vi.fn(async () => okResponse())
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({
      providerId: 'test-cloud',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
      model: 'test-model'
    })

    await expect(drain(provider, [{ role: 'user', content: S2_PAYLOAD }])).rejects.toThrow(
      /\(S2 pii\): this data class requires a local endpoint, and cloud redaction is not enabled for this request\./
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('lets the same S2 payload proceed to a local provider', async () => {
    clearAmbientKeys()
    const fetchMock = vi.fn(async () => okResponse())
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)
    const provider = new Provider({
      providerId: 'local',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
      kind: 'openai'
    })

    const events = await drain(provider, [{ role: 'user', content: S2_PAYLOAD }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(events.filter((event) => event.type === 'text')).toHaveLength(1)
  })
})

describe('stream hardening', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('treats ENOTFOUND, ECONNREFUSED, and ERR_NETWORK as retriable', () => {
    expect(Provider.retriable(new Error('getaddrinfo ENOTFOUND api.example.com'))).toBe(true)
    expect(Provider.retriable(Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' }))).toBe(true)
    expect(Provider.retriable(new Error('ERR_NETWORK'))).toBe(true)
  })

  it('throws on EOF without [DONE] sentinel or finish_reason', async () => {
    clearAmbientKeys()
    let sent = false
    const chunk = new TextEncoder().encode(
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n\n`
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        body: {
          getReader: () => ({
            read: async () =>
              sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: chunk })
          })
        }
      })) as unknown as typeof fetch
    )
    const provider = new Provider({
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
      transientRetries: 0
    })
    const events: unknown[] = []
    await expect(
      (async () => {
        for await (const event of provider.stream([{ role: 'user', content: 'hi' }])) {
          events.push(event)
        }
      })()
    ).rejects.toThrow(/\[DONE\]/)
  })

  it('honors Retry-After header delay on transient HTTP errors', async () => {
    clearAmbientKeys()
    const delays: number[] = []
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1
        if (calls === 1) {
          return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } })
        }
        let sent = false
        const doneChunk = new TextEncoder().encode(
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`
        )
        return {
          ok: true,
          body: {
            getReader: () => ({
              read: async () =>
                sent
                  ? { done: true, value: undefined }
                  : ((sent = true), { done: false, value: doneChunk })
            })
          }
        }
      }) as unknown as typeof fetch
    )
    const provider = new Provider({
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
      transientRetries: 2,
      transientRetryBaseMs: 5000
    })
    provider.onRetry = (info) => delays.push(info.delayMs)
    const events: unknown[] = []
    for await (const event of provider.stream([{ role: 'user', content: 'hi' }])) {
      events.push(event)
    }
    expect(calls).toBe(2)
    expect(delays).toEqual([0])
    expect(events.some((e) => (e as { type: string }).type === 'done')).toBe(true)
  })
})
