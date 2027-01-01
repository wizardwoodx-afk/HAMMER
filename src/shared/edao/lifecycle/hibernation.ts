/**
 * lifecycle/hibernation.ts — Hibernation checkpoints (capability 5).
 *
 * Hibernation is the platform's "scale to zero without losing the
 * thread" mechanism. Before an agent hibernates, the lifecycle plane
 * writes a {@link Checkpoint}: a compact restorable snapshot of the
 * agent's string state plus its numeric counters, sealed with a
 * deterministic state hash (`shortHash(stableStringify(state))`).
 * Awakening recomputes the hash and refuses to restore anything that
 * does not match — a tampered or corrupted checkpoint can never wake up
 * as if nothing happened.
 *
 * The {@link CheckpointStore} keeps at most
 * {@link MAX_CHECKPOINTS_PER_AGENT} checkpoints per agent (newest kept,
 * oldest silently retired), publishes `agent.checkpoint_written` for
 * every write, and honours the `keepCheckpoint` policy flag during
 * retention collection: kept checkpoints survive garbage collection
 * forever, everything else expires after its policy's retention window.
 */

import type {
  AgentEventName,
  Checkpoint,
  EventBusService,
  Iso8601,
  PrefixedId,
  SwarmClock,
} from '../types';
import { newId, nextSeq, shortHash, stableStringify } from '../core';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Checkpoints kept per agent (newest kept; oldest retired first). */
export const MAX_CHECKPOINTS_PER_AGENT = 3;

/** Default retention when a write does not carry one (12 sim hours). */
export const DEFAULT_CHECKPOINT_RETENTION_MS = 43_200_000;

// ---------------------------------------------------------------------------
// Write options + payloads
// ---------------------------------------------------------------------------

/** Options for {@link CheckpointStore.write}. */
export interface CheckpointWriteOptions {
  /**
   * Honoured by retention collection: kept checkpoints are never purged
   * by {@link CheckpointStore.collect}. The service passes the agent's
   * policy `keepCheckpoint` value.
   */
  readonly keep?: boolean;
  /**
   * How long this checkpoint survives garbage collection (the agent's
   * policy `tombstoneRetentionMs` by convention). Defaults to
   * {@link DEFAULT_CHECKPOINT_RETENTION_MS}.
   */
  readonly retentionMs?: number;
  /** Tenant the published event belongs to. */
  readonly tenantId?: string;
}

/** The bus payload published for every checkpoint write. */
export interface CheckpointWrittenPayload {
  readonly agentId: PrefixedId;
  readonly checkpointId: PrefixedId;
  readonly stateHash: string;
  readonly at: Iso8601;
  readonly entries: number;
  readonly slots: number;
  readonly capacity: number;
  readonly kept: boolean;
  readonly evictedCheckpointId: PrefixedId | null;
  readonly supersededCheckpointId: PrefixedId | null;
}

/** Internal bookkeeping attached to each stored checkpoint. */
interface CheckpointMeta {
  readonly keep: boolean;
  readonly retentionMs: number;
  readonly writtenMs: number;
}

// ---------------------------------------------------------------------------
// Awaken results
// ---------------------------------------------------------------------------

/** Result of {@link CheckpointStore.awakenFrom}: validated restore or refusal. */
export type AwakenOutcome =
  | {
    readonly ok: true;
    readonly checkpoint: Checkpoint;
    readonly state: Readonly<Record<string, string>>;
    readonly counters: Readonly<Record<string, number>>;
  }
  | {
    readonly ok: false;
    readonly code: 'no_checkpoint' | 'hash_mismatch';
    readonly detail: string;
    readonly checkpoint: Checkpoint | null;
  };

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/** Constructor dependencies of {@link CheckpointStore}. */
export interface CheckpointStoreDeps {
  readonly clock: SwarmClock;
  readonly bus: EventBusService;
}

