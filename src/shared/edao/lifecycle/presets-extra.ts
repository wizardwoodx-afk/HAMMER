/**
 * lifecycle/presets-extra.ts — Eight extra named lifecycle policies.
 *
 * The base preset family (./policies.ts) covers the archetypes from
 * mayfly to monument — ephemeral, short-lived, standard, resident,
 * daemon, batch, guarded, critical. This module extends the library
 * with eight more keys the workload census keeps asking for, without
 * touching the platform set (template references stay stable):
 *
 * | key            | lifetime | idle   | hibernate | awaken | grace  | tombstone | ckpt |
 * |----------------|----------|--------|-----------|--------|--------|-----------|------|
 * | burst          | 15 min   | 2 min  | 5 min     | no     | 5 s    | 30 min    | no   |
 * | burst-guarded  | 15 min   | 2 min  | 5 min     | yes    | 15 s   | 6 h       | yes  |
 * | warm-standby   | 12 h     | 45 min | 2 h       | yes    | 90 s   | 3 d       | yes  |
 * | cold-batch     | 48 h     | 6 h    | 12 h      | no     | 15 min | 7 d       | no   |
 * | patrol         | 30 min   | 5 min  | 8 min     | yes    | 30 s   | 2 h       | no   |
 * | sentinel       | 7 d      | 12 h   | 2 d       | yes    | 10 min | 14 d      | yes  |
 * | marathon       | 24 h     | 90 min | 3 h       | yes    | 10 min | 10 d      | yes  |
 * | sacrificial    | 2 min    | 30 s   | 30 s      | no     | 1 s    | 1 min     | no   |
 *
 * Every preset passes {@link validatePolicy} (idle never outlives the
 * lifetime, hibernation is never shallower than idleness, drains get
 * at least the one-second floor, tombstones outlive a minute) and the
 * values are genuinely varied — the family spans a 2-minute sacrifice
 * to a 7-day sentinel. {@link registerExtraLifecyclePolicies} seeds
 * all eight into a live lifecycle service (the same
 * `registerPolicy` endpoint operators use), so a runtime picks the
 * extended vocabulary up without editing the platform preset table.
 */

import type { LifecyclePolicy, LifecycleService, ReaperPolicy } from '../types';
import { EdaoError } from '../types';
import { PRESET_POLICY_KEYS, describePolicy, policyDurations, validatePolicy } from './policies';

// ---------------------------------------------------------------------------
// Preset keys
// ---------------------------------------------------------------------------

/**
 * The eight extra preset keys. None collides with the base
 * `PRESET_POLICY_KEYS` — templates can reference both vocabularies.
 */
export const EXTRA_POLICY_KEYS: readonly string[] = [
  'burst',
  'burst-guarded',
  'warm-standby',
  'cold-batch',
  'patrol',
  'sentinel',
  'marathon',
  'sacrificial',
] as const;

/** Alias of {@link EXTRA_POLICY_KEYS} (the operator-facing spelling). */
export const extraPolicyKeys: readonly string[] = EXTRA_POLICY_KEYS;

// ---------------------------------------------------------------------------
// The presets
// ---------------------------------------------------------------------------

/** Short bursts of sub-minute work: in, done, gone. */
const BURST: LifecyclePolicy = {
  policyId: 'burst',
  description:
    'Burst workers spawned for a single sprint of sub-minute work — a quick lookup, a one-shot sanity check, '
    + 'a fast answer the parent needs before it can plan further. Fifteen minutes is the whole career, two '
    + 'quiet minutes mean the work stalled, and there is nothing worth checkpointing: bursts are cheap to '
    + 'respawn and expensive to babysit. Tombstones live for half an hour, long enough to debug a failed '
    + 'burst within the same working session and no longer.',
  maxLifetimeMs: 900_000,
  idleAfterMs: 120_000,
  hibernateAfterMs: 300_000,
  awakenable: false,
  drainGraceMs: 5_000,
  tombstoneRetentionMs: 1_800_000,
  keepCheckpoint: false,
};

