/**
 * lifecycle/policies.ts — Named lifecycle policies (capability 5).
 *
 * A lifecycle policy is the numbers-only "constitution" of an ephemeral
 * agent: how long it may live, how quickly it goes idle, when it may
 * hibernate, whether it can ever be awakened, how long its drain grace
 * runs and how long its tombstone survives for audit. Templates
 * reference policies by key (`AgentTemplate.lifecyclePolicy`), so the
 * same policy governs every instance of a template family.
 *
 * Eight presets ship with the platform, ordered roughly from "mayfly"
 * to "monument":
 *
 * | key          | lifetime | idle  | hibernate | awakenable | grace  | tombstone |
 * |--------------|----------|-------|-----------|------------|--------|-----------|
 * | ephemeral    | 5 min    | 1 min | 90 s      | no         | 5 s    | 15 min    |
 * | short-lived  | 1 h      | 5 min | 10 min    | yes        | 30 s   | 6 h       |
 * | standard     | 4 h      | 10 min| 30 min    | yes        | 1 min  | 12 h      |
 * | resident     | 24 h     | 30 min| 90 min    | yes        | 2 min  | 48 h      |
 * | daemon       | 24 h     | 2 h   | 6 h       | no         | 5 min  | 7 d       |
 * | batch        | 12 h     | 1 h   | 3 h       | no         | 10 min | 3 d       |
 * | guarded      | 2 h      | 4 min | 10 min    | yes        | 3 min  | 24 h      |
 * | critical     | 8 h      | 20 min| 1 h       | yes        | 5 min  | 14 d      |
 *
 * `validatePolicy` enforces the coherence rules that keep a policy
 * self-consistent (idle before lifetime, hibernate never before idle,
 * meaningful drain grace, honest tombstone retention), and the
 * {@link PolicyRegistry} keeps the platform set plus operator-registered
 * extensions.
 */

import type { AgentInstance, LifecyclePolicy } from '../types';

// ---------------------------------------------------------------------------
// Preset keys
// ---------------------------------------------------------------------------

/** The eight platform preset keys, shortest-lived first. */
export const PRESET_POLICY_KEYS: readonly string[] = [
  'ephemeral',
  'short-lived',
  'standard',
  'resident',
  'daemon',
  'batch',
  'guarded',
  'critical',
] as const;

/** The policy used when an instance references an unknown key. */
export const DEFAULT_POLICY_KEY = 'standard';

// ---------------------------------------------------------------------------
// The presets
// ---------------------------------------------------------------------------

/** The ephemeral scout: five-minute lifespan, one-minute patience. */
const EPHEMERAL: LifecyclePolicy = {
  policyId: 'ephemeral',
  description:
    'Fire-and-forget scouts and one-shot lookups. The agent is expected to finish within five minutes; '
    + 'after a single minute of silence it is idled, and after ninety seconds it may be hibernated but never '
    + 'awakened — the caller simply spawns a fresh scout instead. Tombstones live for fifteen minutes, '
    + 'just long enough to answer "what happened to that scout?".',
  maxLifetimeMs: 300_000,
  idleAfterMs: 60_000,
  hibernateAfterMs: 90_000,
  awakenable: false,
  drainGraceMs: 5_000,
  tombstoneRetentionMs: 900_000,
  keepCheckpoint: false,
};

/** Short-lived task workers: the workhorse policy for subtask agents. */
const SHORT_LIVED: LifecyclePolicy = {
  policyId: 'short-lived',
  description:
    'Task-bound workers that live for roughly an hour of platform time. They idle after five quiet minutes '
    + 'and hibernate after ten, and — unlike ephemerals — they are awakenable, so a parent can revive a '
    + 'hibernated worker to answer a follow-up question instead of respawning. Tombstones are kept for six '
    + 'hours to cover a working session.',
  maxLifetimeMs: 3_600_000,
  idleAfterMs: 300_000,
  hibernateAfterMs: 600_000,
  awakenable: true,
  drainGraceMs: 30_000,
  tombstoneRetentionMs: 21_600_000,
  keepCheckpoint: false,
};

/** The balanced default: sensible numbers for agents without special needs. */
const STANDARD: LifecyclePolicy = {
  policyId: 'standard',
  description:
    'The platform default. A four-hour lifetime ceiling, a ten-minute idle timeout and a thirty-minute '
    + 'hibernation threshold give ordinary agents room to work without squatting on capacity. Awakenable, '
    + 'with a one-minute drain grace and half-a-day tombstone retention — the numbers most workloads '
    + 'never need to override.',
  maxLifetimeMs: 14_400_000,
  idleAfterMs: 600_000,
  hibernateAfterMs: 1_800_000,
  awakenable: true,
  drainGraceMs: 60_000,
  tombstoneRetentionMs: 43_200_000,
  keepCheckpoint: true,
};

