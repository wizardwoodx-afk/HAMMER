// ============================================================================
// CONTENT-ADDRESSABLE BLOB STORE
// ----------------------------------------------------------------------------
// All file content in the VFS lives in a single content-addressable store:
// bytes are hashed (SHA-256) and deduplicated onto blob rows, and VfsNode
// rows reference blobs by id. Two writes of identical content therefore share
// one immutable blob, which is what makes snapshots cheap (entries only
// reference blob ids) and restores exact.
//
// This module also hosts the byte-level codec helpers shared by the read and
// search paths: strict base64 decoding and BOM-aware UTF-8/UTF-16 text
// decoding with a binary-content guard.
// ============================================================================

import { createHash } from 'node:crypto';
import type { FileBlobRow, VfsRepository } from './types';
import { getVfsPorts } from './types';
function repo(): VfsRepository { return getVfsPorts().repo; }
import type { TextEncoding } from '../shared/domainConstants';
import { err, ok, type Result, Errors } from './types';

/** repository client or interactive-transaction client. */
type DbClient = VfsRepository;

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

/** SHA-256 hex digest of a byte stream (the blob addressing key). */
export function hashBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// ---------------------------------------------------------------------------
// Blob storage
// ---------------------------------------------------------------------------

/**
 * Store bytes in the content-addressable store, deduplicating on SHA-256.
 * When identical content already exists the existing row is reused and
 * `existed` is true. Safe to call inside an open transaction by passing it
 * as `client`.
 */
export async function storeBlob(
  bytes: Uint8Array,
  client: DbClient = repo(),
): Promise<{ id: string; sha256: string; existed: boolean }> {
  const sha256 = hashBytes(bytes);
  const existing = await client.fileBlob.findUnique({ where: { sha256 } });
  if (existing) {
    return { id: existing.id, sha256, existed: true };
  }
  try {
    const created = await client.fileBlob.create({
      data: { sha256, byteSize: bytes.length, content: bytes },
    });
    return { id: created.id, sha256, existed: false };
  } catch (thrown) {
    // Concurrent writer stored the same content first: reuse its row.
    if (isUniqueViolation(thrown)) {
      const raced = await client.fileBlob.findUnique({ where: { sha256 } });
      if (raced) return { id: raced.id, sha256, existed: true };
    }
    throw thrown;
  }
}

/**
 * Fetch raw blob content by SHA-256 hex digest or by blob id. Returns null
 * when no blob matches the reference.
 */
export async function getBlobContent(ref: string, client: DbClient = repo()): Promise<Uint8Array | null> {
  const blob = await findBlobByRef(ref, client);
  return blob !== null ? new Uint8Array(blob.content) : null;
}

/** Byte size of a blob referenced by SHA-256 or id, null when missing. */
export async function blobSize(ref: string, client: DbClient = repo()): Promise<number | null> {
  const blob = await findBlobByRef(ref, client);
  return blob !== null ? blob.byteSize : null;
}

/** Resolve a blob by 64-char SHA-256 digest first, then by row id. */
async function findBlobByRef(ref: string, client: DbClient): Promise<FileBlobRow | null> {
  if (ref.length === 64) {
    const bySha = await client.fileBlob.findUnique({ where: { sha256: ref } });
    if (bySha !== null) return bySha;
  }
  return client.fileBlob.findUnique({ where: { id: ref } });
}

function isUniqueViolation(thrown: unknown): boolean {
  return (
    typeof thrown === 'object' &&
    thrown !== null &&
    'code' in thrown &&
    (thrown as { code?: unknown }).code === 'P2002'
  );
}

// ---------------------------------------------------------------------------
// Base64 codec (strict)
// ---------------------------------------------------------------------------

const BASE64_ALPHABET = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Strictly decode a standard base64 payload. Whitespace is tolerated and
 * stripped; anything that is not canonical base64 (bad alphabet, bad padding,
 * non-zero trailing bits) is rejected as INVALID_INPUT instead of being
 * silently coerced by the decoder.
 */
export function decodeBase64Strict(input: string): Result<Uint8Array> {
  const compact = input.replace(/\s+/g, '');
  if (compact.length === 0) {
    return err(Errors.invalidInput('base64 payload is empty.', 'base64'));
  }
  if (compact.length % 4 !== 0 || !BASE64_ALPHABET.test(compact)) {
    return err(Errors.invalidInput('base64 payload is malformed (bad alphabet or padding).', 'base64'));
  }
  const decoded = Buffer.from(compact, 'base64');
  if (decoded.toString('base64') !== compact) {
    return err(Errors.invalidInput('base64 payload is not canonical (non-zero trailing bits).', 'base64'));
  }
  return ok(new Uint8Array(decoded));
}

/** Base64-encode bytes for API transport. */
export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

// ---------------------------------------------------------------------------
// Text decoding (BOM-aware, with a binary guard)
// ---------------------------------------------------------------------------

/** Byte count sampled by the binary heuristic guard. */
const BINARY_GUARD_SAMPLE = 8192;
/** Fraction of control bytes (excluding \t \n \r) tolerated as text. */
const BINARY_CONTROL_RATIO = 0.05;

function swapBytePairs(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length - (bytes.length % 2));
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out[i] = bytes[i + 1];
    out[i + 1] = bytes[i];
  }
  return out;
}

/**
 * Heuristic binary detection over the first 8 KiB: a single NUL byte, or a
 * high ratio of control characters, marks the stream as binary.
 */
export function looksBinary(bytes: Uint8Array): boolean {
  const scanLength = Math.min(bytes.length, BINARY_GUARD_SAMPLE);
  if (scanLength === 0) return false;
  let control = 0;
  for (let i = 0; i < scanLength; i += 1) {
    const b = bytes[i];
    if (b === 0) return true;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) control += 1;
  }
  return control / scanLength > BINARY_CONTROL_RATIO;
}

/**
 * Decode blob bytes into text with BOM awareness:
 *  - UTF-8 BOM   -> text with the BOM stripped, encoding 'utf-8-bom'
 *  - UTF-16 LE   -> 'utf-16le'; UTF-16 BE -> 'utf-16be' (byte-swapped)
 *  - otherwise   -> 'utf-8' when the binary guard passes, else text null
 *    with encoding 'binary'.
 */
export function decodeTextBytes(bytes: Uint8Array): { text: string | null; encoding: TextEncoding } {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8-bom' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16le').decode(swapBytePairs(bytes.subarray(2))), encoding: 'utf-16be' };
  }
  if (looksBinary(bytes)) {
    return { text: null, encoding: 'binary' };
  }
  return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8' };
}