/** A burst whose answer matters: checkpoints kept, awakening allowed. */
const BURST_GUARDED: LifecyclePolicy = {
  policyId: 'burst-guarded',
  description:
    'The burst profile with the safety pins in: same fifteen-minute ceiling and two-minute patience, but a '
    + 'checkpoint is written before any hibernation and a hibernated burst-guarded agent CAN be awakened. '
    + 'Use it when the burst is fetching something the parent will definitely ask a follow-up about — the '
    + 'revival costs less than the respawn once the answer took real tokens to produce. The drain grace is '
    + 'tripled to fifteen seconds so an interrupted answer still flushes, and tombstones persist six hours '
    + 'to cover a full shift of follow-up questions.',
  maxLifetimeMs: 900_000,
  idleAfterMs: 120_000,
  hibernateAfterMs: 300_000,
  awakenable: true,
  drainGraceMs: 15_000,
  tombstoneRetentionMs: 21_600_000,
  keepCheckpoint: true,
};

/** Pre-warmed capacity that must come back instantly when called. */
const WARM_STANDBY: LifecyclePolicy = {
  policyId: 'warm-standby',
  description:
    'Standby capacity for peaks: agents kept warm so a traffic spike finds workers ready instead of a cold '
    + 'start behind it. A twelve-hour ceiling covers the longest realistic shift-plus-overrun; forty-five '
    + 'quiet minutes is deliberately long (standby agents are SUPPOSED to look idle — that is their job), '
    + 'and hibernation only comes at the two-hour mark, with a checkpoint always kept so revival is a '
    + 'restore, not a re-computation. The ninety-second drain grace protects the in-flight request that '
    + 'finally arrived just as the reaper circled.',
  maxLifetimeMs: 43_200_000,
  idleAfterMs: 2_700_000,
  hibernateAfterMs: 7_200_000,
  awakenable: true,
  drainGraceMs: 90_000,
  tombstoneRetentionMs: 259_200_000,
  keepCheckpoint: true,
};

/** Multi-day batch workers that run rarely and must never be rushed. */
const COLD_BATCH: LifecyclePolicy = {
  policyId: 'cold-batch',
  description:
    'Cold, long batch cycles — nightly compactions, weekend rollups, archive sweeps. Forty-eight hours is '
    + 'the ceiling because the work is measured in file counts, not in latency; a six-hour idle timeout '
    + 'means a slow storage tier never gets mistaken for a dead worker. Hibernation waits twelve full '
    + 'hours and is not awakenable — an interrupted cold batch is RE-RUN, not revived, exactly once its '
    + 'input is staged again. The fifteen-minute drain grace is the longest of the extra family: a batch '
    + 'flushing halfway through a million-row write needs every second of it.',
  maxLifetimeMs: 172_800_000,
  idleAfterMs: 21_600_000,
  hibernateAfterMs: 43_200_000,
  awakenable: false,
  drainGraceMs: 900_000,
  tombstoneRetentionMs: 604_800_000,
  keepCheckpoint: false,
};

/** Short patrols on a tight cadence: sweep, report, idle, repeat. */
const PATROL: LifecyclePolicy = {
  policyId: 'patrol',
  description:
    'Patrol agents that walk a beat on a tight cadence — queue-depth patrols, drift patrols, log-tail '
    + 'patrols. Thirty minutes of life fits several sweep-and-report cycles; five quiet minutes means the '
    + 'beat is broken and the slot should go to the next patrol. Hibernation at eight minutes is '
    + 'awakenable: a patrol that dozed off can be shaken awake for one more pass when the metrics twitch. '
    + 'Checkpoints are skipped (each pass is independent) but tombstones persist two hours — enough to '
    + 'compare what three consecutive patrols saw before the first one ages out.',
  maxLifetimeMs: 1_800_000,
  idleAfterMs: 300_000,
  hibernateAfterMs: 480_000,
  awakenable: true,
  drainGraceMs: 30_000,
  tombstoneRetentionMs: 7_200_000,
  keepCheckpoint: false,
};

