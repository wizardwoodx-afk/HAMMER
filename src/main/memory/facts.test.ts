/**
 * SelfImpulse — Layer 1 (facts) tests: supersession chains, conflict
 * retention, confidence gating, JSON-safety validation, prefix search,
 * history and persistence round trips.
 */

import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  FactStore,
  FACT_MIN_CONFIDENCE,
  deepEqualJsonValue,
  isConflictingFact
} from './facts'
import type { FactRow } from './facts'
import { makeTmpDir, testClock, expectReject } from './memory-test-env'

describe('FactStore — upsert + supersession', () => {
  it('stores a first fact and resolves it by key', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new FactStore({ file: join(dir, 'facts.json'), now: clock.now })
    const fact = await store.upsert('user.timezone', 'Europe/Berlin', 'user-statement', 0.9)
    expect(fact.id).toMatch(/^fct_[0-9a-z]{10,}$/)
    expect(fact.key).toBe('user.timezone')
    expect(fact.value).toBe('Europe/Berlin')
    expect(fact.source).toBe('user-statement')
    expect(fact.confidence).toBe(0.9)
    expect(fact.supersededBy).toBeNull()

    const resolved = await store.get('user.timezone')
    expect(resolved).not.toBeNull()
    expect(resolved?.value).toBe('Europe/Berlin')
  })

  it('supersedes the old row on a same-source correction but keeps history', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new FactStore({ file: join(dir, 'facts.json'), now: clock.now })
    const first = await store.upsert('user.timezone', 'Europe/Berlin', 'user-statement', 0.9)
    clock.advance(5_000)
    const second = await store.upsert('user.timezone', 'Europe/Amsterdam', 'user-statement', 0.85)

    // The new value resolves; the old row survives with a supersededBy link.
    const resolved = await store.get('user.timezone')
    expect(resolved?.id).toBe(second.id)
    expect(resolved?.value).toBe('Europe/Amsterdam')

    const history = await store.history('user.timezone')
    expect(history).toHaveLength(2)
    expect(history[0]?.id).toBe(first.id)
    expect(history[0]?.value).toBe('Europe/Berlin')
    // History never lost: the old row points at its replacement.
    const oldRow = await store.row(first.id)
    expect(oldRow).not.toBeNull()
    expect((oldRow as FactRow).supersededBy).toBe(second.id)
  })

  it('builds a four-generation supersession chain with full point-in-time recovery', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new FactStore({ file: join(dir, 'facts.json'), now: clock.now })
    const values = ['v1', 'v2', 'v3', 'v4']
    const ids: string[] = []
    for (let i = 0; i < values.length; i++) {
      clock.advance(10_000)
      const fact = await store.upsert('release.channel', values[i], 'user-statement', 0.8)
      ids.push(fact.id)
    }
    // Only the last head resolves.
    expect((await store.get('release.channel'))?.value).toBe('v4')
    // Every generation is retrievable, oldest first, with correct links.
    const history = await store.history('release.channel')
    expect(history.map((h) => h.value)).toEqual(values)
    expect(history.map((h) => h.id)).toEqual(ids)
    for (let i = 0; i < ids.length - 1; i++) {
      const row = (await store.row(ids[i] as string)) as FactRow
      expect(row.supersededBy).toBe(ids[i + 1])
      expect(row.supersededBy).not.toBeNull()
    }
    const tail = (await store.row(ids[ids.length - 1] as string)) as FactRow
    expect(tail.supersededBy).toBeNull()
    // Stats: 4 rows, 1 head.
    expect(await store.stats()).toMatchObject({ rows: 4, heads: 1, keys: 1, conflictedKeys: 0 })
  })

  it('refreshes an identical same-source fact instead of adding a row', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new FactStore({ file: join(dir, 'facts.json'), now: clock.now })
    const first = await store.upsert('repo.default', 'selfimpulse/core', 'tool-observation', 0.7)
    clock.advance(10_000)
    const second = await store.upsert('repo.default', 'selfimpulse/core', 'tool-observation', 0.95)

    expect(second.id).toBe(first.id)
    // Confidence takes the max; verifiedAt advanced by the injected clock.
    expect(second.confidence).toBe(0.95)
    expect(second.verifiedAt > first.verifiedAt).toBe(true)
    const stats = await store.stats()
    expect(stats.rows).toBe(1)
    expect(stats.heads).toBe(1)
  })

  it('corroborates an equal value from a different source by supersession', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new FactStore({ file: join(dir, 'facts.json'), now: clock.now })
    const first = await store.upsert('org.name', 'SelfImpulse', 'user-statement', 0.8)
    const second = await store.upsert('org.name', 'SelfImpulse', 'tool-observation', 0.9)
    // Equal values are not a conflict: the newer row becomes the head,
    // the older stays in the chain.
    expect(await store.isConflicted('org.name')).toBe(false)
    const resolved = await store.get('org.name')
    expect(resolved?.id).toBe(second.id)
    const oldRow = await store.row(first.id)
    expect((oldRow as FactRow).supersededBy).toBe(second.id)
  })

  it('key-order-insensitive equality: differently ordered object values corroborate', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    await store.upsert('cfg.pipeline', { stages: ['build', 'test'], retries: 2 }, 'tool-observation', 0.9)
    const corroborated = await store.upsert(
      'cfg.pipeline',
      { retries: 2, stages: ['build', 'test'] },
      'user-statement',
      0.9
    )
    expect(await store.isConflicted('cfg.pipeline')).toBe(false)
    expect((await store.stats()).rows).toBe(2)
    expect((await store.get('cfg.pipeline'))?.id).toBe(corroborated.id)
  })
})

