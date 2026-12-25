/**
 * SelfImpulse anti-tamper - signed integrity manifests.
 *
 * An integrity manifest is a canonical JSON document listing every file the
 * app ships, each with its size and SHA-256, folded into a Merkle root. The
 * document is signed (Ed25519 by default, see ./signing.ts) and wrapped in a
 * small binary envelope:
 *
 *   ['S','I','M','1'][version u8][manifestLen u32be]
 *   [canonical JSON manifest][schemeId u8][signature]
 *
 * Verification is fail-closed and layered:
 *   1. envelope parses (magic, version, bounded length, no truncation),
 *   2. body is strict UTF-8 and valid JSON,
 *   3. body re-serializes to exactly the signed bytes (catches any mutation
 *      that would decouple the parsed meaning from the signed text),
 *   4. every entry is well formed and path-safe,
 *   5. the Merkle root matches the entry set,
 *   6. the signature verifies over a domain-separated hash of the body,
 *   7. every listed file is present, the right size and the right hash,
 *      and no unlisted file appeared in the covered tree.
 *
 * `inspectManifest` answers a full report for untrusted input and never throws
 * on it; `verifyManifest` turns a failed report into a typed error. The fs
 * helpers are main-process only (they use `node:fs`), while the in-memory
 * verifier works anywhere a `ManifestFileSource` is injected.
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { SelfImpulseError, canonicalJson } from '@shared/contracts'
import {
  concat,
  constantTimeEqual,
  domainHash,
  readU32be,
  sha256Hex,
  toHex,
  utf8,
  utf8Strict,
  writeU32be,
  writeU64be
} from './crypto'
import { MerkleTree } from './merkle'
import {
  DEFAULT_SIGNATURE_SCHEME_ID,
  decodeSignatureBlob,
  encodeSignatureBlob,
  signMessage,
  verifyMessage
} from './signing'

export const MANIFEST_MAGIC = 'SIM1'
export const MANIFEST_VERSION = 1
export const MANIFEST_HEADER_LEN = 4 + 1 + 4
/** Domain for the signature preimage; versioned so a format change is a new domain. */
export const MANIFEST_SIGNATURE_DOMAIN = 'selfimpulse/v1/integrity-manifest'
/** Domain for one entry's Merkle leaf. */
export const MANIFEST_ENTRY_DOMAIN = 'selfimpulse/v1/manifest-entry'
export const DEFAULT_MANIFEST_FILE_NAME = 'selfimpulse-integrity-manifest.bin'
export const DEFAULT_VERIFY_CHUNK_BYTES = 256 * 1024
/** Upper bound on the JSON body; a manifest is a file list, not a payload. */
export const MAX_MANIFEST_BODY_BYTES = 64 * 1024 * 1024

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

export interface ManifestEntry {
  /** Forward-slash relative path, unique within the manifest. */
  readonly path: string
  readonly size: number
  /** Lowercase hex SHA-256 of the file bytes. */
  readonly sha256: string
  /** POSIX mode bits when the build recorded them. */
  readonly mode?: number
}

export interface IntegrityManifest {
  readonly version: number
  readonly createdAt: string
  readonly appId: string
  readonly entries: readonly ManifestEntry[]
  /** Hex Merkle root over the per-entry leaves, in entry order. */
  readonly merkleRoot: string
}

export interface ManifestFileInput {
  readonly path: string
  readonly bytes: Uint8Array
  readonly mode?: number
}

export type ManifestFailureKind =
  | 'malformed-manifest'
  | 'signature-invalid'
  | 'merkle-mismatch'
  | 'missing-file'
  | 'size-mismatch'
  | 'hash-mismatch'
  | 'unexpected-file'
  | 'source-error'

export interface ManifestFailure {
  readonly kind: ManifestFailureKind
  readonly path?: string
  readonly detail: string
  readonly expected?: string
  readonly actual?: string
}

