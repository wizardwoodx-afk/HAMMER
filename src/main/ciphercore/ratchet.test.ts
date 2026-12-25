import { describe, expect, it } from 'vitest'
import { open as aeadOpen, seal as aeadSeal, freshNonceBytes } from './aead'
import { toHex, utf8 } from './bytes'
import {
  DhRatchet,
  SymmetricRatchet,
  decodeRatchetHeader,
  encodeRatchetHeader,
  x25519Dh,
  type RatchetHeader
} from './ratchet'

const ROOT = new Uint8Array(32).fill(0x11)

/** Seal `text` under the sender's next key and open it on the receiver. */
function deliver(from: DhRatchet, to: DhRatchet, text: string): string {
  const { key, header } = from.nextSendMessageKey()
  const aad = encodeRatchetHeader(header)
  const nonce = freshNonceBytes(12)
  const box = aeadSeal('chacha20-poly1305', key, nonce, utf8(text), aad)
  const recvKey = to.nextRecvMessageKey(header)
  const plain = aeadOpen({ aead: 'chacha20-poly1305', nonce, sealed: box.sealed }, recvKey, aad)
  return new TextDecoder().decode(plain)
}

describe('SymmetricRatchet', () => {
  it('derives a fresh key per step and advances the counter', () => {
    const ratchet = new SymmetricRatchet(new Uint8Array(32).fill(1), 8)
    const first = ratchet.next()
    const second = ratchet.next()
    expect(toHex(first)).not.toBe(toHex(second))
    expect(ratchet.counter).toBe(2)
  })

  it('keeps skipped keys for out-of-order use and refuses replays', () => {
    const ratchet = new SymmetricRatchet(new Uint8Array(32).fill(2), 8)
    const late = ratchet.takeKeyFor(2)
    const early = ratchet.takeKeyFor(0)
    expect(toHex(early)).not.toBe(toHex(late))
    expect(ratchet.skippedCount()).toBe(1)
    expect(() => ratchet.takeKeyFor(0)).toThrow()
  })

  it('refuses a gap beyond its window', () => {
    const ratchet = new SymmetricRatchet(new Uint8Array(32).fill(3), 4)
    expect(() => ratchet.takeKeyFor(5)).toThrow()
    expect(() => ratchet.skipThrough(5)).toThrow()
  })

  it('restores an exported chain state exactly', () => {
    const ratchet = new SymmetricRatchet(new Uint8Array(32).fill(4), 8)
    ratchet.next()
    const chainKey = ratchet.exportChainKey()
    const counter = ratchet.exportCounter()
    const expected = ratchet.next()
    const restored = new SymmetricRatchet(new Uint8Array(32), 8)
    restored.importState(chainKey, counter)
    expect(toHex(restored.next())).toBe(toHex(expected))
  })

  it('resets onto a new chain and validates inputs', () => {
    const ratchet = new SymmetricRatchet(new Uint8Array(32).fill(5), 4)
    ratchet.takeKeyFor(2)
    ratchet.reset(new Uint8Array(32).fill(6))
    expect(ratchet.counter).toBe(0)
    expect(ratchet.skippedCount()).toBe(0)
    expect(() => new SymmetricRatchet(new Uint8Array(31))).toThrow()
    expect(() => new SymmetricRatchet(new Uint8Array(32), 0)).toThrow()
    expect(() => ratchet.takeKeyFor(-1)).toThrow()
  })
})

describe('RatchetHeader wire form', () => {
  it('round-trips and rejects truncation or trailing bytes', () => {
    const header: RatchetHeader = { dh: new Uint8Array(32).fill(3), pn: 7, n: 9 }
    const wire = encodeRatchetHeader(header)
    expect(wire).toHaveLength(40)
    const back = decodeRatchetHeader(wire)
    expect(toHex(back.dh)).toBe(toHex(header.dh))
    expect(back.pn).toBe(7)
    expect(back.n).toBe(9)
    expect(() => decodeRatchetHeader(wire.subarray(0, 39))).toThrow()
    expect(() => decodeRatchetHeader(new Uint8Array(41))).toThrow()
    expect(() => encodeRatchetHeader({ ...header, dh: new Uint8Array(31) })).toThrow()
    expect(() => encodeRatchetHeader({ ...header, n: -1 })).toThrow()
  })
})