/** The long watch: a sentinel that should outlive the incident rotation. */
const SENTINEL: LifecyclePolicy = {
  policyId: 'sentinel',
  description:
    'The long watch over an unstable system state — a sentinel stands post for a full week, checks in '
    + 'every twelve hours by design, and is expected to be asleep most of the time. Hibernation comes at '
    + 'the two-day mark, well past the idle threshold, and is awakenable with checkpoints always kept: '
    + 'the whole point of a sentinel is that its accumulated context is expensive and must survive '
    + 'revival. Drains run a slow ten minutes — a sentinel handing over its watch is mid-report, and the '
    + 'next watcher should receive it complete. Tombstones persist a fortnight, the longest memory the '
    + 'extra family offers.',
  maxLifetimeMs: 604_800_000,
  idleAfterMs: 43_200_000,
  hibernateAfterMs: 172_800_000,
  awakenable: true,
  drainGraceMs: 600_000,
  tombstoneRetentionMs: 1_209_600_000,
  keepCheckpoint: true,
};

/** One full working day of generous everything, start to finish. */
const MARATHON: LifecyclePolicy = {
  policyId: 'marathon',
  description:
    'Day-long engagements that cannot be split: migration supervision, soak tests, a release window from '
    + 'freeze to verification. Twenty-four hours of lifetime and ninety patient minutes before idling '
    + 'give the marathon room to wait on OTHER systems without being declared dead. Hibernation at three '
    + 'hours is awakenable and checkpoints are always kept — a marathon resuming after a long pause must '
    + 'continue, not restart. The ten-minute drain grace and ten-day tombstone retention reflect the '
    + 'same value: this work is expensive, and its records should outlive the working week that reviews '
    + 'it.',
  maxLifetimeMs: 86_400_000,
  idleAfterMs: 5_400_000,
  hibernateAfterMs: 10_800_000,
  awakenable: true,
  drainGraceMs: 600_000,
  tombstoneRetentionMs: 864_000_000,
  keepCheckpoint: true,
};

/** The expendable first wave: expected to die so the second wave learns. */
const SACRIFICIAL: LifecyclePolicy = {
  policyId: 'sacrificial',
  description:
    'Canary expendables: the first agent through an untrusted gate, expected to fail so the second wave '
    + 'enters with better instructions. Two minutes of life, thirty seconds of patience, and a one-second '
    + 'drain grace at the exact policy floor — the sacrificial agent is not meant to finish gracefully, '
    + 'it is meant to report FAST and get out of the way. No checkpoints, no awakening, and the '
    + 'sixty-second tombstone retention (also the exact floor) keeps just enough record to prove the '
    + 'sacrifice happened before the evidence the parent actually needs arrives by event.',
  maxLifetimeMs: 120_000,
  idleAfterMs: 30_000,
  hibernateAfterMs: 30_000,
  awakenable: false,
  drainGraceMs: 1_000,
  tombstoneRetentionMs: 60_000,
  keepCheckpoint: false,
};

/** The extra preset table, keyed exactly by {@link EXTRA_POLICY_KEYS}. */
export const EXTRA_LIFECYCLE_PRESETS: Readonly<Record<string, LifecyclePolicy>> = {
  burst: BURST,
  'burst-guarded': BURST_GUARDED,
  'warm-standby': WARM_STANDBY,
  'cold-batch': COLD_BATCH,
  patrol: PATROL,
  sentinel: SENTINEL,
  marathon: MARATHON,
  sacrificial: SACRIFICIAL,
};

// ---------------------------------------------------------------------------
// Table invariants
// ---------------------------------------------------------------------------

/** The density bar an extra preset description must clear (matches base family prose). */
const MIN_DESCRIPTION_CHARS = 60;

/**
 * The invariants the extra preset table must hold as a TABLE, beyond
 * the per-policy coherence `validatePolicy` already checks:
 *
 * 1. every key in {@link EXTRA_POLICY_KEYS} has exactly one preset;
 * 2. no extra key collides with a base `PRESET_POLICY_KEYS` entry —
 *    a collision would silently shadow the platform preset at
 *    registration time, so it must fail loudly instead;
 * 3. every preset passes `validatePolicy` (idle ≤ lifetime, deep
 *    hibernation, honest drain grace and tombstone retention);
 * 4. every description carries real prose (≥ 60 chars — the density
 *    bar the base family set; dashboards render these strings).
 *
 * Returns the full repair list — empty means the table is sound.
 */
