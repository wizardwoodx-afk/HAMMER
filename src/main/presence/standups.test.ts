/**
 * Async standups contract.
 *
 * The collection-window lifecycle end to end: cron-like spec parsing and
 * DST-aware occurrence resolution, the idempotent scheduler tick, response
 * windows and edits, the deterministic digest with extracted action items,
 * quiet-hours-aware nudges, and replay across restarts.
 *
 * Every test runs against a fake clock, an injected id factory and a temp
 * directory; no profile, no Electron, no network, no sleeps.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { localWallClock } from './wallClock'
import {
  AsyncStandups,
  DEFAULT_STANDUP_QUESTIONS,
  extractActionItems,
  occurrenceAtOrBefore,
  parseStandupSpec,
  type StandupEvent,
  type StandupRosterPort
} from './standups'

const MONDAY_9 = Date.parse('2026-12-14T09:00:00.000Z') // a Monday
const HOUR = 60 * 60_000

const dirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-standups-'))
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

function makeClock(start: number): TestClock {
  let at = start
  return { now: () => at, set: (next) => (at = next), advance: (ms) => (at += ms) }
}

function makeStore(opts: { at?: number; roster?: StandupRosterPort; dir?: string } = {}): {
  store: AsyncStandups
  clock: TestClock
  events: StandupEvent[]
  dir: string
} {
  const clock = makeClock(opts.at ?? MONDAY_9)
  const events: StandupEvent[] = []
  let nextId = 0
  const dir = opts.dir ?? makeDir()
  const store = new AsyncStandups({
    dir,
    now: clock.now,
    id: () => `gen-${++nextId}`,
    emit: (event) => events.push(event),
    ...(opts.roster !== undefined ? { roster: opts.roster } : {})
  })
  return { store, clock, events, dir }
}

/* ── spec parsing ────────────────────────────────────────────────────── */

describe('parseStandupSpec', () => {
  it('parses daily, weekdays and explicit day lists', () => {
    expect(parseStandupSpec('09:30')).toMatchObject({ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], minutes: 570 })
    expect(parseStandupSpec('weekdays 09:15')).toMatchObject({ days: ['mon', 'tue', 'wed', 'thu', 'fri'], minutes: 555 })
    expect(parseStandupSpec('fri,mon,fri 08:00')).toMatchObject({ days: ['mon', 'fri'], minutes: 480 })
    expect(parseStandupSpec('  MON,WED  10:05 ')).toMatchObject({ days: ['mon', 'wed'], minutes: 605 })
  })

  it('rejects malformed specs', () => {
    for (const bad of ['', 'wat 09:00', '09:99', 'mon, 09:00', 'daily']) {
      expect(() => parseStandupSpec(bad), bad).toThrow()
    }
  })
})

describe('occurrenceAtOrBefore', () => {
  it('resolves the latest matching occurrence', () => {
    const spec = parseStandupSpec('weekdays 09:00')
    expect(occurrenceAtOrBefore(spec, Date.parse('2026-12-14T12:00:00.000Z'), 'UTC')).toBe(MONDAY_9)
    // Monday 08:00 has not reached today's 09:00: the previous Friday is latest.
    const before = occurrenceAtOrBefore(spec, Date.parse('2026-12-14T08:00:00.000Z'), 'UTC')
    expect(new Date(before!).toISOString()).toBe('2026-12-11T09:00:00.000Z')
  })

  it('lands on the wall-clock minute across DST', () => {
    const at = Date.parse('2026-03-09T12:00:00.000Z')
    const occurrence = occurrenceAtOrBefore(parseStandupSpec('09:00'), at, 'America/New_York')
    expect(occurrence).not.toBeNull()
    expect(localWallClock(occurrence!, 'America/New_York').minutes).toBe(540)
  })
})

describe('extractActionItems', () => {
  it('reads checkbox syntax from bullets and numbered lines', () => {
    const text = '- [ ] ship it\n- [x] done it\n1. [X] numbered\n  * [ ] indented\nplain text'
    expect(extractActionItems(text)).toEqual([
      { text: 'ship it', done: false },
      { text: 'done it', done: true },
      { text: 'numbered', done: true },
      { text: 'indented', done: false }
    ])
    expect(extractActionItems('no boxes here')).toEqual([])
  })
})

/* ── configuration + runs ───────────────────────────────────────────── */