/**
 * The hibernation checkpoint store: a per-agent ring of at most three
 * sealed snapshots with hash verification on every read-back. All
 * randomness-free and clock-driven: ids come from the shared sequence,
 * timestamps from the injected clock, hashes from the deterministic
 * short hash over stable JSON.
 */
export class CheckpointStore {
  private readonly clock: SwarmClock;
  private readonly bus: EventBusService;
  /** agentId → checkpoints in write order (oldest first, newest last). */
  private readonly perAgent = new Map<PrefixedId, Checkpoint[]>();
  /** checkpointId → retention metadata. */
  private readonly meta = new Map<PrefixedId, CheckpointMeta>();
  private totalWrites = 0;
  private totalRetired = 0;
  private totalCollected = 0;
  private totalVerifications = 0;
  private totalMismatches = 0;

  /** Construct over the shared clock and bus. */
  constructor(deps: CheckpointStoreDeps) {
    this.clock = deps.clock;
    this.bus = deps.bus;
  }

  /**
   * Write one checkpoint for `agentId`. The state hash is
   * `shortHash(stableStringify(state))` — key-order independent — and
   * the counters snapshot is stored beside (not inside) the hash. The
   * per-agent ring keeps the newest {@link MAX_CHECKPOINTS_PER_AGENT}
   * checkpoints and retires the oldest. Publishes
   * `agent.checkpoint_written` once per successful write.
   */
  write(
    agentId: PrefixedId,
    state: Readonly<Record<string, string>>,
    counters: Readonly<Record<string, number>>,
    options?: CheckpointWriteOptions,
  ): Checkpoint {
    const at = this.clock.now();
    const stateCopy: Readonly<Record<string, string>> = { ...state };
    const countersCopy: Readonly<Record<string, number>> = { ...counters };
    const checkpoint: Checkpoint = {
      checkpointId: newId('checkpoint', nextSeq()),
      agentId,
      at,
      state: stateCopy,
      countersSnapshot: countersCopy,
      stateHash: hashOfState(stateCopy),
    };
    const ring = this.perAgent.get(agentId) ?? [];
    const superseded = ring.length > 0 ? ring[ring.length - 1] ?? null : null;
    let evicted: PrefixedId | null = null;
    if (ring.length >= MAX_CHECKPOINTS_PER_AGENT) {
      const dropped = ring.shift();
      if (dropped !== undefined) {
        evicted = dropped.checkpointId;
        this.meta.delete(dropped.checkpointId);
        this.totalRetired += 1;
      }
    }
    ring.push(checkpoint);
    this.perAgent.set(agentId, ring);
    this.meta.set(checkpoint.checkpointId, {
      keep: options?.keep === true,
      retentionMs: options?.retentionMs ?? DEFAULT_CHECKPOINT_RETENTION_MS,
      writtenMs: Date.parse(at),
    });
    this.totalWrites += 1;

    const payload: CheckpointWrittenPayload = {
      agentId,
      checkpointId: checkpoint.checkpointId,
      stateHash: checkpoint.stateHash,
      at,
      entries: Object.keys(stateCopy).length,
      slots: ring.length,
      capacity: MAX_CHECKPOINTS_PER_AGENT,
      kept: options?.keep === true,
      evictedCheckpointId: evicted,
      supersededCheckpointId: superseded === null ? null : superseded.checkpointId,
    };
    this.bus.publish<CheckpointWrittenPayload>('agent.checkpoint_written', payload, {
      tenantId: options?.tenantId ?? 'default',
    });
    return checkpoint;
  }

  /** The newest checkpoint of one agent, or null when it never hibernated. */
  latestOf(agentId: PrefixedId): Checkpoint | null {
    const ring = this.perAgent.get(agentId);
    if (ring === undefined || ring.length === 0) return null;
    return ring[ring.length - 1] ?? null;
  }

  /** All checkpoints of one agent in write order (oldest first). */
  of(agentId: PrefixedId): readonly Checkpoint[] {
    return [...(this.perAgent.get(agentId) ?? [])];
  }

