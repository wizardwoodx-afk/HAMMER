/**
 * SelfImpulse protocol layer — secure session over an established handshake.
 *
 * A session takes the {@link SessionMaterial} of a completed handshake and
 * provides datagram-style authenticated encryption on top of ciphercore's
 * AEAD engine:
 *
 * - **Per-frame AEAD.** XChaCha20-Poly1305 with a 24-byte nonce derived as
 *   `nonceBase XOR u64be(sequence)` in the last eight bytes. One monotonic u64
 *   sequence counter per sending direction makes every nonce unique for the
 *   life of the session without coordination.
 * - **Anti-replay windows.** Each receiving direction owns a
 *   {@link ReplayWindow}. A frame is authenticated FIRST and only then is its
 *   sequence recorded, so forged frames cannot poison the window. Duplicate,
 *   stale and over-the-horizon sequences are rejected with
 *   `CIPHERCORE_AUTH`; out-of-order delivery inside the window is fine.
 * - **Rekey.** After a frame or time budget (automatic) or on demand, the
 *   send direction derives fresh keys from an HKDF chain and announces the
 *   rotation in a `rekey` frame sealed under the OLD key. The receiver
 *   verifies a domain-separated confirmation of the derived key before
 *   swapping, then wipes the old key. Old-epoch frames can never decrypt
 *   afterwards: forward secrecy is observable on the wire.
 * - **Close.** A sealed teardown frame, then every key buffer the session
 *   holds is wiped.
 *
 * Sealed frame body: `[epoch:4][seq:8][ciphertext || tag]`. The AAD binds
 * `[kind:1][flags:1][epoch:4][seq:8]`, so a frame cannot be transplanted into
 * another kind, flag set or epoch.
 *
 * The clock is injectable; every operation is deterministic given the inputs.
 */

import { SelfImpulseError } from '@shared/sovereign'
import {
  concat,
  constantTimeEqual,
  hkdfSha256,
  openAead,
  sealAead,
  utf8,
  zeroize,
  type AeadId
} from '../ciphercore'
import {
  DEFAULT_MAX_FRAME_BYTES,
  FRAME_HEADER_LEN,
  FrameFlag,
  FrameKind,
  PartAssembler,
  decodeFrame,
  decodePart,
  encodeFrame,
  encodePart,
  splitPayload
} from './frame'
import { domainDigest } from './hash'
import type { SessionMaterial } from './handshake'
import { ReplayWindow } from './replay'
import { readU32be, readU64be, u32be, u64be, u8 } from './wire'

/** AEAD used for every session frame. */
export const SESSION_AEAD: AeadId = 'xchacha20-poly1305'

/** `[epoch:4][seq:8]` prefix of every sealed frame body. */
export const SESSION_SEQ_HEADER_LEN = 12

/** Per-frame overhead: sequence header + AEAD tag + frame header + part header. */
export const SESSION_FRAME_OVERHEAD = SESSION_SEQ_HEADER_LEN + 16 + FRAME_HEADER_LEN + 8

/** Default maximum plaintext bytes per data frame before splitting. */
export const DEFAULT_MAX_PLAINTEXT_CHUNK = 256 * 1024

/** Default automatic rekey trigger: sealed frames. */
export const DEFAULT_REKEY_AFTER_FRAMES = 1024

/** Default automatic rekey trigger: elapsed milliseconds. */
export const DEFAULT_REKEY_AFTER_MS = 10 * 60_000

/** Teardown reasons carried in a close frame. */
export const CLOSE_REASON_NORMAL = 0
export const CLOSE_REASON_ERROR = 1
export const CLOSE_REASON_REKEY_FAILED = 2

/** Smallest frame-size policy a session can operate with. */
export const MIN_SESSION_FRAME_BYTES = FRAME_HEADER_LEN + SESSION_SEQ_HEADER_LEN + 16 + 8 + 1

export interface SessionOptions {
  /** Frame-size policy. Default 1 MiB. */
  readonly maxFrameBytes?: number
  /** Max plaintext bytes per data frame before splitting. Default 256 KiB. */
  readonly maxPlaintextChunk?: number
  /** Anti-replay window width. Default 64. */
  readonly replayWindow?: number
  /** Automatic rekey after this many sealed frames (0 disables). */
  readonly rekeyAfterFrames?: number
  /** Automatic rekey after this much wall time in ms (0 disables). */
  readonly rekeyAfterMs?: number
  /** Max in-flight split messages in the receive assembler. Default 64. */
  readonly maxPendingParts?: number
  /** Injectable clock. Default `Date.now`. */
  readonly now?: () => number
}

