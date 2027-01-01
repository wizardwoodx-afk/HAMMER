/**
 * shared/core/ids.ts — Deterministic prefixed id generation + seeded RNG.
 */

import { ID_PREFIXES } from '../types/ids';

/** Build a prefixed id: `newId('agent', 42) → "agt_00002a"`. */
export function newId<K extends keyof typeof ID_PREFIXES>(prefix: K, seq: number): string {
  return `${ID_PREFIXES[prefix]}_${seq.toString(36).padStart(6, '0')}`;
}

let counter = 0;

/** Next sequence value (monotonic, test-resettable). */
export function nextSeq(): number {
  counter += 1;
  return counter;
}

/** Reset the sequence (tests only). */
export function resetSeqForTests(value = 0): void {
  counter = value;
}

/** Short stable hash (8 base36 chars) for signatures and correlation. */
export function shortHash(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (((h2 >>> 0) * 4294967296 + (h1 >>> 0)) % 0xffffffff).toString(36).padStart(8, '0').slice(0, 8);
}

/** Deterministic RNG (mulberry32) — the only randomness source in EDAO. */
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

/** Pick one item deterministically. */
export function pickFrom<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)] as T;
}

/** Deterministic pick with weights. */
export function pickWeighted<T>(rng: () => number, items: readonly T[], weightOf: (item: T) => number): T {
  const total = items.reduce((sum, item) => sum + Math.max(0, weightOf(item)), 0);
  if (total <= 0) return pickFrom(rng, items);
  let roll = rng() * total;
  for (const item of items) {
    roll -= Math.max(0, weightOf(item));
    if (roll <= 0) return item;
  }
  return items[items.length - 1] as T;
}

/** Deep-ish stable stringify for signature hashing (key-sorted). */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}
