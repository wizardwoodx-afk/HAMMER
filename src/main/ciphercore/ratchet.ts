/**
 * SelfImpulse — symmetric and Diffie–Hellman ratchets (the Double Ratchet).
 *
 * A secure channel needs more than a handshake: every message must be
 * protected by a key that dies after use, and every direction change must
 * heal an already-compromised state. This module implements the two layers
 * the channel and any other E2EE surface build on:
 *
 * - {@link SymmetricRatchet} — one direction's key chain. Each step derives
 *   the next chain key and one message key through HKDF-SHA-256 with
 *   domain-separated labels; the chain key is overwritten in place as it
 *   advances. Delivery
 *   may arrive out of order, so skipped message keys are pre-derived into a
 *   bounded cache (oldest evicted first, keys wiped on eviction).
 * - {@link DhRatchet} — the double ratchet. Whenever the peer's header names
 *   a DH key this side has not seen, a fresh DH exchange is mixed into a root
 *   key that seeds a new receive chain, this side rotates its own DH pair,
 *   and a second exchange seeds a new send chain. That is the double-ratchet
 *   construction: forward secrecy per chain and self-healing after one
 *   honest round trip.
 *
 * Headers carry the sender's current DH public key (`dh`), the length of the
 * previous send chain (`pn`, used to close the old receive chain) and the
 * message index inside the current chain (`n`). {@link encodeRatchetHeader}
 * gives them one canonical byte form so callers can bind the header into
 * their AEAD associated data instead of re-inventing the layout.
 *
 * Snapshots exist for sealed session persistence (device migration, crash
 * recovery). They contain LIVE KEY MATERIAL and must be sealed before they
 * touch disk. Skipped keys are intentionally not part of a snapshot: the
 * peer retransmits anything outstanding-but-skipped at export time.
 *
 * Public surface: `SymmetricRatchet`, `DhRatchet`, `DhFunction`, `DhKeyPair`,
 * `x25519Dh`, `RatchetHeader`, `RatchetStateSnapshot`, `encodeRatchetHeader`,
 * `decodeRatchetHeader`, `RATCHET_HEADER_BYTES`.
 */

import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { ByteCursor, concat, constantTimeEqual, fromHex, toHex, u32le, utf8, zeroize } from './bytes'
import { hkdfSha256 } from './kdf'

const KEY_BYTES = 32
const RATCHET_SALT = utf8('selfimpulse/ratchet/v1')
const CHAIN_INFO = utf8('selfimpulse/ratchet/chain')
const ROOT_INFO = utf8('selfimpulse/ratchet/root')

function assertCounter(value: number, what: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new SelfImpulseError('INVALID_INPUT', `ratchet: ${what} must be a non-negative safe integer`)
  }
}

function assertKey32(value: Uint8Array, what: string): void {
  if (!(value instanceof Uint8Array) || value.length !== KEY_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', `ratchet: ${what} must be ${KEY_BYTES} bytes`)
  }
}

/** One chain step: derive the next chain key and the message key. */
function chainStep(chainKey: Uint8Array): { next: Uint8Array; messageKey: Uint8Array } {
  const okm = hkdfSha256(chainKey, RATCHET_SALT, CHAIN_INFO, 64)
  return { next: okm.slice(0, 32), messageKey: okm.slice(32, 64) }
}

/** One root step: mix a DH output into the root, yielding a fresh chain key. */
function rootStep(rootKey: Uint8Array, dhOutput: Uint8Array): { rootKey: Uint8Array; chainKey: Uint8Array } {
  const okm = hkdfSha256(concat(rootKey, dhOutput), RATCHET_SALT, ROOT_INFO, 64)
  return { rootKey: okm.slice(0, 32), chainKey: okm.slice(32, 64) }
}

/**
 * One direction of a key chain with a bounded skipped-key store.
 * The chain key is advanced (and wiped) in place; message keys returned to
 * callers are owned by the caller and should be wiped after use.
 */
export class SymmetricRatchet {
  #chainKey: Uint8Array
  #counter = 0
  readonly #skipped = new Map<number, Uint8Array>()
  readonly #window: number

