/**
 * File Vault - encrypted file and folder storage for the main process.
 *
 * ## Record format
 *
 * Every stored file is one self-describing sealed record (`.sifv`):
 *
 * ```text
 * [magic 'SIFV':4][version:1][flags:1][saltLen:1][salt:16]
 * [keySlotLen:u32le][keySlot][metaLen:u32le][sealedMeta]
 * [SIF1 stream header][nonce prefix:4][authenticated chunks...]
 * ```
 *
 * - The **payload** is sealed with the streaming frame format from
 *   ciphercore: per-chunk AEAD tags over 64 KiB chunks, a canonical header
 *   that every chunk authenticates, and a final chunk derived from the
 *   authenticated plaintext length. Truncation, extension, reordering and
 *   splicing all fail closed.
 * - The **key slot** wraps a fresh random per-record key under a key derived
 *   from the vault key, the record id and the record salt. Rotating the
 *   vault key re-wraps the slot without touching payload bytes; a full
 *   re-encryption mints a new record key instead.
 * - The **sealed metadata** (original name, MIME type, size, sha256) is
 *   encrypted under its own derived key. Nothing but the record id, salt and
 *   framing is visible on disk - folder structure lives only inside sealed
 *   manifests.
 *
 * ## Upload pipeline
 *
 * Filename-only extension gate (before any I/O) -> size/category/chunk/vault-
 * size/rate policy -> magic-byte sniffing -> content threat heuristics ->
 * quarantine gate (consent-token restore) or seal. Every rejection is a
 * typed `FileVaultError`; the scanner never throws on hostile bytes.
 *
 * ## Folder sealing
 *
 * A folder upload becomes N flat, individually keyed records plus one sealed
 * manifest that is the ONLY copy of the tree structure. Unsealing validates
 * every manifest path before writing a byte, verifies each member's size and
 * sha256, and rolls back everything it wrote on failure.
 *
 * Ports (filesystem, clock, randomness) are injected; the Node adapters are
 * provided. No external dependencies beyond zod and the platform crypto.
 */

import * as nodeCrypto from 'node:crypto'
import { chmod, lstat, mkdir, open as fsOpen, readFile, readdir, rename, rm, rmdir, stat } from 'node:fs/promises'
import { basename, dirname, join, posix, resolve, sep } from 'node:path'
import { z } from 'zod'
import { atomicWriteFile } from '../atomic'
import { redactText } from '../security/redaction'
import {
  AEAD_INFO,
  DEFAULT_CHUNK_BYTES,
  MAX_CHUNK_BYTES,
  StreamingOpen,
  StreamingSeal,
  concat,
  constantTimeEqual,
  fromUtf8,
  hkdfSha256,
  openAead as aeadOpen,
  parseFrameHeader,
  parseSealedBox,
  sealAead as aeadSeal,
  serializeSealedBox,
  toHex,
  utf8,
  zeroize
} from '../ciphercore'
import type { StreamAeadId } from '../ciphercore'

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

/** Stable machine codes for every file-vault failure. */
export type FileVaultErrorCode =
  | 'filevault/locked'
  | 'filevault/invalid-argument'
  | 'filevault/limit-exceeded'
  | 'filevault/record-corrupt'
  | 'filevault/scan-threat'
  | 'filevault/quarantined'
  | 'filevault/path-escape'
  | 'filevault/io-failure'

/** Every failure in this module is a typed, JSON-detail-safe error. */
export class FileVaultError extends Error {
  override readonly name: string = 'FileVaultError'
  readonly code: FileVaultErrorCode
  readonly details: Readonly<Record<string, unknown>>

  constructor(code: FileVaultErrorCode, message: string, details: Record<string, unknown> = {}, cause?: unknown) {
    super(`${code}: ${message}`, cause === undefined ? undefined : { cause })
    this.code = code
    this.details = details
  }
}

export function isFileVaultError(value: unknown): value is FileVaultError {
  return value instanceof FileVaultError
}

function corrupt(message: string, details: Record<string, unknown> = {}, cause?: unknown): FileVaultError {
  return new FileVaultError('filevault/record-corrupt', message, details, cause)
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export interface FileVaultClock {
  now(): number
}

export interface FileVaultRandom {
  bytes(length: number): Uint8Array
}

export interface FileVaultEnv {
  readonly clock: FileVaultClock
  readonly random: FileVaultRandom
}

export const systemFileVaultEnv: FileVaultEnv = {
  clock: { now: () => Date.now() },
  random: { bytes: (length) => new Uint8Array(nodeCrypto.randomBytes(length)) }
}

export function resolveFileVaultEnv(env?: Partial<FileVaultEnv>): FileVaultEnv {
  return { clock: env?.clock ?? systemFileVaultEnv.clock, random: env?.random ?? systemFileVaultEnv.random }
}

/** Metadata of one filesystem entry as the vault sees it. */
export interface FileVaultStat {
  readonly size: number
  readonly mode: number
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
}

/**
 * Filesystem seam. Paths are always produced by the vault or the caller's
 * explicit destination. `writeFileAtomic` must replace atomically.
 */
export interface FileVaultIo {
  readFile(path: string): Promise<Uint8Array | null>
  readHead(path: string, maxBytes: number): Promise<Uint8Array>
  writeFileAtomic(path: string, data: Uint8Array): Promise<void>
  stat(path: string): Promise<FileVaultStat | null>
  lstat(path: string): Promise<FileVaultStat | null>
  readdir(path: string): Promise<string[]>
  mkdir(path: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  unlink(path: string): Promise<void>
  rmdir(path: string): Promise<void>
  chmod(path: string, mode: number): Promise<void>
}

function toVaultStat(info: { size: number; mode: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): FileVaultStat {
  return {
    size: info.size,
    mode: info.mode,
    isFile: () => info.isFile(),
    isDirectory: () => info.isDirectory(),
    isSymbolicLink: () => info.isSymbolicLink()
  }
}

/** Node-backed filesystem adapter. */
export function nodeFileVaultIo(): FileVaultIo {
  return {
    async readFile(path) {
      try {
        return new Uint8Array(await readFile(path))
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw new FileVaultError('filevault/io-failure', 'cannot read file', { path }, cause)
      }
    },
    async readHead(path, maxBytes) {
      if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > 16 * 1024 * 1024) {
        throw new FileVaultError('filevault/invalid-argument', 'readHead maxBytes out of range', { maxBytes })
      }
      let handle: Awaited<ReturnType<typeof fsOpen>> | null = null
      try {
        handle = await fsOpen(path, 'r')
        const buffer = new Uint8Array(maxBytes)
        const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0)
        return buffer.subarray(0, bytesRead)
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new FileVaultError('filevault/io-failure', 'source file disappeared', { path }, cause)
        }
        throw new FileVaultError('filevault/io-failure', 'cannot read file head', { path }, cause)
      } finally {
        if (handle) await handle.close()
      }
    },
    async writeFileAtomic(path, data) {
      await atomicWriteFile(path, data)
    },
    async stat(path) {
      try {
        return toVaultStat(await stat(path))
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw new FileVaultError('filevault/io-failure', 'cannot stat', { path }, cause)
      }
    },
    async lstat(path) {
      try {
        return toVaultStat(await lstat(path))
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw new FileVaultError('filevault/io-failure', 'cannot lstat', { path }, cause)
      }
    },
    async readdir(path) {
      try {
        return await readdir(path)
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw new FileVaultError('filevault/io-failure', 'cannot list directory', { path }, cause)
      }
    },
    async mkdir(path) {
      await mkdir(path, { recursive: true })
    },
    async rename(from, to) {
      await rename(from, to)
    },
    async unlink(path) {
      await rm(path, { force: true })
    },
    async rmdir(path) {
      await rmdir(path)
    },
    async chmod(path, mode) {
      await chmod(path, mode)
    }
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function u32le(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new FileVaultError('filevault/invalid-argument', 'u32 out of range', { value })
  }
  return Uint8Array.of(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff)
}

function readU32le(buf: Uint8Array, at: number): number {
  if (at + 4 > buf.length) throw corrupt('u32 read past end', { at, length: buf.length })
  return (buf[at]! | (buf[at + 1]! << 8) | (buf[at + 2]! << 16) | (buf[at + 3]! << 24)) >>> 0
}

function sha256Hex(bytes: Uint8Array): string {
  return nodeCrypto.createHash('sha256').update(bytes).digest('hex')
}

function hkdf32(secret: Uint8Array, label: string, context: string): Uint8Array {
  return hkdfSha256(secret, utf8(`filevault/${label}`), utf8(context), 32)
}

function assertVaultKey(key: Uint8Array): void {
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new FileVaultError('filevault/invalid-argument', 'vault key must be 32 bytes', { actual: key?.length })
  }
}

const RECORD_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

/** Filesystem-safe record ids only. */
export function assertSafeRecordId(recordId: string): void {
  if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) {
    throw new FileVaultError('filevault/invalid-argument', 'record id is not a vault-safe identifier', { recordId })
  }
}

function uuidV7(env: FileVaultEnv): string {
  const out = new Uint8Array(16)
  let ts = BigInt(env.clock.now())
  for (let i = 5; i >= 0; i--) {
    out[i] = Number(ts & 0xffn)
    ts >>= 8n
  }
  out.set(env.random.bytes(10), 6)
  out[6] = (out[6]! & 0x0f) | 0x70
  out[8] = (out[8]! & 0x3f) | 0x80
  const hex = toHex(out)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function randomToken(env: FileVaultEnv, length: number): string {
  return toHex(env.random.bytes(length))
}

// ---------------------------------------------------------------------------
// Magic-byte sniffing (content decides, never the declared name)
// ---------------------------------------------------------------------------

export type SniffCategory =
  | 'image'
  | 'document'
  | 'archive'
  | 'binary'
  | 'executable'
  | 'audio'
  | 'video'
  | 'text'
  | 'font'
  | 'other'

export interface SniffResult {
  /** Best-guess MIME type (never attacker-controlled). */
  readonly mime: string
  /** Canonical extension for the detected type (without the dot). */
  readonly ext: string
  readonly category: SniffCategory
  /** 0..1 - 1.0 = unique full magic, <0.5 = heuristic fallback. */
  readonly confidence: number
  /** Signature ids that fired. */
  readonly matched: readonly string[]
}

/** How many head bytes sniffing consumers should request. */
export const SNIFF_HEAD_BYTES = 512

interface Signature {
  readonly id: string
  readonly mime: string
  readonly ext: string
  readonly category: SniffCategory
  readonly confidence: number
  readonly test: (head: Uint8Array) => boolean
}

function asciiBytes(text: string): number[] {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i) & 0xff)
  return out
}

function bytesAt(head: Uint8Array, offset: number, magic: readonly number[]): boolean {
  if (offset < 0 || head.length < offset + magic.length) return false
  for (let i = 0; i < magic.length; i++) {
    if (head[offset + i] !== magic[i]) return false
  }
  return true
}

function magicOf(m: readonly number[], offset = 0): (head: Uint8Array) => boolean {
  return (head) => bytesAt(head, offset, m)
}

function asciiAt(text: string, offset = 0): (head: Uint8Array) => boolean {
  return magicOf(asciiBytes(text), offset)
}

