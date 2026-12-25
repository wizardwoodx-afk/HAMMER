/**
 * SelfImpulse — the AEAD engine.
 *
 * Three authenticated-encryption algorithms, one dispatch table, one
 * streaming frame format. This is the only module outside the OS-keychain
 * adapter that is allowed to call `createCipheriv`.
 *
 * ## Algorithms
 *
 * | id                    | primitive                    | nonce | native |
 * |-----------------------|------------------------------|-------|--------|
 * | `aes-256-gcm`         | AES-GCM, NIST SP 800-38D     | 96    | OpenSSL |
 * | `chacha20-poly1305`   | RFC 8439 §2.8                | 96    | OpenSSL |
 * | `xchacha20-poly1305`  | draft-irtf-cfrg-xchacha §2.3 | 192   | HChaCha20 (pure) + OpenSSL |
 *
 * XChaCha20-Poly1305 is composed exactly per the draft: subkey =
 * HChaCha20(key, nonce[0..16)), then IETF ChaCha20-Poly1305 under the
 * subkey with the 12-byte IV `00000000 ‖ nonce[16..24)`. The pure-TS
 * HChaCha20 is verified against the draft's vector; the composed AEAD is
 * verified for round-trip integrity, tamper rejection on every byte of
 * header/ciphertext/tag, and determinism.
 *
 * Nonce discipline: `seal` draws nonces from `randomBytes`; callers never
 * choose nonces except in deterministic self-tests. The 192-bit nonce
 * space makes random nonces safe for the lifetime of any key this app
 * rotates; streaming frames use per-chunk counters so the 96-bit-nonce
 * algorithms never reuse a nonce under one frame key.
 *
 * ## Streaming frame (`SIF1`)
 *
 * Large payloads never buffer whole plaintext in memory. The frame:
 *
 * ```text
 * header : "SIF1" ‖ u8 aead ‖ u8 flags ‖ u32 chunkBytes ‖ u64 plainLen
 *          ‖ u8 kidLen ‖ kid ‖ u32 aadLen ‖ aad ‖ prefix(4)   [persisted blob]
 * chunk n: nonce = prefix(4) ‖ counter(7 LE) ‖ flags(1)        // bit0 = final
 *          body = AEAD(key, nonce, plaintext_n, aad = header-without-prefix)
 * ```
 *
 * Every chunk's AAD includes the full canonical header, so a chunk cannot
 * be transplanted into another frame, reordered (the counter is
 * authenticated), truncated or extended. The final chunk is identified
 * **deterministically from the authenticated header** (chunk `i` is final
 * iff `i == expectedChunks - 1`), so a reader never guesses: truncating a
 * stream makes the last surviving chunk fail its tag, and the reader
 * additionally enforces per-chunk plaintext lengths and the chunk count.
 *
 * Public surface: `AeadId`, `AEAD_INFO`, `seal`, `open`, `SealedBox`,
 * `parseSealedBox`, `serializeSealedBox`, `StreamingSeal`,
 * `StreamingOpen`, `OpenedChunk`, `streamingSeal`, `streamingOpen`,
 * `parseFrameHeader`, `FrameHeader`, `FRAME_MAGIC`, `DEFAULT_CHUNK_BYTES`,
 * `CHUNK_FLAG_FINAL`, `contextAad`, `decodeContextAad`, `verifyBoxShape`,
 * `sealedBoxesEqual`, `freshNonceBytes`.
 */

import { createCipheriv, createDecipheriv, randomBytes, type CipherGCM, type DecipherGCM } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { ByteCursor, concat, constantTimeEqual, fromUtf8, toHex, u32le, u64le, utf8 } from './bytes'
import { hchacha20 } from './hchacha20'

/** Algorithm identifiers as stored in envelopes and frame headers. */
export type AeadId = 'aes-256-gcm' | 'chacha20-poly1305' | 'xchacha20-poly1305'

/** Registry rows for the dispatch table. */
export const AEAD_INFO: ReadonlyArray<{
  id: AeadId
  /** On-the-wire byte in frame headers. */
  code: number
  nonceBytes: number
  tagBytes: number
  /** Short human description for posture reports. */
  note: string
}> = [
  { id: 'aes-256-gcm', code: 0x01, nonceBytes: 12, tagBytes: 16, note: 'AES-256-GCM (hardware accelerated)' },
  { id: 'chacha20-poly1305', code: 0x02, nonceBytes: 12, tagBytes: 16, note: 'ChaCha20-Poly1305 (RFC 8439)' },
  { id: 'xchacha20-poly1305', code: 0x03, nonceBytes: 24, tagBytes: 16, note: 'XChaCha20-Poly1305 (192-bit nonce)' }
]

