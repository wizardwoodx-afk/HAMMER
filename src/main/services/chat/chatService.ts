/**
 * Persistent chat service.
 *
 * An in-memory mirror of conversations backed by an injected store port and
 * two dispatch ports: one for a settled reply, one for a stream of provider
 * events. The mirror is hydrated from the store once, then grows by
 * append-through — reads are answered from memory while writes continue to
 * the store. Nothing here knows about HTTP, IPC, or a host runtime; callers
 * own the transport and wire the ports.
 *
 * A port that is not supplied is an error, not a silent empty answer: a
 * service without a store cannot answer history questions, and a service
 * without a responder cannot answer a turn. Asking one to do so throws a
 * message that says what is missing.
 */
import type { ChatMessage as SharedChatMessage } from '@shared/types'
import type { ChatFrame } from './sse'

export type Millis = number
export type ChatRole = Extract<SharedChatMessage['role'], 'user' | 'assistant'>

export interface EngineError {
  readonly code: string
  readonly message: string
}

export type Result<T, E = EngineError> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E }

/* Provider contract. Kept local so this service has no dependency on a
 * particular gateway package or host; the shapes mirror the unified model
 * interface the gateways already speak. */
export interface TokenUsage {
  readonly inputTokens: number
  readonly outputTokens: number
}

export interface ChatRequest {
  readonly model: string
  readonly messages: readonly {
    readonly id: string
    readonly role: SharedChatMessage['role']
    readonly content: string
    readonly createdAt: Millis
  }[]
  readonly system?: string
  readonly maxTokens: number
}

export interface ChatResponse {
  readonly id: string
  readonly model: string
  readonly text: string
  readonly stopReason: string
  readonly usage: TokenUsage
  readonly provider: string
}

export type GatewayStreamEvent =
  | { readonly type: 'message_start'; readonly messageId: string; readonly model: string }
  | { readonly type: 'text_delta'; readonly delta: string }
  | { readonly type: 'tool_use_start'; readonly name: string }
  | { readonly type: 'message_stop'; readonly stopReason: string }
  | { readonly type: 'usage'; readonly usage: TokenUsage }
  | { readonly type: 'error'; readonly code: string; readonly message: string }
  | { readonly type: 'done' }

export type CompleteResponder = (request: ChatRequest) => Promise<Result<ChatResponse>>
export type StreamResponder = (request: ChatRequest) => AsyncIterable<GatewayStreamEvent>

/** One stored turn, in the store's own shape. */
export interface StoredMessage {
  readonly id: string
  readonly conversationId: string
  readonly role: ChatRole
  readonly content: string
  readonly createdAt: Millis
  readonly model?: string
}

export interface StoredConversation {
  readonly id: string
  readonly lastMessageAt: Millis
  readonly messageCount: number
}

/** The single persistence seam. Inputs are plain objects, never file paths. */
export interface ChatStore {
  conversations(): Promise<readonly StoredConversation[]>
  history(conversationId: string, limit: number): Promise<readonly StoredMessage[]>
  append(message: StoredMessage): Promise<void>
}

export interface ChatRecord {
  readonly id: string
  readonly role: ChatRole
  readonly text: string
  readonly createdAt: Millis
  readonly model?: string
}

export interface ConversationSummary {
  readonly id: string
  readonly title: string
  readonly lastMessageAt: Millis
  readonly messageCount: number
}

export interface ChatServiceOptions {
  readonly store?: ChatStore
  readonly responder?: CompleteResponder
  readonly streamResponder?: StreamResponder
  /** Called when a background store write fails, if the caller wants to know. */
  readonly onPersistError?: (error: unknown, conversationId: string) => void
}

export interface StreamInput {
  readonly request: ChatRequest
  readonly conversationId: string
  readonly userId?: string
  readonly agentId?: string | null
  readonly at?: Millis
}

export interface PersistentChatService {
  hydrate(): Promise<void>
  conversations(): Promise<readonly ConversationSummary[]>
  history(conversationId: string, limit: number): Promise<readonly ChatRecord[]>
  append(conversationId: string, record: ChatRecord): void
  complete(request: ChatRequest): Promise<Result<ChatResponse>>
  stream(input: StreamInput): AsyncIterable<ChatFrame>
}

interface MirrorConversation {
  readonly id: string
  lastMessageAt: Millis
  messageCount: number
  readonly history: ChatRecord[]
}

const MIRROR_HISTORY_CAP = 500

function unbound(name: string): Error {
  return new Error(`chat ${name} is not bound; supply it when creating the chat service`)
}

function toRecord(message: StoredMessage): ChatRecord {
  return {
    id: message.id,
    role: message.role === 'assistant' ? 'assistant' : 'user',
    text: message.content,
    createdAt: message.createdAt,
    ...(message.model !== undefined ? { model: message.model } : {})
  }
}