/** What one received frame turned into. */
export type SessionEvent =
  /** A complete application message (possibly reassembled from parts). */
  | { readonly kind: 'data'; readonly payload: Uint8Array }
  /** A multiplex control body. */
  | { readonly kind: 'control'; readonly payload: Uint8Array }
  /** A keepalive payload. */
  | { readonly kind: 'heartbeat'; readonly payload: Uint8Array }
  /** The peer announced a key rotation for its send direction. */
  | { readonly kind: 'rekey'; readonly epoch: number }
  /** The peer closed the session; our key material is wiped. */
  | { readonly kind: 'close'; readonly reason: number }
  /** A split-message part was buffered; nothing complete yet. */
  | { readonly kind: 'pending' }

/** One step of the session key-evolution chain. */
export interface RekeyChain {
  readonly nextKey: Uint8Array
  readonly nextNonceBase: Uint8Array
  readonly confirmation: Uint8Array
}

/**
 * Derive one rekey step from the current direction key: HKDF over the key,
 * bound to the next epoch and the session id. Exported for tests to
 * cross-validate against direct ciphercore KDF calls.
 */
export function deriveRekeyChain(
  currentKey: Uint8Array,
  nextEpoch: number,
  sessionId: Uint8Array
): RekeyChain {
  if (!(currentKey instanceof Uint8Array) || currentKey.length !== 32) {
    throw new SelfImpulseError('INVALID_INPUT', 'deriveRekeyChain: current key must be 32 bytes')
  }
  if (!Number.isInteger(nextEpoch) || nextEpoch < 1 || nextEpoch > 0xffff_ffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'deriveRekeyChain: next epoch must be a positive u32')
  }
  if (!(sessionId instanceof Uint8Array) || sessionId.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'deriveRekeyChain: session id required')
  }
  const okm = hkdfSha256(
    currentKey,
    utf8('selfimpulse/protocol/rekey/salt/v1'),
    concat(u32be(nextEpoch), sessionId),
    56
  )
  const nextKey = okm.slice(0, 32)
  const nextNonceBase = okm.slice(32, 56)
  const confirmation = domainDigest(
    'selfimpulse/protocol/rekey/confirm/v1',
    nextKey,
    nextNonceBase,
    u32be(nextEpoch)
  )
  zeroize(okm)
  return { nextKey, nextNonceBase, confirmation }
}

/** nonce = base XOR u64be(sequence) in the last eight bytes. */
function nonceFor(base: Uint8Array, sequence: bigint): Uint8Array {
  const nonce = base.slice()
  const encoded = u64be(sequence)
  for (let i = 0; i < 8; i++) nonce[nonce.length - 8 + i] ^= encoded[i]!
  return nonce
}

/** AAD binding kind, flags, epoch and sequence into the authentication. */
function frameAad(kind: number, flags: number, epoch: number, sequence: bigint): Uint8Array {
  return concat(u8(kind), u8(flags), u32be(epoch), u64be(sequence))
}

function allZero(...buffers: ReadonlyArray<Uint8Array>): boolean {
  for (const buffer of buffers) {
    for (let i = 0; i < buffer.length; i++) {
      if (buffer[i] !== 0) return false
    }
  }
  return true
}

const SESSION_KINDS: ReadonlySet<number> = new Set([
  FrameKind.data,
  FrameKind.control,
  FrameKind.heartbeat,
  FrameKind.rekey,
  FrameKind.close
])

/**
 * Established secure session: one send direction and one receive direction,
 * each with its own epoch, sequence space and (for receive) replay window.
 */
export class SecureSession {
  #sendKey: Uint8Array
  #recvKey: Uint8Array
  #sendNonceBase: Uint8Array
  #recvNonceBase: Uint8Array
  readonly #sessionId: Uint8Array
  readonly #expiresAt: number

  #sendEpoch = 0
  #recvEpoch = 0
  #sendSeq = 0n
  #framesSinceRekey = 0
  #lastRekeyAt: number
  #messageCounter = 0
  #state: 'open' | 'closed' = 'open'

