/**
 * Presence registry contract.
 *
 * The clock-resolved presence model: decay curves, working hours in the
 * person's timezone, out-of-office forcing offline, the on-call resolution
 * walk with delegation, typed events after durable commits, serialized
 * mutations and replay across restarts.
 *
 * Every test runs against a fake clock and a temp directory; no profile,
 * no Electron, no network, and no test ever sleeps.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PRESENCE_DEFAULTS,
  PresenceRegistry,
  emptyWorkingHours,
  resolveSnapshot,
  type OnCallContext,
  type PresenceEvent
} from './presence'

const T0 = Date.parse('2026-12-16T12:00:00.000Z') // a Wednesday
const MINUTE = 60_000

const dirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-presence-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface TestClock {
  now: () => number
  set: (at: number) => void
  advance: (ms: number) => void
}

function makeClock(start = T0): TestClock {
  let at = start
  return { now: () => at, set: (next) => (at = next), advance: (ms) => (at += ms) }
}

function makeRegistry(
  patch: Partial<ConstructorParameters<typeof PresenceRegistry>[0]> = {}
): { registry: PresenceRegistry; clock: TestClock; events: PresenceEvent[]; dir: string } {
  const clock = patch.now ? null : makeClock()
  const events: PresenceEvent[] = []
  const dir = patch.dir ?? makeDir()
  const registry = new PresenceRegistry({
    dir,
    now: clock?.now,
    id: () => 'ooo-generated',
    emit: (event) => events.push(event),
    ...patch
  })
  return { registry, clock: clock as TestClock, events, dir }
}

/* ── configuration ────────────────────────────────────────────────────── */

