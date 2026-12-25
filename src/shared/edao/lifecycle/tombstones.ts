/**
 * lifecycle/tombstones.ts — Tombstones: what remains after an agent dies
 * (capability 5).
 *
 * Every agent that reaches a terminal state (`terminated`, `failed`,
 * `evicted`) leaves exactly one {@link Tombstone}: its identity, its
 * lineage, how long it lived, its final counters, and — via the
 * injected orphan bookkeeper — which children it left behind. Tombstones
 * serve three masters: post-mortem debugging ("what happened to that
 * agent?"), audit (the `critical` policy keeps them for a fortnight),
 * and orphan accounting for the recursion plane.
 *
 * Tombstones never vanish outright: purging MARKS a record with
 * `purgedAt` (audit history is append-only in spirit), and each newly
 * purged record is reported through the injected reporter callback —
 * the service wires that callback to the bus as `agent.purged`.
 */

import type {
  Iso8601,
  LifecycleState,
  PrefixedId,
  Tombstone,
} from '../types';
import { EdaoError } from '../types';
import { newId, nextSeq } from '../core';
import { TERMINAL_STATES, isTerminalState } from './machine';

// ---------------------------------------------------------------------------
// Inputs + filters
// ---------------------------------------------------------------------------

/** The terminal record handed to {@link TombstoneStore.record}. */
export interface TombstoneInput {
  readonly agentId: PrefixedId;
  readonly displayName: string;
  readonly templateSlug: string;
  readonly rootId: PrefixedId;
  readonly depth: number;
  /** Must be a terminal state — living agents cannot be tombstoned. */
  readonly finalState: LifecycleState;
  readonly reason: string;
  readonly bornAt: Iso8601;
  readonly diedAt: Iso8601;
  readonly counters: Readonly<Record<string, number>>;
  /** Children the dying agent left behind (from the orphan bookkeeper). */
  readonly orphanedChildren?: readonly PrefixedId[];
}

/** Filters accepted by {@link TombstoneStore.list}. */
export interface TombstoneFilters {
  /** Only tombstones under this spawn root. */
  readonly rootId?: PrefixedId;
  /** Only tombstones that died in this final state. */
  readonly finalState?: LifecycleState;
  /** Only tombstones of this template slug. */
  readonly templateSlug?: string;
  /** `true`: only purged; `false`: only live records; omitted: both. */
  readonly purged?: boolean;
  /** Only tombstones that died strictly before this timestamp. */
  readonly diedBefore?: Iso8601;
  /** Only tombstones that died strictly after this timestamp. */
  readonly diedAfter?: Iso8601;
  /** Only tombstones that left orphans behind. */
  readonly withOrphans?: boolean;
}

/** The purge report handed to the injected reporter callback. */
export interface TombstonePurgeReport {
  readonly tombstoneId: PrefixedId;
  readonly agentId: PrefixedId;
  readonly purgedAt: Iso8601;
  readonly livedMs: number;
  readonly finalState: LifecycleState;
}

/** Constructor dependencies of {@link TombstoneStore}. */
export interface TombstoneStoreDeps {
  readonly clock: SwarmClockLike;
  /** Invoked once per NEWLY purged record (wired to `agent.purged`). */
  readonly reporter?: (report: TombstonePurgeReport) => void;
}

/** The minimal clock surface the store needs. */
export interface SwarmClockLike {
  now(): Iso8601;
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/**
 * The tombstone store: append-only death records with filterable
 * listing, manual purge marking, retention purges by cutoff and orphan
 * accounting. One tombstone per agent (recording a dead agent again
 * returns the existing record unchanged).
 */
export class TombstoneStore {
  private readonly clock: SwarmClockLike;
  private readonly reporter: ((report: TombstonePurgeReport) => void) | undefined;
  /** agentId → tombstone (one per agent). */
  private readonly byAgent = new Map<PrefixedId, Tombstone>();
  /** Insertion order for deterministic listing. */
  private readonly order: PrefixedId[] = [];
  private totalRecorded = 0;
  private totalPurged = 0;
  private reporterCalls = 0;

  /** Construct over the clock and the optional purge reporter. */
  constructor(deps: TombstoneStoreDeps) {
    this.clock = deps.clock;
    this.reporter = deps.reporter;
  }