/** First occurrence of `needle` in `hay` (pure, deterministic). */
export function byteIndexOf(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  if (needle.length === 0 || hay.length < needle.length) return -1
  const first = needle[0]!
  outer: for (let i = Math.max(0, from); i <= hay.length - needle.length; i++) {
    if (hay[i] !== first) continue
    for (let j = 1; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}

function containsAscii(hay: Uint8Array, text: string): boolean {
  return byteIndexOf(hay, Uint8Array.from(asciiBytes(text))) >= 0
}

function containsAsciiCI(hay: Uint8Array, text: string): boolean {
  const needle = text.toLowerCase()
  if (hay.length < needle.length) return false
  outer: for (let i = 0; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (String.fromCharCode(hay[i + j]!).toLowerCase() !== needle[j]) continue outer
    }
    return true
  }
  return false
}

const textDecoder = new TextDecoder()

function riffForm(form: string, mime: string, ext: string, category: SniffCategory): Signature {
  return {
    id: ext,
    mime,
    ext,
    category,
    confidence: 1,
    test: (head) => asciiAt('RIFF')(head) && bytesAt(head, 8, asciiBytes(form))
  }
}

/** Ordered signature table; first match wins, containers refine afterwards. */
const SIGNATURES: readonly Signature[] = [
  { id: 'png', mime: 'image/png', ext: 'png', category: 'image', confidence: 1, test: magicOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { id: 'jpg', mime: 'image/jpeg', ext: 'jpg', category: 'image', confidence: 0.95, test: magicOf([0xff, 0xd8, 0xff]) },
  {
    id: 'gif',
    mime: 'image/gif',
    ext: 'gif',
    category: 'image',
    confidence: 1,
    test: (head) => bytesAt(head, 0, asciiBytes('GIF87a')) || bytesAt(head, 0, asciiBytes('GIF89a'))
  },
  riffForm('WEBP', 'image/webp', 'webp', 'image'),
  { id: 'bmp', mime: 'image/bmp', ext: 'bmp', category: 'image', confidence: 0.6, test: asciiAt('BM') },
  { id: 'ico', mime: 'image/x-icon', ext: 'ico', category: 'image', confidence: 0.7, test: magicOf([0x00, 0x00, 0x01, 0x00]) },
  {
    id: 'tiff',
    mime: 'image/tiff',
    ext: 'tiff',
    category: 'image',
    confidence: 0.9,
    test: (head) => magicOf([0x49, 0x49, 0x2a, 0x00])(head) || magicOf([0x4d, 0x4d, 0x00, 0x2a])(head)
  },
  {
    id: 'svg',
    mime: 'image/svg+xml',
    ext: 'svg',
    category: 'image',
    confidence: 0.9,
    test: (head) => {
      const text = textDecoder.decode(head).trimStart().toLowerCase()
      return (
        text.startsWith('<svg') ||
        text.startsWith('<!doctype svg') ||
        (text.startsWith('<?xml') && containsAsciiCI(head, '<svg'))
      )
    }
  },
  {
    id: 'html',
    mime: 'text/html',
    ext: 'html',
    category: 'text',
    confidence: 0.95,
    test: (head) => {
      const text = textDecoder.decode(head).trimStart().toLowerCase()
      return text.startsWith('<!doctype html') || text.startsWith('<html')
    }
  },
  { id: 'pdf', mime: 'application/pdf', ext: 'pdf', category: 'document', confidence: 1, test: asciiAt('%PDF') },
  { id: 'rtf', mime: 'application/rtf', ext: 'rtf', category: 'document', confidence: 0.9, test: asciiAt('{\\rtf') },
  { id: 'woff2', mime: 'font/woff2', ext: 'woff2', category: 'font', confidence: 1, test: asciiAt('wOF2') },
  { id: 'woff', mime: 'font/woff', ext: 'woff', category: 'font', confidence: 1, test: asciiAt('wOFF') },
  { id: 'otf', mime: 'font/otf', ext: 'otf', category: 'font', confidence: 1, test: asciiAt('OTTO') },
  {
    id: 'ttf',
    mime: 'font/ttf',
    ext: 'ttf',
    category: 'font',
    confidence: 0.8,
    test: magicOf([0x00, 0x01, 0x00, 0x00])
  },
  {
    id: 'ole',
    mime: 'application/x-ole-storage',
    ext: 'ole',
    category: 'document',
    confidence: 0.95,
    test: magicOf([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  },
  { id: 'wasm', mime: 'application/wasm', ext: 'wasm', category: 'binary', confidence: 1, test: magicOf([0x00, 0x61, 0x73, 0x6d]) },
  {
    id: 'sqlite',
    mime: 'application/x-sqlite3',
    ext: 'sqlite',
    category: 'binary',
    confidence: 1,
    test: asciiAt('SQLite format 3\u0000')
  },
  { id: 'elf', mime: 'application/x-elf', ext: 'elf', category: 'executable', confidence: 1, test: magicOf([0x7f, 0x45, 0x4c, 0x46]) },
  {
    id: 'macho',
    mime: 'application/x-mach-binary',
    ext: 'macho',
    category: 'executable',
    confidence: 1,
    test: (head) =>
      bytesAt(head, 0, [0xfe, 0xed, 0xfa, 0xce]) ||
      bytesAt(head, 0, [0xce, 0xfa, 0xed, 0xfe]) ||
      bytesAt(head, 0, [0xfe, 0xed, 0xfa, 0xcf]) ||
      bytesAt(head, 0, [0xcf, 0xfa, 0xed, 0xfe])
  },
  {
    id: 'class-file',
    mime: 'application/x-class-file',
    ext: 'class',
    category: 'executable',
    confidence: 0.85,
    test: magicOf([0xca, 0xfe, 0xba, 0xbe])
  },
  { id: 'dex', mime: 'application/x-dex', ext: 'dex', category: 'executable', confidence: 0.9, test: asciiAt('dex\n035\u0000') },
  {
    id: 'exe',
    mime: 'application/x-executable',
    ext: 'exe',
    category: 'executable',
    confidence: 0.9,
    test: magicOf([0x4d, 0x5a])
  },
  {
    id: 'lnk',
    mime: 'application/x-ms-shortcut',
    ext: 'lnk',
    category: 'executable',
    confidence: 0.9,
    test: magicOf([0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00])
  },
  { id: 'cab', mime: 'application/vnd.ms-cab-compressed', ext: 'cab', category: 'archive', confidence: 1, test: asciiAt('MSCF') },
  { id: 'rar', mime: 'application/vnd.rar', ext: 'rar', category: 'archive', confidence: 1, test: asciiAt('Rar!\u001a\u0007') },
  { id: '7z', mime: 'application/x-7z-compressed', ext: '7z', category: 'archive', confidence: 1, test: magicOf([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) },
  {
    id: 'zip',
    mime: 'application/zip',
    ext: 'zip',
    category: 'archive',
    confidence: 1,
    test: (head) => asciiAt('PK\u0003\u0004')(head) || asciiAt('PK\u0005\u0006')(head) || asciiAt('PK\u0007\u0008')(head)
  },
  { id: 'gzip', mime: 'application/gzip', ext: 'gz', category: 'archive', confidence: 1, test: magicOf([0x1f, 0x8b]) },
  {
    id: 'bzip2',
    mime: 'application/x-bzip2',
    ext: 'bz2',
    category: 'archive',
    confidence: 0.9,
    test: (head) => asciiAt('BZh')(head) && head.length > 3 && head[3]! >= 0x31 && head[3]! <= 0x39
  },
  { id: 'xz', mime: 'application/x-xz', ext: 'xz', category: 'archive', confidence: 1, test: magicOf([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]) },
  { id: 'zstd', mime: 'application/zstd', ext: 'zst', category: 'archive', confidence: 1, test: magicOf([0x28, 0xb5, 0x2f, 0xfd]) },
  { id: 'tar', mime: 'application/x-tar', ext: 'tar', category: 'archive', confidence: 1, test: asciiAt('ustar', 257) },
  {
    id: 'ar',
    mime: 'application/x-archive',
    ext: 'ar',
    category: 'archive',
    confidence: 0.9,
    test: (head) => bytesAt(head, 0, asciiBytes('!<arch>\n')) && !bytesAt(head, 8, asciiBytes('debian'))
  },
  {
    id: 'deb',
    mime: 'application/vnd.debian.binary-package',
    ext: 'deb',
    category: 'archive',
    confidence: 0.95,
    test: (head) => bytesAt(head, 0, asciiBytes('!<arch>\n')) && bytesAt(head, 8, asciiBytes('debian'))
  },
  {
    id: 'iso',
    mime: 'application/x-iso9660-image',
    ext: 'iso',
    category: 'archive',
    confidence: 0.9,
    test: asciiAt('CD001', 0x8001)
  },
  { id: 'mp4', mime: 'video/mp4', ext: 'mp4', category: 'video', confidence: 1, test: asciiAt('ftyp', 4) },
  { id: 'mpeg-ps', mime: 'video/mpeg', ext: 'mpg', category: 'video', confidence: 0.85, test: magicOf([0x00, 0x00, 0x01, 0xba]) },
  riffForm('AVI ', 'video/x-msvideo', 'avi', 'video'),
  {
    id: 'mkv',
    mime: 'video/x-matroska',
    ext: 'mkv',
    category: 'video',
    confidence: 0.8,
    test: (head) => magicOf([0x1a, 0x45, 0xdf, 0xa3])(head) && !containsAscii(head, 'webm')
  },
  {
    id: 'webm',
    mime: 'video/webm',
    ext: 'webm',
    category: 'video',
    confidence: 0.85,
    test: (head) => magicOf([0x1a, 0x45, 0xdf, 0xa3])(head) && containsAscii(head, 'webm')
  },
  { id: 'mp3-id3', mime: 'audio/mpeg', ext: 'mp3', category: 'audio', confidence: 1, test: asciiAt('ID3') },
  {
    id: 'mp3-frame',
    mime: 'audio/mpeg',
    ext: 'mp3',
    category: 'audio',
    confidence: 0.7,
    test: (head) =>
      head.length >= 3 && head[0] === 0xff && (head[1]! & 0xe0) === 0xe0 && ((head[1]! >> 3) & 3) !== 1 && ((head[1]! >> 1) & 3) !== 0
  },
  riffForm('WAVE', 'audio/wav', 'wav', 'audio'),
  { id: 'flac', mime: 'audio/flac', ext: 'flac', category: 'audio', confidence: 1, test: asciiAt('fLaC') },
  { id: 'ogg', mime: 'audio/ogg', ext: 'ogg', category: 'audio', confidence: 1, test: asciiAt('OggS') },
  { id: 'xml', mime: 'application/xml', ext: 'xml', category: 'text', confidence: 0.9, test: asciiAt('<?xml') },
  { id: 'shebang', mime: 'text/x-shellscript', ext: 'sh', category: 'text', confidence: 0.5, test: asciiAt('#!') }
]

interface OoxmlProbe {
  readonly marker: string
  readonly id: string
  readonly mime: string
  readonly category: SniffCategory
  readonly confidence: number
}

const ZIP_FAMILY_PROBES: readonly OoxmlProbe[] = [
  { marker: 'word/', id: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', category: 'document', confidence: 1 },
  { marker: 'xl/', id: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', category: 'document', confidence: 1 },
  { marker: 'ppt/', id: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', category: 'document', confidence: 1 },
  { marker: 'mimetypeapplication/vnd.oasis.opendocument', id: 'odt', mime: 'application/vnd.oasis.opendocument.text', category: 'document', confidence: 1 },
  { marker: 'mimetypeapplication/epub+zip', id: 'epub', mime: 'application/epub+zip', category: 'document', confidence: 1 },
  { marker: 'AndroidManifest.xml', id: 'apk', mime: 'application/vnd.android.package-archive', category: 'executable', confidence: 0.95 },
  { marker: 'META-INF/MANIFEST.MF', id: 'jar', mime: 'application/java-archive', category: 'executable', confidence: 0.95 }
]

function refineZip(head: Uint8Array, base: Signature): Signature {
  for (const probe of ZIP_FAMILY_PROBES) {
    if (containsAscii(head, probe.marker)) {
      return { id: probe.id, mime: probe.mime, ext: probe.id, category: probe.category, confidence: probe.confidence, test: base.test }
    }
  }
  return base
}

function refineMp4(head: Uint8Array, base: Signature): Signature {
  const brand = textDecoder.decode(head.subarray(8, 12))
  if (brand.startsWith('qt')) {
    return { id: 'mov', mime: 'video/quicktime', ext: 'mov', category: 'video', confidence: 1, test: base.test }
  }
  if (brand.startsWith('M4A') || brand.startsWith('M4B')) {
    return { id: 'm4a', mime: 'audio/mp4', ext: 'm4a', category: 'audio', confidence: 1, test: base.test }
  }
  return base
}

function looksLikeText(head: Uint8Array): boolean {
  if (head.length === 0) return false
  for (const byte of head) {
    const printable = byte === 9 || byte === 10 || byte === 13 || (byte >= 0x20 && byte < 0x7f) || byte >= 0x80
    if (!printable) return false
  }
  return true
}

/** Detects the content type from the leading bytes. */
export function sniffType(head: Uint8Array): SniffResult {
  if (!(head instanceof Uint8Array) || head.length === 0) {
    return { mime: 'application/octet-stream', ext: 'bin', category: 'other', confidence: 0.1, matched: [] }
  }
  for (const signature of SIGNATURES) {
    if (!signature.test(head)) continue
    let refined = signature
    if (signature.id === 'zip') refined = refineZip(head, signature)
    else if (signature.id === 'mp4') refined = refineMp4(head, signature)
    let confidence = refined.confidence
    if (refined.id === 'exe' && head.length >= 64) {
      const peOffset = head[0x3c]! | (head[0x3d]! << 8) | (head[0x3e]! << 16) | (head[0x3f]! << 24)
      if (peOffset >= 0 && peOffset + 4 <= head.length && bytesAt(head, peOffset, asciiBytes('PE\u0000\u0000'))) {
        confidence = 1
      }
    }
    return { mime: refined.mime, ext: refined.ext, category: refined.category, confidence, matched: [refined.id] }
  }
  if (looksLikeText(head)) {
    return { mime: 'text/plain', ext: 'txt', category: 'text', confidence: 0.35, matched: ['text-heuristic'] }
  }
  return { mime: 'application/octet-stream', ext: 'bin', category: 'other', confidence: 0.1, matched: [] }
}

/** Extension -> acceptable sniffed categories; anything else contradicts. */
const EXT_CATEGORIES: Readonly<Record<string, readonly SniffCategory[]>> = {
  png: ['image'], jpg: ['image'], jpeg: ['image'], gif: ['image'], webp: ['image'], bmp: ['image'], ico: ['image'], svg: ['image'], tif: ['image'], tiff: ['image'],
  pdf: ['document'], doc: ['document', 'binary'], docx: ['document', 'archive'], dot: ['document'], dotx: ['document', 'archive'],
  xls: ['document', 'binary'], xlsx: ['document', 'archive'], xlt: ['document'], xltx: ['document', 'archive'],
  ppt: ['document', 'binary'], pptx: ['document', 'archive'], pot: ['document'], potx: ['document', 'archive'],
  odt: ['document', 'archive'], ods: ['document', 'archive'], odp: ['document', 'archive'], rtf: ['document', 'text'],
  txt: ['document', 'text'], md: ['document', 'text'], csv: ['document', 'text'], json: ['document', 'text'], epub: ['document', 'archive'],
  html: ['text'], htm: ['text'], xml: ['text'], yaml: ['text'], yml: ['text'], js: ['text'], mjs: ['text'], ts: ['text'], css: ['text'], ini: ['text'], conf: ['text'], log: ['text'], tsv: ['text'],
  zip: ['archive'], '7z': ['archive'], rar: ['archive'], tar: ['archive'], gz: ['archive'], tgz: ['archive'], bz2: ['archive'], xz: ['archive'], zst: ['archive'], cab: ['archive'], iso: ['archive'], ar: ['archive'], deb: ['archive'], rpm: ['archive'],
  exe: ['executable'], dll: ['executable'], scr: ['executable'], com: ['executable'], cpl: ['executable'],
  msi: ['executable', 'archive'], bat: ['text', 'executable'], cmd: ['text', 'executable'], ps1: ['text', 'executable'], vbs: ['text', 'executable'], hta: ['text', 'executable'],
  jar: ['executable', 'archive'], apk: ['executable', 'archive'], class: ['executable'], dex: ['executable'], elf: ['executable'], so: ['executable'], dylib: ['executable'], lnk: ['executable'], wasm: ['binary', 'executable'], sh: ['text', 'executable'],
  mp3: ['audio'], wav: ['audio'], ogg: ['audio'], flac: ['audio'], m4a: ['audio'], aac: ['audio'],
  mp4: ['video'], mov: ['video', 'audio'], avi: ['video'], mkv: ['video'], webm: ['video', 'audio'], mpg: ['video'], mpeg: ['video'], m4v: ['video'],
  ttf: ['font'], otf: ['font'], woff: ['font'], woff2: ['font'],
  sqlite: ['binary'], db: ['binary'], bin: ['binary', 'other']
}

/** Extracts the declared extension (lowercased, no dot) from a file name. */
export function extractExtension(name: string): string | null {
  if (typeof name !== 'string' || name.length === 0) return null
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return null
  const ext = base.slice(dot + 1).toLowerCase()
  if (ext.length === 0 || ext.length > 16 || !/^[a-z0-9]+$/.test(ext)) return null
  return ext
}

export function expectedCategoriesFor(ext: string): readonly SniffCategory[] | null {
  return EXT_CATEGORIES[ext] ?? null
}

export interface ExtensionMismatch {
  readonly mismatch: boolean
  readonly declaredExt: string | null
  readonly expectedCategories: readonly SniffCategory[] | null
  readonly sniffedCategory: SniffCategory
  readonly reason?: string
}

/** Cross-checks a declared filename against the sniffed content. */
export function checkExtensionMismatch(declaredName: string, sniffed: SniffResult): ExtensionMismatch {
  const declaredExt = extractExtension(declaredName)
  if (declaredExt === null) {
    return { mismatch: false, declaredExt: null, expectedCategories: null, sniffedCategory: sniffed.category }
  }
  const expected = expectedCategoriesFor(declaredExt)
  if (expected === null) {
    return { mismatch: false, declaredExt, expectedCategories: null, sniffedCategory: sniffed.category }
  }
  if (expected.includes(sniffed.category)) {
    return { mismatch: false, declaredExt, expectedCategories: expected, sniffedCategory: sniffed.category }
  }
  return {
    mismatch: true,
    declaredExt,
    expectedCategories: expected,
    sniffedCategory: sniffed.category,
    reason: `declared .${declaredExt} (expects ${expected.join('/')}) but content is ${sniffed.category} (${sniffed.mime})`
  }
}

// ---------------------------------------------------------------------------
// Upload threat heuristics
// ---------------------------------------------------------------------------

export type ScanAction = 'allow' | 'warn' | 'reject' | 'quarantine'

export type ScanRuleId =
  | 'test-signature'
  | 'macro-ole'
  | 'macro-ooxml'
  | 'pdf-javascript'
  | 'pdf-js'
  | 'pdf-launch'
  | 'pdf-openaction'
  | 'pdf-embedded'
  | 'html-script'
  | 'html-js-uri'
  | 'html-event'
  | 'html-data-uri'
  | 'exec-disguise'
  | 'archive-exec'
  | 'polyglot-mismatch'
  | 'polyglot-embedded'
  | 'scanner-internal'

export type ScanFindingCategory =
  | 'test-signature'
  | 'macro'
  | 'pdf-active-content'
  | 'html-active-content'
  | 'executable-disguise'
  | 'polyglot'
  | 'archive-executable'
  | 'internal'

export interface ScanFinding {
  readonly rule: ScanRuleId
  readonly category: ScanFindingCategory
  /** Weight in the 0-100 aggregate severity. */
  readonly weight: number
  /** Redaction-safe evidence: WHAT matched and WHERE, never raw content. */
  readonly evidence: string
  readonly position?: number
}

export interface ScanVerdict {
  readonly severity: number
  readonly action: ScanAction
  readonly findings: readonly ScanFinding[]
}

export interface ScanPolicy {
  readonly rejectAt: number
  readonly quarantineAt: number
  readonly warnAt: number
  /** Forced per-rule actions; the strongest forced action wins. */
  readonly actionOverrides?: Partial<Record<ScanRuleId, ScanAction>>
}

export const DEFAULT_SCAN_POLICY: ScanPolicy = { rejectAt: 65, quarantineAt: 40, warnAt: 20 }

export interface ScanContext {
  readonly declaredName?: string
  readonly declaredExt?: string
  readonly sniffed?: SniffResult
  readonly totalSize?: number
}

/** How many bytes the scanner inspects. */
export const SCAN_MAX_BYTES = 64 * 1024
const PDF_WINDOW = 8 * 1024
const TEXT_WINDOW = 16 * 1024

/**
 * The canonical antivirus test signature's leading token. Matching the
 * prefix catches the full standard string and its truncated variants, the
 * same way test-mode scanners do.
 */
export const TEST_SIGNATURE_PREFIX = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR'

function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2)
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    out[i * 2] = code & 0xff
    out[i * 2 + 1] = (code >> 8) & 0xff
  }
  return out
}

function lowerAscii(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!
    out[i] = byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte
  }
  return out
}

function startsWithBytes(prefix: Uint8Array, bytes: Uint8Array): boolean {
  if (bytes.length < prefix.length) return false
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== bytes[i]) return false
  }
  return true
}

function le16(buf: Uint8Array, at: number): number {
  return buf[at]! | (buf[at + 1]! << 8)
}

function le32(buf: Uint8Array, at: number): number {
  return (buf[at]! | (buf[at + 1]! << 8) | (buf[at + 2]! << 16) | (buf[at + 3]! << 24)) >>> 0
}

const ZIP_LOCAL_MAGIC = Uint8Array.of(0x50, 0x4b, 0x03, 0x04)
const OLE_MAGIC = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)

const EXECUTABLE_MEMBER_EXTS: readonly string[] = [
  '.exe', '.scr', '.bat', '.cmd', '.com', '.cpl', '.msi', '.hta', '.vbs', '.vbe',
  '.ps1', '.psm1', '.js', '.jse', '.wsf', '.wsh', '.lnk', '.pif', '.jar', '.apk',
  '.dex', '.class', '.gadget', '.msp', '.msu', '.reg', '.sh'
]

export interface ZipMemberScan {
  readonly memberNames: readonly string[]
  readonly executableMembers: readonly string[]
  readonly sawMacroProject: boolean
  readonly sawStoredExecutableHeader: boolean
}

/**
 * Walks consecutive zip local-file headers inside the head. Stops at the
 * first structural inconsistency: a bounded, forgiving parse suitable as a
 * heuristic input (data descriptors and archives extending past the head
 * simply end the walk).
 */
export function scanZipMembers(head: Uint8Array, maxMembers = 24): ZipMemberScan {
  const names: string[] = []
  const executable: string[] = []
  let sawMacro = false
  let sawStoredExe = false
  let at = 0
  while (at + 4 <= head.length && names.length < maxMembers) {
    if (!startsWithBytes(ZIP_LOCAL_MAGIC, head.subarray(at))) break
    if (at + 30 > head.length) break
    const nameLen = le16(head, at + 26)
    const extraLen = le16(head, at + 28)
    const compressedSize = le32(head, at + 18)
    if (nameLen === 0 || nameLen > 1024) break
    const nameStart = at + 30
    if (nameStart + nameLen > head.length) break
    let name = ''
    for (let i = 0; i < nameLen; i++) name += String.fromCharCode(head[nameStart + i]!)
    names.push(name)
    const lower = name.toLowerCase()
    if (lower.endsWith('vbaproject.bin')) sawMacro = true
    for (const ext of EXECUTABLE_MEMBER_EXTS) {
      if (lower.endsWith(ext)) {
        executable.push(name)
        break
      }
    }
    const dataStart = nameStart + nameLen + extraLen
    if (dataStart + 2 <= head.length && head[dataStart] === 0x4d && head[dataStart + 1] === 0x5a) {
      sawStoredExe = true
    }
    const next = dataStart + compressedSize
    if (next <= at || next >= head.length) break
    at = next
  }
  return { memberNames: names, executableMembers: executable, sawMacroProject: sawMacro, sawStoredExecutableHeader: sawStoredExe }
}

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  'html', 'htm', 'svg', 'xml', 'xhtml', 'txt', 'md', 'csv', 'json', 'js', 'mjs', 'css'
])