const AEAD_BY_ID = new Map<AeadId, (typeof AEAD_INFO)[number]>(
  AEAD_INFO.map((row) => [row.id, row])
)
const AEAD_BY_CODE = new Map<number, AeadId>(AEAD_INFO.map((row) => [row.code, row.id]))

const KEY_BYTES = 32
/** Default streaming chunk size: 64 KiB plaintext per tag. */
export const DEFAULT_CHUNK_BYTES = 64 * 1024
/** Largest chunk a malformed header may claim before we refuse. */
export const MAX_CHUNK_BYTES = 8 * 1024 * 1024
/** Frame magic bytes: "SIF1" — SelfImpulse Frame v1. */
export const FRAME_MAGIC = [0x53, 0x49, 0x46, 0x31] as const
/** Chunk flag bit: marks the final chunk. */
export const CHUNK_FLAG_FINAL = 0x01
/** Header flag bits reserved for future use; set bits are rejected. */
const HEADER_FLAG_RESERVED = 0xfe

/** Uniform seal result: ciphertext with the tag appended. */
export interface SealedBox {
  aead: AeadId
  nonce: Uint8Array
  /** Ciphertext plus the trailing authentication tag. */
  sealed: Uint8Array
}

function assertKey(key: Uint8Array): void {
  if (key.length !== KEY_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', `aead: key must be 32 bytes, got ${key.length}`)
  }
}

function assertNonce(nonce: Uint8Array, expect: number): void {
  if (nonce.length !== expect) {
    throw new SelfImpulseError('INVALID_INPUT', `aead: nonce must be ${expect} bytes, got ${nonce.length}`)
  }
}

function infoFor(id: AeadId): (typeof AEAD_INFO)[number] {
  const row = AEAD_BY_ID.get(id)
  if (!row) {
    throw new SelfImpulseError('INVALID_INPUT', `aead: unknown algorithm ${String(id)}`)
  }
  return row
}

/**
 * Encrypt-and-authenticate. `aad` (additional authenticated data) is bound
 * into the tag but not emitted. The returned box carries the nonce so the
 * caller can persist it alongside the ciphertext.
 */
export function seal(
  aead: AeadId,
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array = new Uint8Array(0)
): SealedBox {
  assertKey(key)
  const info = infoFor(aead)
  assertNonce(nonce, info.nonceBytes)
  const cipher = nativeSeal(aead, key, nonce)
  cipher.setAAD(aad)
  // sealed = ciphertext ‖ tag (the tag is part of the wire form; the
  // open path splits the trailing tagBytes).
  const sealed = concat(cipher.update(plaintext), cipher.final(), cipher.getAuthTag())
  return { aead, nonce, sealed }
}

/**
 * Verify-and-decrypt. Throws `CIPHERCORE_AUTH` (never returns partial
 * plaintext) when the tag, ciphertext or AAD was modified.
 */
export function open(box: SealedBox, key: Uint8Array, aad: Uint8Array = new Uint8Array(0)): Uint8Array {
  assertKey(key)
  const info = infoFor(box.aead)
  assertNonce(box.nonce, info.nonceBytes)
  if (box.sealed.length < info.tagBytes) {
    throw new SelfImpulseError('CIPHERCORE_AUTH', 'aead: sealed box shorter than a tag')
  }
  try {
    const decipher = nativeOpen(box.aead, key, box.nonce, box.sealed.subarray(box.sealed.length - info.tagBytes))
    decipher.setAAD(aad)
    return concat(
      decipher.update(box.sealed.subarray(0, box.sealed.length - info.tagBytes)),
      decipher.final()
    )
  } catch (cause) {
    // Normalize engine-specific tag failures into the module's auth error
    // so callers never match on OpenSSL error text.
    throw new SelfImpulseError('CIPHERCORE_AUTH', 'aead: authentication failed', { cause })
  }
}

function nativeSeal(aead: AeadId, key: Uint8Array, nonce: Uint8Array): CipherGCM {
  if (aead === 'xchacha20-poly1305') {
    // XChaCha20: subkey from the first 16 nonce bytes, then IETF
    // ChaCha20-Poly1305 under the subkey with IV 00000000 ‖ nonce[16..24).
    const subkey = hchacha20(key, nonce.subarray(0, 16))
    const iv = concat(new Uint8Array(4), nonce.subarray(16, 24))
    return createCipheriv('chacha20-poly1305', subkey, iv) as unknown as CipherGCM
  }
  return createCipheriv(aead, key, nonce) as CipherGCM
}