  /** Look one checkpoint up by id (any agent). */
  byId(checkpointId: PrefixedId): Checkpoint | null {
    for (const ring of this.perAgent.values()) {
      const found = ring.find((checkpoint) => checkpoint.checkpointId === checkpointId);
      if (found !== undefined) return found;
    }
    return null;
  }

  /** Checkpoint count for one agent. */
  countOf(agentId: PrefixedId): number {
    return this.perAgent.get(agentId)?.length ?? 0;
  }

  /** Distinct agents with at least one checkpoint. */
  agentCount(): number {
    return this.perAgent.size;
  }

  /**
   * Verify one checkpoint: recompute the state hash and compare. A
   * checkpoint whose state was mutated after the write fails
   * verification, as does one with an empty or foreign hash.
   */
  verify(checkpoint: Checkpoint): boolean {
    this.totalVerifications += 1;
    if (typeof checkpoint.stateHash !== 'string' || checkpoint.stateHash.length === 0) return false;
    if (typeof checkpoint.agentId !== 'string' || checkpoint.agentId.length === 0) return false;
    const recomputed = hashOfState(checkpoint.state);
    if (recomputed !== checkpoint.stateHash) {
      this.totalMismatches += 1;
      return false;
    }
    return true;
  }

  /** Verify the newest checkpoint of one agent (false when there is none). */
  verifyLatest(agentId: PrefixedId): boolean {
    const latest = this.latestOf(agentId);
    return latest !== null && this.verify(latest);
  }

  /**
   * Validated restore for awakening. The newest checkpoint is verified
   * against its recorded hash; a mismatch refuses the restore and leaves
   * the agent safely hibernating. Successful restores hand back copies
   * of the state and counters — mutating them cannot corrupt the store.
   */
  awakenFrom(agentId: PrefixedId): AwakenOutcome {
    const latest = this.latestOf(agentId);
    if (latest === null) {
      return {
        ok: false,
        code: 'no_checkpoint',
        detail: `agent ${agentId} has no checkpoint to awaken from`,
        checkpoint: null,
      };
    }
    if (!this.verify(latest)) {
      return {
        ok: false,
        code: 'hash_mismatch',
        detail: `checkpoint ${latest.checkpointId} of ${agentId} failed hash verification`
          + ` (recorded ${latest.stateHash}, state says ${hashOfState(latest.state)})`,
        checkpoint: latest,
      };
    }
    return {
      ok: true,
      checkpoint: latest,
      state: { ...latest.state },
      counters: { ...latest.countersSnapshot },
    };
  }

  /**
   * Retention collection: purge every non-kept checkpoint whose
   * retention window (write time + retention) has passed. Kept
   * checkpoints are never collected. Returns the number purged.
   */
  collect(nowMs: number): number {
    let purged = 0;
    for (const [agentId, ring] of this.perAgent) {
      const survivors: Checkpoint[] = [];
      for (const checkpoint of ring) {
        const meta = this.meta.get(checkpoint.checkpointId);
        const expired = meta !== undefined && !meta.keep && meta.writtenMs + meta.retentionMs <= nowMs;
        if (expired) {
          this.meta.delete(checkpoint.checkpointId);
          purged += 1;
        } else {
          survivors.push(checkpoint);
        }
      }
      if (survivors.length === 0) this.perAgent.delete(agentId);
      else if (survivors.length !== ring.length) this.perAgent.set(agentId, survivors);
    }
    this.totalCollected += purged;
    return purged;
  }

  /** Purge every checkpoint of one agent (terminal cleanup aid). */
  purgeFor(agentId: PrefixedId): number {
    const ring = this.perAgent.get(agentId);
    if (ring === undefined) return 0;
    for (const checkpoint of ring) this.meta.delete(checkpoint.checkpointId);
    this.perAgent.delete(agentId);
    return ring.length;
  }