  constructor(initialChainKey: Uint8Array, window = 64) {
    assertKey32(initialChainKey, 'chain key')
    if (!Number.isSafeInteger(window) || window < 1 || window > 4096) {
      throw new SelfImpulseError('INVALID_INPUT', `ratchet: skipped-key window ${String(window)} out of range 1..4096`)
    }
    this.#chainKey = initialChainKey.slice()
    this.#window = window
  }

  /** Maximum number of skipped keys retained. */
  get window(): number {
    return this.#window
  }

  /** Index of the next message key this chain will produce. */
  get counter(): number {
    return this.#counter
  }

  /** Skipped keys currently cached. */
  skippedCount(): number {
    return this.#skipped.size
  }

  /** Advance one step and return the message key for the current index. */
  next(): Uint8Array {
    const step = chainStep(this.#chainKey)
    zeroize(this.#chainKey)
    this.#chainKey = step.next
    this.#counter += 1
    return step.messageKey
  }

  /**
   * Pre-derive and cache message keys for indexes `[counter, until)`.
   * Refuses a gap wider than the window (the session needs a rekey).
   */
  skipThrough(until: number): number {
    assertCounter(until, 'skip target')
    if (until <= this.#counter) return 0
    if (until - this.#counter > this.#window) {
      throw new SelfImpulseError(
        'CIPHERCORE_STATE',
        `ratchet: gap ${until - this.#counter} exceeds the ${this.#window}-key window`
      )
    }
    let stored = 0
    while (this.#counter < until) {
      const step = chainStep(this.#chainKey)
      zeroize(this.#chainKey)
      this.#chainKey = step.next
      this.#skipped.set(this.#counter, step.messageKey)
      this.#counter += 1
      stored += 1
    }
    this.evict()
    return stored
  }

  /**
   * Key for `index`: from the skipped cache when the chain already passed it,
   * otherwise by advancing (and caching everything in between).
   */
  takeKeyFor(index: number): Uint8Array {
    assertCounter(index, 'message index')
    if (index < this.#counter) {
      const cached = this.#skipped.get(index)
      if (!cached) {
        throw new SelfImpulseError(
          'CIPHERCORE_AUTH',
          `ratchet: message ${index} was already consumed or fell out of the window`
        )
      }
      this.#skipped.delete(index)
      return cached
    }
    this.skipThrough(index)
    return this.next()
  }

  /** Copy of the current chain key for a sealed state export. */
  exportChainKey(): Uint8Array {
    return this.#chainKey.slice()
  }

  /** Counter matching {@link exportChainKey}. */
  exportCounter(): number {
    return this.#counter
  }

  /** Restore a previously exported state; cached skipped keys are dropped. */
  importState(chainKey: Uint8Array, counter: number): void {
    assertKey32(chainKey, 'chain key')
    assertCounter(counter, 'counter')
    zeroize(this.#chainKey)
    for (const key of this.#skipped.values()) zeroize(key)
    this.#skipped.clear()
    this.#chainKey = chainKey.slice()
    this.#counter = counter
  }

  /** Reset onto a brand-new chain (rekey), dropping skipped keys. */
  reset(chainKey: Uint8Array): void {
    this.importState(chainKey, 0)
  }

  /** Wipe chain and skipped keys. */
  dispose(): void {
    zeroize(this.#chainKey)
    for (const key of this.#skipped.values()) zeroize(key)
    this.#skipped.clear()
  }

  private evict(): void {
    while (this.#skipped.size > this.#window) {
      const oldest = this.#skipped.keys().next().value as number
      zeroize(this.#skipped.get(oldest))
      this.#skipped.delete(oldest)
    }
  }
}

/** A raw DH key pair: 32-byte public and secret halves. */
export interface DhKeyPair {
  readonly public: Uint8Array
  readonly secret: Uint8Array
}

/**
 * The DH seam. The Double Ratchet only needs "fresh pair" and "shared secret
 * from my secret + their public", so a post-quantum KEM can be dropped in
 * without touching the ratchet logic.
 */
export interface DhFunction {
  generate(): DhKeyPair
  shared(ourSecret: Uint8Array, theirPublic: Uint8Array): Uint8Array
}

const X25519_PKCS8_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20
])
const X25519_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00
])

function jwkField(key: KeyObject, field: 'x' | 'd'): Uint8Array {
  const jwk = key.export({ format: 'jwk' }) as { x?: string; d?: string }
  const value = jwk[field]
  if (typeof value !== 'string') {
    throw new SelfImpulseError('CIPHERCORE_STATE', `ratchet: X25519 key has no JWK ${field}`)
  }
  return new Uint8Array(Buffer.from(value, 'base64url'))
}

/** X25519 DH over `node:crypto` with raw 32-byte keys on the seam. */
export const x25519Dh: DhFunction = {
  generate(): DhKeyPair {
    const pair = generateKeyPairSync('x25519')
    return { public: jwkField(pair.publicKey, 'x'), secret: jwkField(pair.privateKey, 'd') }
  },
  shared(ourSecret: Uint8Array, theirPublic: Uint8Array): Uint8Array {
    assertKey32(ourSecret, 'DH secret key')
    assertKey32(theirPublic, 'DH public key')
    const privateKey = createPrivateKey({
      key: Buffer.from(concat(X25519_PKCS8_PREFIX, ourSecret)),
      format: 'der',
      type: 'pkcs8'
    })
    const publicKey = createPublicKey({
      key: Buffer.from(concat(X25519_SPKI_PREFIX, theirPublic)),
      format: 'der',
      type: 'spki'
    })
    return new Uint8Array(diffieHellman({ privateKey, publicKey }))
  }
}

/** Header travelling with every ratcheted message. */
export interface RatchetHeader {
  /** Sender's current DH ratchet public key (32 bytes). */
  readonly dh: Uint8Array
  /** Length of the sender's previous send chain. */
  readonly pn: number
  /** Message index inside the current send chain. */
  readonly n: number
}

/** Canonical header width: dh(32) ‖ pn(u32le) ‖ n(u32le). */
export const RATCHET_HEADER_BYTES = KEY_BYTES + 4 + 4

/** Canonical header bytes, suitable as AEAD associated data. */
export function encodeRatchetHeader(header: RatchetHeader): Uint8Array {
  if (!header || !(header.dh instanceof Uint8Array) || header.dh.length !== KEY_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', 'ratchet: header dh must be 32 bytes')
  }
  assertCounter(header.pn, 'header pn')
  assertCounter(header.n, 'header n')
  return concat(header.dh, u32le(header.pn), u32le(header.n))
}

/** Parse {@link encodeRatchetHeader}; rejects truncation and trailing bytes. */
export function decodeRatchetHeader(wire: Uint8Array): RatchetHeader {
  if (!(wire instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'ratchet: header must be a Uint8Array')
  }
  const cursor = new ByteCursor(wire)
  const dh = cursor.bytes(KEY_BYTES, 'ratchet dh')
  const pn = cursor.u32('ratchet pn')
  const n = cursor.u32('ratchet n')
  cursor.expectEnd('ratchet header')
  return { dh, pn, n }
}

/** Sealed form of a session's ratchet state (LIVE SECRETS — seal before storing). */
export interface RatchetStateSnapshot {
  readonly rootKey: string
  readonly dhSelfSecret: string
  readonly dhSelfPublic: string
  readonly dhRemote: string | null
  readonly sendChainKey: string | null
  readonly sendCounter: number
  readonly recvChainKey: string | null
  readonly recvCounter: number
  readonly prevSendCount: number
}

/**
 * The Double Ratchet for one session. All key material is owned and wiped on
 * {@link dispose}; callers persist only sealed snapshots.
 */
export class DhRatchet {
  #rootKey: Uint8Array
  #dhSelf: DhKeyPair
  #dhRemote: Uint8Array | null
  #sendChain: SymmetricRatchet | null = null
  #recvChain: SymmetricRatchet | null = null
  #prevSendCount = 0
  readonly #dh: DhFunction
  readonly #window: number

  constructor(
    initialRoot: Uint8Array,
    dhFunction: DhFunction,
    ourKey: DhKeyPair,
    remoteKey: Uint8Array | null,
    window = 64
  ) {
    assertKey32(initialRoot, 'root key')
    if (!dhFunction || typeof dhFunction.generate !== 'function' || typeof dhFunction.shared !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'ratchet: DH function with generate/shared required')
    }
    if (!ourKey || !(ourKey.public instanceof Uint8Array) || !(ourKey.secret instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'ratchet: DH key pair required')
    }
    assertKey32(ourKey.public, 'DH public key')
    assertKey32(ourKey.secret, 'DH secret key')
    if (remoteKey !== null) assertKey32(remoteKey, 'remote DH public key')
    this.#rootKey = initialRoot.slice()
    this.#dh = dhFunction
    this.#dhSelf = { public: ourKey.public.slice(), secret: ourKey.secret.slice() }
    this.#dhRemote = remoteKey === null ? null : remoteKey.slice()
    this.#window = window
  }

  /** Whether a remote DH key is known (sending requires it). */
  get hasRemoteKey(): boolean {
    return this.#dhRemote !== null
  }

  /** Copy of this side's current ratchet public key. */
  get selfPublicKey(): Uint8Array {
    return this.#dhSelf.public.slice()
  }

  /**
   * Open the sending chain: DH against the peer's known ratchet key and mix
   * the result into the root. Call once after the handshake (or after any
   * state restore that left the send chain empty).
   */
  initiateSend(): void {
    const remote = this.requireRemote()
    const dhOutput = this.#dh.shared(this.#dhSelf.secret, remote)
    const step = rootStep(this.#rootKey, dhOutput)
    zeroize(dhOutput, this.#rootKey)
    this.#rootKey = step.rootKey
    this.#sendChain?.dispose()
    this.#sendChain = new SymmetricRatchet(step.chainKey, this.#window)
    this.#prevSendCount = 0
  }

  /** Encrypting side: mint the next message key and the header it travels with. */
  nextSendMessageKey(): { key: Uint8Array; header: RatchetHeader } {
    if (!this.#sendChain) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'ratchet: send chain not initialized (call initiateSend)')
    }
    const n = this.#sendChain.counter
    const key = this.#sendChain.next()
    return { key, header: { dh: this.#dhSelf.public.slice(), pn: this.#prevSendCount, n } }
  }

  /**
   * Decrypting side: process a header and return the message key. When the
   * header names a new DH key the receive chain is closed (skipping up to
   * `pn`), a DH step seeds the new receive chain, this side rotates its own
   * pair, and a second step seeds the new send chain.
   *
   * The header must be authenticated by the caller (bind
   * {@link encodeRatchetHeader} as AEAD associated data): an unauthenticated
   * header can force a ratchet step. On a failed decrypt the session should
   * be re-established rather than retried on the advanced state.
   */
  nextRecvMessageKey(header: RatchetHeader): Uint8Array {
    if (!header || !(header.dh instanceof Uint8Array) || header.dh.length !== KEY_BYTES) {
      throw new SelfImpulseError('INVALID_INPUT', 'ratchet: header dh must be 32 bytes')
    }
    assertCounter(header.pn, 'header pn')
    assertCounter(header.n, 'header n')
    if (this.#dhRemote === null || !constantTimeEqual(header.dh, this.#dhRemote)) {
      // Close the old receive chain first: cache keys up to the peer's
      // previous send-chain length so late messages from it still open.
      this.#recvChain?.skipThrough(header.pn)
      this.#prevSendCount = this.#sendChain?.counter ?? 0
      this.#dhRemote = header.dh.slice()
      // Receive half of the step.
      const dhRecv = this.#dh.shared(this.#dhSelf.secret, this.#dhRemote)
      const recvStep = rootStep(this.#rootKey, dhRecv)
      zeroize(dhRecv, this.#rootKey)
      this.#rootKey = recvStep.rootKey
      this.#recvChain?.dispose()
      this.#recvChain = new SymmetricRatchet(recvStep.chainKey, this.#window)
      // Rotate our own pair, then derive the new send chain from the new root.
      zeroize(this.#dhSelf.secret)
      this.#dhSelf = this.#dh.generate()
      const dhSend = this.#dh.shared(this.#dhSelf.secret, this.#dhRemote)
      const sendStep = rootStep(this.#rootKey, dhSend)
      zeroize(dhSend, this.#rootKey)
      this.#rootKey = sendStep.rootKey
      this.#sendChain?.dispose()
      this.#sendChain = new SymmetricRatchet(sendStep.chainKey, this.#window)
    }
    if (!this.#recvChain) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'ratchet: receive chain missing after header processing')
    }
    return this.#recvChain.takeKeyFor(header.n)
  }

  /** Adversarial-header probe: true when `header` names an unseen DH key. */
  expectRemoteRotation(header: RatchetHeader): boolean {
    if (!header || !(header.dh instanceof Uint8Array) || header.dh.length !== KEY_BYTES) {
      throw new SelfImpulseError('INVALID_INPUT', 'ratchet: header dh must be 32 bytes')
    }
    return this.#dhRemote === null || !constantTimeEqual(header.dh, this.#dhRemote)
  }

  /** Sealed-state export (hex fields). Skipped keys are not included. */
  snapshot(): RatchetStateSnapshot {
    return {
      rootKey: toHex(this.#rootKey),
      dhSelfSecret: toHex(this.#dhSelf.secret),
      dhSelfPublic: toHex(this.#dhSelf.public),
      dhRemote: this.#dhRemote === null ? null : toHex(this.#dhRemote),
      sendChainKey: this.#sendChain === null ? null : toHex(this.#sendChain.exportChainKey()),
      sendCounter: this.#sendChain?.exportCounter() ?? 0,
      recvChainKey: this.#recvChain === null ? null : toHex(this.#recvChain.exportChainKey()),
      recvCounter: this.#recvChain?.exportCounter() ?? 0,
      prevSendCount: this.#prevSendCount
    }
  }

  /**
   * Import the half of the persistence round trip. The snapshot holds live
   * secrets: callers seal it at rest. The DH function must be the same family
   * the snapshot was exported from or every later key disagrees.
   */
  static fromSnapshot(snap: RatchetStateSnapshot, dhFunction: DhFunction, window = 64): DhRatchet {
    const bytes32 = (name: string, hex: string | null): Uint8Array => {
      if (typeof hex !== 'string' || hex.length === 0) {
        throw new SelfImpulseError('INVALID_INPUT', `ratchet: snapshot field ${name} missing`)
      }
      let value: Uint8Array
      try {
        value = fromHex(hex)
      } catch (cause) {
        throw new SelfImpulseError('INVALID_INPUT', `ratchet: snapshot field ${name} is not valid hex`, { cause })
      }
      if (value.length !== KEY_BYTES) {
        throw new SelfImpulseError('INVALID_INPUT', `ratchet: snapshot field ${name} must be 32 bytes`)
      }
      return value
    }
    const counter = (name: string, value: number): number => {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new SelfImpulseError('INVALID_INPUT', `ratchet: snapshot field ${name} is not a valid counter`)
      }
      return value
    }
    const root = bytes32('rootKey', snap?.rootKey ?? null)
    const selfPublic = bytes32('dhSelfPublic', snap?.dhSelfPublic ?? null)
    const selfSecret = bytes32('dhSelfSecret', snap?.dhSelfSecret ?? null)
    const remote = typeof snap?.dhRemote === 'string' ? bytes32('dhRemote', snap.dhRemote) : null
    const ratchet = new DhRatchet(root, dhFunction, { public: selfPublic, secret: selfSecret }, remote, window)
    if (typeof snap?.sendChainKey === 'string') {
      const chain = new SymmetricRatchet(bytes32('sendChainKey', snap.sendChainKey), window)
      chain.importState(bytes32('sendChainKey', snap.sendChainKey), counter('sendCounter', snap.sendCounter))
      ratchet.#sendChain = chain
    }
    if (typeof snap?.recvChainKey === 'string') {
      const chain = new SymmetricRatchet(bytes32('recvChainKey', snap.recvChainKey), window)
      chain.importState(bytes32('recvChainKey', snap.recvChainKey), counter('recvCounter', snap.recvCounter))
      ratchet.#recvChain = chain
    }
    ratchet.#prevSendCount = counter('prevSendCount', snap?.prevSendCount ?? 0)
    return ratchet
  }

  /** Wipe root key, own DH secret and every chain key. */
  dispose(): void {
    zeroize(this.#rootKey, this.#dhSelf.secret)
    this.#sendChain?.dispose()
    this.#recvChain?.dispose()
  }

  private requireRemote(): Uint8Array {
    if (this.#dhRemote === null) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'ratchet: remote DH key unknown')
    }
    return this.#dhRemote
  }
}
