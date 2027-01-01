/**
 * Canonical serialization and hashing.
 *
 * Approval digests, action fingerprints, idempotency keys, and artifact
 * content hashes all depend on byte-stable serialization, so the canonical
 * form is defined once here and used everywhere.
 *
 * This module is deliberately dependency-free (pure TypeScript + WebCrypto
 * availability is not required: SHA-256 is implemented locally) so it can be
 * imported by renderer code as well as Node-side engine code.
 */

export class NonJsonSafeValueError extends TypeError {
  constructor(kind: string) {
    super(`Value is not JSON-safe for canonical serialization: ${kind}`);
    this.name = "NonJsonSafeValueError";
  }
}

/**
 * Serialize a JSON-safe value with sorted object keys and no insignificant
 * whitespace. Arrays keep their order (order is meaningful); object keys are
 * sorted by UTF-16 code units. `undefined` object values are omitted, matching
 * JSON.stringify semantics; `undefined` inside arrays becomes null.
 */
export function canonicalJsonString(value: unknown, _depth = 0): string {
  if (_depth > 64) {
    throw new NonJsonSafeValueError("nesting deeper than 64 levels");
  }
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number": {
      if (!Number.isFinite(value)) {
        throw new NonJsonSafeValueError(`number ${String(value)}`);
      }
      return value === 0 ? "0" : JSON.stringify(value);
    }
    case "bigint":
      throw new NonJsonSafeValueError("bigint");
    case "boolean":
      return value ? "true" : "false";
    case "undefined":
      return "null";
    case "symbol":
    case "function":
      throw new NonJsonSafeValueError(typeof value);
    case "object": {
      if (value === null) {
        return "null";
      }
      if (value instanceof Date) {
        return JSON.stringify(value.toISOString());
      }
      if (Array.isArray(value)) {
        const items = value.map((item) => canonicalJsonString(item, _depth + 1));
        return `[${items.join(",")}]`;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new NonJsonSafeValueError("class instance");
      }
      const keys = Object.keys(value).sort();
      const parts: string[] = [];
      for (const key of keys) {
        const member = (value as Record<string, unknown>)[key];
        if (member === undefined) {
          continue;
        }
        parts.push(`${JSON.stringify(key)}:${canonicalJsonString(member, _depth + 1)}`);
      }
      return `{${parts.join(",")}}`;
    }
    default:
      throw new NonJsonSafeValueError(typeof value);
  }
}

/* ------------------------------------------------------------------ *
 * SHA-256 (FIPS 180-4), pure implementation over Uint8Array.
 * ------------------------------------------------------------------ */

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

const W = new Uint32Array(64);

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