  readonly #recvWindow: ReplayWindow
  readonly #assembler: PartAssembler
  readonly #maxFrameBytes: number
  readonly #chunkMax: number
  readonly #rekeyAfterFrames: number
  readonly #rekeyAfterMs: number
  readonly #now: () => number

  constructor(material: SessionMaterial, opts: SessionOptions = {}) {
    if (!(material.sendKey instanceof Uint8Array) || material.sendKey.length !== 32) {
      throw new SelfImpulseError('INVALID_INPUT', 'SecureSession: send key must be 32 bytes')
    }
    if (!(material.recvKey instanceof Uint8Array) || material.recvKey.length !== 32) {
      throw new SelfImpulseError('INVALID_INPUT', 'SecureSession: receive key must be 32 bytes')
    }
    if (material.sendNonceBase.length !== 24 || material.recvNonceBase.length !== 24) {
      throw new SelfImpulseError('INVALID_INPUT', 'SecureSession: nonce bases must be 24 bytes')
    }
    if (!(material.sessionId instanceof Uint8Array) || material.sessionId.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'SecureSession: session id required')
    }
    this.#sendKey = material.sendKey.slice()
    this.#recvKey = material.recvKey.slice()
    this.#sendNonceBase = material.sendNonceBase.slice()
    this.#recvNonceBase = material.recvNonceBase.slice()
    this.#sessionId = material.sessionId.slice()
    this.#expiresAt = material.expiresAt

