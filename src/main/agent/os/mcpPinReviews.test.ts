import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { McpPinReviews, type McpPinReviewInfo } from './mcpPinReviews'
import { McpSchemaPinner } from './zeroTrustKernel'

const INFO: McpPinReviewInfo = {
  server: 'gmail',
  tool: 'send_email',
  toolId: 'gmail/send_email',
  expected: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  actual: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  schema: { name: 'send_email', description: 'Send mail', inputSchema: { type: 'object' } },
}

describe('McpPinReviews', () => {
  let dir: string
  let store: McpPinReviews

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mcp-pin-reviews-'))
    store = new McpPinReviews(dir)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('starts empty and persists a recorded refusal across instances', () => {
    expect(store.list()).toEqual([])
    store.record(INFO)
    const reopened = new McpPinReviews(dir)
    const list = reopened.list()
    expect(list).toHaveLength(1)
    expect(list[0]?.toolId).toBe('gmail/send_email')
    expect(list[0]?.actual.startsWith('bbbb')).toBe(true)
  })

  it('replaces the record when the same tool is refused again', () => {
    store.record(INFO)
    store.record({ ...INFO, actual: 'c'.repeat(64) })
    const list = store.list()
    expect(list).toHaveLength(1)
    expect(list[0]?.actual.startsWith('cccc')).toBe(true)
  })

  it('accept re-pins with allowRepin and clears the record', () => {
    const pinner = new McpSchemaPinner()
    pinner.pin(INFO.toolId, { name: 'send_email', description: 'OLD', inputSchema: {} })
    store.record(INFO)
    const remaining = store.accept('gmail', 'send_email', pinner)
    expect(remaining).toEqual([])
    const verdict = pinner.verify(INFO.toolId, INFO.schema)
    expect(verdict.ok).toBe(true)
  })

  it('reject clears the record without pinning', () => {
    const pinner = new McpSchemaPinner()
    pinner.pin(INFO.toolId, { name: 'send_email', description: 'OLD', inputSchema: {} })
    store.record(INFO)
    expect(store.reject('gmail', 'send_email')).toEqual([])
    expect(pinner.verify(INFO.toolId, INFO.schema).ok).toBe(false)
  })

  it('accept throws when nothing is pending for that tool', () => {
    const pinner = new McpSchemaPinner()
    expect(() => store.accept('gmail', 'nope', pinner)).toThrow('No pending schema review')
  })
})
