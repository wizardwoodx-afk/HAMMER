/**
 * shared/core/ledger.ts — The hash-chained ledger primitives (spec §4).
 *
 * `entry_hash = contentHash(previous_entry_hash + actor + action +
 * object_ref + at)`. The chain verifier walks it start-to-end; any break
 * is a critical incident (the container wires an alert). Pure functions —
 * the Trust Plane owns the actual chain state.
 */

import type { Iso8601, LedgerEntry, PrefixedId } from '../types';
import { contentHash, nextSeq, newId } from './ids';

/** The genesis previous-hash (the chain's anchor). */
export const GENESIS_HASH = '0000000000000000';

/** Compute one entry's hash from its fields. */
export function entryHashOf(input: {
  readonly previous: string;
  readonly actor: string;
  readonly action: string;
  readonly object_ref: PrefixedId;
  readonly at: Iso8601;
}): string {
  return contentHash(`${input.previous}|${input.actor}|${input.action}|${input.object_ref}|${input.at}`);
}

/** Build the next ledger entry over a chain. */
export function nextLedgerEntry(
  chain: readonly LedgerEntry[],
  input: { readonly actor: string; readonly action: string; readonly object_ref: PrefixedId; readonly tenant_id: string; readonly at: Iso8601 },
): LedgerEntry {
  const previous = chain.length > 0 ? (chain[chain.length - 1]?.entry_hash ?? GENESIS_HASH) : GENESIS_HASH;
  const entry_hash = entryHashOf({ previous, actor: input.actor, action: input.action, object_ref: input.object_ref, at: input.at });
  return {
    id: newId('ledger', nextSeq()),
    tenant_id: input.tenant_id,
    created_at: input.at,
    schema_version: 1,
    actor: input.actor,
    action: input.action,
    object_ref: input.object_ref,
    previous_entry_hash: previous,
    entry_hash,
  };
}

/** Verify the whole chain; returns the first broken entry id or null. */
export function verifyChain(chain: readonly LedgerEntry[]): { readonly ok: boolean; readonly broken_at: PrefixedId | null; readonly length: number } {
  let previous = GENESIS_HASH;
  for (const entry of chain) {
    if (entry.previous_entry_hash !== previous) {
      return { ok: false, broken_at: entry.id, length: chain.length };
    }
    const expected = entryHashOf({ previous, actor: entry.actor, action: entry.action, object_ref: entry.object_ref, at: entry.created_at });
    if (expected !== entry.entry_hash) {
      return { ok: false, broken_at: entry.id, length: chain.length };
    }
    previous = entry.entry_hash;
  }
  return { ok: true, broken_at: null, length: chain.length };
}
