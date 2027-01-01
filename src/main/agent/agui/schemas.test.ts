import { describe, expect, it } from 'vitest'
import {
  AGUI_LIMITS,
  AgUiEventSchema,
  decodeAgUiEvent,
  encodeAgUiEvent,
  initialAgUiState,
  jsonByteLength,
  parseAgUiCommand,
  redactJson,
  truncate,
  type AgUiEvent
} from './index'

describe('wire schemas', () => {
  it('round-trips a representative event through encode and decode', () => {
    const event: AgUiEvent = { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Hello' }
    const encoded = encodeAgUiEvent(event)
    if (!encoded.ok) throw new Error(encoded.error.message)
    expect(decodeAgUiEvent(encoded.data)).toEqual({ ok: true, event })
  })

  it('refuses an event that does not match the wire schema', () => {
    const bad = { type: 'RUN_STARTED', threadId: 'not-a-thread', runId: 'run:t1' } as unknown as AgUiEvent
    expect(encodeAgUiEvent(bad)).toMatchObject({
      ok: false,
      error: { code: 'agui/invalid-event' }
    })
    expect(AgUiEventSchema.safeParse(bad).success).toBe(false)
  })

  it('refuses an event over the byte limit', () => {
    const state = initialAgUiState()
    const huge = {
      ...state,
      plan: Array.from({ length: 500 }, (_, index) => ({
        id: `p${index}`,
        text: 'x'.repeat(AGUI_LIMITS.maxSummaryChars),
        status: 'pending' as const
      }))
    }
    const result = encodeAgUiEvent({ type: 'STATE_SNAPSHOT', snapshot: huge })
    expect(result).toMatchObject({ ok: false, error: { code: 'agui/event-too-large' } })
  })

  it('refuses malformed JSON and oversized text on decode', () => {
    expect(decodeAgUiEvent('not json')).toMatchObject({
      ok: false,
      error: { code: 'agui/malformed-envelope' }
    })
    expect(decodeAgUiEvent(JSON.stringify({ type: 'NOPE' }))).toMatchObject({
      ok: false,
      error: { code: 'agui/invalid-event' }
    })
    expect(decodeAgUiEvent('x'.repeat(AGUI_LIMITS.maxEventBytes + 1))).toMatchObject({
      ok: false,
      error: { code: 'agui/event-too-large' }
    })
  })

  it('refuses a command that cannot be serialized', () => {
    const cyclic: Record<string, unknown> = { type: 'SEND_MESSAGE', taskId: 't1', text: 'hi' }
    cyclic.self = cyclic
    expect(parseAgUiCommand(cyclic)).toMatchObject({
      ok: false,
      error: { code: 'agui/malformed-envelope' }
    })
    expect(jsonByteLength(cyclic)).toBeNull()
  })
})

describe('sanitize', () => {
  it('masks sensitive keys and credential-shaped strings', () => {
    expect(
      redactJson({
        apiKey: 'not-forwarded',
        nested: { password: 'p', note: 'token ghp_abcdefghijklmnopqrstuvwx' },
        safe: 'keep me',
        long: 'x'.repeat(AGUI_LIMITS.maxRedactedStringChars + 100)
      })
    ).toEqual({
      apiKey: '[redacted]',
      nested: { password: '[redacted]', note: 'token [redacted]' },
      safe: 'keep me',
      long: `${'x'.repeat(AGUI_LIMITS.maxRedactedStringChars - 1)}…`
    })
  })

  it('bounds depth, arrays and objects instead of following them', () => {
    let deep: unknown = 'leaf'
    for (let i = 0; i < AGUI_LIMITS.maxRedactedDepth + 5; i += 1) deep = { deep }
    const redacted = redactJson(deep)
    expect(JSON.stringify(redacted)).toContain('[depth-limit]')

    const many = redactJson(Array.from({ length: AGUI_LIMITS.maxRedactedItems + 5 }, () => 1))
    expect(Array.isArray(many) && many.length).toBe(AGUI_LIMITS.maxRedactedItems + 1)
    expect(Array.isArray(many) && many[many.length - 1]).toBe('[truncated]')
  })

  it('truncates with a visible marker', () => {
    expect(truncate('abcdef', 4)).toBe('abc…')
    expect(truncate('abc', 4)).toBe('abc')
  })
})