function isPdfContext(head: Uint8Array, context: ScanContext): boolean {
  if (startsWithBytes(Uint8Array.from(asciiBytes('%PDF')), head)) return true
  if (context.sniffed?.mime === 'application/pdf') return true
  const ext = context.declaredExt ?? (context.declaredName ? extractExtension(context.declaredName) : null)
  return ext === 'pdf'
}

function isTextContext(context: ScanContext): boolean {
  if (context.sniffed) {
    if (context.sniffed.category === 'text') return true
    if (context.sniffed.mime === 'image/svg+xml') return true
  }
  const ext = context.declaredExt ?? (context.declaredName ? extractExtension(context.declaredName) : null)
  return ext !== null && TEXT_EXTENSIONS.has(ext)
}

/** Redaction-safe rendering of a declared name for evidence strings. */
function safeName(name: string): string {
  // Control characters are neutralized, then the shared redactor masks
  // anything secret-shaped. Over-redaction is acceptable in evidence.
  return redactText(name.replace(/[\u0000-\u001f\u007f]/g, '?')).slice(0, 200)
}

interface Needle {
  readonly rule: ScanRuleId
  readonly category: ScanFindingCategory
  readonly weight: number
  readonly needle: Uint8Array
  readonly label: string
  readonly caseInsensitive?: boolean
}

function findNeedle(hay: Uint8Array, needle: Needle): ScanFinding | null {
  const index = byteIndexOf(needle.caseInsensitive ? lowerAscii(hay) : hay, needle.needle)
  if (index < 0) return null
  return { rule: needle.rule, category: needle.category, weight: needle.weight, evidence: `${needle.label} found in head`, position: index }
}

/** Deterministic `on<name>=` inline event-handler probe (lowercased input). */
function findOnHandler(window: Uint8Array): number | null {
  const isAlpha = (c: number): boolean => (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39)
  const isWordByte = (c: number): boolean => isAlpha(c) || c === 0x5f || c === 0x2d
  for (let i = 0; i + 3 < window.length; i++) {
    if (window[i] !== 0x6f || window[i + 1] !== 0x6e) continue
    if (i > 0 && isWordByte(window[i - 1]!)) continue
    let j = i + 2
    let nameLen = 0
    while (j < window.length && isAlpha(window[j]!)) {
      j++
      nameLen++
    }
    if (nameLen < 2 || nameLen > 15) continue
    let k = j
    while (k < window.length && (window[k] === 0x20 || window[k] === 0x09)) k++
    if (k < window.length && window[k] === 0x3d) return i
  }
  return null
}

const ACTION_STRENGTH: Readonly<Record<ScanAction, number>> = { allow: 0, warn: 1, quarantine: 2, reject: 3 }

function assembleVerdict(findings: readonly ScanFinding[], policy: ScanPolicy): ScanVerdict {
  let score = 0
  for (const finding of findings) score += finding.weight
  const severity = Math.max(0, Math.min(100, score))
  let action: ScanAction
  if (severity >= policy.rejectAt) action = 'reject'
  else if (severity >= policy.quarantineAt) action = 'quarantine'
  else if (severity >= policy.warnAt) action = 'warn'
  else action = 'allow'
  if (policy.actionOverrides) {
    let forced: ScanAction | undefined
    for (const finding of findings) {
      const candidate = policy.actionOverrides[finding.rule]
      if (candidate !== undefined && (forced === undefined || ACTION_STRENGTH[candidate] > ACTION_STRENGTH[forced])) {
        forced = candidate
      }
    }
    if (forced !== undefined) action = forced
  }
  return { severity, action, findings }
}

/**
 * Content-based upload heuristics: the canonical test signature, macro-
 * carrying documents, PDF active content, HTML/SVG script smuggling,
 * executables in disguise, archives with executable members and polyglots.
 * Deterministic over the supplied bytes and never throws - hostile input
 * yields findings or a reject verdict, never a crash.
 */
export function scanUpload(head: Uint8Array, context: ScanContext = {}, policy: ScanPolicy = DEFAULT_SCAN_POLICY): ScanVerdict {
  const bytes = head instanceof Uint8Array ? head.subarray(0, SCAN_MAX_BYTES) : new Uint8Array(0)
  try {
    const findings: ScanFinding[] = []
    const sniffed = context.sniffed ?? sniffType(bytes.subarray(0, SNIFF_HEAD_BYTES))
    const declaredName = context.declaredName ?? null
    const mismatch = declaredName !== null ? checkExtensionMismatch(declaredName, sniffed) : null

    const testIndex = byteIndexOf(bytes, Uint8Array.from(asciiBytes(TEST_SIGNATURE_PREFIX)))
    if (testIndex >= 0) {
      findings.push({
        rule: 'test-signature',
        category: 'test-signature',
        weight: 100,
        evidence: 'canonical antivirus test signature present',
        position: testIndex
      })
    }

    if (startsWithBytes(OLE_MAGIC, bytes)) {
      for (const streamName of ['Macros', '_VBA_PROJECT', 'ThisDocument', 'vbaProject.bin']) {
        const hit = byteIndexOf(bytes, utf16le(streamName))
        if (hit >= 0) {
          findings.push({
            rule: 'macro-ole',
            category: 'macro',
            weight: 85,
            evidence: `compound document carries a macro storage stream ("${streamName}")`,
            position: hit
          })
          break
        }
      }
    }

    if (startsWithBytes(ZIP_LOCAL_MAGIC, bytes)) {
      const members = scanZipMembers(bytes)
      if (members.sawMacroProject || byteIndexOf(bytes, Uint8Array.from(asciiBytes('vbaProject.bin'))) >= 0) {
        findings.push({
          rule: 'macro-ooxml',
          category: 'macro',
          weight: 90,
          evidence: 'office archive contains a vbaProject.bin (macro) member'
        })
      }
      if (members.executableMembers.length > 0) {
        const disguised = mismatch?.mismatch === true
        findings.push({
          rule: 'archive-exec',
          category: 'archive-executable',
          weight: disguised ? 85 : 45,
          evidence:
            `archive contains executable member(s) [${members.executableMembers.slice(0, 3).map(safeName).join(', ')}]` +
            (members.sawStoredExecutableHeader ? ' with a raw executable payload' : '') +
            (disguised ? ', while the upload is declared as a non-archive type' : '')
        })
      }
    }

    if (isPdfContext(bytes, context)) {
      const pdfWindow = bytes.subarray(0, PDF_WINDOW)
      const pdfNeedles: readonly Needle[] = [
        { rule: 'pdf-javascript', category: 'pdf-active-content', weight: 70, needle: Uint8Array.from(asciiBytes('/JavaScript')), label: 'PDF /JavaScript action' },
        { rule: 'pdf-js', category: 'pdf-active-content', weight: 50, needle: Uint8Array.from(asciiBytes('/JS')), label: 'PDF /JS action' },
        { rule: 'pdf-launch', category: 'pdf-active-content', weight: 70, needle: Uint8Array.from(asciiBytes('/Launch')), label: 'PDF /Launch action' },
        { rule: 'pdf-openaction', category: 'pdf-active-content', weight: 65, needle: Uint8Array.from(asciiBytes('/OpenAction')), label: 'PDF /OpenAction entry' },
        { rule: 'pdf-embedded', category: 'pdf-active-content', weight: 55, needle: Uint8Array.from(asciiBytes('/EmbeddedFile')), label: 'PDF /EmbeddedFile entry' }
      ]
      for (const needle of pdfNeedles) {
        const finding = findNeedle(pdfWindow, needle)
        if (finding) findings.push(finding)
      }
    }

    if (isTextContext(context)) {
      const textWindow = bytes.subarray(0, TEXT_WINDOW)
      const textNeedles: readonly Needle[] = [
        { rule: 'html-script', category: 'html-active-content', weight: 25, needle: Uint8Array.from(asciiBytes('<script')), label: '<script element', caseInsensitive: true },
        { rule: 'html-js-uri', category: 'html-active-content', weight: 45, needle: Uint8Array.from(asciiBytes('javascript:')), label: 'javascript: URI', caseInsensitive: true },
        { rule: 'html-data-uri', category: 'html-active-content', weight: 40, needle: Uint8Array.from(asciiBytes('data:text/html')), label: 'data:text/html URI', caseInsensitive: true }
      ]
      for (const needle of textNeedles) {
        const finding = findNeedle(textWindow, needle)
        if (finding) findings.push(finding)
      }
      const eventAt = findOnHandler(lowerAscii(textWindow))
      if (eventAt !== null) {
        findings.push({
          rule: 'html-event',
          category: 'html-active-content',
          weight: 35,
          evidence: 'inline HTML event handler attribute (on...=) present',
          position: eventAt
        })
      }
    }

    if (sniffed.category === 'executable' && mismatch?.mismatch === true) {
      findings.push({
        rule: 'exec-disguise',
        category: 'executable-disguise',
        weight: 85,
        evidence: `content is an executable (${sniffed.mime}) but ${mismatch.reason ?? 'declared as a non-executable type'}`
      })
    } else if (mismatch?.mismatch === true) {
      findings.push({
        rule: 'polyglot-mismatch',
        category: 'polyglot',
        weight: 60,
        evidence: `declared type contradicts content magic: ${mismatch.reason}`
      })
    }

    if (sniffed.category === 'text' || sniffed.mime === 'image/svg+xml') {
      const strong: readonly (readonly [Uint8Array, string])[] = [
        [ZIP_LOCAL_MAGIC, 'zip local header'],
        [Uint8Array.of(0x7f, 0x45, 0x4c, 0x46), 'ELF header'],
        [Uint8Array.of(0xca, 0xfe, 0xba, 0xbe), 'class/fat binary header'],
        [Uint8Array.of(0xfe, 0xed, 0xfa, 0xce), 'Mach-O header']
      ]
      for (const [needle, label] of strong) {
        const at = byteIndexOf(bytes, needle, 1)
        if (at >= 0) {
          findings.push({
            rule: 'polyglot-embedded',
            category: 'polyglot',
            weight: 75,
            evidence: `text-typed upload embeds a ${label} at a non-zero offset`,
            position: at
          })
          break
        }
      }
    }

    return assembleVerdict(findings, policy)
  } catch {
    return {
      severity: 100,
      action: 'reject',
      findings: [
        { rule: 'scanner-internal', category: 'internal', weight: 100, evidence: 'scanner aborted on malformed input; failing closed' }
      ]
    }
  }
}

/** Serializable verdict summary for sealed indexes. */
export function summarizeVerdict(verdict: ScanVerdict): { severity: number; action: ScanAction; rules: string[] } {
  return { severity: verdict.severity, action: verdict.action, rules: verdict.findings.map((finding) => finding.rule) }
}

// ---------------------------------------------------------------------------
// Upload policy (size / category / chunk / vault-size / rate budgets)
// ---------------------------------------------------------------------------

/** Default blocked extensions: double-click execution vectors and scripts. */
export const DEFAULT_BLOCKED_EXTENSIONS: readonly string[] = [
  '.exe', '.scr', '.bat', '.cmd', '.com', '.cpl', '.msi', '.msp', '.msu',
  '.hta', '.vbs', '.vbe', '.ps1', '.psm1', '.wsf', '.wsh', '.js', '.jse',
  '.lnk', '.pif', '.gadget', '.reg', '.sh', '.jar', '.apk', '.dex', '.class'
]

export interface UploadRatePolicy {
  readonly limit: number
  readonly windowMs: number
}

export interface UploadPolicy {
  readonly maxFileSize: number
  readonly maxTotalVaultSize: number
  readonly maxFilesPerUpload: number
  readonly chunkSize: number
  readonly maxChunksPerRecord: number
  readonly blockedExtensions: readonly string[]
  readonly allowedMimeCategories?: readonly SniffCategory[]
  readonly rate: UploadRatePolicy
}

export const DEFAULT_UPLOAD_POLICY: UploadPolicy = {
  maxFileSize: 128 * 1024 * 1024,
  maxTotalVaultSize: 2 * 1024 * 1024 * 1024,
  maxFilesPerUpload: 4096,
  chunkSize: DEFAULT_CHUNK_BYTES,
  maxChunksPerRecord: 2048,
  blockedExtensions: DEFAULT_BLOCKED_EXTENSIONS,
  rate: { limit: 30, windowMs: 60_000 }
}

export type UploadPolicyInput = Partial<Omit<UploadPolicy, 'rate'>> & {
  readonly rate?: Partial<UploadRatePolicy>
}