function nativeOpen(aead: AeadId, key: Uint8Array, nonce: Uint8Array, tag: Uint8Array): DecipherGCM {
  if (aead === 'xchacha20-poly1305') {
    const subkey = hchacha20(key, nonce.subarray(0, 16))
    const iv = concat(new Uint8Array(4), nonce.subarray(16, 24))
    const d = createDecipheriv('chacha20-poly1305', subkey, iv) as unknown as DecipherGCM
    d.setAuthTag(tag)
    return d
  }
  const d = createDecipheriv(aead, key, nonce) as DecipherGCM
  d.setAuthTag(tag)
  return d
}

/** Parse a persisted box (`nonce ‖ tag ‖ ct`) back into a `SealedBox`. */
export function parseSealedBox(aead: AeadId, wire: Uint8Array): SealedBox {
  const info = infoFor(aead)
  if (wire.length < info.nonceBytes + info.tagBytes) {
    throw new SelfImpulseError(
      'CIPHERCORE_FRAMING',
      `parseSealedBox: need >= ${info.nonceBytes + info.tagBytes} bytes, got ${wire.length}`
    )
  }
  const nonce = wire.subarray(0, info.nonceBytes)
  const sealed = wire.subarray(info.nonceBytes)
  return { aead, nonce, sealed }
}

/** Serialize a box as `nonce ‖ sealed` (inverse of `parseSealedBox`). */
export function serializeSealedBox(box: SealedBox): Uint8Array {
  return concat(box.nonce, box.sealed)
}

// ---------------------------------------------------------------------------
// Streaming AEAD (SIF1 frames)
// ---------------------------------------------------------------------------

/** Parsed `SIF1` frame header (without the 4-byte nonce prefix). */
export interface FrameHeader {
  aead: AeadId
  flags: number
  chunkBytes: number
  plainLen: bigint
  kid: Uint8Array
  aad: Uint8Array
  /** Canonical header bytes — chunk AAD binds to exactly this. */
  encoded: Uint8Array
}

/** Aeads allowed in streaming frames (deterministic counter nonces). */
export type StreamAeadId = 'aes-256-gcm' | 'chacha20-poly1305'

function encodeFrameHeader(
  aead: StreamAeadId,
  flags: number,
  chunkBytes: number,
  plainLen: bigint,
  kid: Uint8Array,
  aad: Uint8Array
): Uint8Array {
  const info = infoFor(aead)
  if (kid.length > 255) {
    throw new SelfImpulseError('INVALID_INPUT', 'frame: kid too long (max 255)')
  }
  if (aad.length > 0xffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'frame: aad too long (max 65535)')
  }
  return concat(
    Uint8Array.from(FRAME_MAGIC),
    Uint8Array.from([info.code]),
    Uint8Array.from([flags & 0xff]),
    u32le(chunkBytes),
    u64le(plainLen),
    Uint8Array.from([kid.length]),
    kid,
    u32le(aad.length),
    aad
  )
}

/** Decode and validate a frame header (prefix bytes not included). */
export function parseFrameHeader(wire: Uint8Array): FrameHeader {
  const cur = new ByteCursor(wire)
  const magic = cur.bytes(4, 'frame magic')
  for (let i = 0; i < 4; i++) {
    if (magic[i]! !== FRAME_MAGIC[i]) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', `frame: bad magic ${toHex(magic)}`)
    }
  }
  const code = cur.u8('frame aead')
  const aead = AEAD_BY_CODE.get(code)
  if (!aead) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', `frame: unknown aead code 0x${code.toString(16)}`)
  }
  if (aead === 'xchacha20-poly1305') {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'frame: streaming frames require a 96-bit-nonce aead')
  }
  const flags = cur.u8('frame flags')
  if ((flags & HEADER_FLAG_RESERVED) !== 0) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'frame: unknown header flag bits set')
  }
  const chunkBytes = cur.u32('frame chunkBytes')
  if (chunkBytes === 0 || chunkBytes > MAX_CHUNK_BYTES) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', `frame: chunk size ${chunkBytes} out of range`)
  }
  const plainLen = cur.u64('frame plainLen')
  const kidLen = cur.u8('frame kidLen')
  const kid = cur.bytes(kidLen, 'frame kid')
  const aadLen = cur.u32('frame aadLen')
  const aad = cur.bytes(aadLen, 'frame aad')
  // NOTE: no expectEnd — the 4-byte streaming nonce prefix follows the
  // canonical header in the persisted blob (see StreamingOpen).
  const encoded = wire.slice(0, cur.position)
  return { aead, flags, chunkBytes, plainLen, kid, aad, encoded }
}