describe('configure', () => {
  it('creates an offline record with sane defaults', async () => {
    const { registry, events } = makeRegistry()
    const record = await registry.configure('person-a')
    expect(record).toMatchObject({
      personId: 'person-a',
      state: 'offline',
      statusMessage: '',
      timezone: 'UTC',
      ooo: []
    })
    expect(record.workingHours).toEqual(emptyWorkingHours())
    expect(events).toEqual([{ type: 'presence.configured', personId: 'person-a', at: expect.any(String) }])
    await registry.close()
  })

  it('merges working hours per weekday and validates the windows', async () => {
    const { registry } = makeRegistry()
    await registry.configure('person-a', {
      timezone: 'Europe/Berlin',
      workingHours: { mon: { start: '09:00', end: '17:00' } }
    })
    const merged = await registry.configure('person-a', {
      workingHours: { tue: { start: '10:00', end: '18:00' }, mon: null }
    })
    expect(merged.timezone).toBe('Europe/Berlin')
    expect(merged.workingHours.mon).toBeNull()
    expect(merged.workingHours.tue).toEqual({ start: '10:00', end: '18:00' })
    await expect(
      registry.configure('person-a', { workingHours: { wed: { start: '25:00', end: '26:00' } } })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      registry.configure('person-a', { workingHours: { wed: { start: '09:00', end: '09:00' } } })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(registry.configure('', {})).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await registry.close()
  })

  it('adds and removes OOO ranges, refusing duplicates', async () => {
    const { registry, events } = makeRegistry()
    const withOoo = await registry.configure('person-a', {
      addOoo: { id: '', from: T0, to: T0 + 60 * MINUTE, note: 'dentist' }
    })
    expect(withOoo.ooo).toEqual([{ id: 'ooo-generated', from: T0, to: T0 + 60 * MINUTE, note: 'dentist' }])
    expect(events.some((event) => event.type === 'presence.ooo-set')).toBe(true)
    await expect(
      registry.configure('person-a', {
        addOoo: { id: 'ooo-generated', from: T0, to: T0 + MINUTE, note: 'dup' }
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    const removed = await registry.configure('person-a', { removeOooId: 'ooo-generated' })
    expect(removed.ooo).toEqual([])
    await registry.close()
  })

  it('rejects an unknown timezone and bad decay thresholds', async () => {
    const { registry } = makeRegistry()
    await expect(
      registry.configure('person-a', { timezone: 'Mars/Olympus' })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await registry.close()
    expect(
      () => new PresenceRegistry({ dir: makeDir(), awayAfterMs: 10, offlineAfterMs: 5 })
    ).toThrow(/awayAfterMs must be <= offlineAfterMs/)
    expect(() => new PresenceRegistry({ dir: makeDir(), awayAfterMs: 0 })).toThrow(/positive/)
  })
})

/* ── state transitions ───────────────────────────────────────────────── */

describe('state', () => {
  it('sets state explicitly and emits the change', async () => {
    const { registry, clock, events } = makeRegistry()
    await registry.configure('person-a')
    clock.advance(MINUTE)
    const snapshot = await registry.setState('person-a', 'busy')
    expect(snapshot.baseState).toBe('busy')
    expect(snapshot.lastSeenAt).toBe(T0 + MINUTE)
    expect(events.at(-1)).toMatchObject({
      type: 'presence.changed',
      personId: 'person-a',
      from: 'offline',
      to: 'busy'
    })
    await expect(registry.setState('ghost', 'online')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await registry.close()
  })

  it('heartbeats return to online but keep an explicit busy', async () => {
    const { registry, clock } = makeRegistry()
    await registry.configure('person-a')
    clock.advance(10 * MINUTE)
    expect((await registry.heartbeat('person-a')).baseState).toBe('online')
    await registry.setState('person-a', 'busy')
    clock.advance(10 * MINUTE)
    expect((await registry.heartbeat('person-a')).baseState).toBe('busy')
    await registry.close()
  })

  it('serializes concurrent read-modify-write mutations', async () => {
    const { registry } = makeRegistry()
    await Promise.all([
      registry.configure('person-a', { statusMessage: 'heads down' }),
      registry.configure('person-a', { timezone: 'Europe/Berlin' })
    ])
    const record = await registry.get('person-a')
    expect(record).toMatchObject({ statusMessage: 'heads down', timezone: 'Europe/Berlin' })
    await registry.close()
  })
})

/* ── decay + availability ───────────────────────────────────────────── */

describe('decay and availability', () => {
  it('decays online → away → offline, busy by its own clock, away → offline', async () => {
    const { registry, clock } = makeRegistry()
    await registry.configure('person-a', {
      workingHours: { wed: { start: '00:00', end: '23:59' } }
    })
    clock.advance(1)
    await registry.heartbeat('person-a')
    const seen = clock.now()
    expect((await registry.snapshot('person-a', seen + PRESENCE_DEFAULTS.awayAfterMs - 1)).state).toBe('online')
    expect((await registry.snapshot('person-a', seen + PRESENCE_DEFAULTS.awayAfterMs)).state).toBe('away')
    expect((await registry.snapshot('person-a', seen + PRESENCE_DEFAULTS.offlineAfterMs)).state).toBe('offline')

    clock.advance(PRESENCE_DEFAULTS.offlineAfterMs + 1)
    await registry.setState('person-a', 'busy')
    const busyAt = clock.now()
    expect((await registry.snapshot('person-a', busyAt + PRESENCE_DEFAULTS.busyDecayMs - 1)).state).toBe('busy')
    expect((await registry.snapshot('person-a', busyAt + PRESENCE_DEFAULTS.busyDecayMs)).state).toBe('offline')

    await registry.setState('person-a', 'away')
    const awayAt = clock.now()
    expect((await registry.snapshot('person-a', awayAt + PRESENCE_DEFAULTS.offlineAfterMs - 1)).state).toBe('away')
    expect((await registry.snapshot('person-a', awayAt + PRESENCE_DEFAULTS.offlineAfterMs)).state).toBe('offline')
    await registry.close()
  })

  it('forces offline during OOO and explains the note', async () => {
    const { registry } = makeRegistry()
    await registry.configure('person-a', {
      state: 'online',
      workingHours: { wed: { start: '00:00', end: '23:59' } },
      addOoo: { id: 'ooo', from: T0 - MINUTE, to: T0 + MINUTE, note: 'dentist' }
    })
    const during = await registry.snapshot('person-a', T0)
    expect(during).toMatchObject({ state: 'offline', oooActive: true, oooNote: 'dentist', available: false })
    const after = await registry.snapshot('person-a', T0 + MINUTE)
    expect(after).toMatchObject({ state: 'online', oooActive: false, oooNote: null, available: true })
    await registry.close()
  })

  it('requires working hours for availability but not for state', async () => {
    const { registry } = makeRegistry()
    await registry.configure('person-a', {
      workingHours: { wed: { start: '09:00', end: '17:00' } }
    })
    await registry.heartbeat('person-a')
    const inside = await registry.snapshot('person-a', T0) // 12:00 UTC
    expect(inside).toMatchObject({ withinWorkingHours: true, available: true })
    const outside = await registry.snapshot('person-a', T0 + 6 * 60 * MINUTE) // 18:00 UTC
    expect(outside).toMatchObject({ withinWorkingHours: false, available: false, state: 'offline' })
    expect(await registry.isAvailable('person-a', T0)).toBe(true)
    expect(await registry.effectiveState('person-a', T0)).toBe('online')
    await expect(registry.snapshot('ghost', T0)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await registry.close()
  })

  it('resolves a snapshot purely (no store)', () => {
    const record = {
      personId: 'p',
      state: 'online' as const,
      statusMessage: '',
      lastSeenAt: T0,
      timezone: 'UTC',
      workingHours: emptyWorkingHours(),
      ooo: [],
      updatedAt: T0
    }
    const snapshot = resolveSnapshot(record, T0 + 1000, {
      awayAfterMs: 10,
      offlineAfterMs: 20,
      busyDecayMs: 30
    })
    expect(snapshot.staleForMs).toBe(1000)
    expect(snapshot.state).toBe('offline')
    expect(snapshot.withinWorkingHours).toBe(false)
  })

  it('lists snapshots sorted and returns cloned records', async () => {
    const { registry } = makeRegistry()
    await registry.configure('person-b')
    await registry.configure('person-a')
    expect((await registry.snapshots()).map((snapshot) => snapshot.personId)).toEqual([
      'person-a',
      'person-b'
    ])
    const record = await registry.get('person-a')
    record!.statusMessage = 'mutated by caller'
    expect((await registry.get('person-a'))!.statusMessage).toBe('')
    await registry.close()
  })
})

/* ── on-call resolution ─────────────────────────────────────────────── */

describe('whoIsOnCall', () => {
  const ALL_DAY = { start: '00:00', end: '23:59' }

  function context(overrides: Partial<OnCallContext> = {}): OnCallContext {
    return {
      candidates: async () => [],
      delegateFor: async () => null,
      ...overrides
    }
  }

  it('selects the first reachable escalation candidate', async () => {
    const { registry } = makeRegistry()
    await registry.configure('lead', { workingHours: { wed: ALL_DAY } })
    await registry.heartbeat('lead')
    const resolution = await registry.whoIsOnCall(
      'team-1',
      context({ candidates: async () => [{ personId: 'lead', source: 'escalation' }] }),
      T0
    )
    expect(resolution).toMatchObject({ personId: 'lead', via: 'escalation-presence' })
    expect(resolution.trace).toEqual([
      {
        personId: 'lead',
        source: 'escalation',
        state: 'online',
        outcome: 'selected',
        detail: 'reachable'
      }
    ])
    await registry.close()
  })

  it('skips unavailable candidates and resolves to an active delegate', async () => {
    const { registry } = makeRegistry()
    await registry.configure('lead', {
      workingHours: { wed: ALL_DAY },
      addOoo: { id: 'ooo', from: T0 - MINUTE, to: T0 + MINUTE, note: 'offsite' }
    })
    await registry.configure('deputy', { workingHours: { wed: ALL_DAY } })
    await registry.heartbeat('deputy')
    const resolution = await registry.whoIsOnCall(
      'team-1',
      context({
        candidates: async () => [{ personId: 'lead', source: 'escalation' }],
        delegateFor: async (personId) => (personId === 'lead' ? 'deputy' : null)
      }),
      T0
    )
    expect(resolution).toMatchObject({ personId: 'deputy', via: 'escalation-delegation' })
    expect(resolution.trace.map((step) => step.outcome)).toEqual(['delegated', 'selected'])
    await registry.close()
  })

  it('skips off-working-hours people and records why', async () => {
    const { registry } = makeRegistry()
    await registry.configure('night-owl', { workingHours: { wed: { start: '22:00', end: '23:00' } } })
    await registry.heartbeat('night-owl')
    const resolution = await registry.whoIsOnCall(
      'team-1',
      context({ candidates: async () => [{ personId: 'night-owl', source: 'member' }] }),
      T0
    )
    expect(resolution.personId).toBeNull()
    expect(resolution.trace[0].outcome).toBe('skipped-off-working-hours')
    await registry.close()
  })

  it('skips candidates with no presence record and answers none when empty', async () => {
    const { registry } = makeRegistry()
    const resolution = await registry.whoIsOnCall(
      'team-1',
      context({
        candidates: async () => [
          { personId: 'ghost', source: 'owner' },
          { personId: 'also-ghost', source: 'member' }
        ]
      }),
      T0
    )
    expect(resolution.personId).toBeNull()
    expect(resolution.via).toBe('none')
    expect(resolution.trace.map((step) => step.outcome)).toEqual([
      'skipped-unavailable',
      'skipped-unavailable'
    ])
    await expect(registry.whoIsOnCall('', context())).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await registry.close()
  })

  it('skips an offline candidate with no delegate or an unavailable delegate', async () => {
    const { registry } = makeRegistry()
    await registry.configure('lead')
    await registry.configure('deputy')
    const noDelegate = await registry.whoIsOnCall(
      'team-1',
      context({ candidates: async () => [{ personId: 'lead', source: 'owner' }] }),
      T0
    )
    expect(noDelegate.trace[0].outcome).toBe('skipped-no-delegate')
    const unavailableDelegate = await registry.whoIsOnCall(
      'team-1',
      context({
        candidates: async () => [{ personId: 'lead', source: 'owner' }],
        delegateFor: async () => 'deputy'
      }),
      T0
    )
    expect(unavailableDelegate.personId).toBeNull()
    expect(unavailableDelegate.trace[0].detail).toMatch(/delegate deputy unavailable/)
    await registry.close()
  })
})

/* ── persistence ────────────────────────────────────────────────────── */

describe('persistence', () => {
  it('replays configured records after a restart', async () => {
    const { registry, dir } = makeRegistry()
    await registry.configure('person-a', {
      timezone: 'Europe/Berlin',
      workingHours: { mon: { start: '09:00', end: '17:00' } },
      addOoo: { id: 'ooo', from: T0, to: T0 + MINUTE, note: 'lunch' }
    })
    await registry.heartbeat('person-a')
    await registry.close()

    const reopened = new PresenceRegistry({ dir, now: () => T0 })
    const record = await reopened.get('person-a')
    expect(record).toMatchObject({ timezone: 'Europe/Berlin', state: 'online' })
    expect(record?.ooo).toHaveLength(1)
    expect(record?.workingHours.mon).toEqual({ start: '09:00', end: '17:00' })
    expect(await reopened.eventCount()).toBe(2)
    await reopened.close()
  })
})