/** Resident session agents: long-lived, patient, always restorable. */
const RESIDENT: LifecyclePolicy = {
  policyId: 'resident',
  description:
    'Session-scoped residents such as copilots and interactive assistants. They survive a full platform day, '
    + 'tolerate half an hour of user silence before idling, and hibernate after ninety minutes so their '
    + 'context can be restored on the user\'s return. Checkpoints are always kept and tombstones live for '
    + 'two days, because residents accumulate history worth auditing.',
  maxLifetimeMs: 86_400_000,
  idleAfterMs: 1_800_000,
  hibernateAfterMs: 5_400_000,
  awakenable: true,
  drainGraceMs: 120_000,
  tombstoneRetentionMs: 172_800_000,
  keepCheckpoint: true,
};

/** Daemons: always-on watchers that should almost never be touched. */
const DAEMON: LifecyclePolicy = {
  policyId: 'daemon',
  description:
    'Always-on watchers, pollers and janitors. A daemon lives a full day and is allowed two quiet hours '
    + 'before anyone calls it idle — daemons are SUPPOSED to sit silently between heartbeats. They are not '
    + 'awakenable (they never hibernate by design), get a generous five-minute drain grace because their '
    + 'work is periodic and resumable, and their tombstones persist for a week of post-mortem digging.',
  maxLifetimeMs: 86_400_000,
  idleAfterMs: 7_200_000,
  hibernateAfterMs: 21_600_000,
  awakenable: false,
  drainGraceMs: 300_000,
  tombstoneRetentionMs: 604_800_000,
  keepCheckpoint: false,
};

/** Batch workers: long ceilings, no interruption, patient drains. */
const BATCH: LifecyclePolicy = {
  policyId: 'batch',
  description:
    'Bulk workers and nightly-style jobs. A twelve-hour lifetime ceiling accommodates long runs; the idle '
    + 'timeout is a full hour so that slow tool calls never look like abandonment. Batch agents are not '
    + 'awakenable — a failed batch is re-run, not revived — and they get the longest drain grace of the '
    + 'preset family (ten minutes) because mid-batch checkpoints are the expensive kind.',
  maxLifetimeMs: 43_200_000,
  idleAfterMs: 3_600_000,
  hibernateAfterMs: 10_800_000,
  awakenable: false,
  drainGraceMs: 600_000,
  tombstoneRetentionMs: 259_200_000,
  keepCheckpoint: false,
};

/** Guarded responders: incident agents whose drains must not lose work. */
const GUARDED: LifecyclePolicy = {
  policyId: 'guarded',
  description:
    'Incident responders and other agents whose in-flight work is too valuable to lose. The idle timeout is '
    + 'a tight four minutes (responders should be either working or gone), hibernation comes at ten minutes, '
    + 'and the drain grace is three minutes — long enough to flush a mitigation, short enough that the '
    + 'incident pipeline never stalls. Tombstones are kept for a day of post-incident review.',
  maxLifetimeMs: 7_200_000,
  idleAfterMs: 240_000,
  hibernateAfterMs: 600_000,
  awakenable: true,
  drainGraceMs: 180_000,
  tombstoneRetentionMs: 86_400_000,
  keepCheckpoint: true,
};

/** Critical agents: the longest memories in the platform. */
const CRITICAL: LifecyclePolicy = {
  policyId: 'critical',
  description:
    'P0 agents operating in regulated or high-stakes flows. An eight-hour lifetime and a twenty-minute idle '
    + 'timeout keep them responsive; hibernation at the hour mark preserves expensive context; a five-minute '
    + 'drain grace lets safety flushes finish. Every checkpoint is kept forever and tombstones survive a '
    + 'full fortnight — critical operations answer to auditors, not to garbage collectors.',
  maxLifetimeMs: 28_800_000,
  idleAfterMs: 1_200_000,
  hibernateAfterMs: 3_600_000,
  awakenable: true,
  drainGraceMs: 300_000,
  tombstoneRetentionMs: 1_209_600_000,
  keepCheckpoint: true,
};

