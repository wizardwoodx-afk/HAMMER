/**
 * Persistent chat service and frame protocol.
 *
 * The store is always injected, so these tests use a small in-memory one.
 * That keeps the cases about the mirror and the frames rather than about a
 * database, and makes every write observable.
 */
import { describe, expect, it } from 'vitest'
import {
  createChatService,
  type ChatRequest,
  type ChatStore,
  type GatewayStreamEvent,
  type StoredConversation,
  type StoredMessage,
  type StreamInput
} from './chatService'
import {
  CHAT_EVENTS,
  CHAT_LIMITS,
  decodeBlock,
  decodeFrame,
  decodeStream,
  encodeComment,
  encodeFrame,
  encodeHeartbeat,
  isChatFrame,
  type ChatFrame
} from './sse'

interface StoreState {
  conversations: StoredConversation[]
  messages: StoredMessage[]
}

function makeStore(initial: Partial<StoreState> = {}): { store: ChatStore; state: StoreState; calls: { conversations: number; histories: number } } {
  const state: StoreState = {
    conversations: [...(initial.conversations ?? [])],
    messages: [...(initial.messages ?? [])]
  }
  const calls = { conversations: 0, histories: 0 }
  const store: ChatStore = {
    async conversations() {
      calls.conversations += 1
      return state.conversations.map((row) => ({ ...row }))
    },
    async history(conversationId, limit) {
      calls.histories += 1
      return state.messages
        .filter((message) => message.conversationId === conversationId)
        .slice(-limit)
        .map((message) => ({ ...message }))
    },
    async append(message) {
      state.messages.push({ ...message })
      const index = state.conversations.findIndex((entry) => entry.id === message.conversationId)
      if (index === -1) {
        state.conversations.push({
          id: message.conversationId,
          lastMessageAt: message.createdAt,
          messageCount: 1
        })
        return
      }
      const row = state.conversations[index]
      state.conversations[index] = {
        ...row,
        messageCount: row.messageCount + 1,
        lastMessageAt: Math.max(row.lastMessageAt, message.createdAt)
      }
    }
  }
  return { store, state, calls }
}

function request(text: string, model = 'test-model'): ChatRequest {
  return {
    model,
    messages: [{ id: 'u1', role: 'user', content: text, createdAt: 1 }],
    maxTokens: 128
  }
}

function streamInput(conversationId = 'c1', overrides: Partial<StreamInput> = {}): StreamInput {
  return { conversationId, request: request('hello'), userId: 'u-1', at: 1000, ...overrides }
}

async function collect(events: AsyncIterable<ChatFrame>): Promise<ChatFrame[]> {
  const frames: ChatFrame[] = []
  for await (const frame of events) frames.push(frame)
  return frames
}

async function* from(events: GatewayStreamEvent[]): AsyncIterable<GatewayStreamEvent> {
  for (const event of events) yield event
}

describe('hydration and persistence', () => {
  it('hydrates conversations and history from the store', async () => {
    const { store } = makeStore({
      conversations: [{ id: 'c1', lastMessageAt: 20, messageCount: 2 }],
      messages: [
        { id: 'm1', conversationId: 'c1', role: 'user', content: 'first question', createdAt: 10 },
        { id: 'm2', conversationId: 'c1', role: 'assistant', content: 'reply', createdAt: 20 }
      ]
    })
    const service = createChatService({ store })

    expect(await service.conversations()).toEqual([
      { id: 'c1', title: 'first question', lastMessageAt: 20, messageCount: 2 }
    ])
    expect(await service.history('c1', 10)).toEqual([
      { id: 'm1', role: 'user', text: 'first question', createdAt: 10 },
      { id: 'm2', role: 'assistant', text: 'reply', createdAt: 20 }
    ])
  })

  it('hydrates once and answers later reads from the mirror', async () => {
    const { store, calls } = makeStore({
      conversations: [{ id: 'c1', lastMessageAt: 1, messageCount: 1 }],
      messages: [{ id: 'm1', conversationId: 'c1', role: 'user', content: 'hi', createdAt: 1 }]
    })
    const service = createChatService({ store })

    await service.conversations()
    await service.history('c1', 5)
    await service.hydrate()
    expect(calls.conversations).toBe(1)
    expect(calls.histories).toBe(1)
  })

  it('appends through to the store and updates the mirror immediately', async () => {
    const { store, state } = makeStore()
    const service = createChatService({ store })

    service.append('c1', { id: 'a1', role: 'assistant', text: 'answer', createdAt: 5, model: 'm' })
    expect(await service.history('c1', 5)).toEqual([
      { id: 'a1', role: 'assistant', text: 'answer', createdAt: 5, model: 'm' }
    ])
    await Promise.resolve()
    expect(state.messages).toHaveLength(1)
    expect(state.messages[0]).toMatchObject({ conversationId: 'c1', content: 'answer' })
  })

  it('bounds the history window to the newest messages', async () => {
    const { store } = makeStore({
      conversations: [{ id: 'c1', lastMessageAt: 3, messageCount: 3 }],
      messages: [1, 2, 3].map((n) => ({
        id: `m${n}`,
        conversationId: 'c1',
        role: 'user' as const,
        content: `text ${n}`,
        createdAt: n
      }))
    })
    const service = createChatService({ store })
    expect((await service.history('c1', 2)).map((message) => message.id)).toEqual(['m2', 'm3'])
    expect(await service.history('missing', 5)).toEqual([])
  })

  it('reports a failing store write through the error hook', async () => {
    const { store } = makeStore()
    store.append = async () => {
      throw new Error('store unavailable')
    }
    const errors: string[] = []
    const service = createChatService({
      store,
      onPersistError: (error, conversationId) => {
        errors.push(`${conversationId}: ${String(error)}`)
      }
    })

    service.append('c1', { id: 'a1', role: 'user', text: 'x', createdAt: 1 })
    await Promise.resolve()
    await Promise.resolve()
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('c1')
    expect(errors[0]).toContain('store unavailable')
  })
})

