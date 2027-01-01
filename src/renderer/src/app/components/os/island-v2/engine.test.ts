/**
 * Dynamic Island engine tests — the ActivityKit lifecycle contract.
 *
 * Every scheduling rule the island depends on is pinned here: group
 * replacement, priority ordering, relevance tiebreaks, staleness
 * dimming, the 8-hour ceiling, dismissed-id refusal and the event
 * channel the store mirrors.
 */

import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest'
import {
  ActivityEngine,
  ENDED_RETENTION_MS,
  MAX_ACTIVITY_LIFETIME_MS,
  PRIORITY_WEIGHT,
  compareRecords,
  defaultPriorityFor
} from './engine'
import type { ActivityEvent, IslandClock } from './types'

/** Deterministic clock the tests drive by hand. */
class FakeClock implements IslandClock {
  nowMs: number
  constructor(start = 1_000_000) {
    this.nowMs = start
  }
  now(): number {
    return this.nowMs
  }
  advance(ms: number): void {
    this.nowMs += ms
  }
}

const CALL = {
  caller: 'Maya Chen',
  service: 'FaceTime Audio',
  status: 'active' as const,
  elapsedSeconds: 12,
  muted: false,
  video: false
}

const AUDIO = {
  track: 'Nightcrawl',
  artist: 'Faye Webster',
  playing: true,
  positionSeconds: 72,
  durationSeconds: 214,
  volume: 0.6,
  source: 'Music'
}

const TIMER = {
  label: 'Pizza',
  remainingSeconds: 735,
  totalSeconds: 900,
  running: true
}