export function createChatService(options: ChatServiceOptions = {}): PersistentChatService {
  const conversations = new Map<string, MirrorConversation>()
  let hydration: Promise<void> | undefined

  const requireStore = (): ChatStore => {
    const store = options.store
    if (store === undefined) throw unbound('store')
    return store
  }

  const mirrorOf = (conversationId: string): MirrorConversation => {
    const existing = conversations.get(conversationId)
    if (existing !== undefined) return existing
    const created: MirrorConversation = {
      id: conversationId,
      lastMessageAt: 0,
      messageCount: 0,
      history: []
    }
    conversations.set(conversationId, created)
    return created
  }

  /* Hydration runs at most once. A conversation appended before hydration
   * finishes is already in the mirror and is left as the authority. */
  const hydrate = (): Promise<void> => {
    if (hydration !== undefined) return hydration
    const store = requireStore()
    hydration = (async () => {
      const rows = await store.conversations()
      for (const row of rows) {
        if (conversations.has(row.id)) continue
        const stored = await store.history(row.id, MIRROR_HISTORY_CAP)
        if (conversations.has(row.id)) continue
        conversations.set(row.id, {
          id: row.id,
          lastMessageAt: row.lastMessageAt,
          messageCount: row.messageCount,
          history: stored.map(toRecord)
        })
      }
    })()
    return hydration
  }

  const append = (conversationId: string, record: ChatRecord): void => {
    const store = requireStore()
    const conversation = mirrorOf(conversationId)
    conversation.history.push(record)
    if (conversation.history.length > MIRROR_HISTORY_CAP) {
      conversation.history.splice(0, conversation.history.length - MIRROR_HISTORY_CAP)
    }
    conversation.messageCount += 1
    conversation.lastMessageAt = Math.max(conversation.lastMessageAt, record.createdAt)
    /* Append-through: the mirror answers reads immediately, while the store
     * write continues in the background and is reported if it fails. */
    void store
      .append({
        id: record.id,
        conversationId,
        role: record.role === 'assistant' ? 'assistant' : 'user',
        content: record.text,
        createdAt: record.createdAt,
        ...(record.model !== undefined ? { model: record.model } : {})
      })
      .catch((error: unknown) => {
        if (options.onPersistError !== undefined) options.onPersistError(error, conversationId)
      })
  }

  return {
    hydrate,
    conversations: async () => {
      await hydrate()
      return [...conversations.values()]
        .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
        .map((conversation) => ({
          id: conversation.id,
          title: conversation.history[0]?.text.slice(0, 64) ?? 'New conversation',
          lastMessageAt: conversation.lastMessageAt,
          messageCount: conversation.messageCount
        }))
    },
    history: async (conversationId: string, limit: number) => {
      await hydrate()
      const conversation = conversations.get(conversationId)
      if (conversation === undefined) return []
      const bounded = Math.max(1, Math.min(limit, conversation.history.length))
      return conversation.history.slice(conversation.history.length - bounded)
    },
    append,
    complete: (request: ChatRequest) => {
      const responder = options.responder
      if (responder === undefined) return Promise.reject(unbound('responder'))
      return responder(request)
    },
    stream: async function* (input: StreamInput): AsyncIterable<ChatFrame> {
      const responder = options.streamResponder
      if (responder === undefined) throw unbound('stream responder')
      requireStore()

      let text = ''
      let model = ''
      let messageId = ''
      const at = input.at ?? Date.now()

      try {
        for await (const event of responder(input.request)) {
          switch (event.type) {
            case 'message_start':
              messageId = event.messageId
              model = event.model
              yield { type: 'chat.start', data: { messageId, model } }
              break
            case 'text_delta':
              text += event.delta
              yield { type: 'chat.delta', data: { delta: event.delta } }
              break
            case 'tool_use_start':
              yield { type: 'chat.tool', data: { name: event.name } }
              break
            case 'message_stop':
              yield { type: 'chat.stop', data: { stopReason: event.stopReason } }
              break
            case 'usage':
              yield {
                type: 'chat.usage',
                data: { inputTokens: event.usage.inputTokens, outputTokens: event.usage.outputTokens }
              }
              break
            case 'error':
              yield { type: 'chat.error', data: { code: event.code, message: event.message } }
              break
            case 'done':
              break
          }
        }

        append(input.conversationId, {
          id: input.userId ?? `usr_${at}`,
          role: 'user',
          text: lastUserText(input.request),
          createdAt: at
        })
        append(input.conversationId, {
          id: messageId.length > 0 ? messageId : `ast_${at}`,
          role: 'assistant',
          text,
          createdAt: at,
          ...(model.length > 0 ? { model } : {})
        })

        yield {
          type: 'chat.done',
          data: {
            conversationId: input.conversationId,
            agentId: input.agentId ?? null,
            model: model.length > 0 ? model : null,
            characters: text.length
          }
        }
      } catch (error) {
        yield {
          type: 'chat.error',
          data: {
            code: 'stream_failed',
            message: error instanceof Error ? error.message : String(error)
          }
        }
      }
    }
  }
}

function lastUserText(request: ChatRequest): string {
  for (let index = request.messages.length - 1; index >= 0; index--) {
    const message = request.messages[index]
    if (message.role === 'user') return message.content
  }
  return ''
}