  /**
   * Verify EVERY checkpoint in one agent's ring (not just the newest).
   * Returns the verified/mismatched split so persistence sweeps can
   * refuse to snapshot a corrupted history.
   */
  verifyAll(agentId: PrefixedId): { readonly verified: number; readonly mismatched: number } {
    let verified = 0;
    let mismatched = 0;
    for (const checkpoint of this.of(agentId)) {
      if (this.verify(checkpoint)) verified += 1;
      else mismatched += 1;
    }
    return { verified, mismatched };
  }

  /**
   * How many non-kept checkpoints are already past their retention at
   * `nowMs` — the number the NEXT {@link collect} would purge. Kept
   * checkpoints never count (they never expire).
   */
  expiredCount(nowMs: number): number {
    let expired = 0;
    for (const ring of this.perAgent.values()) {
      for (const checkpoint of ring) {
        const meta = this.meta.get(checkpoint.checkpointId);
        if (meta !== undefined && !meta.keep && meta.writtenMs + meta.retentionMs <= nowMs) expired += 1;
      }
    }
    return expired;
  }

  /**
   * Epoch-ms moment the newest checkpoint of one agent expires, or null
   * when there is no checkpoint or it is kept forever. The UI renders
   * this as "restorable for another 3h 12m".
   */
  expiresAtOf(agentId: PrefixedId): number | null {
    const latest = this.latestOf(agentId);
    if (latest === null) return null;
    const meta = this.meta.get(latest.checkpointId);
    if (meta === undefined || meta.keep) return null;
    return meta.writtenMs + meta.retentionMs;
  }

  /**
   * Render one agent's whole checkpoint ring as a deterministic
   * multi-line digest (newest first) — the "what exactly do we still
   * have of this agent?" view for operators and post-mortems.
   */
  renderRing(agentId: PrefixedId): string {
    const ring = [...(this.perAgent.get(agentId) ?? [])].reverse();
    if (ring.length === 0) return `no checkpoints for ${agentId}`;
    const header = `checkpoints of ${agentId} (${ring.length}/${MAX_CHECKPOINTS_PER_AGENT}, newest first):`;
    return [header, ...ring.map((checkpoint, index) => `  #${index + 1} ${describeCheckpoint(checkpoint)}`)].join('\n');
  }

  /** Total checkpoints currently stored. */
  totalCount(): number {
    let total = 0;
    for (const ring of this.perAgent.values()) total += ring.length;
    return total;
  }

  /** Store bookkeeping for dashboards and tests. */
  stats(): {
    readonly agents: number;
    readonly stored: number;
    readonly writes: number;
    readonly retired: number;
    readonly collected: number;
    readonly verifications: number;
    readonly mismatches: number;
    readonly capacity: number;
  } {
    return {
      agents: this.perAgent.size,
      stored: this.totalCount(),
      writes: this.totalWrites,
      retired: this.totalRetired,
      collected: this.totalCollected,
      verifications: this.totalVerifications,
      mismatches: this.totalMismatches,
      capacity: MAX_CHECKPOINTS_PER_AGENT,
    };
  }