describe('ActivityEngine', (): void => {
  let clock: FakeClock
  let engine: ActivityEngine

  beforeEach((): void => {
    clock = new FakeClock()
    engine = new ActivityEngine(clock)
  })

  test('starts an activity in the active phase with engine defaults', (): void => {
    const record = engine.start({ id: 'a', kind: 'call' }, CALL)
    expect(record.phase).toBe('active')
    expect(record.revision).toBe(1)
    expect(record.priority).toBe('critical') // defaultPriorityFor('call')
    expect(record.startedAt).toBe(clock.now())
    expect(record.slot).toBe('attached')
  })

  test('throws on a missing id', (): void => {
    expect((): void => {
      engine.start({ id: '', kind: 'call' }, CALL)
    }).toThrow()
  })

  test('rejects relevance outside 0..1', (): void => {
    expect((): void => {
      engine.start({ id: 'a', kind: 'call', relevanceScore: 1.5 }, CALL)
    }).toThrow()
    expect((): void => {
      engine.start({ id: 'a', kind: 'call', relevanceScore: -0.1 }, CALL)
    }).toThrow()
  })

  test('start on a live id updates instead of duplicating', (): void => {
    engine.start({ id: 'a', kind: 'call' }, CALL)
    clock.advance(1000)
    const updated = engine.start({ id: 'a', kind: 'call' }, { ...CALL, elapsedSeconds: 60 })
    expect(updated.revision).toBe(2)
    expect(engine.active()).toHaveLength(1)
  })

  test('group replacement ends the predecessor of the same group', (): void => {
    engine.start({ id: 'route-1', kind: 'maps' }, {
      instruction: 'Old route',
      distanceMetres: 100,
      distanceLabel: '100 m',
      maneuver: 'left',
      etaLabel: '9:00 AM',
      minutesRemaining: 9,
      progress: 0.1,
      stepIndex: 1,
      stepCount: 9,
      lanes: ['straight']
    })
    engine.start({ id: 'route-2', kind: 'maps' }, {
      instruction: 'New route',
      distanceMetres: 100,
      distanceLabel: '100 m',
      maneuver: 'right',
      etaLabel: '9:14 AM',
      minutesRemaining: 14,
      progress: 0.2,
      stepIndex: 2,
      stepCount: 11,
      lanes: ['right']
    })
    const active = engine.active()
    expect(active).toHaveLength(1)
    expect(active[0].id).toBe('route-2')
  })

  test('explicit group tags group across kinds', (): void => {
    engine.start({ id: 'x', kind: 'audio', group: 'media' }, AUDIO)
    engine.start({ id: 'y', kind: 'call', group: 'media' }, CALL)
    expect(engine.active()).toHaveLength(1)
    expect(engine.active()[0].id).toBe('y')
  })

  test('priority weight table orders the pill', (): void => {
    expect(PRIORITY_WEIGHT.critical).toBe(400)
    expect(PRIORITY_WEIGHT.urgent).toBe(300)
    expect(PRIORITY_WEIGHT.normal).toBe(200)
    expect(PRIORITY_WEIGHT.low).toBe(100)
    expect(PRIORITY_WEIGHT.ambient).toBe(50)
  })

  test('the primary slot goes to the highest priority activity', (): void => {
    engine.start({ id: 'audio-1', kind: 'audio' }, AUDIO)
    engine.start({ id: 'call-1', kind: 'call' }, CALL)
    engine.start({ id: 'timer-1', kind: 'timer' }, TIMER)
    const primary = engine.primary()
    expect(primary?.id).toBe('call-1')
    const slots = engine.active().map((r): string => `${r.id}:${r.slot}`)
    expect(slots).toContain('call-1:attached')
    expect(engine.bubbleCount()).toBe(2)
  })

  test('relevance breaks ties within a priority band', (): void => {
    engine.start({ id: 'flight-1', kind: 'flight', relevanceScore: 0.9 }, {
      flightNumber: 'AA 1',
      origin: 'SFO',
      destination: 'JFK',
      status: 'enroute',
      progress: 0.4,
      departureLabel: '6:00 AM',
      arrivalLabel: '3:00 PM'
    })
    engine.start({ id: 'sports-1', kind: 'sports', relevanceScore: 0.5 }, {
      league: 'NBA',
      homeTeam: 'Warriors',
      awayTeam: 'Lakers',
      homeScore: 1,
      awayScore: 0,
      gameClock: 'Q1',
      final: false,
      possession: 'none'
    })
    expect(engine.primary()?.id).toBe('flight-1')
  })

  test('update bumps revision and mirrors the payload', (): void => {
    engine.start({ id: 'a', kind: 'call' }, CALL)
    const next = engine.update('a', { ...CALL, muted: true })
    expect(next?.revision).toBe(2)
    expect(next?.payload).toMatchObject({ muted: true })
  })

  test('update on an unknown id is a silent no-op', (): void => {
    expect(engine.update('ghost', CALL)).toBeUndefined()
  })

  test('updateState emits the state event, not updated', (): void => {
    const events: ActivityEvent[] = []
    engine.subscribe((e): void => {
      events.push(e)
    })
    engine.start({ id: 'a', kind: 'call' }, CALL)
    engine.updateState('a', { ...CALL, status: 'ended' })
    const types = events.map((e): string => e.type)
    expect(types).toContain('state')
    expect(types.filter((t): boolean => t === 'updated')).toHaveLength(0)
  })

  test('end moves the record to ended and emits ended', (): void => {
    const events: ActivityEvent[] = []
    engine.subscribe((e): void => {
      events.push(e)
    })
    engine.start({ id: 'a', kind: 'call' }, CALL)
    const ended = engine.end('a')
    expect(ended?.phase).toBe('ended')
    expect(events.some((e): boolean => e.type === 'ended' && e.id === 'a')).toBe(true)
    expect(engine.active()).toHaveLength(0)
    expect(engine.includingEnded()).toHaveLength(1)
  })

  test('dismissed disposition refuses a later start', (): void => {
    engine.start({ id: 'a', kind: 'call' }, CALL)
    engine.end('a', { disposition: 'dismissed' })
    expect(engine.wasDismissed('a')).toBe(true)
    // A dismissed id stays dead: re-start on the ended record is an update no-op.
    const again = engine.start({ id: 'a', kind: 'call' }, CALL)
    expect(again.phase).toBe('ended')
    expect(engine.active()).toHaveLength(0)
  })

  test('endAll returns every ended id', (): void => {
    engine.start({ id: 'a', kind: 'call' }, CALL)
    engine.start({ id: 'b', kind: 'audio' }, AUDIO)
    const ended = engine.endAll()
    expect(ended.sort()).toEqual(['a', 'b'])
    expect(engine.active()).toHaveLength(0)
  })

  test('staleness dims past the staleDate and revives on refresh', (): void => {
    engine.start({ id: 'a', kind: 'call', staleDate: clock.now() + 1000 }, CALL)
    expect(engine.active()[0].phase).toBe('active')
    clock.advance(2000)
    const events: ActivityEvent[] = []
    engine.subscribe((e): void => {
      events.push(e)
    })
    expect(engine.active()[0].phase).toBe('stale')
    expect(events.some((e): boolean => e.type === 'stale')).toBe(true)
    // A refresh resets staleDate → revive.
    engine.update('a', CALL, { staleDate: clock.now() + 5000 })
    expect(engine.active()[0].phase).toBe('active')
  })

  test('the 8-hour ceiling force-ends overdue activities', (): void => {
    engine.start({ id: 'a', kind: 'call' }, CALL)
    clock.advance(MAX_ACTIVITY_LIFETIME_MS + 1)
    engine.sweep()
    expect(engine.active()).toHaveLength(0)
    expect(engine.includingEnded()[0].phase).toBe('ended')
  })

  test('ended records are pruned after the retention window', (): void => {
    engine.start({ id: 'a', kind: 'call' }, CALL)
    engine.end('a')
    clock.advance(ENDED_RETENTION_MS + 1)
    engine.sweep()
    expect(engine.includingEnded()).toHaveLength(0)
  })

  test('expireOverdue returns the count it ended', (): void => {
    engine.start({ id: 'a', kind: 'call' }, CALL)
    engine.start({ id: 'b', kind: 'audio' }, AUDIO)
    clock.advance(MAX_ACTIVITY_LIFETIME_MS + 1)
    expect(engine.expireOverdue()).toBe(2)
  })

  test('hasKind and byKind filter live records only', (): void => {
    engine.start({ id: 'a', kind: 'call' }, CALL)
    // Second call with a distinct group tag stacks rather than replaces.
    engine.start({ id: 'b', kind: 'call', group: 'conference' }, { ...CALL, caller: 'X' })
    expect(engine.hasKind('call')).toBe(true)
    expect(engine.hasKind('audio')).toBe(false)
    expect(engine.byKind('call')).toHaveLength(2)
    engine.end('a')
    expect(engine.byKind('call')).toHaveLength(1)
  })

  test('secondaries are everything after the primary', (): void => {
    engine.start({ id: 'audio-1', kind: 'audio' }, AUDIO)
    engine.start({ id: 'call-1', kind: 'call' }, CALL)
    expect(engine.primary()?.id).toBe('call-1')
    expect(engine.secondaries().map((r): string => r.id)).toEqual(['audio-1'])
  })

  test('subscribe returns an unsubscribe that silences the listener', (): void => {
    const listener = vi.fn()
    const off = engine.subscribe(listener)
    engine.start({ id: 'a', kind: 'call' }, CALL)
    expect(listener).toHaveBeenCalled()
    off()
    engine.start({ id: 'b', kind: 'audio' }, AUDIO)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  test('reset wipes records and dispositions', (): void => {
    engine.start({ id: 'a', kind: 'call' }, CALL)
    engine.end('a', { disposition: 'dismissed' })
    engine.reset()
    expect(engine.includingEnded()).toHaveLength(0)
    expect(engine.wasDismissed('a')).toBe(false)
  })
})

describe('compareRecords', (): void => {
  test('orders by priority weight first', (): void => {
    const a = { id: 'a', kind: 'audio' as const, priority: 'low' as const, payload: {}, phase: 'active' as const, startedAt: 0, updatedAt: 0, slot: 'attached' as const, revision: 1 }
    const b = { id: 'b', kind: 'call' as const, priority: 'critical' as const, payload: {}, phase: 'active' as const, startedAt: 0, updatedAt: 0, slot: 'attached' as const, revision: 1 }
    expect(compareRecords(a, b)).toBeGreaterThan(0)
  })
})

describe('defaultPriorityFor', (): void => {
  test('call and recording are critical; badges are ambient', (): void => {
    expect(defaultPriorityFor('call')).toBe('critical')
    expect(defaultPriorityFor('recording')).toBe('critical')
    expect(defaultPriorityFor('maps')).toBe('urgent')
    expect(defaultPriorityFor('audio')).toBe('normal')
    expect(defaultPriorityFor('silent')).toBe('ambient')
  })
})

afterEach((): void => {
  vi.restoreAllMocks()
})