export interface ManifestVerifyReport {
  readonly ok: boolean
  readonly manifest: IntegrityManifest | null
  readonly failures: readonly ManifestFailure[]
  /** Files that hashed correctly. */
  readonly checkedCount: number
  readonly verifiedAt: string
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/**
 * A manifest path names a file inside the covered tree and nothing else:
 * relative, forward slashes, no empty/`.`/`..` segments, no NUL. The verifier
 * refuses anything else before it ever touches a file source, so a signed
 * manifest cannot point the walker outside its directory.
 */
export function isSafeManifestPath(candidate: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 1024) return false
  if (candidate.includes('\0') || candidate.includes('\\')) return false
  if (candidate.startsWith('/')) return false
  if (/^[a-zA-Z]:/.test(candidate)) return false
  return candidate.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

function assertSafePath(candidate: string): void {
  if (!isSafeManifestPath(candidate)) {
    throw new SelfImpulseError('INVALID_INPUT', 'manifest path must be a safe relative forward-slash path', {
      details: { path: candidate }
    })
  }
}

// ---------------------------------------------------------------------------
// Leaves, canonical form, envelope
// ---------------------------------------------------------------------------

/** One entry's Merkle leaf: domain hash over path, size and content digest. */
export function manifestEntryLeaf(
  entry: Pick<ManifestEntry, 'path' | 'size' | 'sha256'>
): Uint8Array {
  return domainHash(
    MANIFEST_ENTRY_DOMAIN,
    utf8(entry.path),
    writeU64be(entry.size),
    utf8(entry.sha256)
  )
}

/** Canonical JSON text of a manifest (sorted keys, no whitespace). */
export function manifestCanonicalJson(manifest: IntegrityManifest): string {
  return canonicalJson(manifest)
}

/** Signature preimage: domain-separated hash of the canonical body bytes. */
function manifestSignatureMessage(canonicalBytes: Uint8Array): Uint8Array {
  return domainHash(MANIFEST_SIGNATURE_DOMAIN, canonicalBytes)
}

function merkleRootOf(entries: readonly ManifestEntry[]): string {
  return toHex(new MerkleTree(entries.map((entry) => manifestEntryLeaf(entry))).root)
}

/** Wraps a canonical body and a signature blob in the binary envelope. */
export function manifestToBlob(
  canonicalManifestBytes: Uint8Array,
  signatureBlob: Uint8Array
): Uint8Array {
  if (canonicalManifestBytes.length === 0 || canonicalManifestBytes.length > MAX_MANIFEST_BODY_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', 'manifest body length out of range', {
      details: { length: canonicalManifestBytes.length }
    })
  }
  if (signatureBlob.length < 2) {
    throw new SelfImpulseError('INVALID_INPUT', 'manifest signature blob is empty')
  }
  const header = new Uint8Array(MANIFEST_HEADER_LEN)
  for (let i = 0; i < 4; i++) header[i] = MANIFEST_MAGIC.charCodeAt(i)
  header[4] = MANIFEST_VERSION
  header.set(writeU32be(canonicalManifestBytes.length), 5)
  return concat(header, canonicalManifestBytes, signatureBlob)
}

export interface ParsedManifestBlob {
  readonly version: number
  readonly canonicalBytes: Uint8Array
  readonly signatureBlob: Uint8Array
}