/** The preset table, keyed exactly by {@link PRESET_POLICY_KEYS}. */
export const LIFECYCLE_PRESET_POLICIES: Readonly<Record<string, LifecyclePolicy>> = {
  ephemeral: EPHEMERAL,
  'short-lived': SHORT_LIVED,
  standard: STANDARD,
  resident: RESIDENT,
  daemon: DAEMON,
  batch: BATCH,
  guarded: GUARDED,
  critical: CRITICAL,
};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** One coherence or structure violation found by {@link validatePolicy}. */
export interface PolicyError {
  readonly field: string;
  readonly code:
    | 'invalid_id'
    | 'invalid_description'
    | 'not_positive_integer'
    | 'idle_exceeds_lifetime'
    | 'hibernate_before_idle'
    | 'drain_grace_too_short'
    | 'tombstone_retention_too_short';
  readonly message: string;
  readonly expected?: string;
  readonly actual?: string;
}

/** Result of {@link validatePolicy}. */
export type PolicyValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly errors: readonly PolicyError[] };

/** Smallest acceptable drain grace (a drain must at least flush one step). */
export const MIN_DRAIN_GRACE_MS = 1_000;

/** Smallest acceptable tombstone retention (audit records outlive their agent). */
export const MIN_TOMBSTONE_RETENTION_MS = 60_000;

/** The preset id shape: a lowercase slug (templates reference keys this way). */
const POLICY_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** The numeric fields every policy must carry as positive integers. */
const POSITIVE_FIELDS: readonly (keyof LifecyclePolicy)[] = [
  'maxLifetimeMs',
  'idleAfterMs',
  'hibernateAfterMs',
  'drainGraceMs',
  'tombstoneRetentionMs',
];

/**
 * Validate one policy: structural sanity (id shape, honest description,
 * positive integer durations) plus the four coherence rules:
 *
 * 1. `idleAfterMs ≤ maxLifetimeMs` — an agent cannot go idle after it died;
 * 2. `hibernateAfterMs ≥ idleAfterMs` — hibernation is deeper than idleness;
 * 3. `drainGraceMs ≥ 1_000` — a drain shorter than a second is a kill;
 * 4. `tombstoneRetentionMs ≥ 60_000` — audit records outlive a minute.
 *
 * All violations are reported at once (callers see the full repair list).
 */
