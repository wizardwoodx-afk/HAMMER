/**
 * trust/ledger-service.ts — The Trust Plane's hash-chained ledger service
 * (spec §4, §10, §14, §18.16).
 *
 * Wraps the pure chain primitives in `../core/ledger`:
 *
 *   - `appendLedger` builds every entry with `nextLedgerEntry`, so each
 *     entry's `entry_hash` commits to its predecessor's hash. Every
 *     candidate transition, operator action, release activation/rollback,
 *     revocation and gate verdict appends here (the container routes each
 *     plane's events to this one service).
 *   - `verifyLedger` walks `verifyChain` over the FULL logical chain — the
 *     sealed archive plus the active window — so an altered entry is caught
 *     at exactly the entry where the break occurs (§18.16), wherever it
 *     sits. A break fires the injected `onChainBreak` callback, which the
 *     container wires to a CRITICAL incident (spec §4: "A scheduled job
 *     verifies the chain and raises a critical incident on any break");
 *     the gate also refuses to run while the chain is broken (I10).
 *   - `scheduledVerify` is that scheduled job's entry point.
 *
 * Retention (spec §17 `retention.ledgerEntries`): the ledger is
 * append-only, so retention is implemented as a two-tier store — the ACTIVE
 * window (what `ledger(limit)` serves and what the platform keeps hot) is
 * capped at the retention value, while entries that age out move to the
 * sealed ARCHIVE. The archive stays hash-linked and is still verified on
 * every walk; the container flushes it to backup storage (spec §14: "Back
 * up releases, ledger and cases"). Nothing is ever silently deleted: an
 * append-only ledger that dropped entries would be a ledger that lies.
 */

import type { Iso8601, LedgerEntry, PrefixedId, RsClock } from '../types';
import { nextLedgerEntry, verifyChain } from '../core';

// ---------------------------------------------------------------------------
// Dependencies + service contract
// ---------------------------------------------------------------------------

/** The report a chain break delivers to the incident callback. */
export interface ChainBreakReport {
  /** The first entry whose linkage/hash failed (null never occurs on break). */
  readonly broken_at: PrefixedId | null;
  /** Total logical chain length at verification time. */
  readonly length: number;
  /** When the failing verification ran. */
  readonly at: Iso8601;
}

/** What the ledger service needs from its environment. */
export interface LedgerServiceDeps {
  /** The platform clock (never `Date.now()` inside services). */
  readonly clock: RsClock;
  /** The tenant scope for entries (Trust Plane configuration). */
  readonly tenantId: string;
  /**
   * Retention cap for the ACTIVE window (config `retention.ledgerEntries`).
   * Must be >= 1.
   */
  readonly retention: number;
  /**
   * The critical-incident callback wired by the container: a chain break
   * during verification lands here (spec §4). Idempotence and alert
   * de-duplication belong to the observer, not the ledger.
   */
  readonly onChainBreak?: (report: ChainBreakReport) => void;
}

/** The ledger service surface (wired into TrustService by the container). */
export interface LedgerService {
  /** Append one entry (the ONLY mutation; builds via `nextLedgerEntry`). */
  appendLedger(actor: string, action: string, objectRef: PrefixedId): LedgerEntry;
  /** Walk `verifyChain` over the full logical chain; fire the incident on break. */
  verifyLedger(): { readonly ok: boolean; readonly broken_at: PrefixedId | null; readonly length: number };
  /** The scheduled verification job (spec §4). Same check, recorded. */
  scheduledVerify(): { readonly ok: boolean; readonly broken_at: PrefixedId | null; readonly length: number };
  /** The most recent entries (active window first), newest last. */
  ledger(limit: number): readonly LedgerEntry[];
  /** The active retention window (verified + served hot). */
  activeWindow(): readonly LedgerEntry[];
  /** The sealed archive (aged-out entries; still part of verification). */
  archive(): readonly LedgerEntry[];
  /** The full logical chain (archive + active) — for audit export (§15). */
  fullChain(): readonly LedgerEntry[];
  /** Total logical length (archive + active). */
  length(): number;
  /** When the last verification ran, and its result (operator visibility). */
  lastVerification(): { readonly at: Iso8601 | null; readonly ok: boolean | null };
  /**
   * FAULT INJECTION (spec §18 footer: storage failure injection): corrupt a
   * stored entry the way disk damage or a rogue writer would. Production
   * code never calls this; tests use it to prove the exact-entry break
   * detection of §18.16.
   */
  simulateCorruption(entryId: PrefixedId, patch: Readonly<Partial<LedgerEntry>>): void;
}

