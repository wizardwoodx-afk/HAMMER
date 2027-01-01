import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmTransportRequest } from './engine/host/llm'

const streamCompletion = vi.hoisted(() => vi.fn())
vi.mock('../agent/providers', () => ({ streamCompletion }))

import { SelfImpulseLlmTransport } from './modelTransport'

function request(signal: AbortSignal): LlmTransportRequest {
  return {
    messages: [{ role: 'user', content: 'Write a note' }],
    signal
  }
}

describe('SelfImpulseLlmTransport abort races', () => {
  beforeEach(() => {
    streamCompletion.mockReset()
    streamCompletion.mockResolvedValue({ text: 'done', usage: { input: 1, output: 1 } })
  })

  it('does not dispatch a provider request when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const transport = new SelfImpulseLlmTransport(() => ({
      providerId: 'provider_1', model: 'model', kind: 'compatible', apiKey: ''
    }))

    await expect(transport.complete(request(controller.signal))).rejects.toThrow(/abort/i)
    expect(streamCompletion).not.toHaveBeenCalled()
  })

  it('aborts an in-flight provider request when the transport signal aborts', async () => {
    const controller = new AbortController()
    let providerSignal: AbortSignal | undefined
    streamCompletion.mockImplementation(async (input: { signal: AbortSignal }) => {
      providerSignal = input.signal
      return { text: 'done', usage: { input: 1, output: 1 } }
    })
    const transport = new SelfImpulseLlmTransport(() => ({
      providerId: 'provider_1', model: 'model', kind: 'compatible', apiKey: ''
    }))
    const pending = transport.complete(request(controller.signal))
    controller.abort()
    await pending
    expect(providerSignal?.aborted).toBe(true)
  })
})