export function extraPolicyTableProblems(): readonly string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const key of EXTRA_POLICY_KEYS) {
    if (seen.has(key)) problems.push(`duplicate extra policy key '${key}'`);
    seen.add(key);
    const preset = EXTRA_LIFECYCLE_PRESETS[key];
    if (preset === undefined) {
      problems.push(`key '${key}' has no preset in EXTRA_LIFECYCLE_PRESETS`);
      continue;
    }
    if (preset.policyId !== key) {
      problems.push(`preset '${key}' carries policyId '${preset.policyId}' — key and id must agree`);
    }
    if ((PRESET_POLICY_KEYS as readonly string[]).includes(key)) {
      problems.push(`extra policy key '${key}' collides with the base preset family`);
    }
    const validation = validatePolicy(preset);
    if (!validation.ok) {
      problems.push(...validation.errors.map((error) => `${key}.${error.field}: ${error.message}`));
    }
    if (typeof preset.description !== 'string' || preset.description.trim().length < MIN_DESCRIPTION_CHARS) {
      problems.push(`${key}.description must carry at least ${MIN_DESCRIPTION_CHARS} chars of prose`);
    }
  }
  for (const key of Object.keys(EXTRA_LIFECYCLE_PRESETS)) {
    if (!seen.has(key)) problems.push(`preset '${key}' is declared in the table but missing from EXTRA_POLICY_KEYS`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/**
 * Seed every extra preset into a live lifecycle service through its
 * public `registerPolicy` endpoint (the same path operators use), in
 * declaration order. The whole table is checked first
 * ({@link extraPolicyTableProblems} — coherence AND base-family key
 * collision), so a broken table fails loudly at startup instead of
 * half-registering. Returns the registered keys. Registering into a
 * service that already carries a key throws the service's
 * `EDAO_CONFLICT` (the platform never silently overwrites policy).
 */
export function registerExtraLifecyclePolicies(lifecycleService: LifecycleService): readonly string[] {
  const tableProblems = extraPolicyTableProblems();
  if (tableProblems.length > 0) {
    throw new Error(`invalid extra lifecycle preset table: ${tableProblems.join('; ')}`);
  }
  for (const key of EXTRA_POLICY_KEYS) {
    lifecycleService.registerPolicy(EXTRA_LIFECYCLE_PRESETS[key] ?? BURST);
  }
  return [...EXTRA_POLICY_KEYS];
}

// ---------------------------------------------------------------------------
// Dashboard + CLI summaries
// ---------------------------------------------------------------------------

/** One deterministic dashboard row per extra preset. */
export interface ExtraPolicyRow {
  readonly key: string;
  readonly lifetimeMinutes: number;
  readonly idleMinutes: number;
  readonly hibernateMinutes: number;
  readonly graceSeconds: number;
  readonly tombstoneHours: number;
  readonly awakenable: boolean;
  readonly keepCheckpoint: boolean;
  /** The platform `describePolicy` one-liner (stable across renders). */
  readonly digest: string;
}

/**
 * Build the extra-policy summary table the dashboard and CLI render:
 * one row per preset, in declaration order, durations in minutes,
 * hours and seconds the way operators read them. Pure — the same
 * presets always produce the same rows.
 */
export function extraPolicySummaries(): readonly ExtraPolicyRow[] {
  return EXTRA_POLICY_KEYS.map((key) => {
    const preset = EXTRA_LIFECYCLE_PRESETS[key] ?? BURST;
    const durations = policyDurations(preset);
    return {
      key,
      lifetimeMinutes: durations.lifetimeMinutes,
      idleMinutes: durations.idleMinutes,
      hibernateMinutes: durations.hibernateMinutes,
      graceSeconds: durations.graceSeconds,
      tombstoneHours: durations.tombstoneHours,
      awakenable: preset.awakenable,
      keepCheckpoint: preset.keepCheckpoint,
      digest: describePolicy(preset),
    };
  });
}

/**
 * Render the extra preset family as deterministic text lines (CLI
 * `lifecycle --presets-extra` output). Byte-stable for the same table.
 */
export function renderExtraPolicyTable(): readonly string[] {
  return extraPolicySummaries().map((row) => row.digest);
}

// ---------------------------------------------------------------------------
// The reaper timeline of one policy
// ---------------------------------------------------------------------------

/** One scheduled reaper moment in an agent's life. */
export interface ReaperTimelineEntry {
  /** Milliseconds after birth when the reaper considers this action. */
  readonly atMs: number;
  /** What the reaper does: idle, hibernate or ttl (terminal). */
  readonly kind: 'idle' | 'hibernate' | 'ttl';
  /** The policy field that drives the moment. */
  readonly fromField: 'idleAfterMs' | 'hibernateAfterMs' | 'maxLifetimeMs';
  /** Whether the action is terminal (TTL always is). */
  readonly terminal: boolean;
}

/**
 * The pure reaper timeline of one policy: the ordered moments (by ms
 * after birth) at which the reaper will touch an agent that never
 * becomes active again — idleness first, hibernation second (only
 * when it is strictly later than idleness; at equality the reaper's
 * classification precedence keeps only the idle action), and the TTL
 * expiry last. The timeline the docs, the dashboard tooltips and the
 * preset tests all render from one source of truth.
 */
export function reaperTimelineOf(policy: LifecyclePolicy): readonly ReaperTimelineEntry[] {
  const timeline: ReaperTimelineEntry[] = [
    { atMs: policy.idleAfterMs, kind: 'idle', fromField: 'idleAfterMs', terminal: false },
  ];
  if (policy.hibernateAfterMs > policy.idleAfterMs) {
    timeline.push({ atMs: policy.hibernateAfterMs, kind: 'hibernate', fromField: 'hibernateAfterMs', terminal: false });
  }
  timeline.push({ atMs: policy.maxLifetimeMs, kind: 'ttl', fromField: 'maxLifetimeMs', terminal: true });
  return timeline.sort((a, b) => a.atMs - b.atMs);
}

/** Render one policy's timeline as a deterministic prose line. */
export function describeReaperTimeline(policy: LifecyclePolicy): string {
  const moments = reaperTimelineOf(policy)
    .map((entry) => `${entry.kind}@${entry.atMs}ms`)
    .join(' → ');
  return `${policy.policyId} reaper timeline: ${moments}`;
}

// ---------------------------------------------------------------------------
// Sweep-cadence advisor
// ---------------------------------------------------------------------------

/** The smallest sweep cadence the advisor will ever recommend (1 s). */
export const MIN_RECOMMENDED_SWEEP_MS = 1_000;

/** The largest sweep cadence the advisor will ever recommend (1 h). */
export const MAX_RECOMMENDED_SWEEP_MS = 3_600_000;

/**
 * The sweep cadence one policy deserves: half its idle timeout, so an
 * agent that goes quiet is noticed within roughly half a patience
 * window, clamped to [1 s, 1 h]. Pure derivation — the operator stays
 * free to override, this is the advice, not the law.
 */
export function recommendedSweepIntervalMs(policy: LifecyclePolicy): number {
  const raw = Math.floor(policy.idleAfterMs / 2);
  return Math.min(MAX_RECOMMENDED_SWEEP_MS, Math.max(MIN_RECOMMENDED_SWEEP_MS, raw));
}

/**
 * The reaper configuration a workload mix of extra presets deserves:
 * the TIGHTEST cadence among the referenced keys (a mix of patrols
 * and sentinels must be swept at patrol speed, not sentinel speed),
 * one action slot per referenced key per sweep (so one hot preset
 * cannot starve the others), and the platform's deterministic
 * oldest-first order. Unknown keys throw before anything is derived.
 */
export function reaperPolicyForExtras(keys: readonly string[]): ReaperPolicy {
  if (keys.length === 0) {
    throw new EdaoError('EDAO_INVALID', 'reaperPolicyForExtras requires at least one extra policy key', {});
  }
  for (const key of keys) {
    if (EXTRA_LIFECYCLE_PRESETS[key] === undefined) {
      throw new EdaoError('EDAO_NOT_FOUND', `unknown extra lifecycle policy '${key}'`, { policyKey: key });
    }
  }
  const sweepIntervalMs = keys
    .map((key) => recommendedSweepIntervalMs(EXTRA_LIFECYCLE_PRESETS[key] ?? BURST))
    .reduce((min, value) => Math.min(min, value), MAX_RECOMMENDED_SWEEP_MS);
  return {
    sweepIntervalMs,
    maxActionsPerSweep: keys.length,
    order: 'oldest_first',
  };
}

// ---------------------------------------------------------------------------
// Template-author guidance + policy picker
// ---------------------------------------------------------------------------

/** When a template author should (and should not) reference a preset. */
export interface ExtraPolicyGuidance {
  /** Workload shapes this preset fits. */
  readonly useWhen: string;
  /** Workload shapes that belong on a different key. */
  readonly avoidWhen: string;
  /** Extra keys that pair naturally in one template family mix. */
  readonly pairsWellWith: readonly string[];
}

/** The author guidance for every extra preset, keyed by id. */
export const EXTRA_POLICY_GUIDANCE: Readonly<Record<string, ExtraPolicyGuidance>> = {
  burst: {
    useWhen: 'The work is one short sprint a parent is actively waiting on.',
    avoidWhen: 'The answer needs follow-up questions — take burst-guarded instead.',
    pairsWellWith: ['patrol', 'sacrificial'],
  },
  'burst-guarded': {
    useWhen: 'A short sprint whose result is expensive to recompute and likely to be revisited.',
    avoidWhen: 'The work is trivially cheap — plain burst keeps the fleet simpler.',
    pairsWellWith: ['warm-standby'],
  },
  'warm-standby': {
    useWhen: 'Capacity must be pre-warmed for a predictable peak.',
    avoidWhen: 'Traffic is steady — a resident or standard agent wastes less on standby.',
    pairsWellWith: ['patrol', 'sentinel'],
  },
  'cold-batch': {
    useWhen: 'Runs are long, rare, restartable from staged inputs.',
    avoidWhen: 'Latency matters at all — cold-batch idles for six hours before caring.',
    pairsWellWith: ['marathon'],
  },
  patrol: {
    useWhen: 'The agent walks a repeating beat on a minutes-scale cadence.',
    avoidWhen: 'The beat is hourly or slower — daemon or sentinel fit better.',
    pairsWellWith: ['sentinel', 'warm-standby'],
  },
  sentinel: {
    useWhen: 'One long watch over an unstable state, with expensive accumulated context.',
    avoidWhen: 'The watch is short or the context is cheap — patrol or daemon costs less.',
    pairsWellWith: ['patrol', 'marathon'],
  },
  marathon: {
    useWhen: 'One engagement spans a full working day and cannot be split.',
    avoidWhen: 'The work pauses overnight anyway — cold-batch or warm-standby fits the pauses.',
    pairsWellWith: ['burst-guarded', 'cold-batch'],
  },
  sacrificial: {
    useWhen: 'The first attempt through an untrusted gate is EXPECTED to fail.',
    avoidWhen: 'The agent carries anything a follow-up would need — nothing survives it.',
    pairsWellWith: ['burst-guarded'],
  },
};

/** The workload profile {@link pickExtraPolicyFor} selects on. */
export interface ExtraPolicyProfile {
  /** Expected engagement length in platform minutes (≥ 1). */
  readonly expectedMinutes: number;
  /** How the agent spends that time. */
  readonly activity: 'always-busy' | 'mostly-idle' | 'heartbeat';
  /** How valuable the in-flight context is. */
  readonly criticality: 'low' | 'medium' | 'high';
}

/** The picker's answer: the key plus the reason the choice was made. */
export interface ExtraPolicyPick {
  readonly key: string;
  readonly policy: LifecyclePolicy;
  readonly reason: string;
}

/**
 * Recommend an extra preset for a workload profile. The decision tree
 * is deliberately shallow and fully deterministic:
 *
 * 1. under five minutes and low criticality → sacrificial or burst;
 * 2. under five minutes and valuable context → burst-guarded;
 * 3. a minutes-scale heartbeat → patrol;
 * 4. a week-scale watch → sentinel; multi-day batches → cold-batch;
 * 5. mostly idle with a sub-day horizon → warm-standby;
 * 6. a full-day engagement → marathon; anything else → burst-guarded.
 *
 * Every branch returns a real preset with a reason string, so tooling
 * can show WHY a key was recommended without a second opinion.
 */
export function pickExtraPolicyFor(profile: ExtraPolicyProfile): ExtraPolicyPick {
  const minutes = profile.expectedMinutes;
  const pick = (key: string, reason: string): ExtraPolicyPick => ({
    key,
    policy: EXTRA_LIFECYCLE_PRESETS[key] ?? BURST,
    reason,
  });
  if (minutes < 5) {
    if (profile.criticality === 'low') {
      return pick('sacrificial', 'under five minutes with cheap context — the expendable first wave');
    }
    return pick('burst-guarded', 'under five minutes with valuable context — checkpoints kept, awakening allowed');
  }
  if (minutes <= 30 && profile.activity === 'heartbeat') {
    return pick('patrol', 'minutes-scale heartbeat on a tight sweep cadence');
  }
  if (minutes < 60) {
    return pick('burst', 'a short sprint the parent is actively waiting on');
  }
  if (minutes >= 10_080) {
    return pick('sentinel', 'a week-scale watch with expensive accumulated context');
  }
  if (minutes > 2_880) {
    return pick('cold-batch', 'multi-day batch cycles that must never be rushed');
  }
  if (profile.activity === 'mostly-idle') {
    if (profile.criticality === 'high') {
      return pick('warm-standby', 'mostly-idle capacity that must revive instantly under load');
    }
    return pick('warm-standby', 'mostly-idle standby with checkpoints kept for cheap revival');
  }
  if (minutes >= 1_440) {
    return pick('marathon', 'a full-day engagement that cannot be split');
  }
  return pick('burst-guarded', 'sub-hour work with revisitable results');
}

// ---------------------------------------------------------------------------
// The preset handbook (one merged entry per key)
// ---------------------------------------------------------------------------

/** One complete handbook entry: everything an author needs per key. */
export interface ExtraPolicyHandbookEntry {
  /** The preset key templates reference. */
  readonly key: string;
  /** The platform one-line digest (numbers + flags). */
  readonly digest: string;
  /** The reaper timeline moments, in life order. */
  readonly timeline: readonly ReaperTimelineEntry[];
  /** The recommended sweep cadence for this preset alone. */
  readonly recommendedSweepMs: number;
  /** Author guidance: use when / avoid when / pairs well with. */
  readonly guidance: ExtraPolicyGuidance;
  /** First sentence of the preset description (the catalog blurb). */
  readonly blurb: string;
}

/**
 * The complete extra-preset handbook, one entry per key in declaration
 * order: digest, reaper timeline, sweep advice, author guidance and
 * the first-sentence blurb — the single record the dashboard, the CLI
 * and the docs render from. Pure and byte-stable for the same table.
 */
export function extraPolicyHandbook(): readonly ExtraPolicyHandbookEntry[] {
  return EXTRA_POLICY_KEYS.map((key) => {
    const preset = EXTRA_LIFECYCLE_PRESETS[key] ?? BURST;
    const guidance = EXTRA_POLICY_GUIDANCE[key] ?? { useWhen: '', avoidWhen: '', pairsWellWith: [] };
    const blurb = `${preset.description.split('.')[0] ?? ''}.`;
    return {
      key,
      digest: describePolicy(preset),
      timeline: reaperTimelineOf(preset),
      recommendedSweepMs: recommendedSweepIntervalMs(preset),
      guidance,
      blurb,
    };
  });
}