/** Merges a partial policy over the defaults (nested rate merged key-wise). */
export function resolveUploadPolicy(partial?: UploadPolicyInput): UploadPolicy {
  if (!partial) return DEFAULT_UPLOAD_POLICY
  return {
    ...DEFAULT_UPLOAD_POLICY,
    ...partial,
    rate: { ...DEFAULT_UPLOAD_POLICY.rate, ...(partial.rate ?? {}) },
    blockedExtensions: partial.blockedExtensions ?? DEFAULT_UPLOAD_POLICY.blockedExtensions,
    allowedMimeCategories: partial.allowedMimeCategories ?? DEFAULT_UPLOAD_POLICY.allowedMimeCategories
  }
}

export type UploadRejectionReason =
  | 'blocked-extension'
  | 'file-too-large'
  | 'category-not-allowed'
  | 'chunk-budget-exceeded'
  | 'vault-size-exceeded'
  | 'too-many-files'
  | 'rate-limited'

export interface UploadRejection {
  readonly ok: false
  readonly reason: UploadRejectionReason
  readonly details: Readonly<Record<string, unknown>>
  readonly retryAfterMs?: number
}

export interface UploadAcceptance {
  readonly ok: true
  readonly warnings: readonly string[]
}

export type UploadDecision = UploadAcceptance | UploadRejection

const REJECTION_MESSAGES: Readonly<Record<UploadRejectionReason, string>> = {
  'blocked-extension': 'upload blocked by extension policy',
  'file-too-large': 'upload exceeds the per-file size policy',
  'category-not-allowed': 'upload content category is not allowed by policy',
  'chunk-budget-exceeded': 'upload exceeds the per-record chunk budget',
  'vault-size-exceeded': 'vault total size budget would be exceeded',
  'too-many-files': 'folder upload exceeds the per-upload file count policy',
  'rate-limited': 'upload rate budget exhausted for the current window'
}

/** Converts a rejection into the typed limit error. */
export function decisionToError(rejection: UploadRejection): FileVaultError {
  return new FileVaultError('filevault/limit-exceeded', REJECTION_MESSAGES[rejection.reason], {
    ...rejection.details,
    reason: rejection.reason,
    retryAfterMs: rejection.retryAfterMs
  })
}

/** Throws the typed limit error when a decision is a rejection. */
export function throwIfRejected(decision: UploadDecision): void {
  if (!decision.ok) throw decisionToError(decision)
}

export interface UploadCheckInput {
  readonly name: string
  readonly size: number
  readonly sniffed?: SniffResult
}

export interface ExtensionCheck {
  readonly ok: boolean
  readonly extension: string | null
  readonly blockedExtension: string | null
}

/**
 * Mutable policy state: sliding rate window and sealed-size accounting.
 * Deterministic through the injected clock.
 */
export class UploadPolicyEngine {
  readonly policy: UploadPolicy
  private readonly nowMs: () => number
  private readonly blocked: ReadonlySet<string>
  private readonly rateTimestamps: number[] = []
  private sealedBytes = 0

  constructor(policy: UploadPolicyInput = {}, nowMs: () => number = Date.now) {
    this.policy = resolveUploadPolicy(policy)
    this.nowMs = nowMs
    this.blocked = new Set(this.policy.blockedExtensions.map((ext) => ext.toLowerCase()))
    if (this.policy.maxFileSize <= 0) throw new FileVaultError('filevault/invalid-argument', 'maxFileSize must be positive')
    if (this.policy.maxTotalVaultSize <= 0) throw new FileVaultError('filevault/invalid-argument', 'maxTotalVaultSize must be positive')
    if (!Number.isSafeInteger(this.policy.chunkSize) || this.policy.chunkSize <= 0 || this.policy.chunkSize > MAX_CHUNK_BYTES) {
      throw new FileVaultError('filevault/invalid-argument', 'chunkSize out of range', { chunkSize: this.policy.chunkSize })
    }
    if (this.policy.maxChunksPerRecord <= 0) throw new FileVaultError('filevault/invalid-argument', 'maxChunksPerRecord must be positive')
    if (this.policy.rate.limit <= 0 || this.policy.rate.windowMs <= 0) {
      throw new FileVaultError('filevault/invalid-argument', 'rate limit and window must be positive')
    }
  }

  /** Filename-only gate: no I/O, safe to call before touching the source. */
  checkExtension(name: string): ExtensionCheck {
    const ext = extractExtension(name)
    if (ext === null) return { ok: true, extension: null, blockedExtension: null }
    const dotted = `.${ext}`
    if (this.blocked.has(dotted)) return { ok: false, extension: ext, blockedExtension: dotted }
    return { ok: true, extension: ext, blockedExtension: null }
  }

  /** Every rule for one upload; consumes a rate slot only on acceptance. */
  enforceUpload(input: UploadCheckInput): UploadDecision {
    const extension = this.checkExtension(input.name)
    if (!extension.ok) {
      return {
        ok: false,
        reason: 'blocked-extension',
        details: { name: input.name, extension: extension.extension, blockedExtension: extension.blockedExtension }
      }
    }
    const perFile = this.checkFile(input)
    if (!perFile.ok) return perFile
    return this.consumeRateSlot()
  }

  /** Per-file checks WITHOUT rate consumption (folder uploads consume once). */
  checkFile(input: UploadCheckInput): UploadDecision {
    const extension = this.checkExtension(input.name)
    if (!extension.ok) {
      return {
        ok: false,
        reason: 'blocked-extension',
        details: { name: input.name, extension: extension.extension, blockedExtension: extension.blockedExtension }
      }
    }
    if (!Number.isSafeInteger(input.size) || input.size < 0) {
      throw new FileVaultError('filevault/invalid-argument', 'upload size must be a non-negative integer', { size: input.size })
    }
    if (input.size > this.policy.maxFileSize) {
      return { ok: false, reason: 'file-too-large', details: { size: input.size, maxFileSize: this.policy.maxFileSize } }
    }
    const allowed = this.policy.allowedMimeCategories
    if (allowed && input.sniffed && !allowed.includes(input.sniffed.category)) {
      return {
        ok: false,
        reason: 'category-not-allowed',
        details: { sniffedCategory: input.sniffed.category, allowed: [...allowed] }
      }
    }
    const chunks = Math.max(1, Math.ceil(input.size / this.policy.chunkSize))
    if (chunks > this.policy.maxChunksPerRecord) {
      return {
        ok: false,
        reason: 'chunk-budget-exceeded',
        details: { size: input.size, chunks, maxChunksPerRecord: this.policy.maxChunksPerRecord }
      }
    }
    if (this.sealedBytes + input.size > this.policy.maxTotalVaultSize) {
      return {
        ok: false,
        reason: 'vault-size-exceeded',
        details: { currentSealedBytes: this.sealedBytes, size: input.size, maxTotalVaultSize: this.policy.maxTotalVaultSize }
      }
    }
    return { ok: true, warnings: [] }
  }

  /**
   * Folder aggregate gate: file count and total size against the remaining
   * budget, then exactly one rate slot. On acceptance the plaintext total is
   * reserved against the size budget; callers top it up with the sealed
   * overhead and refund with recordRemoved when the upload aborts.
   */
  enforceTreeUpload(stats: { fileCount: number; totalSize: number; rootName: string }): UploadDecision {
    if (stats.fileCount > this.policy.maxFilesPerUpload) {
      return {
        ok: false,
        reason: 'too-many-files',
        details: { fileCount: stats.fileCount, maxFilesPerUpload: this.policy.maxFilesPerUpload, rootName: stats.rootName }
      }
    }
    if (this.sealedBytes + stats.totalSize > this.policy.maxTotalVaultSize) {
      return {
        ok: false,
        reason: 'vault-size-exceeded',
        details: { currentSealedBytes: this.sealedBytes, totalSize: stats.totalSize, maxTotalVaultSize: this.policy.maxTotalVaultSize }
      }
    }
    const decision = this.consumeRateSlot()
    if (decision.ok) this.recordSealed(stats.totalSize)
    return decision
  }

  recordSealed(sealedBytes: number): void {
    if (!Number.isFinite(sealedBytes) || sealedBytes < 0) {
      throw new FileVaultError('filevault/invalid-argument', 'sealedBytes must be non-negative', { sealedBytes })
    }
    this.sealedBytes += sealedBytes
  }

  recordRemoved(sealedBytes: number): void {
    if (!Number.isFinite(sealedBytes) || sealedBytes < 0) {
      throw new FileVaultError('filevault/invalid-argument', 'sealedBytes must be non-negative', { sealedBytes })
    }
    this.sealedBytes = Math.max(0, this.sealedBytes - sealedBytes)
  }

  totalSealedBytes(): number {
    return this.sealedBytes
  }

  /** Resets rate and size accounting (tests / vault compaction). */
  reset(): void {
    this.rateTimestamps.length = 0
    this.sealedBytes = 0
  }

  private consumeRateSlot(): UploadDecision {
    const now = this.nowMs()
    const { limit, windowMs } = this.policy.rate
    while (this.rateTimestamps.length > 0 && now - this.rateTimestamps[0]! >= windowMs) {
      this.rateTimestamps.shift()
    }
    if (this.rateTimestamps.length >= limit) {
      return {
        ok: false,
        reason: 'rate-limited',
        details: { limit, windowMs, activeInWindow: this.rateTimestamps.length },
        retryAfterMs: this.rateTimestamps[0]! + windowMs - now
      }
    }
    this.rateTimestamps.push(now)
    return { ok: true, warnings: [] }
  }
}

// ---------------------------------------------------------------------------
// Sealed records
// ---------------------------------------------------------------------------

/** Magic of a sealed record: ASCII 'SIFV'. */
export const RECORD_MAGIC = Uint8Array.of(0x53, 0x49, 0x46, 0x56)
export const RECORD_VERSION = 1
export const RECORD_EXT = '.sifv'
export const RECORD_SALT_BYTES = 16
const RECORD_FLAG_KEY_SLOT = 0b0000_0001
const MAX_KEY_SLOT_BYTES = 4096
const MAX_SEALED_META_BYTES = 1024 * 1024

export function sealedRecordPath(dir: string, recordId: string): string {
  assertSafeRecordId(recordId)
  return join(dir, recordId + RECORD_EXT)
}

/** Metadata sealed inside the record (never visible on disk). */
export interface RecordMeta {
  readonly originalName: string
  readonly mimeType?: string
  readonly declaredSize: number
  readonly sha256: string
  readonly createdAt: number
}

const recordMetaSchema = z.strictObject({
  originalName: z.string().min(1).max(512),
  mimeType: z.string().min(1).max(256).optional(),
  declaredSize: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.number().int().nonnegative()
})

interface ParsedRecordHeader {
  readonly version: number
  readonly salt: Uint8Array
  readonly keySlot: Uint8Array
  readonly sealedMeta: Uint8Array
  readonly streamOffset: number
}

function parseRecordHeader(wire: Uint8Array): ParsedRecordHeader {
  if (!(wire instanceof Uint8Array) || wire.length < 7 + RECORD_SALT_BYTES + 4) {
    throw corrupt('sealed record header truncated', { length: wire?.length })
  }
  if (!startsWithBytes(RECORD_MAGIC, wire)) throw corrupt('not a sealed record (bad magic)')
  const version = wire[4]!
  if (version !== RECORD_VERSION) throw corrupt('unsupported sealed record version', { version })
  const flags = wire[5]!
  if ((flags & RECORD_FLAG_KEY_SLOT) === 0) throw corrupt('sealed record has no key slot')
  if (flags & ~RECORD_FLAG_KEY_SLOT) throw corrupt('sealed record has unknown flag bits', { flags })
  const saltLen = wire[6]!
  if (saltLen !== RECORD_SALT_BYTES) throw corrupt('unexpected record salt length', { saltLen })
  const salt = wire.slice(7, 7 + RECORD_SALT_BYTES)
  const keySlotLen = readU32le(wire, 7 + RECORD_SALT_BYTES)
  if (keySlotLen === 0 || keySlotLen > MAX_KEY_SLOT_BYTES) throw corrupt('key slot length out of bounds', { keySlotLen })
  const keySlotStart = 7 + RECORD_SALT_BYTES + 4
  const metaLenAt = keySlotStart + keySlotLen
  if (wire.length < metaLenAt + 4) throw corrupt('key slot truncated', { keySlotLen, length: wire.length })
  const keySlot = wire.slice(keySlotStart, metaLenAt)
  const metaLen = readU32le(wire, metaLenAt)
  if (metaLen === 0 || metaLen > MAX_SEALED_META_BYTES) throw corrupt('sealed metadata length out of bounds', { metaLen })
  const metaStart = metaLenAt + 4
  const metaEnd = metaStart + metaLen
  if (wire.length < metaEnd) throw corrupt('sealed metadata truncated', { metaLen, length: wire.length })
  return { version, salt, keySlot, sealedMeta: wire.slice(metaStart, metaEnd), streamOffset: metaEnd }
}

function recordContext(recordId: string, salt: Uint8Array): string {
  return `${recordId}/${toHex(salt)}`
}

function wrapRecordKey(recordKey: Uint8Array, vaultKey: Uint8Array, recordId: string, salt: Uint8Array, env: FileVaultEnv): Uint8Array {
  const wrapKey = hkdf32(vaultKey, 'key-wrap', recordContext(recordId, salt))
  const box = aeadSeal('xchacha20-poly1305', wrapKey, env.random.bytes(24), recordKey, utf8(`filevault/record-key/${recordId}`))
  zeroize(wrapKey)
  return serializeSealedBox(box)
}

function unwrapRecordKey(keySlot: Uint8Array, vaultKey: Uint8Array, recordId: string, salt: Uint8Array): Uint8Array {
  const wrapKey = hkdf32(vaultKey, 'key-wrap', recordContext(recordId, salt))
  try {
    const box = parseSealedBox('xchacha20-poly1305', keySlot)
    const recordKey = aeadOpen(box, wrapKey, utf8(`filevault/record-key/${recordId}`))
    if (recordKey.length !== 32) {
      zeroize(recordKey)
      throw corrupt('record key has the wrong length', { recordId, length: recordKey.length })
    }
    return recordKey
  } catch (cause) {
    if (isFileVaultError(cause)) throw cause
    throw corrupt('record key slot failed to unwrap (wrong vault key, tampered slot, or swapped record)', { recordId }, cause)
  } finally {
    zeroize(wrapKey)
  }
}

function sealRecordMeta(meta: RecordMeta, vaultKey: Uint8Array, recordId: string, salt: Uint8Array, env: FileVaultEnv): Uint8Array {
  const metaKey = hkdf32(vaultKey, 'record-meta', recordContext(recordId, salt))
  const box = aeadSeal('xchacha20-poly1305', metaKey, env.random.bytes(24), utf8(JSON.stringify(meta)), utf8(`filevault/record-meta/${recordId}`))
  zeroize(metaKey)
  return serializeSealedBox(box)
}

function openRecordMeta(sealedMeta: Uint8Array, vaultKey: Uint8Array, recordId: string, salt: Uint8Array): RecordMeta {
  const metaKey = hkdf32(vaultKey, 'record-meta', recordContext(recordId, salt))
  let plain: Uint8Array
  try {
    const box = parseSealedBox('xchacha20-poly1305', sealedMeta)
    plain = aeadOpen(box, metaKey, utf8(`filevault/record-meta/${recordId}`))
  } catch (cause) {
    throw corrupt('record metadata failed to open', { recordId }, cause)
  } finally {
    zeroize(metaKey)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(fromUtf8(plain))
  } catch (cause) {
    throw corrupt('record metadata is not valid JSON', { recordId }, cause)
  } finally {
    zeroize(plain)
  }
  const shape = recordMetaSchema.safeParse(parsed)
  if (!shape.success) {
    throw corrupt('record metadata failed structural validation', {
      recordId,
      issues: shape.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    })
  }
  return shape.data
}

