import { describe, expect, it, vi } from 'vitest'

/* The ledger reads and writes through the profile paths and the JSON helpers.
   Both are mocked so the concurrent-load race is deterministic: every read
   returns a FRESH array parsed from the same raw text, exactly like two
   callers reading the file before either has written. */
const mocks = vi.hoisted(() => ({
  raw: '[]',
  writes: [] as string[],
  /* One optional gate per write: a gated write stays in flight until the test
     releases it, so write ordering is deterministic. */
  gates: [] as Array<Promise<void> | undefined>
}))

vi.mock('../paths', () => ({
  getPaths: () => ({ usageFile: 'usage.json' })
}))

vi.mock('../util', () => ({
  readJsonTolerant: async () => JSON.parse(mocks.raw) as unknown,
  atomicWriteJson: async (_file: string, value: unknown) => {
    const gate = mocks.gates.shift()
    if (gate) await gate
    mocks.writes.push(JSON.stringify(value))
  },
  nowIso: () => '2026-01-01T00:00:00.000Z'
}))

import { UsageLedger, dayKey, usageLevel } from './usage'

describe('usage accounting', () => {
  it('levels days by real token volume', () => {
    expect(usageLevel(0)).toBe(0)
    expect(usageLevel(1)).toBe(1)
    expect(usageLevel(2_000)).toBe(2)
    expect(usageLevel(10_000)).toBe(3)
    expect(usageLevel(40_000)).toBe(4)
    expect(usageLevel(120_000)).toBe(5)
  })

  it('uses local calendar days for buckets', () => {
    expect(dayKey(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05')
    expect(dayKey(new Date(2026, 11, 31, 0, 5))).toBe('2026-12-31')
  })

  /* REGRESSION: load() had no shared promise, so two concurrent record()
     calls each read the file, the second replaced `buckets` with its own
     stale copy, and the first record was erased by the later write. */
  it('keeps both records when two calls start together', async () => {
    mocks.raw = '[]'
    mocks.writes.length = 0
    const ledger = new UsageLedger()
    await Promise.all([
      ledger.record({
        agentId: 'agent-a',
        providerId: 'provider',
        model: 'model',
        usage: { input: 1, output: 1, total: 2 }
      }),
      ledger.record({
        agentId: 'agent-b',
        providerId: 'provider',
        model: 'model',
        usage: { input: 3, output: 3, total: 6 }
      })
    ])

    const lastWrite = JSON.parse(mocks.writes.at(-1) ?? '[]') as Array<{ agentId: string }>
    expect(lastWrite.map((bucket) => bucket.agentId).sort()).toEqual(['agent-a', 'agent-b'])
    expect(await ledger.todayTotal()).toBe(8)
  })

  /* REGRESSION: record() had no write queue, so a slow earlier write could
     land after a later record's write and overwrite it with its stale
     snapshot. */
  it('serializes writes so a slow earlier record cannot erase a later one', async () => {
    mocks.raw = '[]'
    mocks.writes.length = 0
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    mocks.gates = [firstGate]
    const ledger = new UsageLedger()
    const first = ledger.record({
      agentId: 'agent-a',
      providerId: 'provider',
      model: 'model',
      usage: { input: 1, output: 1, total: 2 }
    })
    const second = ledger.record({
      agentId: 'agent-b',
      providerId: 'provider',
      model: 'model',
      usage: { input: 3, output: 3, total: 6 }
    })

    /* While the first write is held, the second must not have written: that
       is exactly what the queue guarantees (and what was missing). */
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(mocks.writes).toHaveLength(0)

    releaseFirst()
    await Promise.all([first, second])
    const lastWrite = JSON.parse(mocks.writes.at(-1) ?? '[]') as Array<{ agentId: string }>
    expect(lastWrite.map((bucket) => bucket.agentId).sort()).toEqual(['agent-a', 'agent-b'])
    expect(await ledger.todayTotal()).toBe(8)
  })
})
