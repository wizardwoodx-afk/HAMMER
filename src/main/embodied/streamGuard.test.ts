/**
 * StreamGuard: at-most-once line dispatch over adversarial delta streams -
 * duplicate and out-of-order chunks, provider restarts, torn tails,
 * post-reject skipping - plus the stream caps (total characters and held
 * out-of-order chunks).
 */
import { describe, expect, it } from 'vitest'
import { MAX_PENDING_CHUNKS, StreamGuard } from './streamGuard'

const LINE_1 = 'click 1 2\n'
const LINE_2 = 'click 3 4\n'

describe('StreamGuard - assembly and at-most-once', () => {
  it('assembles complete lines from sequential deltas', () => {
    const guard = new StreamGuard()
    const lines = guard.feed({ delta: LINE_1 + LINE_2, done: false })
    expect(lines.map((l) => l.line)).toEqual(['click 1 2', 'click 3 4'])
    expect(lines[0]).toMatchObject({ startOffset: 0, endOffset: 9 })
    expect(lines[1]).toMatchObject({ startOffset: 10, endOffset: 19 })
  })

  it('skips blank lines', () => {
    const guard = new StreamGuard()
    const lines = guard.feed({ delta: `${LINE_1}\n${LINE_2}`, done: false })
    expect(lines.map((l) => l.line)).toEqual(['click 1 2', 'click 3 4'])
  })

  it('never dispatches a duplicated chunk twice', () => {
    const guard = new StreamGuard()
    expect(guard.feed({ delta: LINE_1 + LINE_2, done: false })).toHaveLength(2)
    expect(guard.feed({ delta: LINE_1 + LINE_2, offset: 0, done: false })).toHaveLength(0)
    expect(guard.report().droppedDuplicateChars).toBe((LINE_1 + LINE_2).length)
  })

  it('holds out-of-order chunks and drains them in order', () => {
    const guard = new StreamGuard()
    expect(guard.feed({ delta: LINE_2, offset: 10, done: false })).toHaveLength(0)
    const lines = guard.feed({ delta: LINE_1, offset: 0, done: false })
    expect(lines.map((l) => l.line)).toEqual(['click 1 2', 'click 3 4'])
  })

  it('re-syncs after a provider restart without re-running dispatched lines', () => {
    const guard = new StreamGuard()
    const first = guard.feed({ delta: 'click 1 2\nclic', offset: 0, attempt: 0, done: false })
    expect(first.map((l) => l.line)).toEqual(['click 1 2'])
    const second = guard.feed({ delta: LINE_2, offset: 10, attempt: 1, done: false })
    expect(second.map((l) => l.line)).toEqual(['click 3 4'])
    expect(guard.report().restarts).toBe(1)
  })

  it('ignores stale chunks from a dead attempt', () => {
    const guard = new StreamGuard()
    guard.feed({ delta: '', attempt: 2, done: false })
    expect(guard.feed({ delta: LINE_1, offset: 0, attempt: 1, done: false })).toHaveLength(0)
  })
})

describe('StreamGuard - torn tails and rejection', () => {
  it('drops the partial tail of a torn reply', () => {
    const guard = new StreamGuard()
    expect(guard.feed({ delta: 'click 1 2\nclic', done: false })).toHaveLength(1)
    const fin = guard.finish({ torn: true })
    expect(fin.lines).toHaveLength(0)
    expect(fin.report.tornTail).toBe(true)
  })

  it('flushes a final newline-less line on a clean end', () => {
    const guard = new StreamGuard()
    expect(guard.feed({ delta: 'click 1 2', done: false })).toHaveLength(0)
    const fin = guard.finish({ torn: false })
    expect(fin.lines.map((l) => l.line)).toEqual(['click 1 2'])
    expect(fin.report.tornTail).toBe(false)
  })

  it('skips every later line after a rejection until reset', () => {
    const guard = new StreamGuard()
    expect(guard.feed({ delta: LINE_1, done: false })).toHaveLength(1)
    guard.noteRejected()
    expect(guard.isRejected).toBe(true)
    expect(guard.feed({ delta: LINE_2, done: false })).toHaveLength(0)
    expect(guard.report().skippedAfterReject).toBe(1)
    guard.reset()
    expect(guard.feed({ delta: LINE_2, done: false })).toHaveLength(1)
  })
})

describe('StreamGuard - caps', () => {
  it('stops at the total stream cap and marks the reply truncated', () => {
    const guard = new StreamGuard({ maxStreamChars: 12 })
    const lines = guard.feed({ delta: 'click 1 2\nclic', done: false })
    expect(lines.map((l) => l.line)).toEqual(['click 1 2'])
    expect(guard.truncated).toBe(true)
    expect(guard.feed({ delta: LINE_2, done: false })).toHaveLength(0)
    expect(guard.finish({ torn: false }).report.tornTail).toBe(true)
  })

  it('bounds held out-of-order chunks', () => {
    const guard = new StreamGuard()
    for (let i = 0; i < MAX_PENDING_CHUNKS; i++) {
      guard.feed({ delta: 'x', offset: 1_000 + i, done: false })
    }
    const droppedBefore = guard.report().droppedDuplicateChars
    guard.feed({ delta: 'y', offset: 5_000, done: false })
    guard.feed({ delta: 'z', offset: 5_001, done: false })
    expect(guard.report().droppedDuplicateChars).toBe(droppedBefore + 2)
  })
})