export interface SealRecordInput {
  readonly plaintext: Uint8Array
  readonly recordId: string
  readonly vaultKey: Uint8Array
  readonly meta: { originalName: string; mimeType?: string; declaredSize?: number; createdAt?: number }
  readonly chunkSize?: number
  readonly aead?: StreamAeadId
  readonly salt?: Uint8Array
  readonly env?: Partial<FileVaultEnv>
}

export interface SealRecordResult {
  readonly wire: Uint8Array
  readonly salt: Uint8Array
  readonly sealedSize: number
  readonly plaintextSize: number
  readonly chunkCount: number
  /** sha256 (hex) of the plaintext, for manifest/index bookkeeping. */
  readonly sha256: string
  readonly streamOffset: number
}

function assertChunkSize(chunkSize: number): void {
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1024 || chunkSize > MAX_CHUNK_BYTES) {
    throw new FileVaultError('filevault/invalid-argument', 'chunk size out of range', { chunkSize, max: MAX_CHUNK_BYTES })
  }
}

/**
 * Seals one file into a record: fresh random record key, wrapped key slot,
 * sealed metadata and a streaming payload over `plaintext`.
 */
export function sealRecord(input: SealRecordInput): SealRecordResult {
  const env = resolveFileVaultEnv(input.env)
  assertVaultKey(input.vaultKey)
  assertSafeRecordId(input.recordId)
  if (!(input.plaintext instanceof Uint8Array)) {
    throw new FileVaultError('filevault/invalid-argument', 'plaintext must be bytes')
  }
  const chunkSize = input.chunkSize ?? DEFAULT_CHUNK_BYTES
  assertChunkSize(chunkSize)
  const aead: StreamAeadId = input.aead ?? 'chacha20-poly1305'
  const salt = input.salt === undefined ? env.random.bytes(RECORD_SALT_BYTES) : input.salt
  if (salt.length !== RECORD_SALT_BYTES) {
    throw new FileVaultError('filevault/invalid-argument', 'record salt must be 16 bytes', { actual: salt.length })
  }

  const recordKey = env.random.bytes(32)
  const keySlot = wrapRecordKey(recordKey, input.vaultKey, input.recordId, salt, env)
  const meta: RecordMeta = {
    originalName: input.meta.originalName,
    ...(input.meta.mimeType !== undefined ? { mimeType: input.meta.mimeType } : {}),
    declaredSize: input.meta.declaredSize ?? input.plaintext.length,
    sha256: sha256Hex(input.plaintext),
    createdAt: input.meta.createdAt ?? env.clock.now()
  }
  const metaShape = recordMetaSchema.safeParse(meta)
  if (!metaShape.success) {
    zeroize(recordKey)
    throw new FileVaultError('filevault/invalid-argument', 'record metadata is invalid', {
      issues: metaShape.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    })
  }
  const sealedMeta = sealRecordMeta(meta, input.vaultKey, input.recordId, salt, env)
  const payload = sealPayload(aead, recordKey, input.recordId, input.plaintext, chunkSize)

  const header = concat(
    RECORD_MAGIC,
    Uint8Array.of(RECORD_VERSION, RECORD_FLAG_KEY_SLOT, salt.length),
    salt,
    u32le(keySlot.length),
    keySlot,
    u32le(sealedMeta.length),
    sealedMeta
  )
  const wire = concat(header, payload)
  return {
    wire,
    salt,
    sealedSize: wire.length,
    plaintextSize: input.plaintext.length,
    chunkCount: Math.max(1, Math.ceil(input.plaintext.length / chunkSize)),
    sha256: meta.sha256,
    streamOffset: header.length
  }
}

/**
 * Seals the payload chunks (header, prefix and authenticated frames) and
 * wipes the record key afterwards - the only owner of that key.
 */
function sealPayload(
  aead: StreamAeadId,
  recordKey: Uint8Array,
  recordId: string,
  plaintext: Uint8Array,
  chunkSize: number
): Uint8Array {
  try {
    const sealer = new StreamingSeal({
      aead,
      key: recordKey,
      aad: utf8(`filevault/payload/${recordId}`),
      chunkBytes: chunkSize,
      plainLen: plaintext.length
    })
    const parts: Uint8Array[] = [sealer.headerPlusPrefix()]
    for (let at = 0; at < plaintext.length; at += chunkSize) {
      parts.push(...sealer.push(plaintext.subarray(at, Math.min(at + chunkSize, plaintext.length))))
    }
    parts.push(sealer.final())
    return concat(...parts)
  } finally {
    zeroize(recordKey)
  }
}

export interface OpenRecordResult {
  readonly plaintext: Uint8Array
  readonly meta: RecordMeta
  readonly totals: { chunkCount: number; bytesProcessed: number }
}

interface StreamPlan {
  readonly opener: StreamingOpen
  readonly tagBytes: number
  readonly chunkBytes: number
  readonly plainLen: bigint
  readonly totalChunks: bigint
}

function planStream(recordKey: Uint8Array, wire: Uint8Array, streamOffset: number): { plan: StreamPlan; at: number } {
  const header = parseFrameHeader(wire.subarray(streamOffset))
  const info = AEAD_INFO.find((row) => row.id === header.aead)
  if (!info) throw corrupt('stream header carries an unknown algorithm', { aead: header.aead })
  const prefixStart = streamOffset + header.encoded.length
  if (prefixStart + 4 > wire.length) throw corrupt('stream header truncated')
  const prefix = wire.subarray(prefixStart, prefixStart + 4)
  const opener = new StreamingOpen(recordKey, concat(header.encoded, prefix))
  const chunkBytes = header.chunkBytes
  const plainLen = header.plainLen
  const totalChunks = plainLen === 0n ? 1n : (plainLen + BigInt(chunkBytes) - 1n) / BigInt(chunkBytes)
  return { plan: { opener, tagBytes: info.tagBytes, chunkBytes, plainLen, totalChunks }, at: prefixStart + 4 }
}

/**
 * Chunk-at-a-time reader over a sealed record. The header and sealed
 * metadata are validated up front (metadata is available before payload
 * consumption); `finishVerification()` must be called after the last chunk
 * to confirm the authenticated final chunk and the plaintext length.
 */
export class SealedRecordReader {
  private readonly wire: Uint8Array
  private readonly plan: StreamPlan
  private at: number
  private index = 0n
  private collected: Uint8Array[] = []
  private finished = false
  private readonly recordKey: Uint8Array
  readonly meta: RecordMeta
  readonly salt: Uint8Array

  private constructor(wire: Uint8Array, plan: StreamPlan, at: number, recordKey: Uint8Array, salt: Uint8Array, meta: RecordMeta) {
    this.wire = wire
    this.plan = plan
    this.at = at
    this.recordKey = recordKey
    this.salt = salt
    this.meta = meta
  }

  static open(vaultKey: Uint8Array, recordId: string, wire: Uint8Array): SealedRecordReader {
    assertVaultKey(vaultKey)
    assertSafeRecordId(recordId)
    const header = parseRecordHeader(wire)
    const recordKey = unwrapRecordKey(header.keySlot, vaultKey, recordId, header.salt)
    try {
      const meta = openRecordMeta(header.sealedMeta, vaultKey, recordId, header.salt)
      const { plan, at } = planStream(recordKey, wire, header.streamOffset)
      return new SealedRecordReader(wire, plan, at, recordKey, header.salt, meta)
    } catch (cause) {
      zeroize(recordKey)
      throw cause
    }
  }

  /** Next plaintext chunk, or null once the final chunk authenticated. */
  readChunk(): Uint8Array | null {
    if (this.finished) return null
    if (this.index >= this.plan.totalChunks) {
      throw corrupt('sealed record ended before its final chunk')
    }
    const isFinal = this.index === this.plan.totalChunks - 1n
    const covered = this.index * BigInt(this.plan.chunkBytes)
    const remaining = this.plan.plainLen - covered
    const plaintextLen = isFinal
      ? Number(remaining)
      : this.plan.chunkBytes
    const ciphertextLen = plaintextLen + this.plan.tagBytes
    if (this.at + ciphertextLen > this.wire.length) {
      throw corrupt('sealed record truncated inside a chunk', { index: this.index.toString(), available: this.wire.length - this.at })
    }
    const ciphertext = this.wire.subarray(this.at, this.at + ciphertextLen)
    this.at += ciphertextLen
    let opened: ReturnType<StreamingOpen['push']>
    try {
      opened = this.plan.opener.push(ciphertext)
    } catch (cause) {
      throw corrupt('sealed payload chunk failed authentication (tampered, reordered or truncated)', {
        index: this.index.toString()
      }, cause)
    }
    this.index += 1n
    if (opened.final) this.finished = true
    return opened.plaintext
  }

  /** Confirms the frame arrived complete; throws otherwise. */
  finishVerification(): { chunkCount: number; bytesProcessed: number } {
    if (!this.finished) throw corrupt('sealed record ended without an authenticated final chunk')
    try {
      this.plan.opener.finish()
    } catch (cause) {
      throw corrupt('sealed payload did not verify as a complete frame', {}, cause)
    }
    if (this.at !== this.wire.length) {
      throw corrupt('sealed record carries trailing bytes after its final chunk', { trailing: this.wire.length - this.at })
    }
    const bytes = Number(this.plan.plainLen)
    return { chunkCount: Number(this.plan.totalChunks), bytesProcessed: bytes }
  }

  /** Reads the rest of the payload, verifying it before returning. */
  readAll(): OpenRecordResult {
    try {
      for (;;) {
        const chunk = this.readChunk()
        if (chunk === null) break
        this.collected.push(chunk)
      }
      const totals = this.finishVerification()
      const plaintext = concat(...this.collected)
      this.collected = []
      return { plaintext, meta: this.meta, totals }
    } finally {
      this.close()
    }
  }

  close(): void {
    this.collected = []
    zeroize(this.recordKey)
  }
}

/** Opens a sealed record fully into memory (final chunk + length verified). */
export function openRecord(vaultKey: Uint8Array, recordId: string, wire: Uint8Array): OpenRecordResult {
  return SealedRecordReader.open(vaultKey, recordId, wire).readAll()
}

/**
 * Key-slot rotation: unwraps the record key with the old vault key and
 * re-wraps it (and re-seals the metadata) under the new one. Payload bytes
 * are copied untouched. This is the cheap path for a vault-key change; it is
 * NOT payload-key rotation.
 */
export function rotateRecordKeySlot(
  oldVaultKey: Uint8Array,
  newVaultKey: Uint8Array,
  recordId: string,
  wire: Uint8Array,
  env?: Partial<FileVaultEnv>
): Uint8Array {
  assertVaultKey(oldVaultKey)
  assertVaultKey(newVaultKey)
  assertSafeRecordId(recordId)
  const header = parseRecordHeader(wire)
  const recordKey = unwrapRecordKey(header.keySlot, oldVaultKey, recordId, header.salt)
  try {
    const meta = openRecordMeta(header.sealedMeta, oldVaultKey, recordId, header.salt)
    const resolved = resolveFileVaultEnv(env)
    const newSlot = wrapRecordKey(recordKey, newVaultKey, recordId, header.salt, resolved)
    const newMeta = sealRecordMeta(meta, newVaultKey, recordId, header.salt, resolved)
    const headerWire = concat(
      RECORD_MAGIC,
      Uint8Array.of(RECORD_VERSION, RECORD_FLAG_KEY_SLOT, header.salt.length),
      header.salt,
      u32le(newSlot.length),
      newSlot,
      u32le(newMeta.length),
      newMeta
    )
    return concat(headerWire, wire.subarray(header.streamOffset))
  } finally {
    zeroize(recordKey)
  }
}

/**
 * True payload-key rotation: opens the record fully, then re-seals it under
 * a fresh salt and record key so the ciphertext is entirely new. O(size) by
 * definition - the price of real rotation.
 */
export function reencryptRecord(
  vaultKey: Uint8Array,
  recordId: string,
  wire: Uint8Array,
  opts: { chunkSize?: number; aead?: StreamAeadId; env?: Partial<FileVaultEnv> } = {}
): SealRecordResult {
  const opened = openRecord(vaultKey, recordId, wire)
  try {
    return sealRecord({
      plaintext: opened.plaintext,
      recordId,
      vaultKey,
      meta: {
        originalName: opened.meta.originalName,
        mimeType: opened.meta.mimeType,
        declaredSize: opened.meta.declaredSize,
        createdAt: opened.meta.createdAt
      },
      chunkSize: opts.chunkSize,
      aead: opts.aead,
      env: opts.env
    })
  } finally {
    zeroize(opened.plaintext)
  }
}

// ---------------------------------------------------------------------------
// Tree manifests
// ---------------------------------------------------------------------------

export const MANIFEST_EXT = '.sifm'
const MANIFEST_VERSION = 1
const MAX_MANIFEST_ENTRIES = 65535
const MAX_MANIFEST_EMPTY_DIRS = 4096

const manifestEntrySchema = z.strictObject({
  relPath: z.string().min(1).max(1024),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  mode: z.number().int().nonnegative().optional(),
  recordId: z.string().min(1).max(64)
})

const manifestSchema = z.strictObject({
  version: z.literal(MANIFEST_VERSION),
  recordId: z.string().min(1).max(64),
  rootName: z.string().min(1).max(255),
  createdAt: z.string().min(1),
  entries: z.array(manifestEntrySchema).max(MAX_MANIFEST_ENTRIES),
  emptyDirs: z.array(z.string().min(1).max(1024)).max(MAX_MANIFEST_EMPTY_DIRS)
})

export interface ManifestEntry {
  readonly relPath: string
  readonly size: number
  readonly sha256: string
  readonly mode?: number
  readonly recordId: string
}

export interface TreeManifest {
  readonly version: 1
  readonly recordId: string
  readonly rootName: string
  readonly createdAt: string
  readonly entries: readonly ManifestEntry[]
  readonly emptyDirs: readonly string[]
}

export function manifestPathFor(manifestDir: string, recordId: string): string {
  assertSafeRecordId(recordId)
  return join(manifestDir, recordId + MANIFEST_EXT)
}

/** Domain-separated manifest key derived from the vault key. */
export function deriveManifestKey(vaultKey: Uint8Array, recordId: string): Uint8Array {
  assertVaultKey(vaultKey)
  assertSafeRecordId(recordId)
  return hkdf32(vaultKey, 'manifest', recordId)
}

/** Seals a tree manifest under the vault key with record-bound AAD. */
export function sealManifest(vaultKey: Uint8Array, manifest: TreeManifest, env?: Partial<FileVaultEnv>): Uint8Array {
  const resolved = resolveFileVaultEnv(env)
  const key = deriveManifestKey(vaultKey, manifest.recordId)
  try {
    const box = aeadSeal(
      'xchacha20-poly1305',
      key,
      resolved.random.bytes(24),
      utf8(JSON.stringify(manifest)),
      utf8(`filevault/manifest/${manifest.recordId}`)
    )
    return serializeSealedBox(box)
  } finally {
    zeroize(key)
  }
}

/** Opens and validates a sealed manifest (authentication + structure). */
export function openManifest(vaultKey: Uint8Array, recordId: string, blob: Uint8Array): TreeManifest {
  const key = deriveManifestKey(vaultKey, recordId)
  let plain: Uint8Array
  try {
    const box = parseSealedBox('xchacha20-poly1305', blob)
    plain = aeadOpen(box, key, utf8(`filevault/manifest/${recordId}`))
  } catch (cause) {
    throw corrupt('manifest authentication failed (tampered or wrong vault)', { recordId }, cause)
  } finally {
    zeroize(key)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(fromUtf8(plain))
  } catch (cause) {
    throw corrupt('manifest is not valid JSON', { recordId }, cause)
  } finally {
    zeroize(plain)
  }
  const shape = manifestSchema.safeParse(parsed)
  if (!shape.success) {
    throw corrupt('manifest failed structural validation', {
      recordId,
      issues: shape.error.issues.slice(0, 8).map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    })
  }
  return shape.data
}

// ---------------------------------------------------------------------------
// Relative-path safety
// ---------------------------------------------------------------------------

const RESERVED_DEVICE_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const SEGMENT_MAX = 255
const REL_PATH_MAX = 1024

