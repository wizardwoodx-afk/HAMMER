import { describe, expect, it } from 'vitest'
import { ManualClock } from '../clock'
import {
  FillTicketBroker,
  InMemoryFillTicketLedger,
  MAX_FILL_TICKET_TTL_MS,
  type FillTicketBrokerOptions
} from './fillTickets'

const T0 = 500_000
const SECRET = new Uint8Array(32).fill(7)
const OTHER_SECRET = new Uint8Array(32).fill(9)

function makeBroker(options: Partial<FillTicketBrokerOptions> = {}): { broker: FillTicketBroker; clock: ManualClock } {
  const clock = new ManualClock(T0)
  const broker = new FillTicketBroker({ secret: SECRET, clock, ...options })
  return { broker, clock }
}

describe('fill tickets: mint', () => {
  it('mints a sealed, host-pinned, one-shot grant with a bounded TTL', () => {
    const { broker } = makeBroker()
    const grant = broker.mint({ host: 'APP.example.com.', action: 'fill-password' })
    expect(grant.ticket.startsWith('ft1.')).toBe(true)
    expect(grant.ticket.split('.')).toHaveLength(3)
    expect(grant.host).toBe('app.example.com')
    expect(grant.action).toBe('fill-password')
    expect(grant.oneShot).toBe(true)
    expect(grant.expiresAt).toBe(T0 + 60_000)
    expect(grant.ticketId).toMatch(/^[0-9a-f]{32}$/)
  })

  it('normalizes punycode pins (the identity, not the spelling)', () => {
    const { broker } = makeBroker()
    const grant = broker.mint({ host: 'xn--mnchen-3ya.de', action: 'fill' })
    expect(grant.host).toBe('münchen.de')
    const claims = broker.consume({ ticket: grant.ticket, host: 'münchen.de', action: 'fill' })
    expect(claims.host).toBe('münchen.de')
  })

  it('refuses unusable hosts and actions', () => {
    const { broker } = makeBroker()
    expect(() => broker.mint({ host: '', action: 'fill' })).toThrow(/INVALID_INPUT/)
    expect(() => broker.mint({ host: 'a..b', action: 'fill' })).toThrow(/INVALID_INPUT/)
    expect(() => broker.mint({ host: 'app.example.com', action: '' })).toThrow(/INVALID_INPUT/)
    expect(() => broker.mint({ host: 'app.example.com', action: 'a'.repeat(65) })).toThrow(/INVALID_INPUT/)
    expect(() => broker.mint({ host: 'app.example.com', action: 'bad\u0000action' })).toThrow(/INVALID_INPUT/)
  })

  it('enforces secret and TTL bounds at construction', () => {
    const clock = new ManualClock(T0)
    expect(() => new FillTicketBroker({ secret: new Uint8Array(15), clock })).toThrow(/INVALID_INPUT/)
    expect(() => new FillTicketBroker({ secret: SECRET, clock, ttlMs: 0 })).toThrow(/INVALID_INPUT/)
    expect(() => new FillTicketBroker({ secret: SECRET, clock, ttlMs: MAX_FILL_TICKET_TTL_MS + 1 })).toThrow(
      /INVALID_INPUT/
    )
    expect(() => new FillTicketBroker({ secret: SECRET, clock, ttlMs: 1.5 })).toThrow(/INVALID_INPUT/)
  })
})