/** Splits the envelope; malformed input raises a typed error. */
export function parseManifestBlob(blob: Uint8Array): ParsedManifestBlob {
  if (!(blob instanceof Uint8Array) || blob.length < MANIFEST_HEADER_LEN + 2) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'manifest blob truncated', {
      details: { length: blob?.length ?? 0 }
    })
  }
  for (let i = 0; i < 4; i++) {
    if (blob[i] !== MANIFEST_MAGIC.charCodeAt(i)) {
      throw new SelfImpulseError('STORAGE_CORRUPT', 'manifest blob magic mismatch')
    }
  }
  if (blob[4] !== MANIFEST_VERSION) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'unsupported manifest version', {
      details: { version: blob[4] }
    })
  }
  const bodyLen = readU32be(blob, 5)
  if (bodyLen === 0 || bodyLen > MAX_MANIFEST_BODY_BYTES) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'manifest body length out of range', {
      details: { bodyLen }
    })
  }
  if (MANIFEST_HEADER_LEN + bodyLen + 2 > blob.length) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'manifest body truncated', {
      details: { bodyLen, blobLength: blob.length }
    })
  }
  return {
    version: MANIFEST_VERSION,
    canonicalBytes: blob.subarray(MANIFEST_HEADER_LEN, MANIFEST_HEADER_LEN + bodyLen),
    signatureBlob: blob.subarray(MANIFEST_HEADER_LEN + bodyLen)
  }
}

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

export interface BuildManifestOptions {
  readonly appId?: string
  /** Signature scheme id; defaults to Ed25519. */
  readonly schemeId?: number
  /** Clock injection for deterministic builds and tests. */
  readonly now?: () => Date
}

/**
 * Builds a signed manifest over `files`. Entries are sorted by path and
 * deduplicated (a duplicate path is an error, never a silent overwrite: two
 * files claiming one name is exactly what a repack looks like).
 */
export function buildManifest(
  files: readonly ManifestFileInput[],
  signingSecretKey: Uint8Array,
  opts: BuildManifestOptions = {}
): Uint8Array {
  if (files.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'manifest must cover at least one file')
  }
  const seen = new Set<string>()
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const entries: ManifestEntry[] = []
  for (const file of sorted) {
    assertSafePath(file.path)
    if (seen.has(file.path)) {
      throw new SelfImpulseError('INVALID_INPUT', 'duplicate manifest path', {
        details: { path: file.path }
      })
    }
    seen.add(file.path)
    if (!(file.bytes instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'manifest file bytes must be a Uint8Array', {
        details: { path: file.path }
      })
    }
    const entry: ManifestEntry = {
      path: file.path,
      size: file.bytes.length,
      sha256: sha256Hex(file.bytes)
    }
    if (file.mode !== undefined) {
      if (!Number.isSafeInteger(file.mode) || file.mode < 0 || file.mode > 0o7777) {
        throw new SelfImpulseError('INVALID_INPUT', 'manifest entry mode out of range', {
          details: { path: file.path, mode: file.mode }
        })
      }
      entries.push({ ...entry, mode: file.mode })
    } else {
      entries.push(entry)
    }
  }
  const manifest: IntegrityManifest = {
    version: MANIFEST_VERSION,
    createdAt: (opts.now ?? (() => new Date()))().toISOString(),
    appId: opts.appId ?? 'selfimpulse',
    entries,
    merkleRoot: merkleRootOf(entries)
  }
  const canonicalBytes = utf8(manifestCanonicalJson(manifest))
  const schemeId = opts.schemeId ?? DEFAULT_SIGNATURE_SCHEME_ID
  const signature = signMessage(schemeId, signingSecretKey, manifestSignatureMessage(canonicalBytes))
  return manifestToBlob(canonicalBytes, encodeSignatureBlob(schemeId, signature))
}

// ---------------------------------------------------------------------------
// File sources - streaming, bounded memory, injectable
// ---------------------------------------------------------------------------

/**
 * Where the verifier reads covered files from. `size` is consulted first;
 * `read` only runs for files whose size already matched, and yields chunks so
 * a multi-gigabyte bundle never sits in memory at once.
 */
export interface ManifestFileSource {
  /** Byte size of `path`, or null when it is missing. */
  size(path: string): number | null
  /** Chunks of the file's bytes, in order. */
  read(path: string): Iterable<Uint8Array>
  /** Optional full listing (relative paths) enabling the unlisted-file check. */
  list?(): readonly string[]
}