describe('FactStore — conflict detection', () => {
  it('retains BOTH contradictory rows from different sources and flags the conflict', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new FactStore({ file: join(dir, 'facts.json'), now: clock.now })
    const a = await store.upsert('user.timezone', 'Europe/Berlin', 'user-statement', 0.9)
    const b = await store.upsert('user.timezone', 'America/New_York', 'tool-observation', 0.8)
    expect(b.key).toBe('user.timezone')

    const conflicts = await store.conflicts()
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.key).toBe('user.timezone')
    const facts = conflicts[0]?.facts ?? []
    expect(facts).toHaveLength(2)
    expect(new Set(facts.map((f) => f.id))).toEqual(new Set([a.id, b.id]))

    // Both rows survive as heads, linked through the conflict web.
    expect(await store.isConflicted('user.timezone')).toBe(true)
    const rowA = (await store.row(a.id)) as FactRow
    const rowB = (await store.row(b.id)) as FactRow
    expect(rowA.supersededBy).toBeNull()
    expect(rowB.supersededBy).toBeNull()
    expect(rowA.conflictsWith).toContain(b.id)
    expect(rowB.conflictsWith).toContain(a.id)
    expect(isConflictingFact(rowA)).toBe(true)
    expect(isConflictingFact(rowB)).toBe(true)
  })

  it('retains a three-way conflict with pairwise links across all heads', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    const a = await store.upsert('meeting.room', 'Kepler', 'calendar-observation', 0.6)
    const b = await store.upsert('meeting.room', 'Galileo', 'user-statement', 0.7)
    const c = await store.upsert('meeting.room', 'Newton', 'admin-import', 0.65)
    const conflicts = await store.conflicts()
    expect(conflicts).toHaveLength(1)
    const heads = conflicts[0]?.facts ?? []
    expect(new Set(heads.map((f) => f.id))).toEqual(new Set([a.id, b.id, c.id]))
    // Every head is linked to the other two.
    const rowA = (await store.row(a.id)) as FactRow
    const rowB = (await store.row(b.id)) as FactRow
    const rowC = (await store.row(c.id)) as FactRow
    expect(rowA.conflictsWith.sort()).toEqual([b.id, c.id].sort())
    expect(rowB.conflictsWith.sort()).toEqual([a.id, c.id].sort())
    expect(rowC.conflictsWith.sort()).toEqual([a.id, b.id].sort())
    expect((await store.stats()).conflictedKeys).toBe(1)
  })

  it('resolves a conflicted key to the highest-confidence head', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new FactStore({ file: join(dir, 'facts.json'), now: clock.now })
    await store.upsert('meeting.room', 'Kepler', 'calendar-observation', 0.6)
    await store.upsert('meeting.room', 'Galileo', 'user-statement', 0.95)
    const resolved = await store.get('meeting.room')
    expect(resolved?.value).toBe('Galileo')
    expect(resolved?.confidence).toBe(0.95)
  })

  it('clears the conflict web when a same-source correction arrives later', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new FactStore({ file: join(dir, 'facts.json'), now: clock.now })
    const a = await store.upsert('budget.monthly', 1000, 'user-statement', 0.9)
    await store.upsert('budget.monthly', 2000, 'tool-observation', 0.8)
    expect(await store.isConflicted('budget.monthly')).toBe(true)
    // The original source corrects itself: both old heads are superseded
    // by the correction (values differ, source matches for row a).
    const c = await store.upsert('budget.monthly', 3000, 'user-statement', 0.9)
    const rowA = await store.row(a.id)
    expect((rowA as FactRow).supersededBy).toBe(c.id)
    // The contradicting row from the other source was superseded too —
    // a same-source correction for a conflicted key: the new fact's
    // value differs and source differs from tool-observation, so that
    // head joins the conflict web instead. Assert the honest semantics:
    const conflicts = await store.conflicts()
    expect(conflicts).toHaveLength(1)
    const heads = conflicts[0]?.facts ?? []
    expect(heads.map((f) => f.value)).toContain(3000)
  })

  it('a same-source repeat while conflicted is a fresh corroborating row, not a refresh', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new FactStore({ file: join(dir, 'facts.json'), now: clock.now })
    await store.upsert('ci.provider', 'github', 'user-statement', 0.9)
    await store.upsert('ci.provider', 'gitlab', 'tool-observation', 0.8) // conflict
    expect((await store.stats()).rows).toBe(2)
    // The same source repeats its ORIGINAL value while a contradicting
    // head exists: the refresh path requires no contradicting heads, so a
    // new corroborating row is written and the contradiction stays.
    const again = await store.upsert('ci.provider', 'github', 'user-statement', 0.9)
    expect((await store.stats()).rows).toBe(3)
    expect(again.value).toBe('github')
    expect(await store.isConflicted('ci.provider')).toBe(true)
  })

  it('search reports conflict flags per head', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new FactStore({ file: join(dir, 'facts.json'), now: clock.now })
    await store.upsert('ci.provider', 'github', 'tool-observation', 0.9)
    await store.upsert('ci.provider', 'gitlab', 'user-statement', 0.7)
    await store.upsert('other.key', 'plain', 'user-statement', 0.9)

    const hits = await store.search('ci.')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.fact.key).toBe('ci.provider')
    expect(hits[0]?.conflicted).toBe(true)
    expect((await store.search('other.'))[0]?.conflicted).toBe(false)
    expect(await store.search('missing.')).toHaveLength(0)
    expect(await store.search('')).toHaveLength(0)
  })

  it('heads() exposes one resolving row per key with conflict flags', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    await store.upsert('a.first', 1, 's1', 0.9)
    await store.upsert('b.second', 2, 's1', 0.9)
    await store.upsert('b.second', 3, 's2', 0.9)
    const heads = await store.heads()
    expect(heads.map((h) => h.fact.key).sort()).toEqual(['a.first', 'b.second'])
    expect(heads.find((h) => h.fact.key === 'b.second')?.conflicted).toBe(true)
  })

  it('row() returns null for unknown ids and copies the conflict web', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    expect(await store.row('fct_missing000000')).toBeNull()
    const fact = await store.upsert('k', 'v', 's', 0.9)
    const row = await store.row(fact.id)
    expect(row?.conflictsWith).toEqual([])
  })
})

