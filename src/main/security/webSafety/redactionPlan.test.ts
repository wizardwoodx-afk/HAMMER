import { describe, expect, it } from 'vitest'
import {
  classifyDetection,
  MAX_FRAME_DIMENSION,
  MAX_PLAN_REGIONS,
  MAX_REDACTION_DETECTIONS,
  planRedactions,
  type FrameBounds,
  type SensitiveDetection
} from './redactionPlan'

const FRAME: FrameBounds = { width: 1280, height: 720 }

describe('redaction plan: detection classification', () => {
  it('classifies password, card and secret-shaped labels', () => {
    expect(classifyDetection({ label: 'Password' })).toBe('password')
    expect(classifyDetection({ label: 'Confirm password' })).toBe('password')
    expect(classifyDetection({ label: 'Card number' })).toBe('card-number')
    expect(classifyDetection({ label: 'CVV' })).toBe('card-security')
    expect(classifyDetection({ label: 'Expiry date' })).toBe('card-security')
    expect(classifyDetection({ label: 'Cardholder name' })).toBe('card-security')
    expect(classifyDetection({ label: 'API secret token' })).toBe('secret-named')
    expect(classifyDetection({ label: 'PIN pad' })).toBe('secret-named')
  })

  it('keeps every detection sensitive: an unknown label is the catch-all, never safe', () => {
    expect(classifyDetection({ label: 'Email' })).toBe('secret-named')
    expect(classifyDetection({})).toBe('secret-named')
  })

  it('honours an explicit kind over the label', () => {
    expect(classifyDetection({ kind: 'card-number', label: 'Password' })).toBe('card-number')
    expect(classifyDetection({ kind: 'password' })).toBe('password')
    // an unknown/whole-frame kind is not a detection kind: fall back to the label
    expect(classifyDetection({ kind: 'unbounded-secret' as never, label: 'CVV' })).toBe('card-security')
  })
})

describe('redaction plan: planning (deterministic, fail closed)', () => {
  it('plans one region per bounded detection, in input order', () => {
    const plan = planRedactions(
      [
        { label: 'Card number', rect: { x: 10, y: 50, w: 220, h: 24 } },
        { label: 'CVV', rect: { x: 10, y: 80, w: 40, h: 24 } },
        { label: 'Password', rect: { x: 10, y: 110, w: 200, h: 24 } }
      ],
      FRAME
    )
    expect(plan.wholeFrame).toBe(false)
    expect(plan.reason).toBeUndefined()
    expect(plan.regions).toEqual([
      { x: 10, y: 50, w: 220, h: 24, reason: 'card-number' },
      { x: 10, y: 80, w: 40, h: 24, reason: 'card-security' },
      { x: 10, y: 110, w: 200, h: 24, reason: 'password' }
    ])
  })

  it('is deterministic: identical input yields an identical plan', () => {
    const detections: SensitiveDetection[] = [
      { label: 'Password', rect: { x: 1, y: 2, w: 3, h: 4 } },
      { label: 'CVV', rect: { x: 5, y: 6, w: 7, h: 8 } }
    ]
    const a = planRedactions(detections, FRAME)
    const b = planRedactions(detections, FRAME)
    expect(a).toEqual(b)
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
  })

  it('collapses duplicates: same rect and reason is one region', () => {
    const plan = planRedactions(
      [
        { label: 'Password', rect: { x: 10, y: 10, w: 100, h: 20 } },
        { label: 'Confirm password', rect: { x: 10, y: 10, w: 100, h: 20 } }
      ],
      FRAME
    )
    expect(plan.regions).toHaveLength(1)
  })

  it('clamps partially out-of-frame rects to the frame', () => {
    const plan = planRedactions([{ label: 'Password', rect: { x: -10, y: -10, w: 50, h: 50 } }], {
      width: 100,
      height: 50
    })
    expect(plan.regions).toEqual([{ x: 0, y: 0, w: 40, h: 40, reason: 'password' }])
  })

  it('a detection with unknown bounds fails closed to the whole frame', () => {
    expect(planRedactions([{ label: 'Password' }], FRAME)).toEqual({
      regions: [{ x: 0, y: 0, w: 1280, h: 720, reason: 'unbounded-secret' }],
      wholeFrame: true,
      reason: 'unbounded-secret'
    })
    expect(planRedactions([{ label: 'Password', rect: null }], FRAME).wholeFrame).toBe(true)
  })

  it('degenerate or non-finite bounds count as unknown', () => {
    for (const rect of [
      { x: 1, y: 1, w: 0, h: 10 },
      { x: 1, y: 1, w: 10, h: -1 },
      { x: Number.NaN, y: 1, w: 10, h: 10 },
      { x: 1, y: Number.POSITIVE_INFINITY, w: 10, h: 10 }
    ]) {
      expect(planRedactions([{ label: 'Password', rect }], FRAME).wholeFrame).toBe(true)
    }
  })

  it('a rect entirely outside the frame fails closed (nothing would be masked)', () => {
    expect(planRedactions([{ label: 'Password', rect: { x: 5000, y: 5000, w: 10, h: 10 } }], FRAME).wholeFrame).toBe(
      true
    )
  })

  it('overflows the mask-region cap as a whole-frame plan', () => {
    const detections: SensitiveDetection[] = []
    for (let i = 0; i <= MAX_PLAN_REGIONS; i++) {
      detections.push({ label: 'Password', rect: { x: i, y: 0, w: 1, h: 1 } })
    }
    const plan = planRedactions(detections, FRAME)
    expect(plan.wholeFrame).toBe(true)
    expect(plan.regions).toHaveLength(1)
  })

  it('overflows the detection cap as a whole-frame plan', () => {
    const detections = Array.from({ length: MAX_REDACTION_DETECTIONS + 1 }, () => ({
      label: 'Password',
      rect: { x: 0, y: 0, w: 1, h: 1 }
    }))
    expect(planRedactions(detections, FRAME).wholeFrame).toBe(true)
  })

  it('an unreadable detection fails closed', () => {
    expect(planRedactions([null as unknown as SensitiveDetection], FRAME).wholeFrame).toBe(true)
  })

  it('empty detections plan zero regions - an honest clean frame', () => {
    expect(planRedactions([], FRAME)).toEqual({ regions: [], wholeFrame: false })
  })

  it('refuses a malformed frame or detection list', () => {
    for (const frame of [
      { width: 0, height: 10 },
      { width: -1, height: 10 },
      { width: 1.5, height: 10 },
      { width: Number.NaN, height: 10 },
      { width: MAX_FRAME_DIMENSION + 1, height: 10 }
    ]) {
      expect(() => planRedactions([], frame)).toThrow(/INVALID_INPUT/)
    }
    expect(() => planRedactions('nope' as unknown as SensitiveDetection[], FRAME)).toThrow(/INVALID_INPUT/)
  })

  it('returns frozen plans so a later mutation cannot un-redact', () => {
    const plan = planRedactions([{ label: 'Password', rect: { x: 1, y: 1, w: 2, h: 2 } }], FRAME)
    expect(Object.isFrozen(plan)).toBe(true)
    expect(Object.isFrozen(plan.regions)).toBe(true)
    expect(Object.isFrozen(plan.regions[0])).toBe(true)
  })
})