/** An in-memory source over explicit files, chunked for the streaming path. */
export function mapFileSource(
  files: readonly ManifestFileInput[] | Readonly<Record<string, Uint8Array>>,
  opts: { chunkBytes?: number } = {}
): ManifestFileSource {
  const byPath = new Map<string, Uint8Array>()
  if (Array.isArray(files)) {
    for (const file of files) byPath.set(file.path, file.bytes)
  } else {
    for (const [filePath, bytes] of Object.entries(files)) byPath.set(filePath, bytes)
  }
  const chunkBytes = opts.chunkBytes ?? 64 * 1024
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'chunkBytes must be a positive integer')
  }
  return {
    size(candidate) {
      return byPath.get(candidate)?.length ?? null
    },
    read(candidate) {
      const bytes = byPath.get(candidate)
      if (bytes === undefined) {
        throw new SelfImpulseError('INVALID_INPUT', 'read called for a file the source does not hold', {
          details: { path: candidate }
        })
      }
      return (function* () {
        for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
          yield bytes.subarray(offset, offset + chunkBytes)
        }
      })()
    },
    list() {
      return [...byPath.keys()].sort()
    }
  }
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export interface InspectManifestOptions {
  /**
   * Ignore files on disk that the manifest does not list. Dangerous: an added
   * `.js` shim can hijack module resolution. Only for trees that legitimately
   * carry unlisted runtime state.
   */
  readonly allowExtraFiles?: boolean
}

interface ParsedEntryResult {
  readonly entries: ManifestEntry[] | null
  readonly failure: ManifestFailure | null
}

function parseManifestEntries(value: unknown): ParsedEntryResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { entries: null, failure: { kind: 'malformed-manifest', detail: 'manifest body is not an object' } }
  }
  const rawEntries = (value as Record<string, unknown>)['entries']
  if (!Array.isArray(rawEntries)) {
    return { entries: null, failure: { kind: 'malformed-manifest', detail: 'manifest entries is not an array' } }
  }
  const entries: ManifestEntry[] = []
  const seen = new Set<string>()
  for (const raw of rawEntries) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { entries: null, failure: { kind: 'malformed-manifest', detail: 'manifest entry is not an object' } }
    }
    const entry = raw as Record<string, unknown>
    const entryPath = entry['path']
    if (typeof entryPath !== 'string' || !isSafeManifestPath(entryPath)) {
      return {
        entries: null,
        failure: {
          kind: 'malformed-manifest',
          path: typeof entryPath === 'string' ? entryPath : undefined,
          detail: 'manifest entry has an unsafe or missing path'
        }
      }
    }
    const size = entry['size']
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
      return { entries: null, failure: { kind: 'malformed-manifest', path: entryPath, detail: 'manifest entry has an invalid size' } }
    }
    const digest = entry['sha256']
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
      return { entries: null, failure: { kind: 'malformed-manifest', path: entryPath, detail: 'manifest entry has an invalid sha256' } }
    }
    if (seen.has(entryPath)) {
      return { entries: null, failure: { kind: 'malformed-manifest', path: entryPath, detail: 'duplicate manifest entry' } }
    }
    seen.add(entryPath)
    const parsed: ManifestEntry = { path: entryPath, size, sha256: digest }
    if (entry['mode'] !== undefined) {
      const mode = entry['mode']
      if (typeof mode !== 'number' || !Number.isSafeInteger(mode) || mode < 0 || mode > 0o7777) {
        return { entries: null, failure: { kind: 'malformed-manifest', path: entryPath, detail: 'manifest entry mode is invalid' } }
      }
      entries.push({ ...parsed, mode })
    } else {
      entries.push(parsed)
    }
  }
  if (entries.length === 0) {
    return { entries: null, failure: { kind: 'malformed-manifest', detail: 'manifest covers no files' } }
  }
  return { entries, failure: null }
}

function fail(report: {
  failures: ManifestFailure[]
  manifest: IntegrityManifest | null
  checkedCount: number
  verifiedAt: string
}): ManifestVerifyReport {
  return {
    ok: false,
    manifest: report.manifest,
    failures: report.failures,
    checkedCount: report.checkedCount,
    verifiedAt: report.verifiedAt
  }
}