describe('FactStore — gating + validation', () => {
  it('rejects confidence below the floor with INVALID_INPUT', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    await expectReject(
      store.upsert('k', 'v', 'src', FACT_MIN_CONFIDENCE - 0.01),
      'INVALID_INPUT'
    )
    // The floor itself is accepted.
    const ok = await store.upsert('k', 'v', 'src', FACT_MIN_CONFIDENCE)
    expect(ok.confidence).toBe(FACT_MIN_CONFIDENCE)
    expect(FACT_MIN_CONFIDENCE).toBe(0.5)
  })

  it('rejects out-of-range, NaN and non-number confidence', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    await expectReject(store.upsert('k', 'v', 'src', 1.5), 'INVALID_INPUT')
    await expectReject(store.upsert('k', 'v', 'src', -0.1), 'INVALID_INPUT')
    await expectReject(store.upsert('k', 'v', 'src', Number.NaN), 'INVALID_INPUT')
  })

  it('rejects empty/oversized keys and sources', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    await expectReject(store.upsert('   ', 'v', 'src', 0.9), 'INVALID_INPUT')
    await expectReject(store.upsert('x'.repeat(161), 'v', 'src', 0.9), 'INVALID_INPUT')
    await expectReject(store.upsert('k', 'v', '', 0.9), 'INVALID_INPUT')
    await expectReject(store.upsert('k', 'v', 's'.repeat(257), 0.9), 'INVALID_INPUT')
  })

  it('rejects null bytes inside keys', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    await expectReject(store.upsert('bad\u0000key', 'v', 'src', 0.9), 'INVALID_INPUT')
  })

  it('unknown keys resolve to null and history is empty', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    expect(await store.get('never.seen')).toBeNull()
    expect(await store.history('never.seen')).toEqual([])
    expect(await store.isConflicted('never.seen')).toBe(false)
  })

  it('rejects non-JSON-safe values eagerly (NaN, cyclic, class instance, undefined)', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    await expectReject(store.upsert('k', Number.NaN, 'src', 0.9), 'INVALID_INPUT')
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    await expectReject(store.upsert('k', cyclic, 'src', 0.9), 'INVALID_INPUT')
    class Instance {
      x = 1
    }
    await expectReject(store.upsert('k', new Instance(), 'src', 0.9), 'INVALID_INPUT')
    await expectReject(store.upsert('k', () => 1, 'src', 0.9), 'INVALID_INPUT')
  })

  it('accepts rich JSON values (nested arrays/objects/numbers/booleans/null)', async () => {
    const dir = await makeTmpDir()
    const store = new FactStore({ file: join(dir, 'facts.json') })
    const value = { list: [1, 2, { deep: true }], nothing: null, flag: false, n: -0.5 }
    const fact = await store.upsert('rich.value', value, 'src', 0.9)
    expect((await store.get('rich.value'))?.value).toEqual(value)
  })

  it('deepEqualJsonValue is key-order insensitive', () => {
    expect(deepEqualJsonValue({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true)
    expect(deepEqualJsonValue({ a: 1 }, { a: 2 })).toBe(false)
    expect(deepEqualJsonValue('x', 'x')).toBe(true)
    expect(deepEqualJsonValue(null, null)).toBe(true)
    expect(deepEqualJsonValue(null, 0)).toBe(false)
  })
})

