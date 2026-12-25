/* ============================================================================
   AGENTS module - layered avatar seed derivation
   ----------------------------------------------------------------------------
   One agent name feeds every layer of the avatar, and each layer must be able
   to move without dragging the others with it: a name whose blob changes should
   still be able to keep its expression, and two names that share a palette must
   not therefore share a face. Every layer therefore reads its own salted hash
   of the same seed - `fnv1a("<seed>::<layer>")` - rather than a slice of one
   shared number. The salt is part of the layer id, so adding a layer later
   leaves every existing layer exactly where it was.
   ========================================================================= */

import { fnv1a } from "../agent-avatar-data";

/**
 * A final avalanche step over FNV-1a's output (the Murmur3 finalizer). FNV-1a
 * alone leaves neighbouring strings - `agent-1`, `agent-2` - with correlated
 * low bits, and every layer reads the hash modulo a small table, so without
 * this two layers would keep agreeing on the same agents by construction.
 */
function avalanche(hash: number): number {
  let mixed = hash;
  mixed ^= mixed >>> 16;
  mixed = Math.imul(mixed, 0x85ebca6b);
  mixed ^= mixed >>> 13;
  mixed = Math.imul(mixed, 0xc2b2ae35);
  mixed ^= mixed >>> 16;
  return mixed >>> 0;
}

/** The 32-bit hash of one layer of one seed. */
export function layerHash(seed: string, layer: string): number {
  return avalanche(fnv1a(`${seed}::${layer}`));
}

/** A table index for one layer; an empty table reads as index 0. */
export function layerIndex(seed: string, layer: string, length: number): number {
  return length > 0 ? layerHash(seed, layer) % length : 0;
}

/** A table entry that can be repeated in the draw by giving it more weight. */
export interface WeightedEntry {
  readonly weight: number;
}

/**
 * One entry of a weighted table for a layer. Weight 0 removes an entry without
 * deleting it from the table; the draw consumes the layer's own hash once, so
 * the same seed always lands on the same entry.
 */
export function layerPick<T extends WeightedEntry>(
  seed: string,
  layer: string,
  entries: readonly T[],
): T {
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
  let ticket = total > 0 ? layerHash(seed, layer) % total : 0;
  for (const entry of entries) {
    if (ticket < entry.weight) return entry;
    ticket -= entry.weight;
  }
  return entries[entries.length - 1]!;
}