/**
 * Full fail-closed verification against a file source. Every problem is
 * collected into the report - malformed bytes, a bad signature, a Merkle
 * mismatch, missing/extra/changed files - so a caller can log the whole story.
 * Never throws for attacker-controlled input.
 */
export function inspectManifest(
  manifestBytes: Uint8Array,
  source: ManifestFileSource,
  publicKey: Uint8Array,
  opts: InspectManifestOptions = {}
): ManifestVerifyReport {
  const verifiedAt = new Date().toISOString()
  const failures: ManifestFailure[] = []
  const state = { failures, manifest: null as IntegrityManifest | null, checkedCount: 0, verifiedAt }

  // 1. Envelope.
  let parsed: ParsedManifestBlob
  try {
    parsed = parseManifestBlob(manifestBytes)
  } catch (cause) {
    failures.push({
      kind: 'malformed-manifest',
      detail: cause instanceof Error ? cause.message : 'manifest envelope is unparseable'
    })
    return fail(state)
  }

  // 2. Strict UTF-8 + JSON.
  let text: string
  try {
    text = utf8Strict(parsed.canonicalBytes)
  } catch {
    failures.push({ kind: 'malformed-manifest', detail: 'manifest body is not valid UTF-8' })
    return fail(state)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    failures.push({ kind: 'malformed-manifest', detail: 'manifest body is not valid JSON' })
    return fail(state)
  }

  // 3. Canonical re-serialization: the parsed meaning must reproduce the
  // signed bytes exactly, or every later check would judge different data.
  let canonicalBytes: Uint8Array
  try {
    canonicalBytes = utf8(canonicalJson(json))
  } catch {
    failures.push({ kind: 'malformed-manifest', detail: 'manifest body is not canonicalizable' })
    return fail(state)
  }
  if (!constantTimeEqual(canonicalBytes, parsed.canonicalBytes)) {
    failures.push({
      kind: 'malformed-manifest',
      detail: 'manifest body is not in canonical form (unsigned mutation attempt)'
    })
    return fail(state)
  }

  // 4. Entries + root fields.
  const { entries, failure: entryFailure } = parseManifestEntries(json)
  if (!entries) {
    if (entryFailure) failures.push(entryFailure)
    return fail(state)
  }
  const body = json as Record<string, unknown>
  const merkleRoot = body['merkleRoot']
  if (typeof merkleRoot !== 'string' || !/^[0-9a-f]{64}$/.test(merkleRoot)) {
    failures.push({ kind: 'malformed-manifest', detail: 'manifest merkleRoot is not a sha256 hex string' })
    return fail(state)
  }
  const createdAt = typeof body['createdAt'] === 'string' ? (body['createdAt'] as string) : ''
  const appId = typeof body['appId'] === 'string' ? (body['appId'] as string) : ''
  if (createdAt === '' || appId === '') {
    failures.push({ kind: 'malformed-manifest', detail: 'manifest is missing createdAt or appId' })
    return fail(state)
  }
  if (body['version'] !== MANIFEST_VERSION) {
    failures.push({ kind: 'malformed-manifest', detail: 'manifest body version is not supported' })
    return fail(state)
  }
  const manifest: IntegrityManifest = {
    version: MANIFEST_VERSION,
    createdAt,
    appId,
    entries,
    merkleRoot
  }
  state.manifest = manifest

  // 5. Merkle root over the entry set.
  const recomputed = merkleRootOf(entries)
  if (!constantTimeEqual(utf8(recomputed), utf8(merkleRoot))) {
    failures.push({
      kind: 'merkle-mismatch',
      detail: 'merkle root does not match the entry set',
      expected: merkleRoot,
      actual: recomputed
    })
    return fail(state)
  }

  // 6. Signature over the canonical body.
  const message = manifestSignatureMessage(parsed.canonicalBytes)
  let signatureOk = false
  try {
    const decoded = decodeSignatureBlob(parsed.signatureBlob)
    signatureOk = verifyMessage(decoded.schemeId, publicKey, message, decoded.signature)
  } catch {
    // A malformed signature blob is simply not a valid signature.
  }
  if (!signatureOk) {
    failures.push({
      kind: 'signature-invalid',
      detail: 'manifest signature does not verify under the issuer key'
    })
    return fail(state)
  }

  // 7. Files.
  for (const entry of entries) {
    let size: number | null
    try {
      size = source.size(entry.path)
    } catch (cause) {
      failures.push({
        kind: 'source-error',
        path: entry.path,
        detail: cause instanceof Error ? cause.message : 'file source size() threw'
      })
      continue
    }
    if (size === null) {
      failures.push({ kind: 'missing-file', path: entry.path, detail: 'file listed in the manifest is missing' })
      continue
    }
    if (size !== entry.size) {
      failures.push({
        kind: 'size-mismatch',
        path: entry.path,
        detail: 'file size differs from the manifest',
        expected: String(entry.size),
        actual: String(size)
      })
      continue
    }
    try {
      const hash = createHash('sha256')
      for (const chunk of source.read(entry.path)) hash.update(chunk)
      const actual = hash.digest('hex')
      if (actual !== entry.sha256) {
        failures.push({
          kind: 'hash-mismatch',
          path: entry.path,
          detail: 'file content hash differs from the manifest',
          expected: entry.sha256,
          actual
        })
        continue
      }
    } catch (cause) {
      failures.push({
        kind: 'source-error',
        path: entry.path,
        detail: cause instanceof Error ? cause.message : 'file source read() threw'
      })
      continue
    }
    state.checkedCount++
  }

  // 8. Unlisted files - an injected shim is the classic repack move.
  if (!opts.allowExtraFiles && source.list) {
    const listed = new Set(entries.map((entry) => entry.path))
    let present: readonly string[]
    try {
      present = source.list()
    } catch (cause) {
      failures.push({
        kind: 'source-error',
        detail: cause instanceof Error ? cause.message : 'file source list() threw'
      })
      present = []
    }
    for (const candidate of present) {
      if (!listed.has(candidate)) {
        failures.push({
          kind: 'unexpected-file',
          path: candidate,
          detail: 'file present in the covered tree but absent from the manifest'
        })
      }
    }
  }

  return {
    ok: failures.length === 0,
    manifest,
    failures,
    checkedCount: state.checkedCount,
    verifiedAt
  }
}

