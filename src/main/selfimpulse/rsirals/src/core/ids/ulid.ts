/**
 * Monotonic ULID-style identifier generation.
 * Implements the ULID spec (https://github.com/ulid/spec) with a monotonic
 * suffix so ids generated inside the same millisecond still sort correctly.
 * Used by every Store in RSIRALS for stable, time-sortable keys.
 */
import { randomBytes } from 'node:crypto';

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ' as const; // Crockford base32, no I/L/O/U
const TIME_LEN = 10;
const RANDOM_LEN = 16;

let lastTime = -1;
let lastRandom: string[] = [];

function encodeTime(time: number): string {
  let out = '';
  for (let i = TIME_LEN - 1; i >= 0; i--) {
    out = ENCODING[time % 32] + out;
    time = Math.floor(time / 32);
  }
  return out;
}

function encodeRandom(bytes: Uint8Array): string {
  let bits = 0n;
  for (let i = 0; i < 10; i++) bits = (bits << 8n) | BigInt(bytes[i] ?? 0);
  let out = '';
  for (let i = 0; i < RANDOM_LEN; i++) {
    out = ENCODING[Number(bits & 31n)] + out;
    bits >>= 5n;
  }
  return out;
}

/** Increment the 16-char random part by one; returns null on overflow. */
function incrementRandom(random: string[]): string[] | null {
  const out = [...random];
  for (let i = out.length - 1; i >= 0; i--) {
    const idx = ENCODING.indexOf(out[i]!);
    if (idx < 31) {
      out[i] = ENCODING[idx + 1]!;
      return out;
    }
    out[i] = ENCODING[0]!;
  }
  return null;
}

/**
 * Generate a monotonic ULID.
 * @param clock now function (injectable for tests)
 */
export function ulid(now: () => number = Date.now): string {
  const time = now();
  if (time === lastTime) {
    const inc = incrementRandom(lastRandom);
    if (inc) {
      lastRandom = inc;
      return encodeTime(time) + inc.join('');
    }
  }
  lastTime = time;
  lastRandom = encodeRandom(randomBytes(10)).split('');
  return encodeTime(time) + lastRandom.join('');
}

/** True if `s` is a well-formed ULID (26 chars, Crockford alphabet). */
export function isUlid(s: string): boolean {
  if (s.length !== TIME_LEN + RANDOM_LEN) return false;
  return [...s].every((c) => ENCODING.includes(c));
}

/** Extract the UTC timestamp (ms) encoded in a ULID. */
export function ulidTimestamp(s: string): number {
  if (!isUlid(s)) throw new Error(`not a ULID: ${s}`);
  let t = 0;
  for (let i = 0; i < TIME_LEN; i++) t = t * 32 + ENCODING.indexOf(s[i]!);
  return t;
}