function isSafeRelPath(relPath: string): boolean {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > REL_PATH_MAX) return false
  if (relPath.includes('\u0000') || relPath.includes('\\') || relPath.startsWith('/')) return false
  if (/^[a-zA-Z]:/.test(relPath) || /^\/\//.test(relPath)) return false
  for (const segment of relPath.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') return false
    if (segment.length > SEGMENT_MAX) return false
    if (RESERVED_DEVICE_NAMES.test(segment)) return false
    if (segment.endsWith(' ') || segment.endsWith('.')) return false
  }
  return posix.normalize(relPath) === relPath
}

/** Throws `filevault/path-escape` for any manifest path that tries to escape. */
export function assertSafeRelPath(relPath: string): void {
  if (!isSafeRelPath(relPath)) {
    throw new FileVaultError('filevault/path-escape', 'manifest entry path rejected by traversal defense', { relPath })
  }
}

/** Resolves a manifest path under a destination root and verifies containment. */
function resolveUnder(destDir: string, relPath: string): string {
  assertSafeRelPath(relPath)
  const destination = resolve(destDir, ...relPath.split('/'))
  const root = resolve(destDir)
  if (destination !== root && !destination.startsWith(root + sep)) {
    throw new FileVaultError('filevault/path-escape', 'resolved path escapes the destination root', { relPath })
  }
  return destination
}

// ---------------------------------------------------------------------------
// Folder walk + seal / unseal
// ---------------------------------------------------------------------------

const MAX_WALK_DEPTH = 64
const MAX_WALK_FILES = 100_000

export interface WalkedFile {
  readonly relPath: string
  readonly absPath: string
  readonly size: number
  readonly mode: number
}

export interface WalkResult {
  readonly files: readonly WalkedFile[]
  readonly emptyDirs: readonly string[]
  readonly symlinksSkipped: number
}

/** Recursive source walk; symbolic links are never followed (lstat). */
export async function walkTree(io: FileVaultIo, sourceDir: string): Promise<WalkResult> {
  const files: WalkedFile[] = []
  const emptyDirs: string[] = []
  let symlinks = 0

  const walk = async (absDir: string, relDir: string, depth: number): Promise<number> => {
    if (depth > MAX_WALK_DEPTH) {
      throw new FileVaultError('filevault/limit-exceeded', 'folder nesting exceeds the walk depth', { depth: MAX_WALK_DEPTH })
    }
    const names = (await io.readdir(absDir)).slice().sort()
    if (names.length === 0) {
      if (relDir !== '') emptyDirs.push(relDir)
      return 0
    }
    let children = 0
    for (const name of names) {
      const abs = join(absDir, name)
      const rel = relDir === '' ? name : `${relDir}/${name}`
      const info = await io.lstat(abs)
      if (info === null) continue
      if (info.isSymbolicLink()) {
        symlinks++
        continue
      }
      if (info.isDirectory()) {
        children += (await walk(abs, rel, depth + 1)) + 1
      } else if (info.isFile()) {
        if (files.length >= MAX_WALK_FILES) {
          throw new FileVaultError('filevault/limit-exceeded', 'folder exceeds the walk file cap', { cap: MAX_WALK_FILES })
        }
        files.push({ relPath: rel, absPath: abs, size: info.size, mode: info.mode & 0o777 })
        children++
      }
    }
    return children
  }

  await walk(sourceDir, '', 0)
  files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  emptyDirs.sort()
  return { files, emptyDirs, symlinksSkipped: symlinks }
}

export interface SealTreeOptions {
  readonly recordId: string
  /** Per-file gate (throw to abort the whole tree): policy + scan. */
  readonly onFile?: (relPath: string, size: number, head: Uint8Array) => void
  /** Aggregate gate before any sealing (throw to abort). */
  readonly onTree?: (stats: { fileCount: number; totalSize: number; rootName: string }) => void
  readonly chunkSize?: number
  readonly env?: Partial<FileVaultEnv>
}

export interface TreeSealResult {
  readonly recordId: string
  readonly rootName: string
  readonly manifestPath: string
  readonly entries: readonly ManifestEntry[]
  readonly emptyDirs: readonly string[]
  readonly fileCount: number
  readonly totalSize: number
  readonly sealedBytes: number
  readonly symlinksSkipped: number
}

/**
 * Seals a whole folder: every file becomes an individually keyed record with
 * a flat name (no structure on disk), then the manifest - the only place the
 * structure exists - is sealed. On any failure every artifact created by this
 * upload is unlinked and the typed error propagates.
 */
export async function sealTree(
  vaultKey: Uint8Array,
  io: FileVaultIo,
  sourceDir: string,
  recordsDir: string,
  manifestsDir: string,
  opts: SealTreeOptions
): Promise<TreeSealResult> {
  assertVaultKey(vaultKey)
  assertSafeRecordId(opts.recordId)
  const env = resolveFileVaultEnv(opts.env)
  const rootInfo = await io.stat(sourceDir)
  if (rootInfo === null || !rootInfo.isDirectory()) {
    throw new FileVaultError('filevault/invalid-argument', 'folder upload source is not a directory', { sourceDir })
  }
  const walk = await walkTree(io, sourceDir)
  const rootName = basename(resolve(sourceDir))
  let totalSize = 0
  for (const file of walk.files) totalSize += file.size
  opts.onTree?.({ fileCount: walk.files.length, totalSize, rootName })

  const createdRecords: string[] = []
  let manifestFile: string | null = null
  try {
    const entries: ManifestEntry[] = []
    let sealedBytes = 0
    await io.mkdir(recordsDir)
    await io.mkdir(manifestsDir)
    for (const file of walk.files) {
      const head = await io.readHead(file.absPath, 8192)
      opts.onFile?.(file.relPath, file.size, head)
      const memberRecordId = uuidV7(env)
      const plaintext = await io.readFile(file.absPath)
      if (plaintext === null) {
        throw new FileVaultError('filevault/io-failure', 'member file disappeared during sealing', { relPath: file.relPath })
      }
      const sealed = sealRecord({
        plaintext,
        recordId: memberRecordId,
        vaultKey,
        meta: { originalName: basename(file.relPath), declaredSize: file.size },
        chunkSize: opts.chunkSize,
        env
      })
      const memberPath = sealedRecordPath(recordsDir, memberRecordId)
      await io.writeFileAtomic(memberPath, sealed.wire)
      createdRecords.push(memberPath)
      sealedBytes += sealed.sealedSize
      zeroize(plaintext)
      entries.push({ relPath: file.relPath, size: file.size, sha256: sealed.sha256, mode: file.mode, recordId: memberRecordId })
    }
    const manifest: TreeManifest = {
      version: MANIFEST_VERSION,
      recordId: opts.recordId,
      rootName,
      createdAt: new Date(env.clock.now()).toISOString(),
      entries,
      emptyDirs: walk.emptyDirs
    }
    const sealedManifest = sealManifest(vaultKey, manifest, env)
    manifestFile = manifestPathFor(manifestsDir, opts.recordId)
    await io.writeFileAtomic(manifestFile, sealedManifest)
    sealedBytes += sealedManifest.length
    return {
      recordId: opts.recordId,
      rootName,
      manifestPath: manifestFile,
      entries,
      emptyDirs: walk.emptyDirs,
      fileCount: entries.length,
      totalSize,
      sealedBytes,
      symlinksSkipped: walk.symlinksSkipped
    }
  } catch (cause) {
    for (const path of createdRecords) {
      try {
        await io.unlink(path)
      } catch {
        // best effort rollback
      }
    }
    if (manifestFile !== null) {
      try {
        await io.unlink(manifestFile)
      } catch {
        // best effort rollback
      }
    }
    throw cause
  }
}

export interface UnsealTreeOptions {
  readonly recordsDir: string
  readonly manifestDir: string
  readonly restoreModes?: boolean
  readonly io: FileVaultIo
}

export interface TreeUnsealResult {
  readonly recordId: string
  readonly rootName: string
  readonly fileCount: number
  readonly totalBytes: number
  readonly entries: readonly ManifestEntry[]
  readonly emptyDirs: readonly string[]
}

async function rollbackUnseal(written: readonly string[], createdDirs: readonly string[], io: FileVaultIo): Promise<void> {
  for (const path of written) {
    try {
      await io.unlink(path)
    } catch {
      // best effort
    }
  }
  const ordered = createdDirs.slice().sort((a, b) => b.length - a.length)
  for (const dir of ordered) {
    try {
      await io.rmdir(dir)
    } catch {
      // non-empty (pre-existing content) stays
    }
  }
}

/**
 * Reconstructs a sealed tree under `destDir`. The WHOLE manifest (auth,
 * structure, path safety) is validated before anything is written; each
 * member is verified against its manifest size and sha256; any failure rolls
 * back everything written so far and surfaces a typed error.
 */
export async function unsealTree(
  vaultKey: Uint8Array,
  recordId: string,
  destDir: string,
  opts: UnsealTreeOptions
): Promise<TreeUnsealResult> {
  const io = opts.io
  assertSafeRecordId(recordId)
  const manifestFile = manifestPathFor(opts.manifestDir, recordId)
  const sealedManifest = await io.readFile(manifestFile)
  if (sealedManifest === null) {
    throw new FileVaultError('filevault/record-corrupt', 'tree manifest is missing', { recordId })
  }
  const manifest = openManifest(vaultKey, recordId, sealedManifest)
  if (manifest.recordId !== recordId) {
    throw corrupt('manifest record id does not match the requested record', {
      requested: recordId,
      manifest: manifest.recordId
    })
  }
  for (const entry of manifest.entries) {
    assertSafeRecordId(entry.recordId)
    assertSafeRelPath(entry.relPath)
  }
  for (const dir of manifest.emptyDirs) assertSafeRelPath(dir)

  await io.mkdir(destDir)
  const written: string[] = []
  const createdDirs: string[] = []
  try {
    let totalBytes = 0
    for (const entry of manifest.entries) {
      const sealedPath = sealedRecordPath(opts.recordsDir, entry.recordId)
      const wire = await io.readFile(sealedPath)
      if (wire === null) {
        throw corrupt('tree member record is missing', { relPath: entry.relPath, recordId: entry.recordId })
      }
      const opened = openRecord(vaultKey, entry.recordId, wire)
      const destination = resolveUnder(destDir, entry.relPath)
      if (opened.totals.bytesProcessed !== entry.size) {
        zeroize(opened.plaintext)
        throw corrupt('member file size does not match the manifest', {
          relPath: entry.relPath,
          expected: entry.size,
          actual: opened.totals.bytesProcessed
        })
      }
      if (opened.meta.sha256 !== entry.sha256) {
        zeroize(opened.plaintext)
        throw corrupt('member file sha256 does not match the manifest', {
          relPath: entry.relPath,
          expected: entry.sha256,
          actual: opened.meta.sha256
        })
      }
      const parent = dirname(destination)
      if ((await io.stat(parent)) === null) {
        createdDirs.push(parent)
        await io.mkdir(parent)
      }
      try {
        await io.writeFileAtomic(destination, opened.plaintext)
      } finally {
        zeroize(opened.plaintext)
      }
      written.push(destination)
      totalBytes += opened.totals.bytesProcessed
      if ((opts.restoreModes ?? true) && entry.mode !== undefined && process.platform !== 'win32') {
        await io.chmod(destination, entry.mode)
      }
    }
    for (const dir of manifest.emptyDirs) {
      const path = resolveUnder(destDir, dir)
      if ((await io.stat(path)) === null) {
        createdDirs.push(path)
        await io.mkdir(path)
      }
    }
    return {
      recordId,
      rootName: manifest.rootName,
      fileCount: manifest.entries.length,
      totalBytes,
      entries: manifest.entries,
      emptyDirs: manifest.emptyDirs
    }
  } catch (cause) {
    await rollbackUnseal(written, createdDirs, io)
    throw cause
  }
}

// ---------------------------------------------------------------------------
// Quarantine (consent-gated restore)
// ---------------------------------------------------------------------------

export const QUARANTINE_INDEX_NAME = 'index.sifq'
const QUARANTINE_INDEX_AAD = 'filevault/quarantine/index/1'
const QUARANTINE_INDEX_VERSION = 1
export const DEFAULT_CONSENT_TTL_MS = 10 * 60 * 1000

export interface QuarantineVerdictRecord {
  readonly severity: number
  readonly action: ScanAction
  readonly rules: readonly string[]
}

export interface PendingConsent {
  /** sha256 (hex) of the raw consent token - the token is never stored. */
  readonly tokenHash: string
  readonly expiresAtMs: number
}

export interface QuarantineEntry {
  readonly recordId: string
  readonly originalName: string
  readonly storedName: string
  readonly size: number
  readonly sha256: string
  /** ISO timestamp of the quarantine event. */
  readonly at: string
  readonly verdict: QuarantineVerdictRecord
  restoredAt?: string
  pendingConsent?: PendingConsent
}

export interface QuarantineEntryView {
  readonly recordId: string
  readonly originalName: string
  readonly size: number
  readonly sha256: string
  readonly at: string
  readonly verdict: QuarantineVerdictRecord
  readonly restoredAt?: string
  readonly consentExpiresAt?: string
}

const verdictSchema = z.strictObject({
  severity: z.number().min(0).max(100),
  action: z.enum(['allow', 'warn', 'reject', 'quarantine']),
  rules: z.array(z.string().max(64)).max(64)
})

const pendingConsentSchema = z.strictObject({
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAtMs: z.number().int().positive()
})

const quarantineEntrySchema = z.strictObject({
  recordId: z.string().min(1).max(64),
  originalName: z.string().min(1).max(255),
  storedName: z.string().min(1).max(128),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  at: z.string().min(1),
  verdict: verdictSchema,
  restoredAt: z.string().optional(),
  pendingConsent: pendingConsentSchema.optional()
})

const quarantineIndexSchema = z.strictObject({
  version: z.literal(QUARANTINE_INDEX_VERSION),
  entries: z.array(quarantineEntrySchema)
})

export interface QuarantineOptions {
  readonly dir: string
  readonly vaultKey: Uint8Array
  readonly io: FileVaultIo
  readonly env?: Partial<FileVaultEnv>
  readonly consentTtlMs?: number
}

/**
 * Suspicious uploads are MOVED under opaque stored names (`q-<token>`) so the
 * original name never exists in plaintext inside the quarantine area. All
 * metadata lives in the sealed index. Restore requires a one-time consent
 * token (only its sha256 is persisted) that expires.
 */
export class QuarantineStore {
  private readonly dir: string
  private readonly io: FileVaultIo
  private readonly env: FileVaultEnv
  private readonly consentTtlMs: number
  private indexKey: Uint8Array
  private entries: QuarantineEntry[] | null = null

  constructor(opts: QuarantineOptions) {
    assertVaultKey(opts.vaultKey)
    this.dir = opts.dir
    this.io = opts.io
    this.env = resolveFileVaultEnv(opts.env)
    this.consentTtlMs = opts.consentTtlMs ?? DEFAULT_CONSENT_TTL_MS
    this.indexKey = hkdf32(opts.vaultKey, 'quarantine', 'index/1')
  }

  private get indexPath(): string {
    return join(this.dir, QUARANTINE_INDEX_NAME)
  }

  private async loadIndex(): Promise<QuarantineEntry[]> {
    if (this.entries !== null) return this.entries
    this.entries = await this.readIndexWith(this.indexKey)
    return this.entries
  }

  /** Decrypts the index under an explicit key (rotation probes too). */
  private async readIndexWith(key: Uint8Array): Promise<QuarantineEntry[]> {
    const raw = await this.io.readFile(this.indexPath)
    if (raw === null) return []
    let plain: Uint8Array
    try {
      const box = parseSealedBox('xchacha20-poly1305', raw)
      plain = aeadOpen(box, key, utf8(QUARANTINE_INDEX_AAD))
    } catch (cause) {
      throw corrupt('quarantine index authentication failed (wrong vault key or tampered index)', {}, cause)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(fromUtf8(plain))
    } catch (cause) {
      throw corrupt('quarantine index is not valid JSON', {}, cause)
    } finally {
      zeroize(plain)
    }
    const shape = quarantineIndexSchema.safeParse(parsed)
    if (!shape.success) {
      throw corrupt('quarantine index failed structural validation', {
        issues: shape.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      })
    }
    return shape.data.entries.map((entry) => ({ ...entry }))
  }