describe('configure and tick', () => {
  it('configures with defaults and validates the spec and timezone', async () => {
    const { store, events } = makeStore()
    const config = await store.configure('team-1', { spec: 'weekdays 09:00' })
    expect(config).toMatchObject({
      teamId: 'team-1',
      timezone: 'UTC',
      questions: [...DEFAULT_STANDUP_QUESTIONS],
      windowMs: 4 * HOUR,
      quietHours: null,
      active: true
    })
    expect(await store.config('team-1')).toMatchObject({ spec: 'weekdays 09:00' })
    expect(await store.config('ghost')).toBeNull()
    expect((await store.listConfigs()).map((c) => c.teamId)).toEqual(['team-1'])
    expect(events[0]).toMatchObject({ type: 'standup.configured', teamId: 'team-1' })
    await expect(store.configure('team-1', { spec: 'nope' })).rejects.toBeInstanceOf(Error)
    await expect(
      store.configure('team-1', { spec: '09:00', timezone: 'Mars/Olympus' })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await store.close()
  })

  it('opens one run per occurrence, idempotently', async () => {
    const { store, clock, events } = makeStore()
    await store.configure('team-1', { spec: 'weekdays 09:00', windowMs: 2 * HOUR })
    clock.set(MONDAY_9 + 30 * 60_000)
    const [run] = await store.tick()
    expect(run).toMatchObject({
      teamId: 'team-1',
      dateKey: '2026-12-14',
      opensAt: MONDAY_9,
      closesAt: MONDAY_9 + 2 * HOUR
    })
    expect(run.responses).toEqual({})
    expect(events.some((event) => event.type === 'standup.opened')).toBe(true)

    expect(await store.tick()).toEqual([]) // same occurrence, already open
    clock.advance(24 * HOUR)
    const [next] = await store.tick()
    expect(next.opensAt).toBe(MONDAY_9 + 24 * HOUR)
    expect(await store.runsForTeam('team-1')).toHaveLength(2)
    expect((await store.openRun('team-1'))?.id).toBe(next.id)
    await store.close()
  })

  it('skips paused teams and still records a missed round', async () => {
    const { store, clock } = makeStore()
    await store.configure('team-1', { spec: 'weekdays 09:00', windowMs: 2 * HOUR })
    await store.setActive('team-1', false)
    expect(await store.tick()).toEqual([])
    await store.setActive('team-1', true)
    clock.advance(24 * HOUR + 3 * HOUR) // Tuesday 12:00, window already closed
    const [late] = await store.tick()
    expect(late.opensAt).toBe(MONDAY_9 + 24 * HOUR)
    expect(await store.openRun('team-1')).toBeNull()
    await store.close()
  })
})

/* ── responses ─────────────────────────────────────────────────────── */

describe('submitResponse', () => {
  it('accepts answers in the window and edits in place', async () => {
    const { store, clock } = makeStore()
    await store.configure('team-1', { spec: 'weekdays 09:00', questions: ['yesterday?', 'today?'] })
    clock.set(MONDAY_9 + HOUR)
    const [run] = await store.tick()
    await expect(
      store.submitResponse({ runId: run.id, personId: 'alice', answers: ['one'] })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    const first = await store.submitResponse({
      runId: run.id,
      personId: 'alice',
      answers: ['shipped', 'shipping']
    })
    expect(first).toMatchObject({ personId: 'alice', answers: ['shipped', 'shipping'], editedAt: null })
    clock.advance(5 * 60_000)
    const edited = await store.submitResponse({
      runId: run.id,
      personId: 'alice',
      answers: ['shipped', 'still shipping']
    })
    expect(edited.submittedAt).toBe(first.submittedAt)
    expect(edited.editedAt).toBe(clock.now())
    await store.close()
  })

  it('refuses late responses and non-members', async () => {
    const roster: StandupRosterPort = { activeMembers: async () => ['alice'] }
    const { store, clock } = makeStore({ roster })
    await store.configure('team-1', { spec: 'weekdays 09:00', questions: ['one?'] })
    clock.set(MONDAY_9 + HOUR)
    const [run] = await store.tick()
    await expect(
      store.submitResponse({ runId: run.id, personId: 'bob', answers: ['x'] })
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    clock.set(run.closesAt)
    await expect(
      store.submitResponse({ runId: run.id, personId: 'alice', answers: ['x'] })
    ).rejects.toMatchObject({ code: 'ROUTINE_WINDOW_CLOSED' })
    await expect(
      store.submitResponse({ runId: 'missing', personId: 'alice', answers: ['x'] })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await store.close()
  })
})

/* ── digest ────────────────────────────────────────────────────────── */

describe('buildSummary', () => {
  it('requires the window to close unless forced, then is idempotent', async () => {
    const roster: StandupRosterPort = { activeMembers: async () => ['alice', 'bob', 'carol'] }
    const { store, clock } = makeStore({ roster })
    await store.configure('team-1', {
      spec: 'weekdays 09:00',
      questions: ['yesterday?', 'today?'],
      windowMs: HOUR
    })
    clock.set(MONDAY_9 + 10 * 60_000)
    const [run] = await store.tick()
    await store.submitResponse({
      runId: run.id,
      personId: 'alice',
      answers: ['- [x] shipped the fix', '- [ ] write the docs']
    })
    await expect(store.buildSummary(run.id)).rejects.toMatchObject({ code: 'CONFLICT' })
    const summary = await store.buildSummary(run.id, { force: true })
    expect(summary.participants).toEqual(['alice'])
    expect(summary.absentees).toEqual(['bob', 'carol'])
    expect(summary.actionItems.map((item) => [item.text, item.done, item.answerIndex])).toEqual([
      ['shipped the fix', true, 0],
      ['write the docs', false, 1]
    ])
    expect(summary.sections.map((section) => section.question)).toEqual(['yesterday?', 'today?'])
    expect(summary.sections[1].responses).toEqual([{ personId: 'alice', body: '- [ ] write the docs' }])
    expect(summary.digest).toContain('# Standup digest — team-1')
    expect(summary.digest).toContain('## Action items')
    expect(summary.digestSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(await store.buildSummary(run.id)).toEqual(summary)
    await store.close()
  })
})

/* ── nudges ────────────────────────────────────────────────────────── */

describe('nudges', () => {
  it('defers everyone during quiet hours and sends once otherwise', async () => {
    const roster: StandupRosterPort = { activeMembers: async () => ['alice', 'bob'] }
    const { store, clock, events } = makeStore({ roster })
    await store.configure('team-1', {
      spec: 'weekdays 09:00',
      questions: ['one?'],
      quietHours: { start: '00:00', end: '23:59' }
    })
    clock.set(MONDAY_9 + HOUR)
    const [run] = await store.tick()
    await store.submitResponse({ runId: run.id, personId: 'alice', answers: ['done'] })

    const quietReport = await store.nudges(run.id)
    expect(quietReport).toMatchObject({ due: [], deferred: ['bob'], quiet: true })
    expect(await store.sendNudges(run.id)).toEqual({ sent: [], deferred: ['bob'], quiet: true })
    expect(events.some((event) => event.type === 'standup.nudged')).toBe(false)

    await store.configure('team-1', { spec: 'weekdays 09:00', questions: ['one?'], quietHours: null })
    expect(await store.sendNudges(run.id)).toEqual({ sent: ['bob'], deferred: [], quiet: false })
    expect(events.some((event) => event.type === 'standup.nudged')).toBe(true)
    expect(await store.sendNudges(run.id)).toEqual({ sent: [], deferred: [], quiet: false })

    clock.set(run.closesAt)
    expect(await store.nudges(run.id)).toMatchObject({ due: [], deferred: [] })
    await store.close()
  })
})

/* ── persistence ───────────────────────────────────────────────────── */

describe('persistence', () => {
  it('replays configs, runs, responses and summaries', async () => {
    const { store, clock, dir } = makeStore()
    await store.configure('team-1', { spec: 'weekdays 09:00', questions: ['one?'] })
    clock.set(MONDAY_9 + HOUR)
    const [run] = await store.tick()
    await store.submitResponse({ runId: run.id, personId: 'alice', answers: ['done'] })
    await store.buildSummary(run.id, { force: true })
    await store.close()

    const reopened = new AsyncStandups({ dir, now: () => MONDAY_9 + HOUR })
    expect(await reopened.config('team-1')).toMatchObject({ spec: 'weekdays 09:00' })
    const replayed = await reopened.run(run.id)
    expect(replayed?.responses.alice.answers).toEqual(['done'])
    expect(replayed?.summary?.participants).toEqual(['alice'])
    expect(await reopened.eventCount()).toBe(4)
    await reopened.close()
  })
})