  /**
   * Record one agent's death. `finalState` must be terminal
   * (`EDAO_INVALID` otherwise — living agents are not tombstoned), the
   * lived duration is computed from born/died timestamps, and a second
   * record for the same agent is idempotent (the first tombstone wins —
   * death happens exactly once).
   */
  record(input: TombstoneInput): Tombstone {
    const existing = this.byAgent.get(input.agentId);
    if (existing !== undefined) return existing;
    if (!isTerminalState(input.finalState)) {
      throw new EdaoError('EDAO_INVALID', `cannot tombstone ${input.agentId}: ${input.finalState} is not terminal`, {
        agentId: input.agentId,
        finalState: input.finalState,
        terminalStates: [...TERMINAL_STATES],
      });
    }
    const livedMs = Math.max(0, Date.parse(input.diedAt) - Date.parse(input.bornAt));
    const tombstone: Tombstone = {
      tombstoneId: newId('tombstone', nextSeq()),
      agentId: input.agentId,
      displayName: input.displayName,
      templateSlug: input.templateSlug,
      rootId: input.rootId,
      depth: input.depth,
      finalState: input.finalState,
      reason: input.reason,
      bornAt: input.bornAt,
      diedAt: input.diedAt,
      livedMs,
      counters: { ...input.counters },
      orphanedChildren: [...(input.orphanedChildren ?? [])],
      purgedAt: null,
    };
    this.byAgent.set(input.agentId, tombstone);
    this.order.push(input.agentId);
    this.totalRecorded += 1;
    return tombstone;
  }

  /** The tombstone of one agent, or null when it has not died. */
  byAgentId(agentId: PrefixedId): Tombstone | null {
    return this.byAgent.get(agentId) ?? null;
  }

  /** Look a tombstone up by its own id. */
  byId(tombstoneId: PrefixedId): Tombstone | null {
    for (const tombstone of this.byAgent.values()) {
      if (tombstone.tombstoneId === tombstoneId) return tombstone;
    }
    return null;
  }

  /**
   * List tombstones in death order (oldest first), narrowed by any
   * combination of filters. Pure filtering: the store order is the
   * platform's canonical audit order.
   */
  list(filters?: TombstoneFilters): readonly Tombstone[] {
    const all = this.order
      .map((agentId) => this.byAgent.get(agentId))
      .filter((tombstone): tombstone is Tombstone => tombstone !== undefined);
    if (filters === undefined) return [...all];
    return all.filter((tombstone) => {
      if (filters.rootId !== undefined && tombstone.rootId !== filters.rootId) return false;
      if (filters.finalState !== undefined && tombstone.finalState !== filters.finalState) return false;
      if (filters.templateSlug !== undefined && tombstone.templateSlug !== filters.templateSlug) return false;
      if (filters.purged !== undefined && (tombstone.purgedAt !== null) !== filters.purged) return false;
      if (filters.diedBefore !== undefined && !(Date.parse(tombstone.diedAt) < Date.parse(filters.diedBefore))) return false;
      if (filters.diedAfter !== undefined && !(Date.parse(tombstone.diedAt) > Date.parse(filters.diedAfter))) return false;
      if (filters.withOrphans === true && tombstone.orphanedChildren.length === 0) return false;
      return true;
    });
  }

  /** The newest `limit` tombstones (still in death order). */
  recent(limit: number, filters?: TombstoneFilters): readonly Tombstone[] {
    const filtered = this.list(filters);
    if (limit <= 0) return [];
    return filtered.slice(Math.max(0, filtered.length - limit));
  }

  /**
   * Mark one tombstone purged by hand (operator action). Idempotent: a
   * second marking returns the record with its ORIGINAL purge
   * timestamp. Unknown ids return null.
   */
  markPurged(tombstoneId: PrefixedId): Tombstone | null {
    const tombstone = this.byId(tombstoneId);
    if (tombstone === null) return null;
    if (tombstone.purgedAt !== null) return tombstone;
    const patched: Tombstone = { ...tombstone, purgedAt: this.clock.now() };
    this.byAgent.set(tombstone.agentId, patched);
    this.totalPurged += 1;
    return patched;
  }

