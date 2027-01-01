import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EngineClient } from './client'

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

describe('EngineClient.waitForTools', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('is ready once the bridge reports connected', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json([{ name: 'selfimpulse', status: { status: 'connected' } }]))
    )
    const client = new EngineClient('http://127.0.0.1:1', 'pw')
    const pending = client.waitForTools('C:\\work')
    await vi.advanceTimersByTimeAsync(400)
    await expect(pending).resolves.toBe(true)
  })

  it('accepts a bare status string and an object-shaped listing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ selfimpulse: { name: 'selfimpulse', status: 'connected' } }))
    )
    const client = new EngineClient('http://127.0.0.1:1', 'pw')
    const pending = client.waitForTools('C:\\work')
    await vi.advanceTimersByTimeAsync(400)
    await expect(pending).resolves.toBe(true)
  })

  it('is not ready when the bridge reports a failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json([{ name: 'selfimpulse', status: { status: 'failed' } }]))
    )
    const client = new EngineClient('http://127.0.0.1:1', 'pw')
    await expect(client.waitForTools('C:\\work')).resolves.toBe(false)
  })

  it('treats a server missing from the listing as ready after the grace period', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json([])))
    const client = new EngineClient('http://127.0.0.1:1', 'pw')
    const pending = client.waitForTools('C:\\work')
    await vi.advanceTimersByTimeAsync(11_000)
    await expect(pending).resolves.toBe(true)
  })
})

describe('EngineClient.close', () => {
  it('tells in-flight listeners the client is gone before dropping them', () => {
    const client = new EngineClient('http://127.0.0.1:1', 'pw')
    const events: string[] = []
    client.onEvent((event) => events.push(event.type))
    client.close()
    expect(events).toEqual(['client.closed'])
  })
})