describe('fill tickets: consume', () => {
  it('consumes once and returns the sealed claims', () => {
    const { broker } = makeBroker()
    const grant = broker.mint({ host: 'app.example.com', action: 'fill-password' })
    const claims = broker.consume({ ticket: grant.ticket, host: 'app.example.com', action: 'fill-password' })
    expect(claims).toEqual({
      ticketId: grant.ticketId,
      host: 'app.example.com',
      action: 'fill-password',
      issuedAt: T0,
      expiresAt: T0 + 60_000
    })
  })

  it('is one-shot: the second consume is refused as reused', () => {
    const { broker } = makeBroker()
    const grant = broker.mint({ host: 'app.example.com', action: 'fill' })
    broker.consume({ ticket: grant.ticket, host: 'app.example.com', action: 'fill' })
    expect(() => broker.consume({ ticket: grant.ticket, host: 'app.example.com', action: 'fill' })).toThrowError(
      expect.objectContaining({ code: 'CAPABILITY_INVALID', details: expect.objectContaining({ reason: 'ticket-reused' }) })
    )
  })

  it('refuses a fill for a different host without burning the ticket', () => {
    const { broker } = makeBroker()
    const grant = broker.mint({ host: 'app.example.com', action: 'fill' })
    expect(() =>
      broker.consume({ ticket: grant.ticket, host: 'evil.example.com', action: 'fill' })
    ).toThrowError(
      expect.objectContaining({ code: 'CONFINEMENT_DENIED', details: expect.objectContaining({ reason: 'host-mismatch' }) })
    )
    // the honest host still works afterwards
    expect(broker.consume({ ticket: grant.ticket, host: 'app.example.com', action: 'fill' }).host).toBe('app.example.com')
  })

  it('refuses a fill for a different action without burning the ticket', () => {
    const { broker } = makeBroker()
    const grant = broker.mint({ host: 'app.example.com', action: 'fill-password' })
    expect(() =>
      broker.consume({ ticket: grant.ticket, host: 'app.example.com', action: 'submit-form' })
    ).toThrowError(
      expect.objectContaining({ code: 'CONFINEMENT_DENIED', details: expect.objectContaining({ reason: 'action-mismatch' }) })
    )
    expect(broker.consume({ ticket: grant.ticket, host: 'app.example.com', action: 'fill-password' }).action).toBe(
      'fill-password'
    )
  })

  it('expires at the sealed deadline (the injected clock decides)', () => {
    const { broker, clock } = makeBroker({ ttlMs: 1000 })
    const grant = broker.mint({ host: 'app.example.com', action: 'fill' })
    clock.advance(999)
    expect(broker.consume({ ticket: grant.ticket, host: 'app.example.com', action: 'fill' }).ticketId).toBe(
      grant.ticketId
    )

    const second = broker.mint({ host: 'app.example.com', action: 'fill' })
    clock.advance(1000) // now === expiresAt: the deadline is expired
    expect(() => broker.consume({ ticket: second.ticket, host: 'app.example.com', action: 'fill' })).toThrowError(
      expect.objectContaining({ code: 'CAPABILITY_EXPIRED', details: expect.objectContaining({ reason: 'ticket-expired' }) })
    )
  })

  it('refuses tampered payloads, forged tokens and garbage as bad tokens', () => {
    const { broker } = makeBroker()
    const grant = broker.mint({ host: 'app.example.com', action: 'fill' })
    const [prefix, payload, mac] = grant.ticket.split('.')

    // Re-encode a payload claiming a different host, keeping the old MAC.
    const decoded = JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8')) as Record<string, unknown>
    decoded['host'] = 'evil.example.com'
    const tampered = `${prefix}.${Buffer.from(JSON.stringify(decoded)).toString('base64url')}.${mac}`
    expect(() => broker.consume({ ticket: tampered, host: 'evil.example.com', action: 'fill' })).toThrowError(
      expect.objectContaining({ code: 'CAPABILITY_INVALID' })
    )

    // A token minted under a different secret does not verify here.
    const other = new FillTicketBroker({ secret: OTHER_SECRET, clock: new ManualClock(T0) })
    const foreign = other.mint({ host: 'app.example.com', action: 'fill' })
    expect(() => broker.consume({ ticket: foreign.ticket, host: 'app.example.com', action: 'fill' })).toThrowError(
      expect.objectContaining({ code: 'CAPABILITY_INVALID' })
    )

    for (const token of ['', 'nope', 'ft1.a.b', `ft1.${payload!}`, 'x'.repeat(5000)]) {
      expect(() => broker.consume({ ticket: token, host: 'app.example.com', action: 'fill' })).toThrowError(
        expect.objectContaining({ code: 'CAPABILITY_INVALID' })
      )
    }
  })
})

describe('fill tickets: the single-use ledger', () => {
  it('refuses rather than forgets when every mark is live (saturation)', () => {
    const clock = new ManualClock(T0)
    const ledger = new InMemoryFillTicketLedger({ clock, capacity: 2 })
    const broker = new FillTicketBroker({ secret: SECRET, clock, ledger })
    const a = broker.mint({ host: 'app.example.com', action: 'fill' })
    const b = broker.mint({ host: 'app.example.com', action: 'fill' })
    const c = broker.mint({ host: 'app.example.com', action: 'fill' })
    broker.consume({ ticket: a.ticket, host: 'app.example.com', action: 'fill' })
    broker.consume({ ticket: b.ticket, host: 'app.example.com', action: 'fill' })
    expect(() => broker.consume({ ticket: c.ticket, host: 'app.example.com', action: 'fill' })).toThrowError(
      expect.objectContaining({ code: 'CAPABILITY_INVALID', details: expect.objectContaining({ reason: 'ticket-ledger-saturated' }) })
    )
  })

  it('sweeps expired marks so capacity returns after the TTL', () => {
    const clock = new ManualClock(T0)
    const ledger = new InMemoryFillTicketLedger({ clock, capacity: 1 })
    const broker = new FillTicketBroker({ secret: SECRET, clock, ledger })
    const a = broker.mint({ host: 'app.example.com', action: 'fill' })
    broker.consume({ ticket: a.ticket, host: 'app.example.com', action: 'fill' })
    clock.advance(60_000)
    const b = broker.mint({ host: 'app.example.com', action: 'fill' })
    expect(broker.consume({ ticket: b.ticket, host: 'app.example.com', action: 'fill' }).ticketId).toBe(b.ticketId)
  })
})
