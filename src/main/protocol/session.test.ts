/**
 * Secure-session tests: AEAD framing over a mirrored key pair, replay
 * windows that are only advanced after authentication, rekey with
 * confirmation, teardown and expiry.
 */

import { describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import { encodeFrame, FrameKind } from './frame'
import { deriveRekeyChain, SecureSession, SESSION_AEAD } from './session'
import { toHex } from '../ciphercore'
import type { SessionMaterial } from './handshake'

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as { code: string }).code).toBe(code)
}

function fakeClock(start = 1000): { now: () => number; advance: (ms: number) => void } {
  let t = start
  return { now: () => t, advance: (ms) => (t += ms) }
}

const SESSION_ID = Uint8Array.from({ length: 16 }, (_, i) => (i * 11) & 0xff)

/** Two mirrored session materials, as a completed handshake would produce. */
function materialPair(expiresAt = Number.MAX_SAFE_INTEGER): { initiator: SessionMaterial; responder: SessionMaterial } {
  const initiatorSendKey = Uint8Array.from({ length: 32 }, (_, i) => i)
  const initiatorRecvKey = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
  const initiatorSendBase = Uint8Array.from({ length: 24 }, (_, i) => i)
  const initiatorRecvBase = Uint8Array.from({ length: 24 }, (_, i) => 127 + i)
  const initiator: SessionMaterial = {
    sessionId: SESSION_ID,
    sendKey: initiatorSendKey,
    recvKey: initiatorRecvKey,
    sendNonceBase: initiatorSendBase,
    recvNonceBase: initiatorRecvBase,
    peerFingerprint: 'peer-fingerprint',
    safetyNumber: '00000 11111',
    expiresAt,
    isInitiator: true
  }
  const responder: SessionMaterial = {
    ...initiator,
    sendKey: initiatorRecvKey,
    recvKey: initiatorSendKey,
    sendNonceBase: initiatorRecvBase,
    recvNonceBase: initiatorSendBase,
    isInitiator: false
  }
  return { initiator, responder }
}

describe('deriveRekeyChain', () => {
  it('is deterministic and epoch-bound', () => {
    const key = new Uint8Array(32).fill(7)
    const a = deriveRekeyChain(key, 1, SESSION_ID)
    const b = deriveRekeyChain(key, 1, SESSION_ID)
    expect(toHex(a.nextKey)).toBe(toHex(b.nextKey))
    expect(toHex(a.nextNonceBase)).toBe(toHex(b.nextNonceBase))
    expect(toHex(a.confirmation)).toBe(toHex(b.confirmation))
    const next = deriveRekeyChain(key, 2, SESSION_ID)
    expect(toHex(next.nextKey)).not.toBe(toHex(a.nextKey))
    expect(toHex(next.confirmation)).not.toBe(toHex(a.confirmation))
  })

  it('validates its inputs', () => {
    expectCode(() => deriveRekeyChain(new Uint8Array(31), 1, SESSION_ID), 'INVALID_INPUT')
    expectCode(() => deriveRekeyChain(new Uint8Array(32), 0, SESSION_ID), 'INVALID_INPUT')
    expectCode(() => deriveRekeyChain(new Uint8Array(32), 1, new Uint8Array(0)), 'INVALID_INPUT')
  })
})