describe('unbound ports are honest', () => {
  it('refuses store-backed reads and writes without a store', async () => {
    const service = createChatService()
    await expect(service.conversations()).rejects.toThrow(/chat store is not bound/)
    await expect(service.history('c1', 5)).rejects.toThrow(/chat store is not bound/)
    expect(() => service.append('c1', { id: 'a', role: 'user', text: 'x', createdAt: 1 })).toThrow(
      /chat store is not bound/
    )
  })

  it('refuses a settled turn without a responder', async () => {
    const service = createChatService()
    await expect(service.complete(request('hi'))).rejects.toThrow(/chat responder is not bound/)
  })

  it('refuses a stream without a stream responder', async () => {
    const { store } = makeStore()
    const service = createChatService({ store })
    await expect(async () => {
      for await (const _frame of service.stream(streamInput())) void _frame
    }).rejects.toThrow(/chat stream responder is not bound/)
  })
})

describe('dispatch', () => {
  it('returns the responder result from complete', async () => {
    const value = {
      id: 'r1',
      model: 'm',
      text: 'done',
      stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 2 },
      provider: 'test'
    }
    const service = createChatService({ responder: async () => ({ ok: true, value }) })
    expect(await service.complete(request('hi'))).toEqual({ ok: true, value })
  })

  it('streams deltas in order and settles with stop, usage, and done frames', async () => {
    const { store } = makeStore()
    const service = createChatService({
      store,
      streamResponder: () =>
        from([
          { type: 'message_start', messageId: 'msg-1', model: 'm' },
          { type: 'text_delta', delta: 'Hel' },
          { type: 'text_delta', delta: 'lo' },
          { type: 'usage', usage: { inputTokens: 3, outputTokens: 4 } },
          { type: 'message_stop', stopReason: 'end_turn' },
          { type: 'done' }
        ])
    })

    const frames = await collect(service.stream(streamInput('c2', { agentId: 'agent-9' })))
    expect(frames.map((frame) => frame.type)).toEqual([
      'chat.start',
      'chat.delta',
      'chat.delta',
      'chat.usage',
      'chat.stop',
      'chat.done'
    ])
    expect(frames[1]).toEqual({ type: 'chat.delta', data: { delta: 'Hel' } })
    expect(frames[2]).toEqual({ type: 'chat.delta', data: { delta: 'lo' } })
    expect(frames[5]).toEqual({
      type: 'chat.done',
      data: { conversationId: 'c2', agentId: 'agent-9', model: 'm', characters: 5 }
    })
    const history = await service.history('c2', 10)
    expect(history.map((message) => message.text)).toEqual(['hello', 'Hello'])
    expect(history[0].id).toBe('u-1')
    expect(history[1].id).toBe('msg-1')
  })

  it('emits a tool frame for a tool use start', async () => {
    const { store } = makeStore()
    const service = createChatService({
      store,
      streamResponder: () =>
        from([
          { type: 'message_start', messageId: 'm', model: 'x' },
          { type: 'tool_use_start', name: 'lookup' },
          { type: 'text_delta', delta: 'after tool' }
        ])
    })
    const frames = await collect(service.stream(streamInput('c3')))
    expect(frames.find((frame) => frame.type === 'chat.tool')).toEqual({
      type: 'chat.tool',
      data: { name: 'lookup' }
    })
  })

  it('forwards a provider error event as an error frame', async () => {
    const { store } = makeStore()
    const service = createChatService({
      store,
      streamResponder: () =>
        from([
          { type: 'message_start', messageId: 'm', model: 'x' },
          { type: 'error', code: 'rate_limited', message: 'slow down' }
        ])
    })
    const frames = await collect(service.stream(streamInput('c4')))
    expect(frames).toContainEqual({
      type: 'chat.error',
      data: { code: 'rate_limited', message: 'slow down' }
    })
  })

  it('turns a thrown stream failure into an error frame', async () => {
    const { store } = makeStore()
    const service = createChatService({
      store,
      streamResponder: async function* () {
        yield { type: 'message_start', messageId: 'm', model: 'x' }
        throw new Error('connection lost')
      }
    })
    const frames = await collect(service.stream(streamInput('c5')))
    expect(frames).toContainEqual({
      type: 'chat.error',
      data: { code: 'stream_failed', message: 'connection lost' }
    })
    expect(frames.some((frame) => frame.type === 'chat.done')).toBe(false)
  })
})