export function validatePolicy(policy: LifecyclePolicy): PolicyValidation {
  const errors: PolicyError[] = [];

  if (typeof policy.policyId !== 'string' || !POLICY_ID_PATTERN.test(policy.policyId) || policy.policyId.length > 64) {
    errors.push({
      field: 'policyId',
      code: 'invalid_id',
      message: `policyId must be a lowercase slug (pattern ${POLICY_ID_PATTERN.source}, ≤ 64 chars)`,
      actual: JSON.stringify(policy.policyId),
    });
  }
  if (typeof policy.description !== 'string' || policy.description.trim().length < 8) {
    errors.push({
      field: 'description',
      code: 'invalid_description',
      message: 'description must be a non-empty string of at least 8 characters',
      actual: JSON.stringify(policy.description),
    });
  }
  for (const field of POSITIVE_FIELDS) {
    const value = policy[field];
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
      errors.push({
        field,
        code: 'not_positive_integer',
        message: `${field} must be a positive integer (milliseconds)`,
        expected: '≥ 1',
        actual: String(value),
      });
    }
  }
  if (isPositiveInteger(policy.maxLifetimeMs) && isPositiveInteger(policy.idleAfterMs)
    && policy.idleAfterMs > policy.maxLifetimeMs) {
    errors.push({
      field: 'idleAfterMs',
      code: 'idle_exceeds_lifetime',
      message: `idleAfterMs (${policy.idleAfterMs}) must not exceed maxLifetimeMs (${policy.maxLifetimeMs})`
        + ' — an agent cannot go idle after its lifetime ceiling',
      expected: `≤ ${policy.maxLifetimeMs}`,
      actual: String(policy.idleAfterMs),
    });
  }
  if (isPositiveInteger(policy.idleAfterMs) && isPositiveInteger(policy.hibernateAfterMs)
    && policy.hibernateAfterMs < policy.idleAfterMs) {
    errors.push({
      field: 'hibernateAfterMs',
      code: 'hibernate_before_idle',
      message: `hibernateAfterMs (${policy.hibernateAfterMs}) must be ≥ idleAfterMs (${policy.idleAfterMs})`
        + ' — hibernation is a deeper state than idleness',
      expected: `≥ ${policy.idleAfterMs}`,
      actual: String(policy.hibernateAfterMs),
    });
  }
  if (typeof policy.drainGraceMs === 'number' && policy.drainGraceMs < MIN_DRAIN_GRACE_MS) {
    errors.push({
      field: 'drainGraceMs',
      code: 'drain_grace_too_short',
      message: `drainGraceMs (${policy.drainGraceMs}) must be ≥ ${MIN_DRAIN_GRACE_MS}`,
      expected: `≥ ${MIN_DRAIN_GRACE_MS}`,
      actual: String(policy.drainGraceMs),
    });
  }
  if (typeof policy.tombstoneRetentionMs === 'number' && policy.tombstoneRetentionMs < MIN_TOMBSTONE_RETENTION_MS) {
    errors.push({
      field: 'tombstoneRetentionMs',
      code: 'tombstone_retention_too_short',
      message: `tombstoneRetentionMs (${policy.tombstoneRetentionMs}) must be ≥ ${MIN_TOMBSTONE_RETENTION_MS}`,
      expected: `≥ ${MIN_TOMBSTONE_RETENTION_MS}`,
      actual: String(policy.tombstoneRetentionMs),
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true };
}

/** Positive-integer predicate used by the coherence checks. */
function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value > 0;
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/** Look a preset up by key; unknown keys resolve to null (caller decides). */
export function resolvePolicy(key: string): LifecyclePolicy | null {
  return LIFECYCLE_PRESET_POLICIES[key] ?? null;
}

/** Look a preset up, falling back to the platform default. */
export function resolveOrDefault(key: string): LifecyclePolicy {
  return LIFECYCLE_PRESET_POLICIES[key] ?? LIFECYCLE_PRESET_POLICIES[DEFAULT_POLICY_KEY] ?? STANDARD;
}

/** The policy key an instance's compiled spec references. */
export function policyKeyOf(instance: AgentInstance): string {
  return instance.spec.resolved.lifecyclePolicy;
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

/** Result of {@link PolicyRegistry.register}. */
export type PolicyRegistration =
  | { readonly ok: true; readonly policy: LifecyclePolicy }
  | { readonly ok: false; readonly code: 'duplicate'; readonly policyId: string }
  | { readonly ok: false; readonly code: 'invalid'; readonly errors: readonly PolicyError[] };

/** Constructor options for {@link PolicyRegistry}. */
export interface PolicyRegistryOptions {
  /** Seed the registry with the eight platform presets (default true). */
  readonly withPresets?: boolean;
  /** Extra policies to register at construction (validated). */
  readonly extras?: readonly LifecyclePolicy[];
}

/**
 * The live policy registry: the platform presets plus validated
 * operator-registered extensions. Registries are the ONLY source of
 * policy truth for the lifecycle service; lookups are exact-match with
 * an explicit null for unknown keys (the reaper applies the documented
 * `standard` fallback itself, so a typo in a template degrades to the
 * default instead of failing a sweep).
 */
export class PolicyRegistry {
  private readonly policies = new Map<string, LifecyclePolicy>();
  /** Insertion order of ids for deterministic listing before sorting. */
  private order: string[] = [];

  /** Construct with the presets (unless disabled) and any validated extras. */
  constructor(options?: PolicyRegistryOptions) {
    if (options?.withPresets !== false) {
      for (const key of PRESET_POLICY_KEYS) {
        const preset = LIFECYCLE_PRESET_POLICIES[key];
        if (preset !== undefined) this.seed(preset);
      }
    }
    for (const extra of options?.extras ?? []) {
      const result = this.register(extra);
      if (!result.ok && result.code === 'invalid') {
        // Constructor extras are developer-supplied: fail loudly.
        const messages = result.errors.map((error) => `${error.field}: ${error.message}`).join('; ');
        throw new Error(`invalid seeded lifecycle policy: ${messages}`);
      }
    }
  }

  /** Register one policy (validate first, refuse duplicates). */
  register(policy: LifecyclePolicy): PolicyRegistration {
    if (this.policies.has(policy.policyId)) {
      return { ok: false, code: 'duplicate', policyId: policy.policyId };
    }
    const validation = validatePolicy(policy);
    if (!validation.ok) return { ok: false, code: 'invalid', errors: validation.errors };
    this.seed(policy);
    return { ok: true, policy };
  }

  /** Exact-match lookup; unknown keys resolve to null. */
  resolve(key: string): LifecyclePolicy | null {
    return this.policies.get(key) ?? null;
  }

  /** Lookup with the documented `standard` fallback. */
  resolveOrDefault(key: string): LifecyclePolicy {
    return this.policies.get(key)
      ?? this.policies.get(DEFAULT_POLICY_KEY)
      ?? this.firstByOrder()
      ?? resolveOrDefault(key);
  }

  /** Membership check. */
  has(key: string): boolean {
    return this.policies.has(key);
  }

  /** All policies, deterministically sorted by policyId. */
  list(): readonly LifecyclePolicy[] {
    return this.order
      .map((id) => this.policies.get(id))
      .filter((policy): policy is LifecyclePolicy => policy !== undefined)
      .sort((a, b) => (a.policyId < b.policyId ? -1 : a.policyId > b.policyId ? 1 : 0));
  }

  /** All registered keys, sorted like {@link list}. */
  keys(): readonly string[] {
    return this.list().map((policy) => policy.policyId);
  }

  /** The platform default policy. */
  defaultPolicy(): LifecyclePolicy {
    return this.policies.get(DEFAULT_POLICY_KEY) ?? this.firstByOrder() ?? resolveOrDefault(DEFAULT_POLICY_KEY);
  }

  /**
   * The most conservative tombstone retention across all registered
   * policies: no record is purged before ANY policy's window expires.
   */
  effectiveTombstoneRetentionMs(): number {
    const all = this.list();
    if (all.length === 0) return MIN_TOMBSTONE_RETENTION_MS;
    return all.reduce((max, policy) => Math.max(max, policy.tombstoneRetentionMs), 0);
  }

  /** Registered policy count (presets + extensions). */
  count(): number {
    return this.policies.size;
  }

  /** Insert without validation (presets and already-validated entries). */
  private seed(policy: LifecyclePolicy): void {
    if (this.policies.has(policy.policyId)) return;
    this.policies.set(policy.policyId, policy);
    this.order.push(policy.policyId);
  }

  /** First inserted policy (fallback for exotic registries). */
  private firstByOrder(): LifecyclePolicy | null {
    const first = this.order[0];
    return first === undefined ? null : this.policies.get(first) ?? null;
  }

  /** Reset to the seeded state (tests only). */
  clear(options?: PolicyRegistryOptions): void {
    this.policies.clear();
    this.order = [];
    if (options?.withPresets !== false) {
      for (const key of PRESET_POLICY_KEYS) {
        const preset = LIFECYCLE_PRESET_POLICIES[key];
        if (preset !== undefined) this.seed(preset);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Descriptions
// ---------------------------------------------------------------------------

/** Render one policy as a deterministic one-line digest for dashboards. */
export function describePolicy(policy: LifecyclePolicy): string {
  const wake = policy.awakenable ? 'awakenable' : 'non-awakenable';
  const keep = policy.keepCheckpoint ? 'keep-checkpoint' : 'no-checkpoint';
  return `${policy.policyId}: life ${policy.maxLifetimeMs}ms, idle ${policy.idleAfterMs}ms,`
    + ` hibernate ${policy.hibernateAfterMs}ms (${wake}), grace ${policy.drainGraceMs}ms,`
    + ` tombstone ${policy.tombstoneRetentionMs}ms (${keep})`;
}

/**
 * Human-readable durations for a policy (minutes/hours), used by the UI
 * and CLI summaries. Deterministic pure formatting.
 */
export function policyDurations(policy: LifecyclePolicy): Readonly<Record<string, number>> {
  return {
    lifetimeMinutes: policy.maxLifetimeMs / 60_000,
    idleMinutes: policy.idleAfterMs / 60_000,
    hibernateMinutes: policy.hibernateAfterMs / 60_000,
    graceSeconds: policy.drainGraceMs / 1_000,
    tombstoneHours: policy.tombstoneRetentionMs / 3_600_000,
  };
}

/**
 * Intersect two policies by taking the STRICTER number and the more
 * conservative boolean at every field (mins, ANDs). Used when a template
 * override narrows a preset; the result is never wider than either input.
 */
export function intersectPolicies(a: LifecyclePolicy, b: LifecyclePolicy): LifecyclePolicy {
  const strict = (x: number, y: number): number => Math.min(x, y);
  return {
    policyId: a.policyId === b.policyId ? a.policyId : `${a.policyId}+${b.policyId}`,
    description: `${a.policyId} ∩ ${b.policyId} (stricter of each field)`,
    maxLifetimeMs: strict(a.maxLifetimeMs, b.maxLifetimeMs),
    idleAfterMs: strict(a.idleAfterMs, b.idleAfterMs),
    hibernateAfterMs: strict(a.hibernateAfterMs, b.hibernateAfterMs),
    awakenable: a.awakenable && b.awakenable,
    drainGraceMs: Math.max(a.drainGraceMs, b.drainGraceMs),
    tombstoneRetentionMs: Math.max(a.tombstoneRetentionMs, b.tombstoneRetentionMs),
    keepCheckpoint: a.keepCheckpoint || b.keepCheckpoint,
  };
}
