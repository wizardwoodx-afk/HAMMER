/**
 * shared/core/ids.ts — Deterministic ids, seeded rng, stable stringify.
 *
 * Same house pattern as the rest of the SelfImpulse line: prefixed
 * sequence ids, mulberry32 randomness, key-sorted hashing.
 */

import { ID_PREFIXES } from '../types/ids';

/** Prefixed, zero-padded id: `newId('task', 42) → "tsk_000016"`. */
export function newId<K extends keyof typeof ID_PREFIXES>(prefix: K, seq: number): string {
  return `${ID_PREFIXES[prefix]}_${seq.toString(36).padStart(6, '0')}`;
}

let counter = 0;

/** Next sequence value (test-resettable). */
export function nextSeq(): number {
  counter += 1;
  return counter;
}

/** Reset the sequence (tests only). */
export function resetSeqForTests(value = 0): void {
  counter = value;
}

/** Deterministic rng (mulberry32). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 64-hex-ish content hash (FNV-1a ×2, 16 chars) for passports/releases. */
export function contentHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 16777619);
    h2 = Math.imul(h2 + ch, 2246822519);
  }
  return (((h2 >>> 0) * 65536 + (h1 >>> 0)) % 0xffffffff).toString(16).padStart(8, '0').repeat(2).slice(0, 16);
}

/** Key-sorted stable stringify for hashing and snapshots. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/** Pick one item deterministically. */
export function pickFrom<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)] as T;
}