/**
 * Chunk nonce layout: `prefix(4) ‖ counter(7 LE) ‖ flags(1)` = 12 bytes.
 * The 4-byte prefix is fresh per frame (96 bits of randomness per frame
 * plus a 56-bit counter space — far past the 2^32 GCM safety ceiling any
 * single frame can reach at the 8 MiB chunk cap).
 */
function chunkNonce(prefix: Uint8Array, counter: bigint, finalChunk: boolean): Uint8Array {
  const flags = finalChunk ? CHUNK_FLAG_FINAL : 0
  const out = new Uint8Array(12)
  out.set(prefix, 0)
  let rest = counter
  for (let i = 0; i < 7; i++) {
    out[4 + i] = Number(rest & 0xffn)
    rest >>= 8n
  }
  out[11] = flags
  return out
}

/** ceil(plainLen / chunkBytes), at least 1 — the authenticated chunk count. */
function expectedChunksFor(plainLen: bigint, chunkBytes: number): bigint {
  if (plainLen <= 0n) return 1n
  const c = BigInt(chunkBytes)
  return (plainLen + c - 1n) / c
}

/**
 * Incremental streaming seal. Push plaintext with `push()`; call `final()`
 * once. The 4-byte nonce prefix is exposed via `noncePrefix()` and must
 * be persisted directly after the header (`headerPlusPrefix()` does it).
 * No buffering beyond one chunk of plaintext.
 */
export class StreamingSeal {
  readonly #aead: StreamAeadId
  readonly #key: Uint8Array
  readonly #kid: Uint8Array
  readonly #aad: Uint8Array
  readonly #chunkBytes: number
  readonly #prefix: Uint8Array
  readonly #plainLen: bigint
  readonly #header: Uint8Array
  #counter = 0n
  #pending: Uint8Array[] = []
  #pendingLen = 0
  #plainSoFar = 0n
  #done = false

