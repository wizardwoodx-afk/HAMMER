/**
 * Chat frame protocol.
 *
 * The wire shape shared by the chat service and any transport that carries
 * its output. A frame is plain data: encoding turns it into event-stream
 * text, decoding validates that text back into a typed frame. There is no
 * socket, server framework, or runtime dependency here — callers own the
 * transport and decide when to write bytes.
 *
 * Every variable-length field has a ceiling in both directions, so one frame
 * can never grow past a known size no matter what a provider emits or a peer
 * sends in.
 */

export const CHAT_EVENTS = [
  'chat.start',
  'chat.delta',
  'chat.stop',
  'chat.usage',
  'chat.tool',
  'chat.error',
  'chat.done'
] as const

export type ChatEventName = (typeof CHAT_EVENTS)[number]

export const CHAT_LIMITS = {
  id: 128,
  model: 128,
  stopReason: 64,
  toolName: 128,
  code: 64,
  message: 4096,
  delta: 8192,
  conversationId: 128,
  maxDataChars: 16384,
  maxTokens: 1_000_000_000
} as const

export interface ChatStartData {
  readonly messageId: string
  readonly model: string
}

export interface ChatDeltaData {
  readonly delta: string
}

export interface ChatStopData {
  readonly stopReason: string
}

export interface ChatUsageData {
  readonly inputTokens: number
  readonly outputTokens: number
}

export interface ChatToolData {
  readonly name: string
}

export interface ChatErrorData {
  readonly code: string
  readonly message: string
}

export interface ChatDoneData {
  readonly conversationId: string
  readonly agentId: string | null
  readonly model: string | null
  readonly characters: number
}

export type ChatFrame =
  | { readonly type: 'chat.start'; readonly data: ChatStartData }
  | { readonly type: 'chat.delta'; readonly data: ChatDeltaData }
  | { readonly type: 'chat.stop'; readonly data: ChatStopData }
  | { readonly type: 'chat.usage'; readonly data: ChatUsageData }
  | { readonly type: 'chat.tool'; readonly data: ChatToolData }
  | { readonly type: 'chat.error'; readonly data: ChatErrorData }
  | { readonly type: 'chat.done'; readonly data: ChatDoneData }

const KNOWN = new Set<string>(CHAT_EVENTS)