/**
 * Fail-closed wrapper: returns the verified manifest or throws
 * `SIGNATURE_INVALID` carrying the full failure list.
 */
export function verifyManifest(
  manifestBytes: Uint8Array,
  source: ManifestFileSource,
  publicKey: Uint8Array,
  opts: InspectManifestOptions = {}
): IntegrityManifest {
  const report = inspectManifest(manifestBytes, source, publicKey, opts)
  if (!report.ok || report.manifest === null) {
    throw new SelfImpulseError('SIGNATURE_INVALID', 'integrity manifest verification failed', {
      details: {
        failures: report.failures.map((f) => ({ kind: f.kind, path: f.path, detail: f.detail })),
        checkedCount: report.checkedCount
      }
    })
  }
  return report.manifest
}

// ---------------------------------------------------------------------------
// Filesystem helpers - MAIN PROCESS ONLY (node:fs)
// ---------------------------------------------------------------------------

export interface WalkDirectoryOptions {
  /** Directory names skipped at every level (default: node_modules, .git). */
  readonly skipDirectoryNames?: readonly string[]
  /** Path predicate on forward-slash relative paths. */
  readonly skip?: (relativePath: string) => boolean
}

/**
 * Lists every regular file under `dir` as sorted forward-slash relative
 * paths. Symlinks and special files are skipped: a covered tree has no
 * business containing them, and following them would let a planted link
 * pull files from outside into the manifest.
 */
