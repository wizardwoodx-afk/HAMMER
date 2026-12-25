/**
 * @cowork/engine — skillforge: pure content hashing.
 *
 * A self-contained SHA-256 implementation keeps bundle integrity checks
 * identical in main, headless tests and any renderer without importing Node
 * crypto or adding a dependency. It is used only for integrity commitments
 * (manifest hashes, bundle checksums, HMAC signatures) — never for secrets.
 * Canonical serialization delegates to the engine's `stableStringify`.
 */

import { stableStringify } from "../shared/json";

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function utf8Bytes(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i) ?? 0;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1) ?? 0;
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return Uint8Array.from(out);
}

function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function sha256Raw(bytes: Uint8Array): Uint8Array {
  const bitLength = bytes.length * 8;
  const paddedLength = ((bytes.length + 8) >> 6) * 64 + 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const words = new Uint32Array(64);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  for (let block = 0; block < paddedLength; block += 64) {
    const blockView = new DataView(padded.buffer, block, 64);
    for (let t = 0; t < 16; t++) words[t] = blockView.getUint32(t * 4);
    for (let t = 16; t < 64; t++) {
      const x = words[t - 15] ?? 0;
      const y = words[t - 2] ?? 0;
      const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
      const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
      words[t] = ((words[t - 16] ?? 0) + s0 + (words[t - 7] ?? 0) + s1) >>> 0;
    }
    let a = h[0] ?? 0;
    let b = h[1] ?? 0;
    let c = h[2] ?? 0;
    let d = h[3] ?? 0;
    let e = h[4] ?? 0;
    let f = h[5] ?? 0;
    let g = h[6] ?? 0;
    let hh = h[7] ?? 0;
    for (let t = 0; t < 64; t++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const choose = (e & f) ^ (~e & g);
      const temp1 = (hh + s1 + choose + (K[t] ?? 0) + (words[t] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + majority) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  const digest = new Uint8Array(32);
  const digestView = new DataView(digest.buffer);
  for (let i = 0; i < 8; i++) digestView.setUint32(i * 4, h[i] ?? 0);
  return digest;
}

/** SHA-256 of a UTF-8 string, lowercase hex. */
export function sha256Hex(text: string): string {
  return toHex(sha256Raw(utf8Bytes(text)));
}

/** HMAC-SHA256 over a message with a byte key, lowercase hex. */
export function hmacSha256Hex(key: Uint8Array, message: string): string {
  const blockSize = 64;
  const normalized = key.length > blockSize ? sha256Raw(key) : key;
  const keyPadded = new Uint8Array(blockSize);
  keyPadded.set(normalized);
  const innerPad = new Uint8Array(blockSize);
  const outerPad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    innerPad[i] = (keyPadded[i] ?? 0) ^ 0x36;
    outerPad[i] = (keyPadded[i] ?? 0) ^ 0x5c;
  }
  const messageBytes = utf8Bytes(message);
  const inner = new Uint8Array(blockSize + messageBytes.length);
  inner.set(innerPad);
  inner.set(messageBytes, blockSize);
  const innerDigest = sha256Raw(inner);
  const outer = new Uint8Array(blockSize + 32);
  outer.set(outerPad);
  outer.set(innerDigest, blockSize);
  return toHex(sha256Raw(outer));
}

/** Canonical JSON serialization (sorted keys, no insignificant whitespace). */
export function canonicalJson(value: unknown): string {
  return stableStringify(value);
}

/**
 * Derive an install-scoped signing key from a caller-supplied data directory.
 * This protects bundles against cross-install confusion and casual tampering;
 * it is not a secret-management feature.
 */
export function deriveSigningKey(dataDir: string): Uint8Array {
  return utf8Bytes(sha256Hex(`cowork.skillforge.bundle.v1\u0000${dataDir}`));
}

/** HMAC signature over a checksum, keyed to the installation. */
export function signChecksum(dataDir: string, skillId: string, checksum: string): string {
  return hmacSha256Hex(deriveSigningKey(dataDir), `${skillId}\u0000${checksum}`);
}
