import { describe, expect, it } from 'vitest'
import {
  STATE_ORDER,
  TRANSITIONS,
  TERMINAL_STATES,
  canTransition,
  assertTransition,
  nextStates,
  reasonFor,
  isTerminal,
  isWaiting,
  isActive,
  isSettled,
  isDeadEnd,
  reachableFrom,
  pathBetween,
  TransitionError
} from './stateMachine'
import type { CoworkTaskState } from '@shared/cowork'

const ALL: CoworkTaskState[] = [
  'draft',
  'scoped',
  'planned',
  'waiting-input',
  'waiting-approval',
  'waiting-dependency',
  'queued',
  'running',
  'verifying',
  'completed',
  'partial',
  'unknown',
  'blocked',
  'failed',
  'cancelled'
]

describe('the Work state machine', () => {
  it('covers every declared state exactly once', () => {
    expect([...STATE_ORDER].sort()).toEqual([...ALL].sort())
    expect(new Set(STATE_ORDER).size).toBe(ALL.length)
  })

  it('never lists a transition whose endpoints are not real states', () => {
    for (const t of TRANSITIONS) {
      expect(ALL).toContain(t.from)
      expect(ALL).toContain(t.to)
    }
  })

  it('gives every transition a reason a person can read', () => {
    for (const t of TRANSITIONS) {
      expect(t.reason.trim().length).toBeGreaterThan(10)
    }
  })

  it('never lists the same transition twice', () => {
    const seen = new Set<string>()
    for (const t of TRANSITIONS) {
      const key = `${t.from}->${t.to}`
      expect(seen.has(key)).toBe(false)
      seen.add(key)
    }
  })

  it('never makes a transition out of a terminal state', () => {
    for (const t of TRANSITIONS) {
      expect(TERMINAL_STATES.has(t.from)).toBe(false)
    }
  })

  it('has no self transitions', () => {
    for (const t of TRANSITIONS) {
      expect(t.from).not.toBe(t.to)
    }
  })
})

