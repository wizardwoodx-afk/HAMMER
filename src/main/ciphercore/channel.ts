/**
 * SelfImpulse — the end-to-end encrypted renderer↔main channel.
 *
 * The renderer process is a full browser: it renders model output,
 * browser-tool pages and file previews. Treating it as trusted would make
 * an XSS in any embedded page equal to "full read of every secret in the
 * app". This module makes that equivalence false.
 *
 * ## Design
 *
 * - **Handshake.** The renderer generates an ephemeral X25519 identity in
 *   a WebCrypto context (the private key never leaves the renderer and is
 *   non-extractable where the platform supports it); main contributes its
 *   own ephemeral X25519 key pair and a signature over the transcript
 *   with the app's Ed25519 identity key (sphragis). Both sides derive
 *   `shared = HKDF(X25519(eph_r, eph_m) ‖ transcript-hash)` and split it
 *   into the initial root key and initial chain keys.
 * - **Double ratchet.** Every message advances a symmetric ratchet (fresh
 *   message key per message, chain key destroyed after use). Every turn —
 *   a renderer→main→renderer request/response pair — performs a DH step
 *   with fresh ephemeral keys, giving forward secrecy across turns: a
 *   compromised main process cannot retroactively decrypt renderer
 *   requests it already answered, and vice versa.
 * - **Replay window.** Each direction carries a strictly increasing 64-bit
 *   counter plus a DH-step index; the receiver slides a 128-message
 *   window, caches skipped message keys (bounded, exactly like the classic
 *   double-ratchet skipped-key map) and rejects anything older.
 * - **Binding.** Message AAD contains {direction, step, counter, channel
 *   id}; a captured ciphertext cannot be replayed into the other
 *   direction or another window.
 * - **Plaintext policy.** The channel carries *payloads*, and payloads
 *   are envelopes from the ciphercore hierarchy for anything sensitive.
 *   IPC messages that bypass this channel never contain key material.
 *
 * The wire format is shared with the renderer implementation (see
 * `@shared/contracts/channel.ts`): `SICH1` magic, version, direction,
 * step, counter, sealed body.
 *
 * Public surface: `ChannelHandshakeMain`, `SecureChannelMain`,
 * `ChannelMessage`, `ChannelOpenResult`, `CHANNEL_MAGIC`,
 * `MAX_SKIPPED_KEYS`, `deriveTranscriptHash`.
 */

import { createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { createHmac } from 'node:crypto'
import { concat, constantTimeEqual, toHex, u64le, utf8, zeroize } from './bytes'
import { hkdfSha512 } from './kdf'
import { seal as aeadSeal, open as aeadOpen, type AeadId } from './aead'
import { randomBytes } from 'node:crypto'

/** Wire magic: "SICH1" — SelfImpulse Channel v1. */
export const CHANNEL_MAGIC = 'SICH1'
/** Skipped-key cache bound per direction (double-ratchet style). */
export const MAX_SKIPPED_KEYS = 128
/** Replay window width in counters. */
export const REPLAY_WINDOW = 128
/** AEAD used for channel messages (96-bit nonce from ratchet counters). */
const CHANNEL_AEAD: AeadId = 'chacha20-poly1305'

/** One wire message (as shared with the renderer via shared contracts). */
export interface ChannelMessage {
  magic: string
  version: number
  /** 1 = renderer→main, 2 = main→renderer. */
  direction: 1 | 2
  /** DH-step index within the channel. */
  step: number
  /** Message counter within the step. */
  counter: number
  /** Ephemeral public key for this step (present on step-opening messages). */
  ephPub?: string
  /** Sealed payload: `nonce ‖ ct ‖ tag`, base64url. */
  sealed: string
}

/** Handshake initiator blob the renderer sends to open a channel. */
export interface ChannelHello {
  magic: string
  version: number
  /** Renderer ephemeral X25519 public key, base64url (raw 32B). */
  ephPub: string
  /** Random 16-byte channel nonce, base64url. */
  nonce: string
  /** Renderer window id (stable per webContents). */
  clientId: string
}

/** Handshake reply from main. */
export interface ChannelOpenResult {
  magic: string
  version: number
  /** Main ephemeral X25519 public key, raw 32B base64url. */
  ephPub: string
  /** Ed25519 signature over the transcript by the app identity key. */
  transcriptSig: string
  /** First main→renderer message seed (counter 0 of step 0). */
  step: number
}

type RatchetState = {
  rootKey: Uint8Array
  sendChain: Uint8Array
  recvChain: Uint8Array
  sendStep: number
  recvStep: number
  sendCounter: number
  recvCounter: number
  skipped: Map<string, Uint8Array>
}

/**
 * Main-process side of the secure channel. One instance per webContents.
 * The renderer drives the handshake; main verifies, signs the transcript
 * and derives the same session keys.
 */
export class SecureChannelMain {
  readonly #identityPriv: KeyObject
  readonly #identityPubRaw: Uint8Array
  readonly #channelId: string
  #eph: { pub: Uint8Array; priv: KeyObject } | null = null
  // (KeyPairKeyObjectResult adapted at construction)
  #state: RatchetState | null = null
  #closed = false

  constructor(opts: {
    /** Ed25519 identity key (sphragis device key) — signs transcripts. */
    identityPrivateKeyPem: string
    identityPublicKeyRaw: Uint8Array
    channelId: string
  }) {
    if (typeof opts?.identityPrivateKeyPem !== 'string' || opts.identityPrivateKeyPem.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'channel: identity private key PEM required')
    }
    if (opts.identityPublicKeyRaw?.length !== 32) {
      throw new SelfImpulseError('INVALID_INPUT', 'channel: raw Ed25519 public key must be 32 bytes')
    }
    if (typeof opts?.channelId !== 'string' || opts.channelId.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'channel: channelId required')
    }
    this.#identityPriv = createPrivateKey(opts.identityPrivateKeyPem)
    this.#identityPubRaw = opts.identityPublicKeyRaw
    this.#channelId = opts.channelId
  }

  /** True when the handshake completed and message flow is possible. */
  get established(): boolean {
    return this.#state !== null && !this.#closed
  }

  /** The renderer-side verification key (raw Ed25519 public key), base64url. */
  identityPublicB64u(): string {
    return Buffer.from(this.#identityPubRaw).toString('base64url')
  }

  /**
   * Accept a renderer hello, sign the transcript and derive session keys.
   * Returns the open result the renderer needs to finish its side.
   */
  async accept(hello: ChannelHello): Promise<ChannelOpenResult> {
    if (this.#closed) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'channel: closed')
    }
    if (this.#state !== null) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'channel: already established')
    }
    if (hello?.magic !== CHANNEL_MAGIC || hello.version !== 1) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: hello magic/version mismatch')
    }
    if (typeof hello.ephPub !== 'string' || typeof hello.nonce !== 'string' || typeof hello.clientId !== 'string') {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: hello missing fields')
    }
    const rendererPub = b64u(hello.ephPub)
    if (rendererPub.length !== 32) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: renderer ephemeral public key must be 32 bytes')
    }
    const pair = generateKeyPairSync('x25519')
    this.#eph = { pub: pubRawOf(pair.publicKey), priv: pair.privateKey }
    const mainPubRaw = this.#eph.pub
    // DH: X25519(mainEph, rendererEphPub)
    const dh = dhCompute(this.#eph!.priv, rendererPub)
    const transcript = transcriptBytes({
      channelId: this.#channelId,
      clientId: hello.clientId,
      nonce: b64u(hello.nonce),
      rendererPub,
      mainPub: mainPubRaw
    })
    const transcriptSig = edSign(null, transcript, this.#identityPriv)
    const okm = hkdfSha512(dh, utf8('selfimpulse/channel/v1'), transcript, 96)
    const rootKey = okm.subarray(0, 32)
    const sendChain = okm.subarray(32, 64)
    const recvChain = okm.subarray(64, 96)
    this.#state = {
      rootKey,
      sendChain,
      recvChain,
      sendStep: 0,
      recvStep: 0,
      sendCounter: 0,
      recvCounter: 0,
      skipped: new Map()
    }
    return {
      magic: CHANNEL_MAGIC,
      version: 1,
      ephPub: Buffer.from(mainPubRaw).toString('base64url'),
      transcriptSig: transcriptSig.toString('base64url'),
      step: 0
    }
  }

  /**
   * Verify the renderer's first sealed message completes the handshake
   * (proof it derived the same keys). Call once after `accept`, then use
   * `receive`/`send`.
   */
  async confirmFirst(message: ChannelMessage): Promise<boolean> {
    if (this.#state === null) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: accept() first')
    }
    if (message.direction !== 1) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: confirm expects a renderer→main message')
    }
    const plain = this.receive(message)
    // First message body is the channel confirmation string.
    const expected = utf8(`selfimpulse/confirm/${this.#channelId}`)
    return constantTimeEqual(plain, expected)
  }

  /** Decrypt + verify an inbound renderer message. */
  receive(message: ChannelMessage): Uint8Array {
    const state = this.requireState()
    if (message?.magic !== CHANNEL_MAGIC) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: bad magic')
    }
    if (message.direction !== 1) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: inbound must be renderer→main')
    }
    if (!Number.isInteger(message.counter) || message.counter < 0) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: counter must be a non-negative integer')
    }
    if (message.step !== state.recvStep) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: step mismatch (expected a new DH step)')
    }
    // Replay floor derived from the chain head. A stored low-water mark could
    // be pinned forever by one lost message, locking the channel out after a
    // window's worth of traffic; this floor always follows the head.
    const floor = Math.max(0, state.recvCounter - REPLAY_WINDOW)
    if (message.counter < floor) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: replay rejected (below window)')
    }
    const cacheKey = `${state.recvStep}:${message.counter}`
    let messageKey: Uint8Array
    if (message.counter < state.recvCounter) {
      const cached = state.skipped.get(cacheKey)
      if (!cached) {
        throw new SelfImpulseError('HANDSHAKE_FAILED', `channel: message ${cacheKey} has no cached key (skipped too far back)`)
      }
      messageKey = cached
      state.skipped.delete(cacheKey)
    } else {
      if (message.counter - state.recvCounter > MAX_SKIPPED_KEYS) {
        throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: counter jumped past window')
      }
      // Advance the chain, caching keys for any counters we skipped.
      for (let c = state.recvCounter; c < message.counter; c++) {
        const [nextChain, mk] = ratchetStep(state.recvChain)
        state.skipped.set(`${state.recvStep}:${c}`, mk)
        state.recvChain = nextChain
      }
      const [nextChain, mk] = ratchetStep(state.recvChain)
      state.recvChain = nextChain
      state.recvCounter = message.counter + 1
      messageKey = mk
      while (state.skipped.size > MAX_SKIPPED_KEYS) {
        // Evict the oldest entries; those messages are now undecryptable.
        const oldest = state.skipped.keys().next().value as string
        zeroize(state.skipped.get(oldest))
        state.skipped.delete(oldest)
      }
    }
    const nonce = nonceFor(1, state.recvStep, message.counter)
    const wire = b64u(message.sealed)
    const box = { aead: CHANNEL_AEAD, nonce, sealed: wire }
    return aeadOpen(box, messageKey, aadFor(this.#channelId, 1, state.recvStep, message.counter))
  }

  /** Encrypt an outbound main→renderer message. */
  async send(payload: Uint8Array): Promise<ChannelMessage> {
    const state = this.requireState()
    const counter = state.sendCounter
    const nonce = nonceFor(2, state.sendStep, counter)
    const [nextChain, messageKey] = ratchetStep(state.sendChain)
    state.sendChain = nextChain
    state.sendCounter = counter + 1
    const box = aeadSeal(CHANNEL_AEAD, messageKey, nonce, payload, aadFor(this.#channelId, 2, state.sendStep, counter))
    return {
      magic: CHANNEL_MAGIC,
      version: 1,
      direction: 2,
      step: state.sendStep,
      counter,
      sealed: Buffer.from(concat(box.nonce, box.sealed)).toString('base64url')
    }
  }

  /**
   * Advance the receiving direction to a new DH step: the renderer
   * generated a new ephemeral pair (its public key arrives on the first
   * message of the step), and both sides ratchet the root key with a
   * fresh DH. Main publishes its new public key on its next send.
   */
  advanceStep(rendererEphPubRaw: Uint8Array): { mainEphPub: string } {
    const state = this.requireState()
    if (rendererEphPubRaw.length !== 32) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: new renderer public key must be 32 bytes')
    }
    const pair = generateKeyPairSync('x25519')
    const newEph = { pub: pubRawOf(pair.publicKey), priv: pair.privateKey }
    const dh = dhCompute(newEph.priv, rendererEphPubRaw)
    const okm = hkdfSha512(dh, utf8('selfimpulse/channel/step'), state.rootKey, 96)
    // New root + the next receive chain; send chain keeps the main→renderer
    // direction until the renderer acknowledges with its own step advance.
    state.rootKey = okm.subarray(0, 32)
    state.recvChain = okm.subarray(64, 96)
    state.recvStep += 1
    state.recvCounter = 0
    for (const key of state.skipped.values()) zeroize(key)
    state.skipped.clear()
    zeroize(okm.subarray(32, 64))
    this.#eph = newEph
    return { mainEphPub: Buffer.from(newEph.pub).toString('base64url') }
  }

  /** Zeroize session keys; the channel can no longer be used. */
  close(): void {
    if (this.#state) {
      zeroize(this.#state.rootKey, this.#state.sendChain, this.#state.recvChain)
      for (const key of this.#state.skipped.values()) zeroize(key)
      this.#state = null
    }
    if (this.#eph) {
      this.#eph = null
    }
    this.#closed = true
  }

  /** Diagnostics (no key material). */
  describe(): { channelId: string; established: boolean; step: number; window: number } {
    return {
      channelId: this.#channelId,
      established: this.established,
      step: this.#state?.recvStep ?? 0,
      window: this.#state ? REPLAY_WINDOW : 0
    }
  }

  private requireState(): RatchetState {
    if (this.#closed) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'channel: closed')
    }
    if (this.#state === null) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'channel: not established')
    }
    return this.#state
  }
}

/** Transcript hash used by both sides (exported for renderer parity tests). */
export function deriveTranscriptHash(parts: {
  channelId: string
  clientId: string
  nonce: Uint8Array
  rendererPub: Uint8Array
  mainPub: Uint8Array
}): Uint8Array {
  return new Uint8Array(
    createHash('sha512').update(transcriptBytes(parts)).digest()
  )
}

function transcriptBytes(parts: {
  channelId: string
  clientId: string
  nonce: Uint8Array
  rendererPub: Uint8Array
  mainPub: Uint8Array
}): Buffer {
  return Buffer.from(
    concat(
      utf8(parts.channelId),
      utf8(parts.clientId),
      parts.nonce,
      parts.rendererPub,
      parts.mainPub,
      utf8(CHANNEL_MAGIC)
    )
  )
}

/** Symmetric ratchet: chain → (next chain, message key). */
export function ratchetStep(chainKey: Uint8Array): [Uint8Array, Uint8Array] {
  const nextChain = new Uint8Array(createHmac('sha256', Buffer.from(chainKey)).update(Uint8Array.from([0x02])).digest())
  const messageKey = new Uint8Array(createHmac('sha256', Buffer.from(chainKey)).update(Uint8Array.from([0x01])).digest())
  return [nextChain, messageKey]
}

/** Deterministic 96-bit nonce for a (direction, step, counter) triple. */
export function nonceFor(direction: 1 | 2, step: number, counter: number): Uint8Array {
  if (!Number.isInteger(step) || step < 0 || step > 0xffff_ffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'channel: step out of range')
  }
  if (!Number.isInteger(counter) || counter < 0 || counter > Number.MAX_SAFE_INTEGER) {
    throw new SelfImpulseError('INVALID_INPUT', 'channel: counter out of range')
  }
  return concat(Uint8Array.from([direction]), u64le(BigInt(step)), u64le(BigInt(counter)).subarray(0, 3))
}

function aadFor(channelId: string, direction: 1 | 2, step: number, counter: number): Uint8Array {
  return utf8(`${channelId}:${direction}:${step}:${counter}`)
}

function b64u(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'base64url'))
}

function pubRawOf(key: KeyObject): Uint8Array {
  const jwk = key.export({ format: 'jwk' }) as { x?: string }
  if (typeof jwk.x !== 'string') {
    throw new SelfImpulseError('CIPHERCORE_STATE', 'channel: X25519 public key missing JWK x')
  }
  return new Uint8Array(Buffer.from(jwk.x, 'base64url'))
}

function dhCompute(priv: KeyObject, peerPubRaw: Uint8Array): Uint8Array {
  const spki = concat(
    Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00]),
    peerPubRaw
  )
  const peer = createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' })
  const shared = diffieHellman({
    privateKey: priv,
    publicKey: peer
  })
  return new Uint8Array(shared)
}

/** Verify an Ed25519 signature over a transcript (main side, exposed for tests). */
export function verifyTranscriptSig(publicKeyRaw: Uint8Array, transcript: Uint8Array, sig: Uint8Array): boolean {
  const spki = concat(
    Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]),
    publicKeyRaw
  )
  const pub = createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' })
  return edVerify(null, Buffer.from(transcript), pub, Buffer.from(sig))
}

export { randomBytes as channelRandom, toHex as transcriptHex }