  private async saveIndex(): Promise<void> {
    const entries = this.entries ?? (await this.loadIndex())
    await this.io.mkdir(this.dir)
    const payload = utf8(JSON.stringify({ version: QUARANTINE_INDEX_VERSION, entries }))
    const box = aeadSeal('xchacha20-poly1305', this.indexKey, this.env.random.bytes(24), payload, utf8(QUARANTINE_INDEX_AAD))
    await this.io.writeFileAtomic(this.indexPath, serializeSealedBox(box))
  }

  /** Re-seals the index under a new vault key (vault-key rotation, retry-safe). */
  async rotateVaultKey(newVaultKey: Uint8Array): Promise<void> {
    assertVaultKey(newVaultKey)
    const nextKey = hkdf32(newVaultKey, 'quarantine', 'index/1')
    try {
      this.entries = await this.readIndexWith(this.indexKey)
    } catch (cause) {
      try {
        this.entries = await this.readIndexWith(nextKey)
      } catch {
        throw cause
      }
    }
    zeroize(this.indexKey)
    this.indexKey = nextKey
    await this.saveIndex()
  }

  /** Moves a suspicious file under an opaque name and records it. */
  async quarantineFile(sourcePath: string, originalName: string, verdict: QuarantineVerdictRecord): Promise<QuarantineEntry> {
    const safeOriginal = validateOriginalName(originalName)
    const info = await this.io.stat(sourcePath)
    if (info === null || !info.isFile()) {
      throw new FileVaultError('filevault/invalid-argument', 'quarantine source is not a regular file', { sourcePath })
    }
    const bytes = await this.io.readFile(sourcePath)
    if (bytes === null) {
      throw new FileVaultError('filevault/io-failure', 'quarantine source cannot be read', { sourcePath })
    }
    await this.io.mkdir(this.dir)
    const storedName = `q-${randomToken(this.env, 16)}`
    await this.moveStored(sourcePath, join(this.dir, storedName))
    const entry = this.newEntry(storedName, safeOriginal, bytes, info.size, verdict)
    const entries = await this.loadIndex()
    entries.push(entry)
    await this.saveIndex()
    return entry
  }

  /** Quarantines in-memory bytes (uploads that never had a source file). */
  async quarantineBytes(bytes: Uint8Array, originalName: string, verdict: QuarantineVerdictRecord, size = bytes.length): Promise<QuarantineEntry> {
    const safeOriginal = validateOriginalName(originalName)
    await this.io.mkdir(this.dir)
    const storedName = `q-${randomToken(this.env, 16)}`
    await this.io.writeFileAtomic(join(this.dir, storedName), bytes)
    const entry = this.newEntry(storedName, safeOriginal, bytes, size, verdict)
    const entries = await this.loadIndex()
    entries.push(entry)
    await this.saveIndex()
    return entry
  }

  /** Builds one validated index entry for an already-stored payload. */
  private newEntry(storedName: string, safeOriginal: string, bytes: Uint8Array, size: number, verdict: QuarantineVerdictRecord): QuarantineEntry {
    return {
      recordId: uuidV7(this.env),
      originalName: safeOriginal.slice(0, 255),
      storedName,
      size,
      sha256: sha256Hex(bytes),
      at: new Date(this.env.clock.now()).toISOString(),
      verdict: { severity: verdict.severity, action: verdict.action, rules: [...verdict.rules] }
    }
  }

  private async moveStored(from: string, to: string): Promise<void> {
    try {
      await this.io.rename(from, to)
      return
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code !== 'EXDEV') throw cause
    }
    const bytes = await this.io.readFile(from)
    if (bytes === null) throw new FileVaultError('filevault/io-failure', 'cross-device move lost its source', { from })
    await this.io.writeFileAtomic(to, bytes)
    await this.io.unlink(from)
  }

  async list(): Promise<readonly QuarantineEntryView[]> {
    const now = this.env.clock.now()
    return (await this.loadIndex()).map((entry) => toQuarantineView(entry, now))
  }

  async count(): Promise<number> {
    return (await this.loadIndex()).length
  }

  async get(recordId: string): Promise<QuarantineEntryView | null> {
    const now = this.env.clock.now()
    const entry = (await this.loadIndex()).find((candidate) => candidate.recordId === recordId)
    return entry ? toQuarantineView(entry, now) : null
  }

  /**
   * Issues a one-time restore consent token. The raw token is returned
   * EXACTLY ONCE; only its sha256 is persisted.
   */
  async issueRestoreConsent(recordId: string): Promise<{ token: string; expiresAt: Date }> {
    const entries = await this.loadIndex()
    const entry = entries.find((candidate) => candidate.recordId === recordId)
    if (!entry) throw new FileVaultError('filevault/quarantined', 'quarantine record not found', { recordId })
    if (entry.restoredAt) {
      throw new FileVaultError('filevault/quarantined', 'quarantine record was already restored', { recordId })
    }
    const token = randomToken(this.env, 24)
    const expiresAtMs = this.env.clock.now() + this.consentTtlMs
    entry.pendingConsent = { tokenHash: sha256Hex(utf8(token)), expiresAtMs }
    await this.saveIndex()
    return { token, expiresAt: new Date(expiresAtMs) }
  }

  /**
   * Restores a quarantined file to `destDir/originalName` with a valid,
   * unexpired consent token. One-time: the consent is consumed on success.
   * A wrong token does not consume the consent (a typo must not lock the
   * user out; brute force against 192 bits is infeasible).
   */
  async restore(recordId: string, destDir: string, token: string): Promise<{ path: string; size: number; sha256: string }> {
    const entries = await this.loadIndex()
    const entry = entries.find((candidate) => candidate.recordId === recordId)
    if (!entry) throw new FileVaultError('filevault/quarantined', 'quarantine record not found', { recordId })
    if (entry.restoredAt) {
      throw new FileVaultError('filevault/quarantined', 'quarantine record was already restored', { recordId })
    }
    const consent = entry.pendingConsent
    const now = this.env.clock.now()
    if (!consent || now >= consent.expiresAtMs) {
      if (consent) entry.pendingConsent = undefined
      await this.saveIndex()
      throw new FileVaultError('filevault/quarantined', 'restore requires a valid, unexpired consent token', { recordId })
    }
    const tokenHash = sha256Hex(utf8(token))
    if (!constantTimeEqual(Uint8Array.from(Buffer.from(tokenHash, 'hex')), Uint8Array.from(Buffer.from(consent.tokenHash, 'hex')))) {
      throw new FileVaultError('filevault/quarantined', 'consent token mismatch', { recordId })
    }
    await this.io.mkdir(destDir)
    const destination = join(destDir, entry.originalName)
    if ((await this.io.stat(destination)) !== null) {
      throw new FileVaultError('filevault/quarantined', 'restore destination already exists', { recordId, destination })
    }
    await this.moveStored(join(this.dir, entry.storedName), destination)
    entry.restoredAt = new Date(now).toISOString()
    entry.pendingConsent = undefined
    await this.saveIndex()
    return { path: destination, size: entry.size, sha256: entry.sha256 }
  }

  /**
   * Purges every entry quarantined strictly before `before`. Payloads that
   * cannot be deleted stay tracked (never lose track of a file).
   */
  async purge(before: Date): Promise<readonly string[]> {
    const entries = await this.loadIndex()
    const purged: string[] = []
    const kept: QuarantineEntry[] = []
    for (const entry of entries) {
      const atMs = Date.parse(entry.at)
      if (Number.isNaN(atMs) || atMs >= before.getTime()) {
        kept.push(entry)
        continue
      }
      try {
        await this.io.unlink(join(this.dir, entry.storedName))
        purged.push(entry.recordId)
      } catch {
        kept.push(entry)
      }
    }
    if (purged.length > 0) {
      this.entries = kept
      await this.saveIndex()
    }
    return purged
  }

  /** Wipes derived key material when the store is retired. */
  dispose(): void {
    zeroize(this.indexKey)
    this.entries = null
  }
}

/** Validates and reduces a caller-supplied original name for the sealed index. */
function validateOriginalName(originalName: string): string {
  const safe = basename(String(originalName ?? ''))
  if (safe.length === 0 || safe === '.' || safe === '..') {
    throw new FileVaultError('filevault/invalid-argument', 'original name is not usable', { originalName })
  }
  return safe
}

function toQuarantineView(entry: QuarantineEntry, now: number): QuarantineEntryView {
  const view: {
    recordId: string
    originalName: string
    size: number
    sha256: string
    at: string
    verdict: QuarantineVerdictRecord
    restoredAt?: string
    consentExpiresAt?: string
  } = {
    recordId: entry.recordId,
    originalName: entry.originalName,
    size: entry.size,
    sha256: entry.sha256,
    at: entry.at,
    verdict: entry.verdict
  }
  if (entry.restoredAt !== undefined) view.restoredAt = entry.restoredAt
  if (entry.pendingConsent && now < entry.pendingConsent.expiresAtMs) {
    view.consentExpiresAt = new Date(entry.pendingConsent.expiresAtMs).toISOString()
  }
  return view
}

// ---------------------------------------------------------------------------
// Vault index (sealed)
// ---------------------------------------------------------------------------

const VAULT_INDEX_NAME = 'index.sifx'
const VAULT_INDEX_AAD = 'filevault/index/1'

const vaultIndexEntrySchema = z.strictObject({
  recordId: z.string().min(1).max(64),
  kind: z.enum(['file', 'tree']),
  name: z.string().min(1).max(512),
  size: z.number().int().nonnegative(),
  sealedSize: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  at: z.string().min(1),
  mimeType: z.string().max(128).optional(),
  scanSeverity: z.number().min(0).max(100).optional(),
  scanAction: z.enum(['allow', 'warn', 'reject', 'quarantine']).optional(),
  fileCount: z.number().int().nonnegative().optional()
})

const vaultIndexSchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(vaultIndexEntrySchema)
})

export interface FileVaultIndexEntry {
  readonly recordId: string
  readonly kind: 'file' | 'tree'
  readonly name: string
  readonly size: number
  readonly sealedSize: number
  readonly sha256: string
  readonly at: string
  readonly mimeType?: string
  readonly scanSeverity?: number
  readonly scanAction?: 'allow' | 'warn' | 'reject' | 'quarantine'
  readonly fileCount?: number
}

// ---------------------------------------------------------------------------
// FileVault facade
// ---------------------------------------------------------------------------

export interface FileVaultOptions {
  /** Domain key-encryption key (32 bytes) from the host key hierarchy. */
  readonly vaultKey: Uint8Array
  /** Vault root directory (records/, manifests/, quarantine/, indexes). */
  readonly rootDir: string
  readonly io?: FileVaultIo
  readonly policy?: UploadPolicyInput
  readonly scanPolicy?: Partial<ScanPolicy>
  readonly consentTtlMs?: number
  readonly env?: Partial<FileVaultEnv>
}

export type UploadSource = { readonly path: string } | { readonly bytes: Uint8Array; readonly name: string }

export type UploadOutcome =
  | {
      readonly status: 'sealed'
      readonly recordId: string
      readonly name: string
      readonly size: number
      readonly sealedSize: number
      readonly sha256: string
      readonly mimeType: string
      readonly scan: { severity: number; action: 'allow' | 'warn'; rules: string[] }
      readonly warnings: readonly string[]
    }
  | {
      readonly status: 'quarantined'
      readonly quarantineRecordId: string
      readonly name: string
      readonly scan: { severity: number; action: 'quarantine' | 'reject'; rules: string[] }
    }

export interface TreeUploadOutcome {
  readonly status: 'sealed'
  readonly recordId: string
  readonly rootName: string
  readonly fileCount: number
  readonly totalSize: number
  readonly sealedBytes: number
  readonly emptyDirs: readonly string[]
  readonly warnings: readonly string[]
}

export interface DownloadOutcome {
  readonly path: string
  readonly size: number
  readonly sha256: string
  readonly originalName?: string
  readonly mimeType?: string
}

export interface FileVaultStats {
  readonly unlocked: boolean
  readonly fileRecords: number
  readonly treeRecords: number
  readonly sealedBytes: number
  readonly quarantined: number | null
  readonly policy: {
    readonly maxFileSize: number
    readonly maxTotalVaultSize: number
    readonly maxFilesPerUpload: number
    readonly blockedExtensionCount: number
    readonly rate: UploadRatePolicy
  }
}

const HEAD_BYTES = 8192

/**
 * The file vault: one sealed index, flat record storage, sealed tree
 * manifests, a quarantine with consent-gated restore and a policy engine.
 * The vault key is supplied by the host (its key hierarchy owns the
 * passphrase -> KEK path); `lock()` drops the vault's copy.
 */
export class FileVault {
  readonly rootDir: string
  readonly recordsDir: string
  readonly manifestsDir: string
  readonly quarantineDir: string
  readonly policy: UploadPolicy
  readonly scanPolicy: ScanPolicy
  private readonly io: FileVaultIo
  private readonly env: FileVaultEnv
  private readonly policyEngine: UploadPolicyEngine
  private vaultKey: Uint8Array
  private indexKey: Uint8Array
  private readonly quarantine: QuarantineStore
  private indexEntries: FileVaultIndexEntry[] | null = null
  private locked = false
  private queue: Promise<unknown> = Promise.resolve()

  constructor(opts: FileVaultOptions) {
    assertVaultKey(opts.vaultKey)
    if (typeof opts.rootDir !== 'string' || opts.rootDir.length === 0) {
      throw new FileVaultError('filevault/invalid-argument', 'FileVault requires a rootDir')
    }
    this.rootDir = opts.rootDir
    this.recordsDir = join(this.rootDir, 'records')
    this.manifestsDir = join(this.rootDir, 'manifests')
    this.quarantineDir = join(this.rootDir, 'quarantine')
    this.io = opts.io ?? nodeFileVaultIo()
    this.env = resolveFileVaultEnv(opts.env)
    this.policy = resolveUploadPolicy(opts.policy)
    this.scanPolicy = { ...DEFAULT_SCAN_POLICY, ...opts.scanPolicy }
    this.policyEngine = new UploadPolicyEngine(this.policy, () => this.env.clock.now())
    this.vaultKey = opts.vaultKey.slice()
    this.indexKey = hkdf32(this.vaultKey, 'index', 'index/1')
    this.quarantine = new QuarantineStore({
      dir: this.quarantineDir,
      vaultKey: this.vaultKey,
      io: this.io,
      env: this.env,
      consentTtlMs: opts.consentTtlMs
    })
  }

  isUnlocked(): boolean {
    return !this.locked
  }

  /** Drops the vault's key copies (lock screen). */
  lock(): void {
    if (this.locked) return
    this.locked = true
    zeroize(this.vaultKey, this.indexKey)
    this.indexEntries = null
    this.quarantine.dispose()
  }