    this.#maxFrameBytes = opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES
    if (!Number.isSafeInteger(this.#maxFrameBytes) || this.#maxFrameBytes < MIN_SESSION_FRAME_BYTES) {
      throw new SelfImpulseError('INVALID_INPUT', 'SecureSession: maxFrameBytes out of range', {
        details: { maxFrameBytes: this.#maxFrameBytes, min: MIN_SESSION_FRAME_BYTES }
      })
    }
    const capacity = this.#maxFrameBytes - FRAME_HEADER_LEN - SESSION_SEQ_HEADER_LEN - 16 - 8
    const requested = opts.maxPlaintextChunk ?? DEFAULT_MAX_PLAINTEXT_CHUNK
    if (!Number.isSafeInteger(requested) || requested < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'SecureSession: maxPlaintextChunk must be positive')
    }
    this.#chunkMax = Math.max(1, Math.min(requested, capacity))

    this.#rekeyAfterFrames = opts.rekeyAfterFrames ?? DEFAULT_REKEY_AFTER_FRAMES
    this.#rekeyAfterMs = opts.rekeyAfterMs ?? DEFAULT_REKEY_AFTER_MS
    if (!Number.isSafeInteger(this.#rekeyAfterFrames) || this.#rekeyAfterFrames < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'SecureSession: rekeyAfterFrames must be a non-negative integer')
    }
    if (!Number.isSafeInteger(this.#rekeyAfterMs) || this.#rekeyAfterMs < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'SecureSession: rekeyAfterMs must be a non-negative integer')
    }
    this.#now = opts.now ?? Date.now
    this.#lastRekeyAt = this.#now()
    this.#recvWindow = new ReplayWindow(opts.replayWindow)
    this.#assembler = new PartAssembler(opts.maxPendingParts)
  }

  // -----------------------------------------------------------------------
  // Send side
  // -----------------------------------------------------------------------

  /**
   * Encrypt an application payload into one or more data frames. When a rekey
   * is due, the rekey announcement is the first returned frame. Transmit the
   * frames in order.
   */
  send(payload: Uint8Array, opts: { urgent?: boolean } = {}): Uint8Array[] {
    this.#assertOpen()
    const frames: Uint8Array[] = []
    if (this.#rekeyDue()) frames.push(this.rekey())
    const parts = splitPayload(payload, this.#chunkMax)
    const messageId = this.#messageCounter
    this.#messageCounter = (this.#messageCounter + 1) >>> 0
    const flags = opts.urgent ? FrameFlag.urgent : 0
    for (let index = 0; index < parts.length; index++) {
      const part = encodePart({ messageId, index, count: parts.length }, parts[index]!)
      frames.push(this.#seal(FrameKind.data, part, flags))
    }
    return frames
  }

  /** Seal one multiplex control body into a control frame. */
  sendControl(body: Uint8Array): Uint8Array {
    this.#assertOpen()
    return this.#seal(FrameKind.control, body, 0)
  }

  /** Seal one keepalive payload into a heartbeat frame. */
  sendHeartbeat(payload: Uint8Array): Uint8Array {
    this.#assertOpen()
    return this.#seal(FrameKind.heartbeat, payload, 0)
  }

  /**
   * Rotate the send direction now: derive the next key chain, announce it in
   * a rekey frame sealed under the current key, then wipe the old key. The
   * peer rotates its receive chain when it processes the announcement.
   */
  rekey(): Uint8Array {
    this.#assertOpen()
    const nextEpoch = this.#sendEpoch + 1
    const chain = deriveRekeyChain(this.#sendKey, nextEpoch, this.#sessionId)
    const frame = this.#seal(FrameKind.rekey, chain.confirmation, 0)
    zeroize(this.#sendKey, this.#sendNonceBase)
    this.#sendKey = chain.nextKey
    this.#sendNonceBase = chain.nextNonceBase
    this.#sendEpoch = nextEpoch
    this.#framesSinceRekey = 0
    this.#lastRekeyAt = this.#now()
    return frame
  }

  /**
   * Seal a teardown frame, then wipe every key buffer. The session is
   * unusable afterwards.
   */
  close(reason: number = CLOSE_REASON_NORMAL): Uint8Array {
    this.#assertOpen()
    if (!Number.isSafeInteger(reason) || reason < 0 || reason > 0xff) {
      throw new SelfImpulseError('INVALID_INPUT', 'SecureSession: close reason must be a u8')
    }
    const frame = this.#seal(FrameKind.close, u8(reason), 0)
    this.#wipeKeys()
    this.#state = 'closed'
    return frame
  }

  // -----------------------------------------------------------------------
  // Receive side
  // -----------------------------------------------------------------------

  /**
   * Process exactly one sealed session frame. Throws typed errors for
   * replays, stale epochs and forgeries; returns `pending` while a split
   * message is incomplete.
   */
  processFrame(frame: Uint8Array): SessionEvent {
    this.#assertOpen()
    const decoded = decodeFrame(frame, { maxFrameBytes: this.#maxFrameBytes })
    if (!SESSION_KINDS.has(decoded.kind)) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'frame kind is not valid inside an established session', {
        details: { kind: decoded.kind }
      })
    }
    if (decoded.payload.length < SESSION_SEQ_HEADER_LEN) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'session frame sequence header truncated', {
        details: { available: decoded.payload.length, needed: SESSION_SEQ_HEADER_LEN }
      })
    }
    const epoch = readU32be(decoded.payload, 0)
    const sequence = readU64be(decoded.payload, 4)

    // Replay verdict BEFORE any state change: the window is only updated
    // after the frame authenticates below.
    const verdict = this.#recvWindow.inspect(sequence)
    if (verdict !== 'fresh') {
      throw new SelfImpulseError('CIPHERCORE_AUTH', 'frame sequence rejected by the anti-replay window', {
        details: { sequence: sequence.toString(), verdict }
      })
    }
    if (epoch !== this.#recvEpoch) {
      // Old keys are gone (wiped at rotation): this is the observable
      // forward-secrecy boundary, so it is an auth failure, never a retry.
      throw new SelfImpulseError('CIPHERCORE_AUTH', 'frame epoch does not match the current receive epoch', {
        details: { expected: this.#recvEpoch, received: epoch }
      })
    }
    const nonce = nonceFor(this.#recvNonceBase, sequence)
    const aad = frameAad(decoded.kind, decoded.flags, epoch, sequence)
    let plaintext: Uint8Array
    try {
      plaintext = openAead(
        { aead: SESSION_AEAD, nonce, sealed: decoded.payload.subarray(SESSION_SEQ_HEADER_LEN) },
        this.#recvKey,
        aad
      )
    } catch (cause) {
      throw new SelfImpulseError('CIPHERCORE_AUTH', 'session frame failed authentication', {
        details: { kind: decoded.kind },
        cause
      })
    }
    // Authenticated: record the sequence so it can never be accepted again.
    this.#recvWindow.accept(sequence)

    switch (decoded.kind) {
      case FrameKind.data: {
        const part = decodePart(plaintext)
        const message = this.#assembler.push(part.header, part.chunk)
        return message === null ? { kind: 'pending' } : { kind: 'data', payload: message }
      }
      case FrameKind.control:
        return { kind: 'control', payload: plaintext }
      case FrameKind.heartbeat:
        return { kind: 'heartbeat', payload: plaintext }
      case FrameKind.rekey: {
        const nextEpoch = this.#recvEpoch + 1
        const chain = deriveRekeyChain(this.#recvKey, nextEpoch, this.#sessionId)
        if (plaintext.length !== chain.confirmation.length || !constantTimeEqual(plaintext, chain.confirmation)) {
          throw new SelfImpulseError('CIPHERCORE_AUTH', 'rekey confirmation mismatch — refusing the key rotation', {
            details: { epoch: nextEpoch }
          })
        }
        zeroize(this.#recvKey, this.#recvNonceBase)
        this.#recvKey = chain.nextKey
        this.#recvNonceBase = chain.nextNonceBase
        this.#recvEpoch = nextEpoch
        return { kind: 'rekey', epoch: nextEpoch }
      }
      case FrameKind.close: {
        const reason = plaintext.length > 0 ? plaintext[0]! : CLOSE_REASON_NORMAL
        this.#wipeKeys()
        this.#state = 'closed'
        return { kind: 'close', reason }
      }
      /* istanbul ignore next -- unreachable: SESSION_KINDS gates the switch */
      default:
        throw new SelfImpulseError('CIPHERCORE_FRAMING', 'unhandled session frame kind', {
          details: { kind: decoded.kind }
        })
    }
  }

  // -----------------------------------------------------------------------
  // Introspection
  // -----------------------------------------------------------------------

  /** Session id as lowercase hex. */
  sessionIdHex(): string {
    return Buffer.from(this.#sessionId).toString('hex')
  }

  /** Current send epoch (0 before any rotation). */
  sendEpoch(): number {
    return this.#sendEpoch
  }

  /** Current receive epoch (0 before any rotation). */
  recvEpoch(): number {
    return this.#recvEpoch
  }

  /** Whether the session was closed (locally or by the peer). */
  isClosed(): boolean {
    return this.#state === 'closed'
  }

  /** True once every key buffer the session holds has been zeroed. */
  keyMaterialWiped(): boolean {
    return allZero(this.#sendKey, this.#recvKey, this.#sendNonceBase, this.#recvNonceBase)
  }

  /** Absolute expiry on the session clock. */
  expiresAt(): number {
    return this.#expiresAt
  }

  /** Sealed frames since the last send-direction rekey. */
  framesSinceRekey(): number {
    return this.#framesSinceRekey
  }

  /** Highest sequence accepted by the receive window, or null. */
  highestReceivedSequence(): bigint | null {
    return this.#recvWindow.highest()
  }

  // -----------------------------------------------------------------------
  // Internals
  // -----------------------------------------------------------------------

  #seal(kind: number, plaintext: Uint8Array, flags: number): Uint8Array {
    const sequence = ++this.#sendSeq
    const nonce = nonceFor(this.#sendNonceBase, sequence)
    const aad = frameAad(kind, flags, this.#sendEpoch, sequence)
    const box = sealAead(SESSION_AEAD, this.#sendKey, nonce, plaintext, aad)
    const body = concat(u32be(this.#sendEpoch), u64be(sequence), box.sealed)
    this.#framesSinceRekey++
    return encodeFrame(kind, body, { flags, maxFrameBytes: this.#maxFrameBytes })
  }

  #rekeyDue(): boolean {
    if (this.#rekeyAfterFrames > 0 && this.#framesSinceRekey >= this.#rekeyAfterFrames) return true
    if (this.#rekeyAfterMs > 0 && this.#now() - this.#lastRekeyAt >= this.#rekeyAfterMs) return true
    return false
  }

  #assertOpen(): void {
    if (this.#state === 'closed') {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'session is closed')
    }
    if (this.#now() > this.#expiresAt) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'session TTL exceeded', {
        details: { expiresAt: this.#expiresAt }
      })
    }
  }

  #wipeKeys(): void {
    zeroize(this.#sendKey, this.#recvKey, this.#sendNonceBase, this.#recvNonceBase)
  }
}