  /** Reset the store (tests only). */
  clear(): void {
    this.perAgent.clear();
    this.meta.clear();
    this.totalWrites = 0;
    this.totalRetired = 0;
    this.totalCollected = 0;
    this.totalVerifications = 0;
    this.totalMismatches = 0;
  }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** The deterministic state seal: key-order-independent stable hash. */
export function hashOfState(state: Readonly<Record<string, string>>): string {
  return shortHash(stableStringify(state));
}

/** Does the raw state hash to `expected`? (Tamper check used by tests.) */
export function stateMatchesHash(state: Readonly<Record<string, string>>, expected: string): boolean {
  return hashOfState(state) === expected;
}

/** Render one checkpoint as a deterministic one-line digest. */
export function describeCheckpoint(checkpoint: Checkpoint): string {
  const keys = Object.keys(checkpoint.state).sort().join(',');
  const counters = Object.keys(checkpoint.countersSnapshot).sort().join(',');
  return `checkpoint ${checkpoint.checkpointId} of ${checkpoint.agentId} at ${checkpoint.at}`
    + ` hash=${checkpoint.stateHash} state=[${keys}] counters=[${counters}]`;
}

/**
 * The restorable state dictionary the lifecycle service seals before an
 * agent hibernates: identity, ancestry position and the hibernation
 * context. Pure: identical inputs produce identical dictionaries.
 */
export function hibernationStateOf(input: {
  readonly displayName: string;
  readonly templateSlug: string;
  readonly rootId: PrefixedId;
  readonly depth: number;
  readonly bornAt: Iso8601;
  readonly lastActiveAt: Iso8601;
  readonly hibernatedAt: Iso8601;
  readonly reason: string;
}): Readonly<Record<string, string>> {
  return {
    displayName: input.displayName,
    templateSlug: input.templateSlug,
    rootId: input.rootId,
    depth: String(input.depth),
    bornAt: input.bornAt,
    lastActiveAt: input.lastActiveAt,
    hibernatedAt: input.hibernatedAt,
    reason: input.reason,
  };
}

/** The event name the store publishes on every write (vocabulary guard). */
export const CHECKPOINT_EVENT: AgentEventName = 'agent.checkpoint_written';

// ---------------------------------------------------------------------------
// State diffs, merges and awaken rendering
// ---------------------------------------------------------------------------

/** What changed between two hibernation states (the awakening audit). */
export interface StateDiff {
  /** Keys present only in `after` (learned while awake). */
  readonly added: readonly string[];
  /** Keys whose value differs between the two states. */
  readonly changed: readonly string[];
  /** Keys present only in `before` (dropped while awake). */
  readonly removed: readonly string[];
  /** How many keys kept both presence and value. */
  readonly unchanged: number;
}

/**
 * Diff two hibernation state dictionaries key by key. Pure and
 * deterministic; sorted output. Dashboards use it to answer "what did
 * the agent change between sleeps?" without touching live agents.
 */
export function diffStates(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): StateDiff {
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  let unchanged = 0;
  for (const key of Object.keys(before).sort()) {
    if (!(key in after)) {
      removed.push(key);
      continue;
    }
    if (before[key] !== after[key]) changed.push(key);
    else unchanged += 1;
  }
  for (const key of Object.keys(after).sort()) {
    if (!(key in before)) added.push(key);
  }
  return { added, changed, removed, unchanged };
}

/**
 * Overlay `overlay` onto `base` (later writes win) — the merge rule a
 * service would use to layer partial state updates before re-sealing.
 * Neither input is mutated; key order is the base's followed by sorted
 * overlay additions.
 */
export function mergeState(
  base: Readonly<Record<string, string>>,
  overlay: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const merged: Record<string, string> = { ...base };
  for (const key of Object.keys(overlay).sort()) merged[key] = overlay[key];
  return merged;
}

/** Render one awaken outcome as a deterministic single-line diagnosis. */
export function describeAwakenOutcome(outcome: AwakenOutcome): string {
  if (outcome.ok) {
    return `awaken ${outcome.checkpoint.agentId} from ${outcome.checkpoint.checkpointId}`
      + ` (hash ${outcome.checkpoint.stateHash}, ${Object.keys(outcome.state).length} keys)`;
  }
  const suffix = outcome.checkpoint === null ? '' : ` of ${outcome.checkpoint.checkpointId}`;
  return `awaken refused (${outcome.code})${suffix}: ${outcome.detail}`;
}

/** Render one state diff as a deterministic single-line diagnosis. */
export function describeStateDiff(diff: StateDiff): string {
  if (diff.added.length === 0 && diff.changed.length === 0 && diff.removed.length === 0) {
    return `state unchanged (${diff.unchanged} keys)`;
  }
  const parts: string[] = [];
  if (diff.added.length > 0) parts.push(`+${diff.added.join(',')}`);
  if (diff.changed.length > 0) parts.push(`~${diff.changed.join(',')}`);
  if (diff.removed.length > 0) parts.push(`-${diff.removed.join(',')}`);
  return `state drifted (${parts.join(' ')}, ${diff.unchanged} stable)`;
}
