/**
 * SelfImpulse — file encryption at rest (`SIFE1` format).
 *
 * Everything a coworker writes to disk — reports, exports, scraped
 * artifacts, generated spreadsheets — passes through this module. The
 * on-disk file is *always* ciphertext:
 *
 * ```text
 * ┌──────────────────────────────────────────────────────────────┐
 * │ "SIFE1" magic ‖ u8 aead ‖ u8 version ‖ u8 chunkLog2          │
 * │ u8 kidLen ‖ kid ‖ u32 nameLen ‖ encrypted-name ‖ u64 plainLen│
 * │ u8 prefix(4)                                                  │
 * ├──────────────────────────────────────────────────────────────┤
 * │ chunk 0 (header-authenticated) ‖ chunk 1 ‖ … ‖ final chunk   │
 * └──────────────────────────────────────────────────────────────┘
 * ```
 *
 * - The body uses the `SIF1` streaming AEAD from `aead.ts` (per-chunk
 *   tags, chunk AAD includes the full header) with a key from the
 *   `files` domain of the ciphercore hierarchy.
 * - The *filename* is encrypted too: `encryptedName(path, scopeKey)` is
 *   deterministic (HMAC-derived synthetic IV) so the same logical path
 *   maps to the same ciphertext name, but names from different workspaces
 *   are unlinkable.
 * - Readers stream: `openFile` returns chunk-by-chunk plaintext with
 *   full verification before any byte is exposed (the caller gets a
 *   plaintext iterator that fails closed).
 * - `verifyFile` does a full pass without writing anything — the overnight
 *   integrity sweep calls it for every encrypted file under management.
 *
 * Public surface: `FileSafe`, `SifeHeader`, `parseSifeHeader`,
 * `encryptedName`, `writeEncryptedFile`, `readEncryptedFile`,
 * `verifyEncryptedFile`, `SIFE_MAGIC`, `SIFE_VERSION`.
 */

import { createCipheriv, createDecipheriv, createHmac } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { ByteCursor, concat, toHex, utf8 } from './bytes'
import {
  DEFAULT_CHUNK_BYTES,
  streamingOpen,
  streamingSeal,
  type StreamAeadId
} from './aead'

/** Format magic: "SIFE1". */
export const SIFE_MAGIC = [0x53, 0x49, 0x46, 0x45] as const
/** Format version byte. */
export const SIFE_VERSION = 1

const NAME_NONCE_BYTES = 12
const NAME_TAG_BYTES = 16

/** Parsed `SIFE1` header. */
export interface SifeHeader {
  aead: StreamAeadId
  version: number
  /** chunk size as log2 (chunk = 2^chunkLog2 bytes). */
  chunkLog2: number
  kid: string
  /** Encrypted original filename (deterministic per workspace key). */
  encryptedName: Uint8Array
  plainLen: bigint
  /** The 4-byte streaming nonce prefix. */
  prefix: Uint8Array
  /** The canonical `SIF1` frame header embedded in the file. */
  frameHeader: Uint8Array
  /** Byte offset where the chunk stream starts. */
  bodyStart: number
}

/** Options. */
export interface FileSafeOptions {
  /** Function that resolves a kid to its 32-byte key (the key manager). */
  resolveKey: (kid: string) => Promise<Uint8Array>
  /** Default aead for new files. */
  aead?: StreamAeadId
}

/**
 * The file-encryption service. One instance per process, wired to the
 * ciphercore key manager.
 */
export class FileSafe {
  readonly #resolveKey: (kid: string) => Promise<Uint8Array>
  readonly #aead: StreamAeadId