function sha256Raw(input: Uint8Array): Uint8Array {
  const h0 = 0x6a09e667 | 0;
  const h1 = 0xbb67ae85 | 0;
  const h2 = 0x3c6ef372 | 0;
  const h3 = 0xa54ff53a | 0;
  const h4 = 0x510e527f | 0;
  const h5 = 0x9b05688c | 0;
  const h6 = 0x1f83d9ab | 0;
  const h7 = 0x5be0cd19 | 0;

  const len = input.length;
  const bitLengthLo = (len << 3) >>> 0;
  const bitLengthHi = Math.floor(len / 536870912) >>> 0; // len * 8 / 2^32
  // 0x80 byte + 8 length bytes, total padded to a 64-byte multiple.
  const paddedLength = Math.ceil((len + 9) / 64) * 64;
  const buffer = new Uint8Array(paddedLength);
  buffer.set(input, 0);
  buffer[len] = 0x80;
  const dv = new DataView(buffer.buffer);
  dv.setUint32(paddedLength - 8, bitLengthHi, false);
  dv.setUint32(paddedLength - 4, bitLengthLo, false);

  let hh0 = h0;
  let hh1 = h1;
  let hh2 = h2;
  let hh3 = h3;
  let hh4 = h4;
  let hh5 = h5;
  let hh6 = h6;
  let hh7 = h7;

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let t = 0; t < 16; t += 1) {
      W[t] = dv.getUint32(offset + t * 4, false);
    }
    for (let t = 16; t < 64; t += 1) {
      const w15 = W[(t - 15) | 0]!;
      const w2 = W[(t - 2) | 0]!;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      W[t] = (W[(t - 16) | 0]! + s0 + W[(t - 7) | 0]! + s1) | 0;
    }

    let a = hh0;
    let b = hh1;
    let c = hh2;
    let d = hh3;
    let e = hh4;
    let f = hh5;
    let g = hh6;
    let hh = hh7;

    for (let t = 0; t < 64; t += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + K[t]! + W[t]!) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    hh0 = (hh0 + a) | 0;
    hh1 = (hh1 + b) | 0;
    hh2 = (hh2 + c) | 0;
    hh3 = (hh3 + d) | 0;
    hh4 = (hh4 + e) | 0;
    hh5 = (hh5 + f) | 0;
    hh6 = (hh6 + g) | 0;
    hh7 = (hh7 + hh) | 0;
  }

  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, hh0 >>> 0, false);
  outDv.setUint32(4, hh1 >>> 0, false);
  outDv.setUint32(8, hh2 >>> 0, false);
  outDv.setUint32(12, hh3 >>> 0, false);
  outDv.setUint32(16, hh4 >>> 0, false);
  outDv.setUint32(20, hh5 >>> 0, false);
  outDv.setUint32(24, hh6 >>> 0, false);
  outDv.setUint32(28, hh7 >>> 0, false);
  return out;
}

const HEX = "0123456789abcdef";

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += HEX[bytes[i]! >> 4]! + HEX[bytes[i]! & 0x0f]!;
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  if (!/^[0-9a-fA-F]*$/u.test(hex) || hex.length % 2 !== 0) {
    throw new TypeError("invalid hex string");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utf8Bytes(text: string): Uint8Array {
  return textEncoder.encode(text);
}

export function utf8FromBytes(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

export function sha256HexBytes(bytes: Uint8Array): string {
  return bytesToHex(sha256Raw(bytes));
}

export function sha256HexUtf8(text: string): string {
  return sha256HexBytes(utf8Bytes(text));
}

/** Content hash string form used across provenance records. */
export function contentHashOfUtf8(text: string): string {
  return `sha256:${sha256HexUtf8(text)}`;
}

export function contentHashOfBytes(bytes: Uint8Array): string {
  return `sha256:${sha256HexBytes(bytes)}`;
}

export function isContentHash(value: unknown): value is string {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/u.test(value);
}

/** Digest of a JSON value; throws if the value is not JSON-safe. */
export function digestOfJson(value: unknown): string {
  return `sha256:${sha256HexUtf8(canonicalJsonString(value))}`;
}

/**
 * Length-independent comparison for digest strings. Length itself is not
 * treated as secret; comparison timing is equalized for equal lengths.
 */
export function digestEquals(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Idempotency key binding a run, a step, and an exact action digest. Reusing
 * the same key for the same logical operation is what lets retries be safe.
 */
export function idempotencyKey(runId: string, stepId: string, actionDigest: string): string {
  return `idem-1:${sha256HexUtf8(`v1|${runId}|${stepId}|${actionDigest}`)}`;
}

/**
 * Canonical action fingerprint used for loop detection: identical tool +
 * target + arguments + observed error class is the same failed operation even
 * if the model phrases it differently on the next attempt.
 */
export function actionFingerprint(parts: {
  toolId: string;
  targetIds: readonly string[];
  argumentDigest: string;
  errorClass?: string;
}): string {
  return sha256HexUtf8(
    canonicalJsonString({
      toolId: parts.toolId,
      targetIds: [...parts.targetIds].sort(),
      argumentDigest: parts.argumentDigest,
      errorClass: parts.errorClass ?? "",
    }),
  );
}