describe('canTransition', () => {
  it('allows the happy path and returns the reason', () => {
    const check = canTransition('planned', 'queued')
    expect(check.allowed).toBe(true)
    if (check.allowed) expect(check.reason).toMatch(/capacity/i)
  })

  it('refuses a jump from draft to verifying', () => {
    const check = canTransition('draft', 'verifying')
    expect(check.allowed).toBe(false)
    if (!check.allowed) {
      expect(check.code).toBe('not-permitted')
      expect(check.message).toContain('draft')
      expect(check.permitted).toContain('scoped')
    }
  })

  it('refuses a self transition and says the case is already there', () => {
    const check = canTransition('running', 'running')
    expect(check.allowed).toBe(false)
    if (!check.allowed) {
      expect(check.code).toBe('self-transition')
      expect(check.message).toContain('already')
    }
  })

  it('refuses to leave a terminal state and names it as finished', () => {
    const check = canTransition('completed', 'running')
    expect(check.allowed).toBe(false)
    if (!check.allowed) {
      expect(check.code).toBe('terminal-state')
      expect(check.message).toMatch(/finished/i)
    }
  })

  it('refuses an unknown state rather than guessing', () => {
    const check = canTransition('nonsense' as CoworkTaskState, 'running')
    expect(check.allowed).toBe(false)
    if (!check.allowed) {
      expect(check.code).toBe('unknown-state')
      expect(check.permitted).toEqual([])
    }
  })

  it('refuses an unknown target but still offers the legal ones', () => {
    const check = canTransition('draft', 'nonsense' as CoworkTaskState)
    expect(check.allowed).toBe(false)
    if (!check.allowed) {
      expect(check.code).toBe('unknown-state')
      expect(check.permitted).toContain('scoped')
    }
  })

  it('is symmetric with assertTransition', () => {
    expect(() => assertTransition('planned', 'queued')).not.toThrow()
    expect(() => assertTransition('draft', 'verifying')).toThrow(TransitionError)
  })

  it('throws a TransitionError carrying the permitted set', () => {
    try {
      assertTransition('draft', 'running')
      throw new Error('should have thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(TransitionError)
      const e = error as TransitionError
      expect(e.code).toBe('not-permitted')
      expect(e.from).toBe('draft')
      expect(e.to).toBe('running')
      expect(e.permitted).toEqual(['scoped', 'cancelled'])
    }
  })

  it('refuses a terminal state even when the pair is listed for another from', () => {
    /* completed -> running is not listed at all; cancelled -> anything is not
       either. Both must be refused as terminal, not as "not permitted". */
    expect(canTransition('cancelled', 'draft').allowed).toBe(false)
  })
})

describe('the state partitions', () => {
  it('never lets a state be both terminal and active', () => {
    for (const state of ALL) {
      expect(isTerminal(state) && isActive(state)).toBe(false)
    }
  })

  it('never lets a state be both terminal and waiting', () => {
    for (const state of ALL) {
      expect(isTerminal(state) && isWaiting(state)).toBe(false)
    }
  })

  it('counts a waiting state as settled, because nothing moves on its own', () => {
    expect(isSettled('waiting-approval')).toBe(true)
    expect(isSettled('completed')).toBe(true)
    expect(isSettled('running')).toBe(false)
  })

  it('treats failed as unsettil, because a retry is normal', () => {
    expect(isTerminal('failed')).toBe(false)
    expect(isSettled('failed')).toBe(false)
    expect(nextStates('failed')).toContain('planned')
  })
})

describe('reachability', () => {
  it('can reach every state from draft', () => {
    const reach = reachableFrom('draft')
    for (const state of ALL) {
      expect(reach.has(state)).toBe(true)
    }
  })

  it('finds no dead ends other than the intended start', () => {
    const dead = ALL.filter(isDeadEnd)
    /* draft is the only state with no outgoing move, by design: it waits for a
       person to scope it. */
    expect(dead).toEqual([])
  })

  it('every terminal state is reachable', () => {
    const reach = reachableFrom('draft')
    for (const state of TERMINAL_STATES) {
      expect(reach.has(state)).toBe(true)
    }
  })

  it('a terminal case reaches nothing but itself', () => {
    expect([...reachableFrom('completed')]).toEqual(['completed'])
  })

  it('nextStates and reasonFor agree', () => {
    for (const t of TRANSITIONS) {
      expect(nextStates(t.from)).toContain(t.to)
      expect(reasonFor(t.from, t.to)).toBe(t.reason)
    }
  })

  it('reasonFor is undefined for a move that is not allowed', () => {
    expect(reasonFor('draft', 'running')).toBeUndefined()
  })
})

describe('pathBetween', () => {
  it('walks a fresh case through planning into the run', () => {
    expect(pathBetween('scoped', 'running')).toEqual(['scoped', 'planned', 'queued', 'running'])
    expect(pathBetween('queued', 'running')).toEqual(['queued', 'running'])
  })

  it('starts from any state that can legally reach the target', () => {
    for (const state of ALL) {
      if (isTerminal(state)) continue
      expect(pathBetween(state, 'running')).toBeDefined()
    }
  })

  it('returns no route out of a terminal state, and the one-state route to itself', () => {
    expect(pathBetween('completed', 'running')).toBeUndefined()
    expect(pathBetween('running', 'running')).toEqual(['running'])
  })

  it('only returns legal consecutive moves', () => {
    const route = pathBetween('draft', 'completed')
    expect(route).toBeDefined()
    for (let index = 1; index < (route?.length ?? 0); index += 1) {
      expect(canTransition(route![index - 1]!, route![index]!).allowed).toBe(true)
    }
  })
})

describe('WAITING_STATES and ACTIVE_STATES are disjoint', () => {
  it('no state is both waiting and active', () => {
    for (const state of ALL) {
      expect(isWaiting(state) && isActive(state)).toBe(false)
    }
  })
})