describe('DhRatchet', () => {
  function pair(): { alice: DhRatchet; bob: DhRatchet } {
    const aliceKey = x25519Dh.generate()
    const bobKey = x25519Dh.generate()
    const alice = new DhRatchet(ROOT, x25519Dh, aliceKey, bobKey.public)
    const bob = new DhRatchet(ROOT, x25519Dh, bobKey, null)
    alice.initiateSend()
    return { alice, bob }
  }

  it('carries a two-way conversation across DH steps', () => {
    const { alice, bob } = pair()
    expect(deliver(alice, bob, 'first')).toBe('first')
    expect(deliver(bob, alice, 'reply')).toBe('reply')
    expect(deliver(alice, bob, 'second')).toBe('second')
    expect(deliver(bob, alice, 'reply 2')).toBe('reply 2')
  })

  it('holds skipped keys for out-of-order delivery and refuses replays', () => {
    const { alice, bob } = pair()
    const m0 = alice.nextSendMessageKey()
    const m1 = alice.nextSendMessageKey()
    const m2 = alice.nextSendMessageKey()
    expect(toHex(bob.nextRecvMessageKey(m2.header))).toBe(toHex(m2.key))
    expect(toHex(bob.nextRecvMessageKey(m0.header))).toBe(toHex(m0.key))
    expect(toHex(bob.nextRecvMessageKey(m1.header))).toBe(toHex(m1.key))
    expect(() => bob.nextRecvMessageKey(m1.header)).toThrow()
  })

  it('round-trips a snapshot into an equivalent ratchet', () => {
    const { alice, bob } = pair()
    void deliver(alice, bob, 'warm')
    void deliver(bob, alice, 'warm back')
    const snap = alice.snapshot()
    const restored = DhRatchet.fromSnapshot(snap, x25519Dh)
    const fromOriginal = alice.nextSendMessageKey()
    const fromRestored = restored.nextSendMessageKey()
    expect(toHex(fromRestored.key)).toBe(toHex(fromOriginal.key))
    expect(toHex(fromRestored.header.dh)).toBe(toHex(fromOriginal.header.dh))
    expect(fromRestored.header.pn).toBe(fromOriginal.header.pn)
    expect(fromRestored.header.n).toBe(fromOriginal.header.n)
  })

  it('rejects malformed snapshots', () => {
    const { alice } = pair()
    const snap = alice.snapshot()
    expect(() => DhRatchet.fromSnapshot({ ...snap, rootKey: 'zz' }, x25519Dh)).toThrow()
    expect(() => DhRatchet.fromSnapshot({ ...snap, dhSelfPublic: '00' }, x25519Dh)).toThrow()
    expect(() => DhRatchet.fromSnapshot({ ...snap, sendCounter: -1 }, x25519Dh)).toThrow()
  })

  it('flags unseen DH keys without advancing', () => {
    const { alice, bob } = pair()
    const m0 = alice.nextSendMessageKey()
    expect(bob.expectRemoteRotation(m0.header)).toBe(true)
    bob.nextRecvMessageKey(m0.header)
    expect(bob.expectRemoteRotation(m0.header)).toBe(false)
    expect(() => bob.expectRemoteRotation({ ...m0.header, dh: new Uint8Array(31) })).toThrow()
  })

  it('refuses to send before the send chain exists', () => {
    const key = x25519Dh.generate()
    const ratchet = new DhRatchet(ROOT, x25519Dh, key, null)
    expect(() => ratchet.nextSendMessageKey()).toThrow()
    expect(() => ratchet.initiateSend()).toThrow()
    expect(ratchet.hasRemoteKey).toBe(false)
  })

  it('produces matching shared secrets on the DH seam', () => {
    const a = x25519Dh.generate()
    const b = x25519Dh.generate()
    expect(toHex(x25519Dh.shared(a.secret, b.public))).toBe(toHex(x25519Dh.shared(b.secret, a.public)))
  })
})