  private requireUnlocked(): void {
    if (this.locked) throw new FileVaultError('filevault/locked', 'the file vault is locked')
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const run = this.queue.then(action, action)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async loadIndex(): Promise<FileVaultIndexEntry[]> {
    if (this.indexEntries !== null) return this.indexEntries
    this.indexEntries = await this.readIndexFile(this.indexKey)
    return this.indexEntries
  }

  /** Decrypts the on-disk index under an explicit key (rotation probes too). */
  private async readIndexFile(key: Uint8Array): Promise<FileVaultIndexEntry[]> {
    const raw = await this.io.readFile(join(this.rootDir, VAULT_INDEX_NAME))
    if (raw === null) return []
    let plain: Uint8Array
    try {
      const box = parseSealedBox('xchacha20-poly1305', raw)
      plain = aeadOpen(box, key, utf8(VAULT_INDEX_AAD))
    } catch (cause) {
      throw corrupt('vault index authentication failed (wrong vault key or tampered index)', {}, cause)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(fromUtf8(plain))
    } catch (cause) {
      throw corrupt('vault index is not valid JSON', {}, cause)
    } finally {
      zeroize(plain)
    }
    const shape = vaultIndexSchema.safeParse(parsed)
    if (!shape.success) {
      throw corrupt('vault index failed structural validation', {
        issues: shape.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      })
    }
    return shape.data.entries.map((entry) => ({ ...entry }))
  }

  private async saveIndex(): Promise<void> {
    this.requireUnlocked()
    const entries = this.indexEntries ?? []
    const payload = utf8(JSON.stringify({ version: 1, entries }))
    const box = aeadSeal('xchacha20-poly1305', this.indexKey, this.env.random.bytes(24), payload, utf8(VAULT_INDEX_AAD))
    await this.io.mkdir(this.rootDir)
    await this.io.writeFileAtomic(join(this.rootDir, VAULT_INDEX_NAME), serializeSealedBox(box))
  }

  /** Lists indexed records (newest first). */
  async listRecords(): Promise<readonly FileVaultIndexEntry[]> {
    this.requireUnlocked()
    return [...(await this.loadIndex())]
  }

  /** Live counts from disk + policy summary (quarantine count needs the key). */
  async stats(): Promise<FileVaultStats> {
    const countDir = async (dir: string, suffix: string): Promise<{ count: number; bytes: number }> => {
      let count = 0
      let bytes = 0
      for (const name of await this.io.readdir(dir)) {
        if (!name.endsWith(suffix)) continue
        const info = await this.io.stat(join(dir, name))
        if (info?.isFile()) {
          count++
          bytes += info.size
        }
      }
      return { count, bytes }
    }
    const files = await countDir(this.recordsDir, RECORD_EXT)
    const trees = await countDir(this.manifestsDir, MANIFEST_EXT)
    return {
      unlocked: !this.locked,
      fileRecords: files.count,
      treeRecords: trees.count,
      sealedBytes: files.bytes + trees.bytes,
      quarantined: this.locked ? null : await this.quarantine.count(),
      policy: {
        maxFileSize: this.policy.maxFileSize,
        maxTotalVaultSize: this.policy.maxTotalVaultSize,
        maxFilesPerUpload: this.policy.maxFilesPerUpload,
        blockedExtensionCount: this.policy.blockedExtensions.length,
        rate: this.policy.rate
      }
    }
  }

  /**
   * Full upload pipeline. The extension gate runs on the filename alone,
   * before any filesystem I/O on the source.
   */
  async uploadFile(source: UploadSource): Promise<UploadOutcome> {
    this.requireUnlocked()
    return this.enqueue(async () => {
      const name = 'path' in source ? basename(source.path) : source.name
      const extensionGate = this.policyEngine.checkExtension(name)
      if (!extensionGate.ok) {
        throw new FileVaultError('filevault/limit-exceeded', 'upload blocked by extension policy (checked before any I/O)', {
          reason: 'blocked-extension',
          name,
          extension: extensionGate.extension,
          blockedExtension: extensionGate.blockedExtension
        })
      }
      let bytes: Uint8Array
      if ('path' in source) {
        const info = await this.io.stat(source.path)
        if (info === null || !info.isFile()) {
          throw new FileVaultError('filevault/invalid-argument', 'upload source is not a regular file', { path: source.path })
        }
        bytes = (await this.io.readFile(source.path)) ?? new Uint8Array(0)
      } else {
        if (!(source.bytes instanceof Uint8Array)) {
          throw new FileVaultError('filevault/invalid-argument', 'upload bytes must be a Uint8Array')
        }
        bytes = source.bytes
      }
      const head = bytes.subarray(0, HEAD_BYTES)
      const sniffed = sniffType(head.subarray(0, SNIFF_HEAD_BYTES))
      throwIfRejected(this.policyEngine.checkFile({ name, size: bytes.length, sniffed }))
      const verdict = scanUpload(head, { declaredName: name, sniffed, totalSize: bytes.length }, this.scanPolicy)
      if (verdict.action === 'reject') {
        throw new FileVaultError('filevault/scan-threat', 'upload rejected by content scan', {
          name: safeName(name),
          severity: verdict.severity,
          findings: verdict.findings.map((finding) => ({ rule: finding.rule, evidence: finding.evidence }))
        })
      }
      if (verdict.action === 'quarantine') {
        const entry =
          'path' in source
            ? await this.quarantine.quarantineFile(source.path, name, summarizeVerdict(verdict))
            : await this.quarantine.quarantineBytes(bytes, name, summarizeVerdict(verdict))
        return {
          status: 'quarantined',
          quarantineRecordId: entry.recordId,
          name,
          scan: { severity: verdict.severity, action: verdict.action, rules: verdict.findings.map((finding) => finding.rule) }
        }
      }
      throwIfRejected(this.policyEngine.enforceUpload({ name, size: bytes.length, sniffed }))
      const recordId = uuidV7(this.env)
      const sealed = sealRecord({
        plaintext: bytes,
        recordId,
        vaultKey: this.vaultKey,
        meta: { originalName: name, mimeType: sniffed.mime, declaredSize: bytes.length },
        chunkSize: this.policy.chunkSize,
        env: this.env
      })
      await this.io.mkdir(this.recordsDir)
      await this.io.writeFileAtomic(sealedRecordPath(this.recordsDir, recordId), sealed.wire)
      this.policyEngine.recordSealed(sealed.sealedSize)
      const entries = await this.loadIndex()
      const entry: FileVaultIndexEntry = {
        recordId,
        kind: 'file',
        name,
        size: bytes.length,
        sealedSize: sealed.sealedSize,
        sha256: sealed.sha256,
        at: new Date(this.env.clock.now()).toISOString(),
        mimeType: sniffed.mime,
        scanSeverity: verdict.severity,
        scanAction: verdict.action
      }
      entries.push(entry)
      this.indexEntries = entries
      await this.saveIndex()
      const warnings: string[] =
        verdict.action === 'warn' ? [`content scan warned: ${verdict.findings.map((finding) => finding.rule).join(', ')}`] : []
      return {
        status: 'sealed',
        recordId,
        name,
        size: bytes.length,
        sealedSize: sealed.sealedSize,
        sha256: sealed.sha256,
        mimeType: sniffed.mime,
        scan: { severity: verdict.severity, action: verdict.action, rules: verdict.findings.map((finding) => finding.rule) },
        warnings
      }
    })
  }

  /**
   * Decrypts a record to `destPath` (a file path, or an existing directory -
   * then the sealed original name is used). The plaintext lands atomically,
   * so the destination never holds a partial or unverified payload.
   */
  async downloadRecord(recordId: string, destPath: string): Promise<DownloadOutcome> {
    this.requireUnlocked()
    assertSafeRecordId(recordId)
    const sealedPath = sealedRecordPath(this.recordsDir, recordId)
    const wire = await this.io.readFile(sealedPath)
    if (wire === null) {
      throw new FileVaultError('filevault/record-corrupt', 'record not found in vault', { recordId })
    }
    const reader = SealedRecordReader.open(this.vaultKey, recordId, wire)
    let target = destPath
    const existing = await this.io.stat(destPath)
    if (existing?.isDirectory()) {
      target = join(destPath, reader.meta.originalName)
    }
    const opened = reader.readAll()
    try {
      await this.io.writeFileAtomic(target, opened.plaintext)
    } finally {
      zeroize(opened.plaintext)
    }
    return {
      path: target,
      size: opened.totals.bytesProcessed,
      sha256: opened.meta.sha256,
      originalName: opened.meta.originalName,
      mimeType: opened.meta.mimeType
    }
  }

  /** Seals a whole folder through the tree manifest (structure stays hidden). */
  async uploadFolder(sourceDir: string): Promise<TreeUploadOutcome> {
    this.requireUnlocked()
    return this.enqueue(async () => {
      const warnings: string[] = []
      let reservedTotal = 0
      let result: TreeSealResult
      try {
        result = await sealTree(this.vaultKey, this.io, sourceDir, this.recordsDir, this.manifestsDir, {
          recordId: uuidV7(this.env),
          chunkSize: this.policy.chunkSize,
          env: this.env,
          onTree: (stats) => {
            throwIfRejected(this.policyEngine.enforceTreeUpload(stats))
            reservedTotal = stats.totalSize
          },
          onFile: (relPath, size, head) => {
            const name = basename(relPath)
            const extensionGate = this.policyEngine.checkExtension(name)
            if (!extensionGate.ok) {
              throw new FileVaultError('filevault/limit-exceeded', 'folder upload blocked by extension policy', {
                reason: 'blocked-extension',
                relPath,
                extension: extensionGate.extension,
                blockedExtension: extensionGate.blockedExtension
              })
            }
            const sniffed = sniffType(head.subarray(0, SNIFF_HEAD_BYTES))
            throwIfRejected(this.policyEngine.checkFile({ name, size, sniffed }))
            const verdict = scanUpload(head, { declaredName: name, sniffed, totalSize: size }, this.scanPolicy)
            if (verdict.action === 'reject') {
              throw new FileVaultError('filevault/scan-threat', 'folder upload rejected by content scan', {
                relPath,
                severity: verdict.severity,
                findings: verdict.findings.map((finding) => ({ rule: finding.rule, evidence: finding.evidence }))
              })
            }
            if (verdict.action === 'quarantine') {
              throw new FileVaultError('filevault/scan-threat', 'folder member would be quarantined; aborting the whole tree', {
                relPath,
                severity: verdict.severity,
                rules: verdict.findings.map((finding) => finding.rule)
              })
            }
            if (verdict.action === 'warn') {
              warnings.push(`${relPath}: ${verdict.findings.map((finding) => finding.rule).join(', ')}`)
            }
          }
        })
      } catch (cause) {
        if (reservedTotal > 0) this.policyEngine.recordRemoved(reservedTotal)
        throw cause
      }
      this.policyEngine.recordSealed(Math.max(0, result.sealedBytes - result.totalSize))
      const entries = await this.loadIndex()
      entries.push({
        recordId: result.recordId,
        kind: 'tree',
        name: result.rootName,
        size: result.totalSize,
        sealedSize: result.sealedBytes,
        sha256: '0'.repeat(64), // trees verify per member, not as one blob
        at: new Date(this.env.clock.now()).toISOString(),
        fileCount: result.fileCount
      })
      this.indexEntries = entries
      await this.saveIndex()
      return {
        status: 'sealed',
        recordId: result.recordId,
        rootName: result.rootName,
        fileCount: result.fileCount,
        totalSize: result.totalSize,
        sealedBytes: result.sealedBytes,
        emptyDirs: result.emptyDirs,
        warnings
      }
    })
  }

  /** Reconstructs a sealed tree (validated manifest, per-member verification). */
  async downloadFolder(recordId: string, destDir: string): Promise<TreeUnsealResult> {
    this.requireUnlocked()
    return unsealTree(this.vaultKey, recordId, destDir, {
      recordsDir: this.recordsDir,
      manifestDir: this.manifestsDir,
      io: this.io
    })
  }

  // -- quarantine delegation -------------------------------------------------

  async listQuarantined(): Promise<readonly QuarantineEntryView[]> {
    this.requireUnlocked()
    return this.quarantine.list()
  }

  async issueRestoreConsent(recordId: string): Promise<{ token: string; expiresAt: Date }> {
    this.requireUnlocked()
    return this.enqueue(() => this.quarantine.issueRestoreConsent(recordId))
  }

  async restoreQuarantined(recordId: string, destDir: string, token: string): Promise<{ path: string; size: number; sha256: string }> {
    this.requireUnlocked()
    return this.enqueue(() => this.quarantine.restore(recordId, destDir, token))
  }

  async purgeQuarantine(before: Date): Promise<readonly string[]> {
    this.requireUnlocked()
    return this.enqueue(() => this.quarantine.purge(before))
  }

  // -- vault-key rotation ----------------------------------------------------

  /**
   * Rotates the vault key: every record's key slot and sealed metadata is
   * re-wrapped under the new key (payload untouched), manifests and both
   * sealed indexes are re-sealed. Each artifact write is atomic, so an
   * interrupted rotation is completed by retrying.
   */
  async rotateVaultKey(newVaultKey: Uint8Array): Promise<void> {
    this.requireUnlocked()
    assertVaultKey(newVaultKey)
    return this.enqueue(async () => {
      const oldKey = this.vaultKey
      await this.io.mkdir(this.recordsDir)
      for (const name of await this.io.readdir(this.recordsDir)) {
        if (!name.endsWith(RECORD_EXT)) continue
        const recordId = name.slice(0, -RECORD_EXT.length)
        const recordPath = join(this.recordsDir, name)
        const wire = await this.io.readFile(recordPath)
        if (wire === null) continue
        let rotated: Uint8Array
        try {
          rotated = rotateRecordKeySlot(oldKey, newVaultKey, recordId, wire, this.env)
        } catch (cause) {
          if (!isFileVaultError(cause) || cause.code !== 'filevault/record-corrupt') throw cause
          // Already rotated by a previous interrupted attempt?
          SealedRecordReader.open(newVaultKey, recordId, wire).close()
          continue
        }
        await this.io.writeFileAtomic(recordPath, rotated)
      }
      await this.io.mkdir(this.manifestsDir)
      for (const name of await this.io.readdir(this.manifestsDir)) {
        if (!name.endsWith(MANIFEST_EXT)) continue
        const recordId = name.slice(0, -MANIFEST_EXT.length)
        const manifestPath = manifestPathFor(this.manifestsDir, recordId)
        const blob = await this.io.readFile(manifestPath)
        if (blob === null) continue
        let manifest: TreeManifest
        try {
          manifest = openManifest(oldKey, recordId, blob)
        } catch (cause) {
          // Already re-sealed under the new key on a previous attempt?
          try {
            openManifest(newVaultKey, recordId, blob)
            continue
          } catch {
            throw cause
          }
        }
        await this.io.writeFileAtomic(manifestPath, sealManifest(newVaultKey, manifest, this.env))
      }
      // Index under the new key (retry-safe: it may already have been rotated).
      const nextIndexKey = hkdf32(newVaultKey, 'index', 'index/1')
      try {
        this.indexEntries = await this.readIndexFile(this.indexKey)
      } catch (cause) {
        try {
          this.indexEntries = await this.readIndexFile(nextIndexKey)
        } catch {
          throw cause
        }
      }
      zeroize(this.indexKey)
      this.indexKey = nextIndexKey
      await this.saveIndex()
      await this.quarantine.rotateVaultKey(newVaultKey)
      zeroize(this.vaultKey)
      this.vaultKey = newVaultKey.slice()
    })
  }

  /** Deletes one indexed record (zero overwrite then unlink) and its index entry. */
  async purgeRecord(recordId: string): Promise<void> {
    this.requireUnlocked()
    assertSafeRecordId(recordId)
    return this.enqueue(async () => {
      const entries = await this.loadIndex()
      const entry = entries.find((candidate) => candidate.recordId === recordId)
      if (!entry) throw new FileVaultError('filevault/record-corrupt', 'record is not in the vault index', { recordId })
      if (entry.kind === 'file') {
        const recordPath = sealedRecordPath(this.recordsDir, recordId)
        const wire = await this.io.readFile(recordPath)
        if (wire !== null) {
          await this.io.writeFileAtomic(recordPath, new Uint8Array(wire.length))
          await this.io.unlink(recordPath)
        }
      } else {
        const manifestPath = manifestPathFor(this.manifestsDir, recordId)
        const manifestBlob = await this.io.readFile(manifestPath)
        if (manifestBlob !== null) {
          const manifest = openManifest(this.vaultKey, recordId, manifestBlob)
          for (const member of manifest.entries) {
            const memberPath = sealedRecordPath(this.recordsDir, member.recordId)
            const memberWire = await this.io.readFile(memberPath)
            if (memberWire !== null) {
              await this.io.writeFileAtomic(memberPath, new Uint8Array(memberWire.length))
              await this.io.unlink(memberPath)
            }
          }
          await this.io.unlink(manifestPath)
        }
      }
      this.indexEntries = entries.filter((candidate) => candidate.recordId !== recordId)
      await this.saveIndex()
    })
  }
}