export function walkDirectory(dir: string, opts: WalkDirectoryOptions = {}): string[] {
  const skipNames = new Set(opts.skipDirectoryNames ?? ['node_modules', '.git'])
  const out: string[] = []
  const walk = (relative: string): void => {
    const absolute = relative === '' ? dir : path.join(dir, ...relative.split('/'))
    const dirents = fs
      .readdirSync(absolute, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const dirent of dirents) {
      const child = relative === '' ? dirent.name : `${relative}/${dirent.name}`
      if (dirent.isDirectory()) {
        if (skipNames.has(dirent.name)) continue
        walk(child)
      } else if (dirent.isFile()) {
        if (opts.skip?.(child)) continue
        out.push(child)
      }
    }
  }
  walk('')
  return out
}

export interface VerifyManifestFsOptions extends InspectManifestOptions {
  /** Relative paths to skip, e.g. the manifest blob itself. */
  readonly skip?: readonly string[]
  readonly skipFn?: (relativePath: string) => boolean
  readonly chunkBytes?: number
}

/**
 * Verifies every file under `dir` against the manifest. Files are read in
 * bounded chunks through an open descriptor, closed on exhaustion, early
 * break and mid-iteration errors alike.
 */
export function verifyManifestFs(
  dir: string,
  manifestBytes: Uint8Array,
  publicKey: Uint8Array,
  opts: VerifyManifestFsOptions = {}
): ManifestVerifyReport {
  const skip = new Set(opts.skip ?? [DEFAULT_MANIFEST_FILE_NAME])
  const skipFn = opts.skipFn ?? (() => false)
  const chunkBytes = opts.chunkBytes ?? DEFAULT_VERIFY_CHUNK_BYTES
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'chunkBytes must be a positive integer')
  }
  const excluded = (candidate: string): boolean => skip.has(candidate) || skipFn(candidate)
  const relativePaths = walkDirectory(dir, { skip: excluded })
  const source: ManifestFileSource = {
    size(candidate) {
      if (excluded(candidate)) return null
      try {
        const stat = fs.statSync(path.join(dir, ...candidate.split('/')))
        return stat.isFile() ? stat.size : null
      } catch {
        return null
      }
    },
    read(candidate) {
      let fd: number
      try {
        fd = fs.openSync(path.join(dir, ...candidate.split('/')), 'r')
      } catch {
        throw new SelfImpulseError('STORAGE_CORRUPT', 'covered file vanished during verification', {
          details: { path: candidate }
        })
      }
      const total = fs.fstatSync(fd).size
      return (function* () {
        try {
          let offset = 0
          while (offset < total) {
            const take = Math.min(chunkBytes, total - offset)
            const buffer = Buffer.allocUnsafe(take)
            const read = fs.readSync(fd, buffer, 0, take, offset)
            if (read !== take) {
              throw new SelfImpulseError('STORAGE_CORRUPT', 'short read while verifying a covered file', {
                details: { path: candidate, read, take }
              })
            }
            offset += read
            yield new Uint8Array(buffer.buffer, buffer.byteOffset, read)
          }
        } finally {
          fs.closeSync(fd)
        }
      })()
    },
    list() {
      return relativePaths
    }
  }
  return inspectManifest(manifestBytes, source, publicKey, opts)
}

/** Builds a signed manifest directly from a directory tree. */
export function buildManifestFromDirectory(
  dir: string,
  signingSecretKey: Uint8Array,
  opts: BuildManifestOptions & { readonly skip?: readonly string[] } = {}
): Uint8Array {
  const skip = new Set(opts.skip ?? [])
  const files: ManifestFileInput[] = []
  for (const relative of walkDirectory(dir, { skip: (candidate) => skip.has(candidate) })) {
    files.push({
      path: relative,
      bytes: new Uint8Array(fs.readFileSync(path.join(dir, ...relative.split('/'))))
    })
  }
  return buildManifest(files, signingSecretKey, opts)
}