function isKnown(value: string): value is ChatEventName {
  return KNOWN.has(value)
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function nullableText(value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null
  return typeof value === 'string' ? value.slice(0, max) : null
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(CHAT_LIMITS.maxTokens, Math.max(0, Math.floor(value)))
}

/** Clamp one frame's payload to the protocol ceilings. */
function bound(frame: ChatFrame): ChatFrame {
  switch (frame.type) {
    case 'chat.start':
      return {
        type: 'chat.start',
        data: {
          messageId: text(frame.data.messageId, CHAT_LIMITS.id),
          model: text(frame.data.model, CHAT_LIMITS.model)
        }
      }
    case 'chat.delta':
      return { type: 'chat.delta', data: { delta: text(frame.data.delta, CHAT_LIMITS.delta) } }
    case 'chat.stop':
      return {
        type: 'chat.stop',
        data: { stopReason: text(frame.data.stopReason, CHAT_LIMITS.stopReason) }
      }
    case 'chat.usage':
      return {
        type: 'chat.usage',
        data: {
          inputTokens: count(frame.data.inputTokens),
          outputTokens: count(frame.data.outputTokens)
        }
      }
    case 'chat.tool':
      return { type: 'chat.tool', data: { name: text(frame.data.name, CHAT_LIMITS.toolName) } }
    case 'chat.error':
      return {
        type: 'chat.error',
        data: {
          code: text(frame.data.code, CHAT_LIMITS.code),
          message: text(frame.data.message, CHAT_LIMITS.message)
        }
      }
    case 'chat.done':
      return {
        type: 'chat.done',
        data: {
          conversationId: text(frame.data.conversationId, CHAT_LIMITS.conversationId),
          agentId: nullableText(frame.data.agentId, CHAT_LIMITS.id),
          model: nullableText(frame.data.model, CHAT_LIMITS.model),
          characters: count(frame.data.characters)
        }
      }
  }
}

/**
 * Encode a frame into event-stream text. Known event names only; long strings
 * are truncated and token counts are clamped before serialization.
 */
export function encodeFrame(frame: ChatFrame): string {
  if (!isKnown(frame.type)) throw new Error(`unknown chat frame type: ${frame.type}`)
  const safe = bound(frame)
  const json = JSON.stringify(safe.data)
  if (json.length > CHAT_LIMITS.maxDataChars) {
    throw new Error('chat frame payload exceeds the size ceiling')
  }
  return `event: ${safe.type}\ndata: ${json}\n\n`
}

/** A comment line; transports may send these as keep-alives. */
export function encodeComment(value: string): string {
  return `: ${text(value, 256).replace(/[\r\n]/g, ' ')}\n\n`
}

/** Encode the fixed opening comment a stream writes before its first frame. */
export function encodeHeartbeat(): string {
  return ': stream\n\n'
}

function decodeData(event: ChatEventName, data: Record<string, unknown>): ChatFrame {
  switch (event) {
    case 'chat.start':
      return {
        type: 'chat.start',
        data: {
          messageId: text(data['messageId'], CHAT_LIMITS.id),
          model: text(data['model'], CHAT_LIMITS.model)
        }
      }
    case 'chat.delta':
      return { type: 'chat.delta', data: { delta: text(data['delta'], CHAT_LIMITS.delta) } }
    case 'chat.stop':
      return {
        type: 'chat.stop',
        data: { stopReason: text(data['stopReason'], CHAT_LIMITS.stopReason) }
      }
    case 'chat.usage':
      return {
        type: 'chat.usage',
        data: {
          inputTokens: count(data['inputTokens']),
          outputTokens: count(data['outputTokens'])
        }
      }
    case 'chat.tool':
      return { type: 'chat.tool', data: { name: text(data['name'], CHAT_LIMITS.toolName) } }
    case 'chat.error':
      return {
        type: 'chat.error',
        data: {
          code: text(data['code'], CHAT_LIMITS.code),
          message: text(data['message'], CHAT_LIMITS.message)
        }
      }
    case 'chat.done':
      return {
        type: 'chat.done',
        data: {
          conversationId: text(data['conversationId'], CHAT_LIMITS.conversationId),
          agentId: nullableText(data['agentId'], CHAT_LIMITS.id),
          model: nullableText(data['model'], CHAT_LIMITS.model),
          characters: count(data['characters'])
        }
      }
  }
}

/**
 * Decode an event name and its JSON data line. Returns undefined for unknown
 * events, oversize payloads, non-object data, or malformed JSON — a peer
 * cannot force a frame the protocol does not define.
 */
export function decodeFrame(event: string, dataText: string): ChatFrame | undefined {
  if (!isKnown(event)) return undefined
  if (dataText.length > CHAT_LIMITS.maxDataChars) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(dataText)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  return decodeData(event, parsed as Record<string, unknown>)
}

/** Decode a complete event-stream block, including comment-only blocks. */
export function decodeBlock(block: string): ChatFrame | undefined {
  let event = ''
  const dataLines: string[] = []
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith(':')) continue
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''))
  }
  if (!isKnown(event)) return undefined
  return decodeFrame(event, dataLines.join('\n'))
}

/** Split a stream of concatenated blocks and decode each one in order. */
export function decodeStream(textValue: string): ChatFrame[] {
  const frames: ChatFrame[] = []
  for (const block of textValue.split(/\n\n/)) {
    const frame = decodeBlock(block)
    if (frame !== undefined) frames.push(frame)
  }
  return frames
}

export function isChatFrame(value: unknown): value is ChatFrame {
  if (value === null || typeof value !== 'object') return false
  const candidate = value as { type?: unknown; data?: unknown }
  return typeof candidate.type === 'string' && isKnown(candidate.type) && candidate.data !== undefined
}
