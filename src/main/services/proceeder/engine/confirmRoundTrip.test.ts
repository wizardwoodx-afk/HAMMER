import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CONFIRM_COUNTDOWN_MAX_SECONDS,
  ConfirmRoundTripConfirmer,
  confirmRiskFor,
  type ConfirmRoundTripRequest,
  type ConfirmRoundTripResolution
} from './confirmRoundTrip'

afterEach(() => {
  vi.useRealTimers()
})

function makeConfirmer(overrides: Partial<ConstructorParameters<typeof ConfirmRoundTripConfirmer>[0]> = {}) {
  const emitted: ConfirmRoundTripRequest[] = []
  const resolved: ConfirmRoundTripResolution[] = []
  let seq = 0
  const confirmer = new ConfirmRoundTripConfirmer({
    emit: (request) => {
      emitted.push(request)
    },
    onResolved: (resolution) => {
      resolved.push(resolution)
    },
    idFactory: () => `confirm-${++seq}`,
    ...overrides
  })
  return { confirmer, emitted, resolved }
}

describe('confirmRiskFor', () => {
  it('marks money and credential kinds critical and the rest high', () => {
    expect(confirmRiskFor('pay')).toBe('critical')
    expect(confirmRiskFor('credential')).toBe('critical')
    expect(confirmRiskFor('password')).toBe('critical')
    expect(confirmRiskFor('send')).toBe('high')
    expect(confirmRiskFor('delete')).toBe('high')
    expect(confirmRiskFor('irreversible')).toBe('high')
  })
})

describe('ConfirmRoundTripConfirmer', () => {
  it('requires an emit function', () => {
    expect(() => new ConfirmRoundTripConfirmer({ emit: null as never })).toThrow(TypeError)
  })

  it('emits one request and resolves true when the human approves', async () => {
    const now = 1_000
    const { confirmer, emitted, resolved } = makeConfirmer({ now: () => now })
    const pending = confirmer.confirm({ kind: 'send', summary: 'Type send content', countdownSeconds: 15 })

    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toMatchObject({
      id: 'confirm-1',
      kind: 'send',
      summary: 'Type send content',
      countdownSeconds: 15,
      risk: 'high',
      expiresAt: now + 15_000
    })
    expect(confirmer.pendingCount).toBe(1)

    expect(confirmer.answer('confirm-1', true)).toBe(true)
    await expect(pending).resolves.toBe(true)
    expect(confirmer.pendingCount).toBe(0)
    expect(resolved).toEqual([
      expect.objectContaining({ id: 'confirm-1', approved: true, reason: 'answered' })
    ])
  })

  it('denies by default when the countdown elapses and ignores a late answer', async () => {
    vi.useFakeTimers()
    const { confirmer, resolved } = makeConfirmer()
    const pending = confirmer.confirm({ kind: 'delete', summary: 'Delete file', countdownSeconds: 2 })

    vi.advanceTimersByTime(1_999)
    expect(confirmer.pendingCount).toBe(1)
    vi.advanceTimersByTime(1)

    await expect(pending).resolves.toBe(false)
    expect(confirmer.pendingCount).toBe(0)
    expect(resolved[0]).toMatchObject({ approved: false, reason: 'timeout' })
    // A late answer must not flip the decision (and is reported as ignored).
    expect(confirmer.answer('confirm-1', true)).toBe(false)
  })

  it('countdown 0 waits indefinitely for an answer', async () => {
    vi.useFakeTimers()
    const { confirmer, emitted } = makeConfirmer()
    const pending = confirmer.confirm({ kind: 'send', summary: 'Wait for me', countdownSeconds: 0 })
    expect(emitted[0]?.expiresAt).toBeUndefined()
    vi.advanceTimersByTime(60 * 60 * 1000)
    expect(confirmer.pendingCount).toBe(1)
    confirmer.answer('confirm-1', true)
    await expect(pending).resolves.toBe(true)
  })

  it('denies immediately when the surface cannot receive the request', async () => {
    const { confirmer, resolved } = makeConfirmer({
      emit: () => {
        throw new Error('no window')
      }
    })
    await expect(
      confirmer.confirm({ kind: 'send', summary: 'anything', countdownSeconds: 10 })
    ).resolves.toBe(false)
    expect(confirmer.pendingCount).toBe(0)
    expect(resolved[0]).toMatchObject({ approved: false, reason: 'unavailable' })
  })

  it('cancelAll denies every pending request exactly once', async () => {
    const { confirmer, resolved } = makeConfirmer()
    const first = confirmer.confirm({ kind: 'send', summary: 'one', countdownSeconds: 30 })
    const second = confirmer.confirm({ kind: 'delete', summary: 'two', countdownSeconds: 30 })
    expect(confirmer.pendingCount).toBe(2)
    expect(confirmer.cancelAll()).toBe(2)
    await expect(first).resolves.toBe(false)
    await expect(second).resolves.toBe(false)
    expect(resolved.map((entry) => entry.reason)).toEqual(['cancelled', 'cancelled'])
    expect(confirmer.cancelAll()).toBe(0)
    expect(confirmer.answer('confirm-1', true)).toBe(false)
  })

  it('clamps the countdown and bounds the summary', async () => {
    const { confirmer, emitted } = makeConfirmer()
    void confirmer.confirm({
      kind: 'send',
      summary: `  ${'x'.repeat(900)}  `,
      countdownSeconds: CONFIRM_COUNTDOWN_MAX_SECONDS + 100
    })
    expect(emitted[0]?.countdownSeconds).toBe(CONFIRM_COUNTDOWN_MAX_SECONDS)
    expect(emitted[0]?.summary.length).toBeLessThanOrEqual(501)
    expect(emitted[0]?.summary.endsWith('…')).toBe(true)
    confirmer.cancelAll()
  })

  it('treats a non-finite countdown as wait-forever and refuses id collisions', async () => {
    const { confirmer, emitted } = makeConfirmer({ idFactory: () => 'same-id' })
    const first = confirmer.confirm({ kind: 'send', summary: 'one', countdownSeconds: Number.NaN })
    expect(emitted[0]?.countdownSeconds).toBe(0)
    // The second request reuses the id while the first is still pending:
    // it is denied rather than sharing the first request's answer.
    await expect(
      confirmer.confirm({ kind: 'send', summary: 'two', countdownSeconds: 5 })
    ).resolves.toBe(false)
    expect(emitted).toHaveLength(1)
    confirmer.answer('same-id', true)
    await expect(first).resolves.toBe(true)
  })

  it('never lets a throwing resolver callback affect the answer', async () => {
    const { confirmer } = makeConfirmer({
      onResolved: () => {
        throw new Error('listener bug')
      }
    })
    const pending = confirmer.confirm({ kind: 'send', summary: 'x', countdownSeconds: 5 })
    expect(confirmer.answer('confirm-1', true)).toBe(true)
    await expect(pending).resolves.toBe(true)
  })
})