  /**
   * Retention purge: mark every tombstone that died strictly before
   * `cutoffMs` (epoch milliseconds) as purged. Records already purged
   * keep their original timestamp and do NOT re-report. Each newly
   * purged record fires the injected reporter exactly once. Returns the
   * number of newly purged records.
   */
  purgeOlderThan(cutoffMs: number): number {
    let newlyPurged = 0;
    for (const agentId of this.order) {
      const tombstone = this.byAgent.get(agentId);
      if (tombstone === undefined || tombstone.purgedAt !== null) continue;
      if (!(Date.parse(tombstone.diedAt) < cutoffMs)) continue;
      const purgedAt = this.clock.now();
      const patched: Tombstone = { ...tombstone, purgedAt };
      this.byAgent.set(agentId, patched);
      this.totalPurged += 1;
      newlyPurged += 1;
      if (this.reporter !== undefined) {
        this.reporter({
          tombstoneId: patched.tombstoneId,
          agentId,
          purgedAt,
          livedMs: patched.livedMs,
          finalState: patched.finalState,
        });
        this.reporterCalls += 1;
      }
    }
    return newlyPurged;
  }

  // -------------------------------------------------------------------------
  // Orphan accounting
  // ---------------------------------------------------------------------------

  /** Total orphaned children across every tombstone. */
  totalOrphans(): number {
    let total = 0;
    for (const tombstone of this.byAgent.values()) total += tombstone.orphanedChildren.length;
    return total;
  }

  /** Tombstones that left orphans behind, in death order. */
  tombstonesWithOrphans(): readonly Tombstone[] {
    return this.list({ withOrphans: true });
  }

  /** Orphaned children recorded for one agent's death (empty when none). */
  orphansOf(agentId: PrefixedId): readonly PrefixedId[] {
    const tombstone = this.byAgent.get(agentId);
    return tombstone === undefined ? [] : [...tombstone.orphanedChildren];
  }

  /**
   * Orphan totals grouped by final state: how many children were left
   * behind by agents dying in each terminal state. Deterministic
   * zero-filled record over the three terminal states.
   */
  orphansByFinalState(): Readonly<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const state of TERMINAL_STATES) out[state] = 0;
    for (const tombstone of this.byAgent.values()) {
      if (tombstone.orphanedChildren.length === 0) continue;
      out[tombstone.finalState] = (out[tombstone.finalState] ?? 0) + tombstone.orphanedChildren.length;
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Bookkeeping
  // ---------------------------------------------------------------------------

  /** Live (non-purged) tombstone count — the metrics `tombstoneCount`. */
  liveCount(): number {
    let live = 0;
    for (const tombstone of this.byAgent.values()) {
      if (tombstone.purgedAt === null) live += 1;
    }
    return live;
  }

  /** Total records ever recorded (purged included). */
  recordedCount(): number {
    return this.totalRecorded;
  }

  /** Total purge markings (manual + retention). */
  purgedCount(): number {
    return this.totalPurged;
  }

  /** Reporter invocations (one per newly purged record). */
  reporterCallCount(): number {
    return this.reporterCalls;
  }

  /** Store bookkeeping for dashboards and tests. */
  stats(): {
    readonly recorded: number;
    readonly live: number;
    readonly purged: number;
    readonly orphans: number;
    readonly reporterCalls: number;
  } {
    return {
      recorded: this.totalRecorded,
      live: this.liveCount(),
      purged: this.totalPurged,
      orphans: this.totalOrphans(),
      reporterCalls: this.reporterCalls,
    };
  }

  /** Reset the store (tests only). */
  clear(): void {
    this.byAgent.clear();
    this.order.length = 0;
    this.totalRecorded = 0;
    this.totalPurged = 0;
    this.reporterCalls = 0;
  }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Render one tombstone as a deterministic one-line digest. */
export function describeTombstone(tombstone: Tombstone): string {
  const orphans = tombstone.orphanedChildren.length;
  return `${tombstone.displayName} (${tombstone.agentId}) ${tombstone.finalState}`
    + ` after ${tombstone.livedMs}ms — ${tombstone.reason}`
    + ` | template=${tombstone.templateSlug} root=${tombstone.rootId} depth=${tombstone.depth}`
    + ` | orphans=${orphans} purged=${tombstone.purgedAt === null ? 'no' : tombstone.purgedAt}`;
}

/**
 * Compute the lived duration of one life (clamped at zero) — the pure
 * core of the store's `livedMs` math, exported for metrics and tests.
 */
export function livedMsOf(bornAt: Iso8601, diedAt: Iso8601): number {
  return Math.max(0, Date.parse(diedAt) - Date.parse(bornAt));
}

/**
 * Average lived duration across a set of tombstones (0 when empty) —
 * the pure core of the service's `averageLifetimeMs` metric.
 */
export function averageLivedMs(tombstones: readonly Tombstone[]): number {
  if (tombstones.length === 0) return 0;
  const total = tombstones.reduce((sum, tombstone) => sum + tombstone.livedMs, 0);
  return Math.round(total / tombstones.length);
}

// ---------------------------------------------------------------------------
// Aggregations (dashboards, CLI, retention planning)
// ---------------------------------------------------------------------------

/** Deaths per final state over a set of tombstones (zero-filled, sorted keys). */
export function groupByFinalState(tombstones: readonly Tombstone[]): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const state of TERMINAL_STATES) out[state] = 0;
  for (const tombstone of tombstones) {
    out[tombstone.finalState] = (out[tombstone.finalState] ?? 0) + 1;
  }
  return out;
}

