import { describe, expect, it } from 'vitest'
import {
  HandsGuard,
  credentialTextKind,
  handsFingerprint,
  isEffectfulHandsTool,
} from './handsGuard'

const CLICK = { x: 100, y: 200 }

describe('HandsGuard budgets', () => {
  it('allows early hands actions and trips the step budget at the limit', () => {
    let nowMs = 1_000_000
    const guard = new HandsGuard({ maxSteps: 3, now: () => nowMs })
    for (let i = 0; i < 3; i += 1) {
      expect(guard.check('t1', 'computer_click', { ...CLICK, y: 200 + i }).allowed).toBe(true)
      guard.record('t1', 'computer_click', { ...CLICK, y: 200 + i })
    }
    const verdict = guard.check('t1', 'computer_click', { x: 1, y: 1 })
    expect(verdict.allowed).toBe(false)
    expect(verdict.kind).toBe('budget')
    expect(verdict.reason).toContain('did not run')
  })

  it('trips the wall clock after the budget window', () => {
    let nowMs = 5_000_000
    const guard = new HandsGuard({ maxWallMs: 60_000, now: () => nowMs })
    guard.record('t1', 'browser_click', { selector: '#a' })
    nowMs += 61_000
    const verdict = guard.check('t1', 'browser_click', { selector: '#b' })
    expect(verdict.allowed).toBe(false)
    expect(verdict.kind).toBe('wallclock')
  })

  it('keeps budgets per task', () => {
    const guard = new HandsGuard({ maxSteps: 1 })
    guard.record('t1', 'computer_click', CLICK)
    expect(guard.check('t1', 'computer_click', { x: 9, y: 9 }).allowed).toBe(false)
    expect(guard.check('t2', 'computer_click', { x: 9, y: 9 }).allowed).toBe(true)
  })
})

describe('HandsGuard loop detection', () => {
  it('trips when the identical call repeats to the limit', () => {
    const guard = new HandsGuard({ loopLimit: 3 })
    const args = { selector: '#pay' }
    /* two identical runs are allowed; the third identical attempt trips */
    guard.record('t1', 'browser_click', args)
    expect(guard.check('t1', 'browser_click', args).allowed).toBe(true)
    guard.record('t1', 'browser_click', args)
    const verdict = guard.check('t1', 'browser_click', args)
    expect(verdict.allowed).toBe(false)
    expect(verdict.kind).toBe('loop')
  })

  it('resets the streak when the arguments change', () => {
    const guard = new HandsGuard({ loopLimit: 3 })
    guard.record('t1', 'browser_click', { selector: '#a' })
    guard.record('t1', 'browser_click', { selector: '#a' })
    guard.record('t1', 'browser_click', { selector: '#b' })
    expect(guard.check('t1', 'browser_click', { selector: '#a' }).allowed).toBe(true)
  })

  it('fingerprints are order-insensitive for object keys', () => {
    expect(handsFingerprint('browser_click', { a: 1, b: 2 })).toBe(
      handsFingerprint('browser_click', { b: 2, a: 1 }),
    )
    expect(handsFingerprint('browser_click', { a: 1 })).not.toBe(
      handsFingerprint('browser_click', { a: 2 }),
    )
  })
})

describe('credential text stop', () => {
  it('recognises card-shaped, password and cvv text', () => {
    expect(credentialTextKind('4111 1111 1111 1111')).toBe('card')
    expect(credentialTextKind('the password is hunter2')).toBe('password')
    expect(credentialTextKind('cvv: 123')).toBe('cvv')
    expect(credentialTextKind('type the invoice number here')).toBeNull()
    expect(credentialTextKind('hello world')).toBeNull()
  })

  it('refuses computer_type carrying a card without echoing it', () => {
    const refusal = HandsGuard.credentialTextRefusal('computer_type', {
      text: '4111 1111 1111 1111',
    })
    expect(refusal).toContain('did not run')
    expect(refusal).not.toContain('4111')
    expect(HandsGuard.credentialTextRefusal('browser_type', { text: '4111 1111 1111 1111' })).toBeNull()
    expect(HandsGuard.credentialTextRefusal('computer_type', { text: 'hello' })).toBeNull()
  })
})

describe('tool classification', () => {
  it('counts effectful hands tools and leaves reads alone', () => {
    expect(isEffectfulHandsTool('browser_click')).toBe(true)
    expect(isEffectfulHandsTool('computer_type')).toBe(true)
    expect(isEffectfulHandsTool('browser_extract')).toBe(false)
    expect(isEffectfulHandsTool('computer_screenshot')).toBe(false)
    expect(isEffectfulHandsTool('read_file')).toBe(false)
  })

  it('snapshots active runs for the status surface', () => {
    const guard = new HandsGuard()
    guard.record('t9', 'browser_click', { selector: '#x' })
    guard.record('t9', 'browser_click', { selector: '#x' })
    const snap = guard.snapshot()
    expect(snap).toHaveLength(1)
    expect(snap[0]?.steps).toBe(2)
    expect(snap[0]?.repeatStreak).toBe(2)
    expect(snap[0]?.lastTool).toBe('browser_click')
  })
})