describe('frame protocol', () => {
  it('encodes and decodes every defined frame', () => {
    const frames: ChatFrame[] = [
      { type: 'chat.start', data: { messageId: 'm1', model: 'x' } },
      { type: 'chat.delta', data: { delta: 'hi' } },
      { type: 'chat.stop', data: { stopReason: 'end_turn' } },
      { type: 'chat.usage', data: { inputTokens: 2, outputTokens: 3 } },
      { type: 'chat.tool', data: { name: 'lookup' } },
      { type: 'chat.error', data: { code: 'bad', message: 'nope' } },
      {
        type: 'chat.done',
        data: { conversationId: 'c1', agentId: null, model: 'x', characters: 2 }
      }
    ]
    for (const frame of frames) {
      const wire = encodeFrame(frame)
      const block = decodeBlock(wire)
      expect(block).toEqual(frame)
      expect(isChatFrame(block)).toBe(true)
    }
    expect(decodeStream(frames.map(encodeFrame).join('')).map((frame) => frame.type)).toEqual(
      CHAT_EVENTS.slice()
    )
  })

  it('bounds long strings and token counts when encoding', () => {
    const frame: ChatFrame = {
      type: 'chat.error',
      data: { code: 'x'.repeat(500), message: 'y'.repeat(9000) }
    }
    const decoded = decodeBlock(encodeFrame(frame)) as Extract<ChatFrame, { type: 'chat.error' }>
    expect(decoded.data.code).toHaveLength(CHAT_LIMITS.code)
    expect(decoded.data.message).toHaveLength(CHAT_LIMITS.message)

    const usage = decodeBlock(
      encodeFrame({ type: 'chat.usage', data: { inputTokens: Number.POSITIVE_INFINITY, outputTokens: -5 } })
    ) as Extract<ChatFrame, { type: 'chat.usage' }>
    expect(usage.data.inputTokens).toBe(0)
    expect(usage.data.outputTokens).toBe(0)
  })

  it('rejects malformed, unknown, and oversize frames on decode', () => {
    expect(decodeFrame('chat.unknown', '{}')).toBeUndefined()
    expect(decodeFrame('chat.delta', '{not json')).toBeUndefined()
    expect(decodeFrame('chat.delta', '[]')).toBeUndefined()
    expect(decodeFrame('chat.delta', 'x'.repeat(CHAT_LIMITS.maxDataChars + 1))).toBeUndefined()
    expect(decodeBlock(encodeComment('keep alive'))).toBeUndefined()
    expect(decodeBlock(encodeHeartbeat())).toBeUndefined()
  })

  it('clamps values on decode as well as encode', () => {
    const decoded = decodeFrame(
      'chat.done',
      JSON.stringify({
        conversationId: 'c'.repeat(500),
        agentId: 42,
        model: null,
        characters: Number.NaN
      })
    ) as Extract<ChatFrame, { type: 'chat.done' }>
    expect(decoded.data.conversationId).toHaveLength(CHAT_LIMITS.conversationId)
    expect(decoded.data.agentId).toBeNull()
    expect(decoded.data.characters).toBe(0)
  })
})