describe('SecureSession', () => {
  it('carries data, control and heartbeat frames both ways', () => {
    const { initiator, responder } = materialPair()
    const i = new SecureSession(initiator)
    const r = new SecureSession(responder)

    const [dataFrame] = i.send(Uint8Array.of(1, 2, 3))
    expect(r.processFrame(dataFrame!)).toEqual({ kind: 'data', payload: Uint8Array.of(1, 2, 3) })

    const control = i.sendControl(Uint8Array.of(9))
    expect(r.processFrame(control)).toEqual({ kind: 'control', payload: Uint8Array.of(9) })

    const heartbeat = r.sendHeartbeat(Uint8Array.of(4, 4))
    expect(i.processFrame(heartbeat)).toEqual({ kind: 'heartbeat', payload: Uint8Array.of(4, 4) })

    // urgent flag rides inside the AAD and still authenticates
    const [urgent] = i.send(Uint8Array.of(5), { urgent: true })
    expect(r.processFrame(urgent!)).toEqual({ kind: 'data', payload: Uint8Array.of(5) })
    expect(i.sessionIdHex()).toBe(toHex(SESSION_ID))
  })

  it('splits large messages and reassembles regardless of part order', () => {
    const { initiator, responder } = materialPair()
    const i = new SecureSession(initiator, { maxPlaintextChunk: 32 })
    const r = new SecureSession(responder)
    const payload = Uint8Array.from({ length: 200 }, (_, n) => n & 0xff)
    const frames = i.send(payload)
    expect(frames.length).toBeGreaterThan(1)
    // deliver the parts in reverse order
    for (const frame of [...frames].reverse()) {
      const event = r.processFrame(frame)
      if (event.kind === 'data') {
        expect([...event.payload]).toEqual([...payload])
      } else {
        expect(event.kind).toBe('pending')
      }
    }
  })

  it('accepts out-of-order frames inside the window', () => {
    const { initiator, responder } = materialPair()
    const i = new SecureSession(initiator)
    const r = new SecureSession(responder)
    const frames = [i.send(Uint8Array.of(1))[0]!, i.send(Uint8Array.of(2))[0]!, i.send(Uint8Array.of(3))[0]!]
    expect(r.processFrame(frames[2]!)).toEqual({ kind: 'data', payload: Uint8Array.of(3) })
    expect(r.processFrame(frames[0]!)).toEqual({ kind: 'data', payload: Uint8Array.of(1) })
    expect(r.processFrame(frames[1]!)).toEqual({ kind: 'data', payload: Uint8Array.of(2) })
  })

  it('rejects replays and does not advance the window on forged frames', () => {
    const { initiator, responder } = materialPair()
    const i = new SecureSession(initiator)
    const r = new SecureSession(responder)
    const [frame] = i.send(Uint8Array.of(1, 2))
    const tampered = frame!.slice()
    tampered[tampered.length - 1]! ^= 0xff
    expectCode(() => r.processFrame(tampered), 'CIPHERCORE_AUTH')
    // the authentic frame still processes: the window was not poisoned
    expect(r.processFrame(frame!)).toEqual({ kind: 'data', payload: Uint8Array.of(1, 2) })
    expectCode(() => r.processFrame(frame!), 'CIPHERCORE_AUTH')
  })

  it('rotates keys with a verified confirmation and rejects the old epoch', () => {
    const { initiator, responder } = materialPair()
    const i = new SecureSession(initiator)
    const r = new SecureSession(responder)
    const [stale] = i.send(Uint8Array.of(7))

    const rekeyFrame = i.rekey()
    expect(i.sendEpoch()).toBe(1)
    expect(r.processFrame(rekeyFrame)).toEqual({ kind: 'rekey', epoch: 1 })
    expect(r.recvEpoch()).toBe(1)

    // an old-epoch frame can never decrypt again
    expectCode(() => r.processFrame(stale!), 'CIPHERCORE_AUTH')

    const [fresh] = i.send(Uint8Array.of(8))
    expect(r.processFrame(fresh!)).toEqual({ kind: 'data', payload: Uint8Array.of(8) })

    // and the other direction rotates independently
    const replyRekey = r.rekey()
    expect(i.processFrame(replyRekey)).toEqual({ kind: 'rekey', epoch: 1 })
    const [reply] = r.send(Uint8Array.of(9))
    expect(i.processFrame(reply!)).toEqual({ kind: 'data', payload: Uint8Array.of(9) })
  })

  it('auto-rekeys after the configured frame budget', () => {
    const { initiator, responder } = materialPair()
    const i = new SecureSession(initiator, { rekeyAfterFrames: 2, rekeyAfterMs: 0 })
    const r = new SecureSession(responder)
    for (const n of [1, 2]) {
      for (const frame of i.send(Uint8Array.of(n))) r.processFrame(frame)
    }
    const frames = i.send(Uint8Array.of(3))
    expect(frames).toHaveLength(2)
    expect(r.processFrame(frames[0]!)).toEqual({ kind: 'rekey', epoch: 1 })
    expect(r.processFrame(frames[1]!)).toEqual({ kind: 'data', payload: Uint8Array.of(3) })
  })

  it('auto-rekeys after the configured time budget', () => {
    const clock = fakeClock()
    const { initiator, responder } = materialPair()
    const i = new SecureSession(initiator, { rekeyAfterFrames: 0, rekeyAfterMs: 100, now: clock.now })
    const r = new SecureSession(responder)
    i.send(Uint8Array.of(1))
    clock.advance(100)
    const frames = i.send(Uint8Array.of(2))
    expect(frames).toHaveLength(2)
    r.processFrame(frames[0]!)
    expect(r.processFrame(frames[1]!)).toEqual({ kind: 'data', payload: Uint8Array.of(2) })
  })

  it('tears down on close, wipes keys and refuses further use', () => {
    const { initiator, responder } = materialPair()
    const i = new SecureSession(initiator)
    const r = new SecureSession(responder)
    expect(i.keyMaterialWiped()).toBe(false)
    const closeFrame = i.close(3)
    expect(i.isClosed()).toBe(true)
    expect(i.keyMaterialWiped()).toBe(true)
    expect(r.processFrame(closeFrame)).toEqual({ kind: 'close', reason: 3 })
    expect(r.isClosed()).toBe(true)
    expect(r.keyMaterialWiped()).toBe(true)
    expectCode(() => r.processFrame(closeFrame), 'CIPHERCORE_STATE')
    expectCode(() => i.send(Uint8Array.of(1)), 'CIPHERCORE_STATE')
  })

  it('expires on the injected clock', () => {
    const clock = fakeClock(1000)
    const { initiator, responder } = materialPair(2000)
    const i = new SecureSession(initiator, { now: clock.now })
    const r = new SecureSession(responder, { now: clock.now })
    const [frame] = i.send(Uint8Array.of(1))
    expect(r.processFrame(frame!)).toEqual({ kind: 'data', payload: Uint8Array.of(1) })
    clock.advance(1001)
    expectCode(() => i.send(Uint8Array.of(2)), 'CIPHERCORE_STATE')
    expectCode(() => r.processFrame(frame!), 'CIPHERCORE_STATE')
  })

  it('refuses frames that do not belong to an established session', () => {
    const { initiator } = materialPair()
    const session = new SecureSession(initiator)
    const handshakeFrame = encodeFrame(FrameKind.handshakeInit, Uint8Array.of(1))
    expectCode(() => session.processFrame(handshakeFrame), 'CIPHERCORE_FRAMING')
    expectCode(() => session.processFrame(encodeFrame(FrameKind.data, Uint8Array.of(1))), 'CIPHERCORE_FRAMING')
  })

  it('validates session material and options', () => {
    const { initiator } = materialPair()
    expectCode(() => new SecureSession({ ...initiator, sendKey: new Uint8Array(31) }), 'INVALID_INPUT')
    expectCode(() => new SecureSession({ ...initiator, recvNonceBase: new Uint8Array(23) }), 'INVALID_INPUT')
    expectCode(() => new SecureSession(initiator, { maxFrameBytes: 10 }), 'INVALID_INPUT')
    expectCode(() => new SecureSession(initiator, { maxPlaintextChunk: 0 }), 'INVALID_INPUT')
    expectCode(() => new SecureSession(initiator, { rekeyAfterFrames: -1 }), 'INVALID_INPUT')
    expectCode(() => new SecureSession(initiator, { replayWindow: 0 }), 'INVALID_INPUT')
    expect(SESSION_AEAD).toBe('xchacha20-poly1305')
  })
})