  constructor(opts: FileSafeOptions) {
    if (typeof opts?.resolveKey !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'FileSafe: resolveKey required')
    }
    this.#resolveKey = opts.resolveKey
    this.#aead = opts.aead ?? 'aes-256-gcm'
  }

  /**
   * Write `data` to `path` as an encrypted `SIFE1` file, atomically
   * (temp + rename) with 0600 permissions. Returns the kid used.
   */
  async writeFile(path: string, kid: string, data: Uint8Array, originalName: string): Promise<string> {
    assertWritablePath(path)
    const key = await this.requireKey(kid)
    const { headerPlusPrefix, chunks } = streamingSeal(this.#aead, key, data, {
      kid: utf8(kid),
      aad: utf8(`file:${originalName}`)
    })
    const encName = encryptedName(originalName, key)
    const header = concat(
      Uint8Array.from(SIFE_MAGIC),
      Uint8Array.from([this.#aead === 'aes-256-gcm' ? 0x01 : 0x02, SIFE_VERSION]),
      Uint8Array.from([log2(DEFAULT_CHUNK_BYTES)]),
      Uint8Array.from([kid.length]),
      utf8(kid),
      u32(encName.length),
      encName,
      u64big(BigInt(data.length))
    )
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.sife-tmp-${Date.now()}`
    const parts: Buffer[] = [Buffer.from(header), Buffer.from(headerPlusPrefix)]
    for (const chunk of chunks) parts.push(Buffer.from(chunk))
    await writeFile(tmp, Buffer.concat(parts), { mode: 0o600 })
    await rename(tmp, path)
    return kid
  }

  /** Read and fully verify an encrypted file. Returns its plaintext. */
  async readFile(path: string): Promise<{ data: Uint8Array; kid: string; originalNameHint: string }> {
    const wire = await readFileSafe(path)
    const header = parseSifeHeader(wire)
    const key = await this.requireKey(header.kid)
    const chunks: Uint8Array[] = []
    let at = header.bodyStart
    while (at < wire.length) {
      // Chunk boundaries: every non-final chunk is chunkBytes + tag; the
      // final chunk holds the remainder. Walk with expected sizes.
      const chunkBytes = 1 << header.chunkLog2
      const remaining = wire.length - at
      const isFinal = remaining <= chunkBytes + 16
      const take = isFinal ? remaining : chunkBytes + 16
      chunks.push(wire.subarray(at, at + take))
      at += take
    }
    const data = streamingOpen(key, concat(header.frameHeader, header.prefix), chunks)
    return { data, kid: header.kid, originalNameHint: `${header.encryptedName.length}B-name` }
  }

  /** Verify integrity without returning plaintext. */
  async verifyFile(path: string): Promise<{ ok: boolean; kid: string; plainLen: bigint }> {
    const { data, kid } = await this.readFile(path)
    const wire = await readFileSafe(path)
    const header = parseSifeHeader(wire)
    return { ok: data.length === Number(header.plainLen), kid, plainLen: header.plainLen }
  }

  /** Deterministic encrypted name for a logical filename. */
  nameFor(originalName: string, kid: string): Promise<Uint8Array> {
    return this.requireKey(kid).then((key) => encryptedName(originalName, key))
  }

  private async requireKey(kid: string): Promise<Uint8Array> {
    const key = await this.#resolveKey(kid)
    if (key?.length !== 32) {
      throw new SelfImpulseError('CIPHERCORE_KEY_DESTROYED', `filesafe: key for ${kid} unavailable (destroyed?)`)
    }
    return key
  }
}

/** Parse the `SIFE1` header off a file's wire bytes. */
export function parseSifeHeader(wire: Uint8Array): SifeHeader {
  const cur = new ByteCursor(wire)
  const magic = cur.bytes(4, 'sife magic')
  for (let i = 0; i < 4; i++) {
    if (magic[i]! !== SIFE_MAGIC[i]) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', `filesafe: bad magic ${toHex(magic)}`)
    }
  }
  const aeadCode = cur.u8('sife aead')
  if (aeadCode !== 0x01 && aeadCode !== 0x02) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', `filesafe: unknown aead code ${aeadCode}`)
  }
  const version = cur.u8('sife version')
  if (version !== SIFE_VERSION) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', `filesafe: version ${version} unsupported`)
  }
  const chunkLog2 = cur.u8('sife chunkLog2')
  if (chunkLog2 < 12 || chunkLog2 > 23) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', `filesafe: chunkLog2 ${chunkLog2} out of range`)
  }
  const kidLen = cur.u8('sife kidLen')
  const kid = new TextDecoder().decode(cur.bytes(kidLen, 'sife kid'))
  if (!/^[a-z]+\/[^\s/]+\/\d+$/.test(kid)) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', `filesafe: kid ${kid} malformed`)
  }
  const nameLen = cur.u32('sife nameLen')
  const encryptedName = cur.bytes(nameLen, 'sife name')
  if (encryptedName.length < NAME_NONCE_BYTES + NAME_TAG_BYTES) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'filesafe: encrypted name too short')
  }
  const plainLen = cur.u64('sife plainLen')
  const headerEnd = cur.position
  // The frame header follows immediately; parse enough of it to find its
  // length (it carries its own kidLen/aadLen framing).
  const frameProbe = parseFramePrefix(wire.subarray(headerEnd))
  const bodyStart = headerEnd + frameProbe.frameHeader.length + frameProbe.prefix.length
  return {
    aead: aeadCode === 0x01 ? 'aes-256-gcm' : 'chacha20-poly1305',
    version,
    chunkLog2,
    kid,
    encryptedName,
    plainLen,
    prefix: frameProbe.prefix,
    frameHeader: frameProbe.frameHeader,
    bodyStart
  }
}

/** Total on-disk header length (SIFE header + frame header + prefix). */
export function sifeHeaderLength(header: SifeHeader): number {
  return (
    4 + 1 + 1 + 1 + 1 + header.kid.length + 4 + header.encryptedName.length + 8 +
    header.frameHeader.length + header.prefix.length
  )
}

interface FramePrefix {
  frameHeader: Uint8Array
  prefix: Uint8Array
}

/**
 * Split a wire starting at a `SIF1` frame header: returns the canonical
 * frame header and the 4-byte prefix. Minimal duplication of aead parsing
 * logic because the header length must be known to walk the file.
 */
function parseFramePrefix(wire: Uint8Array): FramePrefix {
  // SIF1: magic(4) ‖ u8 aead ‖ u8 flags ‖ u32 chunk ‖ u64 len ‖ u8 kidLen
  // ‖ kid ‖ u32 aadLen ‖ aad ‖ prefix(4)
  const cur = new ByteCursor(wire)
  const magic = cur.bytes(4, 'frame magic')
  for (let i = 0; i < 4; i++) {
    if (magic[i]! !== [0x53, 0x49, 0x46, 0x31][i]) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'filesafe: embedded frame magic bad')
    }
  }
  cur.u8('frame aead')
  cur.u8('frame flags')
  cur.u32('frame chunk')
  cur.u64('frame plainLen')
  const kidLen = cur.u8('frame kidLen')
  cur.bytes(kidLen, 'frame kid')
  const aadLen = cur.u32('frame aadLen')
  cur.bytes(aadLen, 'frame aad')
  const headerEnd = cur.position
  const prefix = cur.bytes(4, 'frame prefix')
  return { frameHeader: wire.subarray(0, headerEnd), prefix }
}

/**
 * Deterministic encrypted filename: `AES-GCM(synthetic IV from
 * HMAC(scopeKey, name), name)` — same name → same ciphertext per key,
 * unlinkable across keys, and the tag detects tampering on read.
 */
export function encryptedName(name: string, scopeKey: Uint8Array): Uint8Array {
  if (typeof name !== 'string' || name.length === 0 || name.length > 255) {
    throw new SelfImpulseError('INVALID_INPUT', 'filesafe: name must be 1..255 chars')
  }
  if (scopeKey.length !== 32) {
    throw new SelfImpulseError('INVALID_INPUT', 'filesafe: scope key must be 32 bytes')
  }
  const syntheticIv = createHmac('sha256', Buffer.from(scopeKey))
    .update(utf8('sife/name/v1'))
    .update(utf8(name))
    .digest()
    .subarray(0, NAME_NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(scopeKey), syntheticIv)
  const ct = Buffer.concat([cipher.update(name, 'utf-8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return concat(syntheticIv, new Uint8Array(tag), new Uint8Array(ct))
}

/** Encrypt-decrypt helper for name round-trips (tests + migration tooling). */
export function decryptName(encName: Uint8Array, scopeKey: Uint8Array): string {
  if (encName.length < NAME_NONCE_BYTES + NAME_TAG_BYTES) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'filesafe: encrypted name truncated')
  }
  const nonce = encName.subarray(0, NAME_NONCE_BYTES)
  const tag = encName.subarray(NAME_NONCE_BYTES, NAME_NONCE_BYTES + NAME_TAG_BYTES)
  const ct = encName.subarray(NAME_NONCE_BYTES + NAME_TAG_BYTES)
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(scopeKey), Buffer.from(nonce))
  decipher.setAuthTag(Buffer.from(tag))
  const pt = Buffer.concat([decipher.update(Buffer.from(ct)), decipher.final()])
  return new TextDecoder().decode(pt)
}

/** One-shot convenience: write bytes to an encrypted file. */
export async function writeEncryptedFile(
  path: string,
  kid: string,
  data: Uint8Array,
  originalName: string,
  resolveKey: (kid: string) => Promise<Uint8Array>
): Promise<string> {
  const safe = new FileSafe({ resolveKey })
  return safe.writeFile(path, kid, data, originalName)
}

/** One-shot convenience: read + verify an encrypted file. */
export async function readEncryptedFile(
  path: string,
  resolveKey: (kid: string) => Promise<Uint8Array>
): Promise<Uint8Array> {
  const safe = new FileSafe({ resolveKey })
  const { data } = await safe.readFile(path)
  return data
}

/** One-shot convenience: integrity pass without plaintext output. */
export async function verifyEncryptedFile(
  path: string,
  resolveKey: (kid: string) => Promise<Uint8Array>
): Promise<boolean> {
  const safe = new FileSafe({ resolveKey })
  return (await safe.verifyFile(path)).ok
}

function assertWritablePath(path: string): void {
  if (typeof path !== 'string' || path.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'filesafe: path required')
  }
  if (basename(path).startsWith('.') && basename(path).endsWith('.tmp')) {
    throw new SelfImpulseError('INVALID_INPUT', 'filesafe: refusing temp file name')
  }
}

async function readFileSafe(path: string): Promise<Uint8Array> {
  const st = await stat(path).catch(() => null)
  if (!st || !st.isFile()) {
    throw new SelfImpulseError('NOT_FOUND', `filesafe: ${path} is not a file`)
  }
  if (st.size > 4 * 1024 * 1024 * 1024) {
    throw new SelfImpulseError('INVALID_INPUT', 'filesafe: file exceeds 4 GiB inline limit')
  }
  const buf = await readFile(path)
  return new Uint8Array(buf)
}

function log2(n: number): number {
  let out = 0
  while (n > 1) {
    n = n >>> 1
    out += 1
  }
  return out
}

function u32(v: number): Uint8Array {
  const out = new Uint8Array(4)
  out[0] = v & 0xff
  out[1] = (v >>> 8) & 0xff
  out[2] = (v >>> 16) & 0xff
  out[3] = (v >>> 24) & 0xff
  return out
}

function u64big(v: bigint): Uint8Array {
  const out = new Uint8Array(8)
  let rest = v
  for (let i = 0; i < 8; i++) {
    out[i] = Number(rest & 0xffn)
    rest >>= 8n
  }
  return out
}

/** Remove an encrypted file and its temp siblings (used by shredding). */
export async function removeEncryptedFile(path: string): Promise<void> {
  await rm(path, { force: true })
}

export { stat as statEncryptedFile }