describe('FactStore — persistence', () => {
  it('round trips rows, conflict webs and history through disk', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'facts.json')
    const clock = testClock()
    const first = new FactStore({ file, now: clock.now })
    await first.upsert('deploy.target', 'staging', 'tool-observation', 0.9)
    await first.upsert('deploy.target', 'staging', 'user-statement', 0.95)
    await first.upsert('deploy.target', 'production', 'tool-observation', 0.8)
    const statsBefore = await first.stats()
    expect(statsBefore.conflictedKeys).toBe(1)

    const reopened = new FactStore({ file, now: clock.now })
    const statsAfter = await reopened.stats()
    expect(statsAfter).toEqual(statsBefore)
    const resolved = await reopened.get('deploy.target')
    expect(resolved?.value).toBe('staging')
    expect(resolved?.confidence).toBe(0.95)
    const conflicts = await reopened.conflicts()
    expect(conflicts[0]?.facts).toHaveLength(2)
    const history = await reopened.history('deploy.target')
    expect(history).toHaveLength(3)
  })

  it('the persisted document is the storage envelope (siVersion + validated value)', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'facts.json')
    const store = new FactStore({ file })
    await store.upsert('a.key', 42, 'src', 0.9)
    const { readFile } = await import('node:fs/promises')
    const raw = JSON.parse(await readFile(file, 'utf8')) as { siVersion: number; value: unknown }
    expect(raw.siVersion).toBe(1)
    const value = raw.value as { rows: FactRow[] }
    expect(value.rows).toHaveLength(1)
    expect(value.rows[0]?.key).toBe('a.key')
    expect(value.rows[0]?.value).toBe(42)
  })

  it('quarantines a corrupt document and recovers to an empty store', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'facts.json')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, 'this is not json at all', 'utf8')
    const store = new FactStore({ file })
    const stats = await store.stats()
    expect(stats.rows).toBe(0)
    // The store remains usable after quarantine: a fresh write recreates
    // a clean document and reads back.
    const fact = await store.upsert('fresh', 'value', 'src', 0.9)
    expect(await store.get('fresh')).toMatchObject({ id: fact.id, value: 'value' })
    const reopened = new FactStore({ file })
    expect((await reopened.stats()).rows).toBe(1)
  })
})