/** Deaths per template slug (sorted keys; dashboards rank by count). */
export function groupByTemplate(tombstones: readonly Tombstone[]): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const tombstone of tombstones) {
    out[tombstone.templateSlug] = (out[tombstone.templateSlug] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The longest-lived record of a set, or null when empty. */
export function longestLived(tombstones: readonly Tombstone[]): Tombstone | null {
  let best: Tombstone | null = null;
  for (const tombstone of tombstones) {
    if (best === null || tombstone.livedMs > best.livedMs) best = tombstone;
  }
  return best;
}

/**
 * The UTC calendar day (YYYY-MM-DD slice of `diedAt`) a tombstone died
 * on — the deterministic day-bucketing used by cohort views.
 */
export function deathDayOf(tombstone: Tombstone): string {
  return tombstone.diedAt.slice(0, 10);
}

/** Deaths grouped by death day (sorted ascending). */
export function groupByDeathDay(tombstones: readonly Tombstone[]): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const tombstone of tombstones) {
    const day = deathDayOf(tombstone);
    out[day] = (out[day] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** One row of the lived-duration histogram. */
export interface LivedBucket {
  /** Inclusive lower bound in ms (the bucket label). */
  readonly fromMs: number;
  /** Exclusive upper bound in ms (null = open-ended last bucket). */
  readonly toMs: number | null;
  readonly count: number;
}

/**
 * Bucket tombstones into fixed-width lived-duration bins — the "how
 * long do agents actually live?" histogram for the dashboard. The last
 * bucket is open-ended so no record is ever dropped.
 */
export function livedHistogram(tombstones: readonly Tombstone[], bucketMs: number): readonly LivedBucket[] {
  if (tombstones.length === 0) return [];
  const width = Math.max(1, Math.floor(bucketMs));
  const highest = tombstones.reduce((max, tombstone) => Math.max(max, tombstone.livedMs), 0);
  const bucketCount = Math.floor(highest / width) + 1;
  const buckets: LivedBucket[] = [];
  for (let index = 0; index < bucketCount; index += 1) {
    buckets.push({ fromMs: index * width, toMs: (index + 1) * width, count: 0 });
  }
  for (const tombstone of tombstones) {
    const index = Math.min(buckets.length - 1, Math.floor(tombstone.livedMs / width));
    const bucket = buckets[index];
    if (bucket !== undefined) buckets[index] = { ...bucket, count: bucket.count + 1 };
  }
  if (buckets.length > 0) {
    const last = buckets[buckets.length - 1] as LivedBucket;
    buckets[buckets.length - 1] = { fromMs: last.fromMs, toMs: null, count: last.count };
  }
  return buckets;
}

/**
 * Render a fatality summary of a tombstone set: counts by final state,
 * the average and longest lives and total orphans — the end-of-day
 * report line for the CLI.
 */
export function fatalitySummary(tombstones: readonly Tombstone[]): string {
  if (tombstones.length === 0) return 'no deaths recorded';
  const byState = groupByFinalState(tombstones);
  const parts = TERMINAL_STATES.map((state) => `${state}=${byState[state] ?? 0}`);
  const orphans = tombstones.reduce((sum, tombstone) => sum + tombstone.orphanedChildren.length, 0);
  const longest = longestLived(tombstones);
  return `${tombstones.length} deaths (${parts.join(' ')}), average life ${averageLivedMs(tombstones)}ms,`
    + ` longest ${longest?.livedMs ?? 0}ms (${longest?.displayName ?? '-'}), ${orphans} orphans`;
}
