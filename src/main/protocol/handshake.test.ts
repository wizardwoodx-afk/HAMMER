/**
 * Handshake tests: identity canonicalization, three-flight agreement, the
 * mirror rule, transcript signatures, pinning, replay rejection and the
 * state machine.
 *
 * The suite needs the runtime's ML-KEM-768 and ML-DSA-65 support; it is
 * skipped on builds without them (the same condition the shipped feature
 * probes).
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import { concat } from '../ciphercore'
import { pqStatus } from '../security/postQuantum'
import { NonceCache } from './replay'
import {
  HandshakeInitiator,
  HandshakeResponder,
  deriveSessionMaster,
  generateIdentity,
  identityBytes,
  identityFingerprint,
  parseIdentity,
  publicIdentity,
  safetyNumber,
  signTranscript,
  verifyTranscriptSignature,
  type IdentitySecrets
} from './handshake'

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

const supported = pqStatus().mldsa65 && pqStatus().mlkem768
const describePq = supported ? describe : describe.skip

let alice!: IdentitySecrets
let bob!: IdentitySecrets

beforeAll(() => {
  alice = generateIdentity()
  bob = generateIdentity()
})

describePq('identity canonicalization', () => {
  it('round-trips the canonical bytes and keeps the fingerprint stable', () => {
    const pub = publicIdentity(alice)
    const parsed = parseIdentity(identityBytes(pub))
    expect(parsed.ed25519PublicKey).toEqual(pub.ed25519PublicKey)
    expect(parsed.mlDsaPublicKeyHex).toBe(pub.mlDsaPublicKeyHex)
    expect(parsed.kemPublicKeyHex).toBe(pub.kemPublicKeyHex)
    expect(parsed.x25519PublicKeyHex).toBe(pub.x25519PublicKeyHex)
    expect(identityFingerprint(parsed)).toBe(identityFingerprint(pub))
    expect(identityFingerprint(pub)).not.toBe(identityFingerprint(publicIdentity(bob)))
  })

  it('computes a symmetric twelve-group safety number', () => {
    const a = publicIdentity(alice)
    const b = publicIdentity(bob)
    const ab = safetyNumber(a, b)
    expect(ab).toBe(safetyNumber(b, a))
    expect(ab).toMatch(/^(?:\d{5} ){11}\d{5}$/)
    expect(ab).not.toBe(safetyNumber(a, a))
  })

  it('rejects trailing bytes and unknown formats', () => {
    const bytes = identityBytes(publicIdentity(alice))
    expectCode(() => parseIdentity(concat(bytes, Uint8Array.of(0))), 'HANDSHAKE_FAILED')
    const badFormat = bytes.slice()
    badFormat[0] = 99
    expectCode(() => parseIdentity(badFormat), 'HANDSHAKE_FAILED')
  })
})

describePq('dual transcript signatures', () => {
  it('verifies only when both halves and the identity are right', () => {
    const message = Uint8Array.of(1, 2, 3)
    const signature = signTranscript(alice, message)
    expect(verifyTranscriptSignature(publicIdentity(alice), message, signature)).toBe(true)
    expect(verifyTranscriptSignature(publicIdentity(alice), Uint8Array.of(1, 2, 4), signature)).toBe(false)
    expect(verifyTranscriptSignature(publicIdentity(bob), message, signature)).toBe(false)
    const broken = signature.slice()
    broken[broken.length - 1]! ^= 0xff
    expect(verifyTranscriptSignature(publicIdentity(alice), message, broken)).toBe(false)
    expect(verifyTranscriptSignature(publicIdentity(alice), message, Uint8Array.of(1))).toBe(false)
  })
})

describePq('three-flight handshake', () => {
  it('agrees on mirrored session keys, id and safety number', () => {
    const initiator = new HandshakeInitiator({
      identity: alice,
      peerIdentity: publicIdentity(bob),
      now: () => 1000,
      sessionTtlMs: 5000
    })
    const responder = new HandshakeResponder({
      identity: bob,
      nonceCache: new NonceCache(),
      now: () => 1000,
      sessionTtlMs: 5000
    })
    const flight1 = initiator.start()
    const flight2 = responder.respond(flight1)
    const { flight3, session: initiatorSession } = initiator.finish(flight2)
    const responderSession = responder.finish(flight3)

    expect(initiatorSession.sendKey).toEqual(responderSession.recvKey)
    expect(initiatorSession.recvKey).toEqual(responderSession.sendKey)
    expect(initiatorSession.sendNonceBase).toEqual(responderSession.recvNonceBase)
    expect(initiatorSession.recvNonceBase).toEqual(responderSession.sendNonceBase)
    expect(initiatorSession.sessionId).toEqual(responderSession.sessionId)
    expect(initiatorSession.safetyNumber).toBe(responderSession.safetyNumber)
    expect(initiatorSession.peerFingerprint).toBe(identityFingerprint(publicIdentity(bob)))
    expect(responderSession.peerFingerprint).toBe(identityFingerprint(publicIdentity(alice)))
    expect(initiatorSession.expiresAt).toBe(6000)
    expect(responderSession.expiresAt).toBe(6000)
    expect(initiatorSession.isInitiator).toBe(true)
    expect(responderSession.isInitiator).toBe(false)
  })

  it('derives a different session every run', () => {
    const runOnce = (): Uint8Array => {
      const i = new HandshakeInitiator({ identity: alice, peerIdentity: publicIdentity(bob) })
      const r = new HandshakeResponder({ identity: bob, nonceCache: new NonceCache() })
      const flight2 = r.respond(i.start())
      return i.finish(flight2).session.sessionId
    }
    expect(runOnce()).not.toEqual(runOnce())
  })

  it('rejects a tampered reply flight', () => {
    const initiator = new HandshakeInitiator({ identity: alice, peerIdentity: publicIdentity(bob) })
    const responder = new HandshakeResponder({ identity: bob, nonceCache: new NonceCache() })
    const flight2 = responder.respond(initiator.start())
    const tampered = flight2.slice()
    tampered[tampered.length - 1]! ^= 0xff
    expectCode(() => initiator.finish(tampered), 'HANDSHAKE_FAILED')
  })

  it('rejects a tampered finish flight', () => {
    const initiator = new HandshakeInitiator({ identity: alice, peerIdentity: publicIdentity(bob) })
    const responder = new HandshakeResponder({ identity: bob, nonceCache: new NonceCache() })
    const flight2 = responder.respond(initiator.start())
    const { flight3 } = initiator.finish(flight2)
    const tampered = flight3.slice()
    tampered[tampered.length - 1]! ^= 0xff
    expectCode(() => responder.finish(tampered), 'HANDSHAKE_FAILED')
  })

  it('fails closed when the decrypted responder identity does not match the pin', () => {
    // The pin keeps the responder's agreement keys (so the sealed
    // introduction still opens) but expects a different signing key: the
    // identity comparison must reject the mismatch.
    const wrongPin = {
      ...publicIdentity(bob),
      ed25519PublicKey: publicIdentity(alice).ed25519PublicKey
    }
    const initiator = new HandshakeInitiator({ identity: alice, peerIdentity: wrongPin })
    const responder = new HandshakeResponder({ identity: bob, nonceCache: new NonceCache() })
    const flight2 = responder.respond(initiator.start())
    expectCode(() => initiator.finish(flight2), 'HANDSHAKE_FAILED')
  })

  it('rejects a replayed initiation nonce through the shared cache', () => {
    const cache = new NonceCache()
    const initiator = new HandshakeInitiator({ identity: alice, peerIdentity: publicIdentity(bob) })
    const flight1 = initiator.start()
    new HandshakeResponder({ identity: bob, nonceCache: cache }).respond(flight1)
    expectCode(() => new HandshakeResponder({ identity: bob, nonceCache: cache }).respond(flight1), 'CIPHERCORE_AUTH')
  })

  it('honors the injected nonce source', () => {
    const nonce = Uint8Array.from({ length: 16 }, (_, i) => i + 1)
    const initiator = new HandshakeInitiator({
      identity: alice,
      peerIdentity: publicIdentity(bob),
      random: () => nonce.slice()
    })
    const flight1 = initiator.start()
    // [version:1][mode:1][nonce:16]
    expect(flight1.subarray(2, 18)).toEqual(nonce)
  })

  it('rejects a pinned initiator fingerprint mismatch', () => {
    const initiator = new HandshakeInitiator({ identity: alice, peerIdentity: publicIdentity(bob) })
    const responder = new HandshakeResponder({
      identity: bob,
      expectedInitiatorFingerprint: identityFingerprint(publicIdentity(bob)),
      nonceCache: new NonceCache()
    })
    expectCode(() => responder.respond(initiator.start()), 'HANDSHAKE_FAILED')
  })

  it('rejects unsupported versions and modes', () => {
    const initiator = new HandshakeInitiator({ identity: alice, peerIdentity: publicIdentity(bob) })
    const flight1 = initiator.start()
    const badVersion = flight1.slice()
    badVersion[0] = 99
    expectCode(() => new HandshakeResponder({ identity: bob, nonceCache: new NonceCache() }).respond(badVersion), 'HANDSHAKE_FAILED')
    const badMode = flight1.slice()
    badMode[1] = 7
    expectCode(() => new HandshakeResponder({ identity: bob, nonceCache: new NonceCache() }).respond(badMode), 'HANDSHAKE_FAILED')
  })

  it('enforces the state machine', () => {
    const initiator = new HandshakeInitiator({ identity: alice, peerIdentity: publicIdentity(bob) })
    expectCode(() => initiator.finish(new Uint8Array(10)), 'HANDSHAKE_FAILED')
    initiator.start()
    expectCode(() => initiator.start(), 'HANDSHAKE_FAILED')

    const responder = new HandshakeResponder({ identity: bob, nonceCache: new NonceCache() })
    expectCode(() => responder.finish(new Uint8Array(10)), 'HANDSHAKE_FAILED')
  })
})

describe('master derivation', () => {
  it('derives 128 bytes and validates its inputs', () => {
    const secrets = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2), new Uint8Array(32).fill(3)]
    const master = deriveSessionMaster(secrets, new Uint8Array(32).fill(4))
    expect(master).toHaveLength(128)
    expect(deriveSessionMaster(secrets, new Uint8Array(32).fill(4))).toEqual(master)
    expectCode(() => deriveSessionMaster(secrets.slice(0, 2), new Uint8Array(32)), 'INVALID_INPUT')
    expectCode(() => deriveSessionMaster([new Uint8Array(16), ...secrets.slice(1)], new Uint8Array(32)), 'INVALID_INPUT')
  })
})