// ---------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------

/**
 * Create the ledger service.
 *
 * @param deps Clock, tenant scope, retention cap and (optionally) the
 *   critical-incident callback for chain breaks.
 * @throws Error if `retention` is not a positive integer — an unbounded or
 *   zero hot window would violate the configuration contract (spec §17).
 * @returns The {@link LedgerService} instance.
 */
export function createLedgerService(deps: LedgerServiceDeps): LedgerService {
  if (!Number.isInteger(deps.retention) || deps.retention < 1) {
    throw new Error(`LedgerService: retention must be a positive integer (got ${deps.retention})`);
  }

  /** Aged-out entries, still hash-linked into the logical chain. */
  const archive: LedgerEntry[] = [];
  /** The hot window, capped at the retention value. */
  const active: LedgerEntry[] = [];

  let lastVerifiedAt: Iso8601 | null = null;
  let lastVerifiedOk: boolean | null = null;

  /** The full logical chain in order. Always archive-then-active. */
  const fullChain = (): readonly LedgerEntry[] => [...archive, ...active];

  const service: LedgerService = {
    appendLedger(actor, action, objectRef) {
      const entry = nextLedgerEntry(active, {
        actor,
        action,
        object_ref: objectRef,
        tenant_id: deps.tenantId,
        at: deps.clock.now(),
      });
      active.push(entry);
      // Retention: keep the hot window at the configured cap by sealing the
      // oldest entries into the archive. The chain stays intact — the next
      // entry still links to the last ACTIVE entry's hash, and verification
      // walks archive+active as one sequence.
      while (active.length > deps.retention) {
        const aged = active.shift();
        if (aged === undefined) break;
        archive.push(aged);
      }
      return entry;
    },

    verifyLedger() {
      const result = verifyChain(fullChain());
      if (!result.ok) {
        // A break is a CRITICAL incident (spec §4). The container wires the
        // callback; the gate independently refuses to run on !ok (I10).
        deps.onChainBreak?.({ broken_at: result.broken_at, length: result.length, at: deps.clock.now() });
      }
      return result;
    },

    scheduledVerify() {
      const result = service.verifyLedger();
      lastVerifiedAt = deps.clock.now();
      lastVerifiedOk = result.ok;
      return result;
    },

    ledger(limit) {
      if (limit < 0) return [];
      // Serve from the end of the ACTIVE window; only reach into the archive
      // when asked for more than the window holds.
      if (limit <= active.length) {
        return active.slice(active.length - limit);
      }
      const overflow = limit - active.length;
      const fromArchive = archive.slice(Math.max(0, archive.length - overflow));
      return [...fromArchive, ...active];
    },

    activeWindow() {
      return [...active];
    },

    archive() {
      return [...archive];
    },

    fullChain() {
      return fullChain();
    },

    length() {
      return archive.length + active.length;
    },

    lastVerification() {
      return { at: lastVerifiedAt, ok: lastVerifiedOk };
    },

    simulateCorruption(entryId, patch) {
      const index = fullChain().findIndex((entry) => entry.id === entryId);
      if (index < 0) {
        throw new Error(`simulateCorruption: unknown ledger entry ${entryId}`);
      }
      // Corrupt in place: the entry's stored `entry_hash` stays, so the very
      // next verification recomputes a different hash and pinpoints THIS
      // entry as the break — exactly the §18.16 behaviour.
      if (index < archive.length) {
        const current = archive[index];
        if (current === undefined) throw new Error('simulateCorruption: archive index out of range');
        archive[index] = { ...current, ...patch };
      } else {
        const activeIndex = index - archive.length;
        const current = active[activeIndex];
        if (current === undefined) throw new Error('simulateCorruption: active index out of range');
        active[activeIndex] = { ...current, ...patch };
      }
    },
  };

  return service;
}