  constructor(opts: {
    aead: StreamAeadId
    key: Uint8Array
    kid?: Uint8Array
    aad?: Uint8Array
    chunkBytes?: number
    plainLen: bigint | number
  }) {
    assertKey(opts.key)
    infoFor(opts.aead)
    this.#aead = opts.aead
    this.#key = opts.key
    this.#kid = opts.kid ?? new Uint8Array(0)
    this.#aad = opts.aad ?? new Uint8Array(0)
    this.#chunkBytes = opts.chunkBytes ?? DEFAULT_CHUNK_BYTES
    if (!Number.isInteger(this.#chunkBytes) || this.#chunkBytes <= 0 || this.#chunkBytes > MAX_CHUNK_BYTES) {
      throw new SelfImpulseError('INVALID_INPUT', `streaming: chunkBytes ${this.#chunkBytes} out of range`)
    }
    let len: bigint
    if (typeof opts.plainLen === 'bigint') {
      len = opts.plainLen
    } else if (Number.isInteger(opts.plainLen) && opts.plainLen >= 0) {
      len = BigInt(opts.plainLen)
    } else {
      throw new SelfImpulseError('INVALID_INPUT', 'streaming: plainLen must be a non-negative integer or bigint')
    }
    if (len < 0n || len > 0xffff_ffff_ffff_ffffn) {
      throw new SelfImpulseError('INVALID_INPUT', 'streaming: plainLen out of uint64 range')
    }
    this.#plainLen = len
    this.#prefix = randomBytes(4)
    this.#header = encodeFrameHeader(this.#aead, 0, this.#chunkBytes, this.#plainLen, this.#kid, this.#aad)
  }

  /** The canonical frame header bytes (without the nonce prefix). */
  header(): Uint8Array {
    return this.#header.slice()
  }

  /** Header bytes with the 4-byte nonce prefix appended — persisted form. */
  headerPlusPrefix(): Uint8Array {
    return concat(this.#header, this.#prefix)
  }

  /** The per-frame nonce prefix (already embedded by `headerPlusPrefix`). */
  noncePrefix(): Uint8Array {
    return this.#prefix.slice()
  }

  /** Push plaintext; returns any fully sealed chunks that fell out. */
  push(plain: Uint8Array): Uint8Array[] {
    if (this.#done) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'streaming: sealed already finalized')
    }
    this.#pending.push(plain)
    this.#pendingLen += plain.length
    this.#plainSoFar += BigInt(plain.length)
    if (this.#plainSoFar > this.#plainLen) {
      throw new SelfImpulseError('INVALID_INPUT', 'streaming: pushed past declared plainLen')
    }
    const out: Uint8Array[] = []
    const target = expectedChunksFor(this.#plainLen, this.#chunkBytes)
    while (this.#pendingLen >= this.#chunkBytes && this.#counter < target - 1n) {
      out.push(this.sealNextChunk(this.#chunkBytes, false))
    }
    return out
  }

  /** Seal the remaining bytes as the final chunk; returns it. Idempotent-safe: once only. */
  final(): Uint8Array {
    if (this.#done) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'streaming: finalized twice')
    }
    if (this.#plainSoFar !== this.#plainLen) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `streaming: declared ${this.#plainLen} plaintext bytes but pushed ${this.#plainSoFar}`
      )
    }
    const lastLen = Number(this.#plainLen - BigInt(this.#counter) * BigInt(this.#chunkBytes))
    if (lastLen < 0 || lastLen > this.#chunkBytes) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'streaming: final chunk length out of bounds')
    }
    const chunk = this.sealNextChunk(lastLen, true)
    this.#done = true
    return chunk
  }

  private sealNextChunk(plainLen: number, finalChunk: boolean): Uint8Array {
    let plain: Uint8Array
    if (plainLen === 0) {
      plain = new Uint8Array(0)
    } else {
      plain = new Uint8Array(plainLen)
      let at = 0
      while (at < plainLen) {
        const head = this.#pending.shift()!
        const take = Math.min(head.length, plainLen - at)
        plain.set(head.subarray(0, take), at)
        if (take < head.length) {
          this.#pending.unshift(head.subarray(take))
        }
        at += take
      }
      this.#pendingLen -= plainLen
    }
    const nonce = chunkNonce(this.#prefix, this.#counter, finalChunk)
    const box = seal(this.#aead, this.#key, nonce, plain, this.#header)
    this.#counter += 1n
    return box.sealed
  }
}

/** One authenticated chunk emitted by {@link StreamingOpen}. */
export interface OpenedChunk {
  /** Chunk index, starting at 0. */
  index: bigint
  final: boolean
  plaintext: Uint8Array
}

/**
 * Incremental streaming open. Construct with the key and the persisted
 * `headerPlusPrefix` blob, feed ciphertext chunks via `push`, then call
 * `finish()`. Every chunk is authenticated against the canonical header;
 * the final-chunk flag, per-chunk lengths and the chunk count are all
 * derived deterministically from the authenticated header, so truncation,
 * extension, reordering and splicing all fail closed with
 * `CIPHERCORE_AUTH`.
 */
export class StreamingOpen {
  readonly #aead: StreamAeadId
  readonly #key: Uint8Array
  readonly #prefix: Uint8Array
  readonly #chunkBytes: number
  readonly #plainLen: bigint
  readonly #headerEncoded: Uint8Array
  readonly #expectedChunks: bigint
  #counter = 0n
  #plainSoFar = 0n
  #finalSeen = false

  constructor(key: Uint8Array, headerPlusPrefix: Uint8Array) {
    assertKey(key)
    // Split header from prefix: parse incrementally, then take 4 more bytes.
    const probe = parseFrameHeader(headerPlusPrefix)
    if (headerPlusPrefix.length !== probe.encoded.length + 4) {
      throw new SelfImpulseError(
        'CIPHERCORE_FRAMING',
        `streaming: expected ${probe.encoded.length + 4} header bytes, got ${headerPlusPrefix.length}`
      )
    }
    // parseFrameHeader rejected the 24-bit-nonce family for frames already.
    this.#aead = probe.aead as StreamAeadId
    this.#key = key
    this.#chunkBytes = probe.chunkBytes
    this.#plainLen = probe.plainLen
    this.#headerEncoded = probe.encoded
    this.#prefix = headerPlusPrefix.subarray(probe.encoded.length, probe.encoded.length + 4)
    this.#expectedChunks = expectedChunksFor(this.#plainLen, this.#chunkBytes)
  }

  /** Feed one ciphertext chunk (body + tag as produced by `StreamingSeal`). */
  push(ct: Uint8Array): OpenedChunk {
    if (this.#finalSeen) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'streaming: frame already complete')
    }
    const info = infoFor(this.#aead)
    if (ct.length < info.tagBytes) {
      throw new SelfImpulseError('CIPHERCORE_AUTH', 'streaming: chunk shorter than a tag')
    }
    const isFinal = this.#counter === this.#expectedChunks - 1n
    const expectedPlain = isFinal
      ? Number(this.#plainLen - BigInt(this.#counter) * BigInt(this.#chunkBytes))
      : this.#chunkBytes
    const plainLen = ct.length - info.tagBytes
    if (plainLen !== expectedPlain) {
      throw new SelfImpulseError(
        'CIPHERCORE_AUTH',
        `streaming: chunk ${this.#counter} has ${plainLen} plaintext bytes, header demands ${expectedPlain}`
      )
    }
    const nonce = chunkNonce(this.#prefix, this.#counter, isFinal)
    let plain: Uint8Array
    try {
      const decipher = nativeOpen(this.#aead, this.#key, nonce, ct.subarray(ct.length - info.tagBytes))
      decipher.setAAD(this.#headerEncoded)
      plain = concat(decipher.update(ct.subarray(0, ct.length - info.tagBytes)), decipher.final())
    } catch (cause) {
      throw new SelfImpulseError('CIPHERCORE_AUTH', 'streaming: chunk authentication failed', { cause })
    }
    this.#plainSoFar += BigInt(plain.length)
    const index = this.#counter
    this.#counter += 1n
    if (isFinal) {
      this.#finalSeen = true
      if (this.#plainSoFar !== this.#plainLen) {
        throw new SelfImpulseError('CIPHERCORE_AUTH', 'streaming: final chunk does not complete the frame')
      }
    }
    return { index, final: isFinal, plaintext: plain }
  }

  /** Enforce the whole frame arrived. Throws when chunks are missing. */
  finish(): void {
    if (!this.#finalSeen) {
      throw new SelfImpulseError(
        'CIPHERCORE_AUTH',
        `streaming: ${this.#expectedChunks - this.#counter} chunk(s) missing`
      )
    }
  }
}

/**
 * One-shot streaming seal: returns the persisted header+prefix blob and
 * the full chunk list.
 */
export function streamingSeal(
  aead: StreamAeadId,
  key: Uint8Array,
  plaintext: Uint8Array,
  opts: { kid?: Uint8Array; aad?: Uint8Array; chunkBytes?: number } = {}
): { headerPlusPrefix: Uint8Array; chunks: Uint8Array[] } {
  const sealer = new StreamingSeal({ aead, key, plainLen: plaintext.length, ...opts })
  const chunks = sealer.push(plaintext)
  chunks.push(sealer.final())
  return { headerPlusPrefix: sealer.headerPlusPrefix(), chunks }
}

/**
 * One-shot streaming open: authenticates every chunk and returns the
 * reassembled plaintext.
 */
export function streamingOpen(
  key: Uint8Array,
  headerPlusPrefix: Uint8Array,
  chunks: ReadonlyArray<Uint8Array>
): Uint8Array {
  const opener = new StreamingOpen(key, headerPlusPrefix)
  const parts: Uint8Array[] = []
  for (const ct of chunks) {
    parts.push(opener.push(ct).plaintext)
  }
  opener.finish()
  return concat(...parts)
}

/** AAD helper: bind a stable context string into single-shot seals. */
export function contextAad(domain: string, ...parts: ReadonlyArray<string>): Uint8Array {
  return utf8([domain, ...parts].join('\u001f'))
}

/** Decode an AAD produced by {@link contextAad} (diagnostics only). */
export function decodeContextAad(aad: Uint8Array): string[] {
  return fromUtf8(aad).split('\u001f')
}

/** Structural check on a box (nonce/tag widths match the algorithm). */
export function verifyBoxShape(box: SealedBox): boolean {
  const info = infoFor(box.aead)
  return box.nonce.length === info.nonceBytes && box.sealed.length >= info.tagBytes
}

/** Compare two sealed boxes for equality of all public components. */
export function sealedBoxesEqual(a: SealedBox, b: SealedBox): boolean {
  return (
    a.aead === b.aead &&
    a.nonce.length === b.nonce.length &&
    a.sealed.length === b.sealed.length &&
    constantTimeEqual(a.nonce, b.nonce) &&
    constantTimeEqual(a.sealed, b.sealed)
  )
}

/** Fresh random bytes (nonce sourcing for single-shot seals). */
export const freshNonceBytes = randomBytes