// ---------------------------------------------------------------------------
// Runtime watchdog - re-verify on an interval, trip the canary on drift
// ---------------------------------------------------------------------------

export interface WatchdogTimer {
  set(handler: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export interface ProtectOptions {
  /** Runs one verification and returns its report. */
  readonly verify: () => ManifestVerifyReport | Promise<ManifestVerifyReport>
  readonly intervalMs: number
  /** Called after the canary trips on a failed check. */
  readonly onViolation?: (report: ManifestVerifyReport) => void
  /** Called after every check, passing or failing. */
  readonly onTick?: (report: ManifestVerifyReport) => void
  /** Timer injection for tests; defaults to global setInterval. */
  readonly timer?: WatchdogTimer
  /** Verify once immediately at install time. */
  readonly immediate?: boolean
  /** Trip the canary on drift (default true). */
  readonly tripCanary?: boolean
  /** Canary sink override for tests. */
  readonly canary?: {
    trip(id: string, context?: Readonly<Record<string, unknown>>): unknown
  }
}

export interface ProtectHandle {
  stop(): void
  readonly lastReport: ManifestVerifyReport | null
  readonly violations: number
  readonly ticks: number
}

/** The canary id the watchdog trips; hosts register a listener for it. */
export const WATCHDOG_CANARY_ID = 'can_watchdog_integrity'

/**
 * Installs a periodic re-verification watchdog. On drift it trips the
 * watchdog canary and calls `onViolation`; the host decides the response
 * (lockdown, exit, vendor sync). It never crashes the process on its own.
 */
export function protect(opts: ProtectOptions): ProtectHandle {
  if (!Number.isSafeInteger(opts.intervalMs) || opts.intervalMs <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'watchdog interval must be a positive integer', {
      details: { intervalMs: opts.intervalMs }
    })
  }
  const timer: WatchdogTimer =
    opts.timer ?? {
      set: (handler, ms) => setInterval(handler, ms),
      clear: (handle) => clearInterval(handle as ReturnType<typeof setInterval>)
    }
  const canary = opts.canary
  const state: {
    stopped: boolean
    handle: unknown
    violations: number
    ticks: number
    last: ManifestVerifyReport | null
  } = { stopped: false, handle: null, violations: 0, ticks: 0, last: null }

  const run = async (): Promise<void> => {
    if (state.stopped) return
    let report: ManifestVerifyReport
    try {
      report = await opts.verify()
    } catch (cause) {
      report = {
        ok: false,
        manifest: null,
        failures: [
          {
            kind: 'malformed-manifest',
            detail: cause instanceof Error ? `verifier threw: ${cause.message}` : 'verifier threw'
          }
        ],
        checkedCount: 0,
        verifiedAt: new Date().toISOString()
      }
    }
    state.last = report
    state.ticks++
    if (!report.ok) {
      state.violations++
      if (opts.tripCanary !== false) {
        canary?.trip(WATCHDOG_CANARY_ID, {
          surface: 'manifest-watchdog',
          failures: report.failures.slice(0, 8).map((f) => f.kind)
        })
      }
      opts.onViolation?.(report)
    }
    opts.onTick?.(report)
  }

  if (opts.immediate) void run()
  state.handle = timer.set(() => {
    void run()
  }, opts.intervalMs)

  return {
    stop() {
      if (!state.stopped) {
        state.stopped = true
        timer.clear(state.handle)
      }
    },
    get lastReport() {
      return state.last
    },
    get violations() {
      return state.violations
    },
    get ticks() {
      return state.ticks
    }
  }
}

/** Short digest of a manifest blob for logs - never the body itself. */
export function manifestFingerprint(manifestBytes: Uint8Array): string {
  const parsed = parseManifestBlob(manifestBytes)
  return sha256Hex(parsed.canonicalBytes).slice(0, 16)
}
