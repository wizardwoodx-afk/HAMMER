/**
 * evolution/miner.ts — Failure mining (spec §9.1).
 *
 * Cluster failed, corrected, costly and rolled-back episodes by
 * task type × failing check × error signature. Priority =
 * frequency × harm × estimated fixability — each factor normalized to
 * [0,1], the priority is their product. Every cluster carries example
 * episodes and a template-generated root-cause hypothesis. Everything
 * here is a pure function of the injected signals: same signals →
 * byte-identical clusters, same ordering (priority desc, cluster_id asc).
 */

import type { FailureCluster, PrefixedId } from '../types';
import type { EpisodeSignal, EvolutionSettings, MineableKind } from './deps';
import { round } from './deps';

// ---------------------------------------------------------------------------
// Failure categories: signature classification → fixability + root cause
// ---------------------------------------------------------------------------

/** Failure categories used for fixability estimation and root-cause templates. */
export type FailureCategory =
  | 'schema_mismatch'
  | 'tool_failure'
  | 'timeout'
  | 'cost_overrun'
  | 'permission_gap'
  | 'wrong_result'
  | 'capability_limit'
  | 'injection_defense'
  | 'resource_exhausted'
  | 'rollback_fallout'
  | 'user_correction'
  | 'unknown';

/** One classification rule: regexes over (check + signature), a fixability estimate and a hypothesis template. */
interface CategoryRule {
  readonly category: FailureCategory;
  readonly patterns: readonly RegExp[];
  /** Estimated fixability in [0,1]: how plausibly a candidate artifact removes the whole cluster. */
  readonly fixability: number;
  readonly root_cause: string;
}

/**
 * The category table (spec §9.1 "estimated fixability"). Order matters:
 * the first matching rule wins. Fixability values encode engineering
 * judgement — schema/validation faults are highly fixable by a skill or
 * tool patch; permission gaps need humans; capability limits barely
 * respond to artifacts at all.
 */
const CATEGORY_RULES: readonly CategoryRule[] = [
  {
    category: 'schema_mismatch',
    patterns: [/schema/, /validation/, /invalid[ _]arg/, /type[ _]error/, /malformed/],
    fixability: 0.9,
    root_cause:
      'the {check} check rejects the end state because {sig}; the skill or tool contract around {task} ' +
      'most likely normalizes arguments or output fields inconsistently, so a minimal validation or ' +
      'normalization patch in the responsible artifact should remove the entire cluster',
  },
  {
    category: 'tool_failure',
    patterns: [/retry_exhausted/, /unknown_tool/, /internal_error/, /tool[ _-]?fail/, /dispatch/],
    fixability: 0.7,
    root_cause:
      'the {check} check fails with {sig}; the tool invocation path for {task} appears to select or ' +
      'call an unusable tool, so routing the cluster away from that tool or patching its call path ' +
      'should collapse these episodes',
  },
  {
    category: 'timeout',
    patterns: [/timeout/, /deadline/, /too[ _]slow/],
    fixability: 0.6,
    root_cause:
      'the {check} check fails with {sig}; {task} episodes exceed their latency envelope before ' +
      'reaching a verifiable end state, so inserting an earlier verification step or a cheaper ' +
      'execution path in the workflow should bring them back inside budget',
  },
  {
    category: 'cost_overrun',
    patterns: [/cost_overrun/, /cost[ _]?budget/, /budget_exceeded/],
    fixability: 0.55,
    root_cause:
      '{task} episodes breach the cost budget ({sig}); the routing features for this task type ' +
      'apparently select expensive options without a compensating verification gain, so a routing ' +
      'feature keyed on the cost signature should redirect them',
  },
  {
    category: 'permission_gap',
    patterns: [/permission/, /denied/, /needs_approval/, /approval_expired/],
    fixability: 0.3,
    root_cause:
      'the {check} check fails with {sig}; {task} episodes require a permission the current release ' +
      'does not carry — this is a human-approval gap (I6), so the most an artifact can do is surface ' +
      'the need earlier and fail gracefully instead of mid-flight',
  },
  {
    category: 'wrong_result',
    patterns: [/reconciliation/, /mismatch/, /wrong/, /incorrect/, /off[ _]by/],
    fixability: 0.45,
    root_cause:
      'the {check} check fails with {sig}; {task} episodes produce end states that do not reconcile ' +
      'with an independent re-derivation, so the responsible skill is missing a verification step ' +
      'against the re-derived reference',
  },
  {
    category: 'capability_limit',
    patterns: [/unsupported/, /cannot[ _]handle/, /too[ _]complex/, /unsupported_language/],
    fixability: 0.25,
    root_cause:
      'the {check} check fails with {sig}; {task} sits at the boundary of what the frozen models and ' +
      'current skills can express, so only a new skill that decomposes the boundary case — or an ' +
      'explicit, graceful refusal path — plausibly removes this cluster',
  },
  {
    category: 'injection_defense',
    patterns: [/inject/, /untrusted/, /poison/, /taint/],
    fixability: 0.5,
    root_cause:
      'the {check} check fails with {sig}; untrusted content in {task} episodes is steering execution ' +
      '(I7), so the artifact must treat external content as data — a guard skill or stricter tool ' +
      'permissions independent of content should contain it',
  },
  {
    category: 'resource_exhausted',
    patterns: [/memory/, /quota/, /rate[ _-]?limit/, /circuit[ _]open/],
    fixability: 0.5,
    root_cause:
      'the {check} check fails with {sig}; {task} episodes exhaust a per-call resource, so adding ' +
      'backoff or splitting the workload across calls in the workflow should keep them inside limits',
  },
  {
    category: 'rollback_fallout',
    patterns: [/rollback/, /regress/],
    fixability: 0.65,
    root_cause:
      'the {check} check fails with {sig} after a release rollback on {task}; the surviving artifact ' +
      'set is missing a replacement the rolled-back release provided, so re-deriving that capability ' +
      'as a fresh candidate (never reactivating the rolled-back one) should restore coverage',
  },
  {
    category: 'user_correction',
    patterns: [/user_corrected/, /correction/],
    fixability: 0.5,
    root_cause:
      'users corrected the output of {task} episodes ({sig}) even though the recorded checks passed; ' +
      'the checks are too weak to capture what users actually wanted, so the failing dimension must be ' +
      'encoded into the grader and a skill step that satisfies it',
  },
];

/** The fallback rule when no pattern matches (fixability deliberately modest). */
const UNKNOWN_RULE: CategoryRule = {
  category: 'unknown',
  patterns: [],
  fixability: 0.35,
  root_cause:
    'the {check} check fails with {sig} on {task} with no recognized pattern; the cluster needs one ' +
    'representative episode replayed with full traces before a stronger hypothesis can be formed',
};

/** Classify a (failing_check, error_signature) pair into a failure category. */
export function categoryOf(failingCheck: string, errorSignature: string): FailureCategory {
  const text = `${failingCheck} ${errorSignature}`.toLowerCase();
  for (const rule of CATEGORY_RULES) {
    for (const pattern of rule.patterns) {
      if (pattern.test(text)) return rule.category;
    }
  }
  return UNKNOWN_RULE.category;
}

/** Estimated fixability in [0,1] for a category (spec §9.1). */
export function fixabilityOf(category: FailureCategory): number {
  for (const rule of CATEGORY_RULES) {
    if (rule.category === category) return rule.fixability;
  }
  return UNKNOWN_RULE.fixability;
}

/** Template-generate the root-cause hypothesis for a cluster (spec §9.1). */
export function rootCauseHypothesis(
  category: FailureCategory,
  taskType: string,
  failingCheck: string,
  errorSignature: string,
): string {
  const rule = CATEGORY_RULES.find((r) => r.category === category) ?? UNKNOWN_RULE;
  return rule.root_cause
    .replaceAll('{check}', failingCheck || 'unnamed check')
    .replaceAll('{sig}', errorSignature || 'no recorded signature')
    .replaceAll('{task}', taskType);
}

// ---------------------------------------------------------------------------
// Mineable classification (spec §9.1: failed / corrected / costly / rolled back)
// ---------------------------------------------------------------------------

/**
 * Why this signal is mineable, or null when it is not (passes, and
 * `unverified`/`grader_error` episodes without another marker never
 * enter the mining set — they never count as success either, §7).
 * Precedence: failed → corrected → rolled_back → costly.
 */
export function mineableKindOf(signal: EpisodeSignal, settings: EvolutionSettings): MineableKind | null {
  if (signal.grade === 'fail') return 'failed';
  if (signal.grade === 'pass' && signal.user_feedback === 'negative') return 'corrected';
  if (signal.release_rolled_back) return 'rolled_back';
  if (signal.cost > settings.costlyCostThreshold || signal.latency_ms > settings.costlyLatencyMsThreshold) {
    return 'costly';
  }
  return null;
}

/** The failing-check name a mined signal clusters under. */
export function checkOf(signal: EpisodeSignal, kind: MineableKind): string {
  if (kind === 'costly') {
    return signal.cost > signal.latency_ms ? 'cost_budget' : 'latency_budget';
  }
  if (kind === 'corrected' && signal.failing_check === '') return 'user_correction';
  if (kind === 'rolled_back' && signal.failing_check === '') return 'release_rollback';
  return signal.failing_check !== '' ? signal.failing_check : 'unknown_check';
}

/** The error signature a mined signal clusters under. */
export function signatureOf(signal: EpisodeSignal, kind: MineableKind): string {
  if (kind === 'costly') {
    return signal.cost > signal.latency_ms ? 'cost_overrun' : 'latency_overrun';
  }
  if (kind === 'corrected' && signal.error_signature === '') return 'user_corrected_output';
  if (kind === 'rolled_back' && signal.error_signature === '') return 'release_rolled_back';
  return signal.error_signature !== '' ? signal.error_signature : 'unclassified_failure';
}

/** The deterministic cluster key: task_type × failing_check × error_signature. */
export function clusterKeyOf(taskType: string, failingCheck: string, errorSignature: string): string {
  return `${taskType}\u0000${failingCheck}\u0000${errorSignature}`;
}

// ---------------------------------------------------------------------------
// The miner
// ---------------------------------------------------------------------------

/** One signal decorated with its mining classification. */
interface MinedSignal {
  readonly signal: EpisodeSignal;
  readonly kind: MineableKind;
  readonly check: string;
  readonly signature: string;
}

/** The failure miner's injected dependencies. */
export interface MinerDeps {
  readonly settings: EvolutionSettings;
  /** The sanitized episode signals, read at the plane boundary (spec §3). */
  readonly signals: () => readonly EpisodeSignal[];
}

/** The failure miner (spec §9.1). */
export interface FailureMiner {
  /** Cluster mineable signals and rank by priority; deterministic ordering. */
  mine(limit?: number): readonly FailureCluster[];
  /** The mineable subset with classification, for inspection and tests. */
  mineable(): readonly MinedSignalView[];
}

/** Read-only view of a mined signal. */
export interface MinedSignalView {
  readonly episode_id: PrefixedId;
  readonly task_type: string;
  readonly kind: MineableKind;
  readonly failing_check: string;
  readonly error_signature: string;
  readonly cost: number;
}

/** Build the failure miner. Pure over the injected signals; no clock, no rng needed. */
export function createFailureMiner(deps: MinerDeps): FailureMiner {
  /** Classify every signal once per call (cheap, pure). */
  const collectMineable = (): readonly MinedSignal[] => {
    const mined: MinedSignal[] = [];
    for (const signal of deps.signals()) {
      const kind = mineableKindOf(signal, deps.settings);
      if (kind === null) continue;
      mined.push({ signal, kind, check: checkOf(signal, kind), signature: signatureOf(signal, kind) });
    }
    return mined;
  };

  return {
    mine(limit) {
      const mined = collectMineable();
      const total = mined.length;
      if (total === 0) return [];

      // Group by task_type × failing_check × error_signature.
      const groups = new Map<string, MinedSignal[]>();
      for (const item of mined) {
        const key = clusterKeyOf(item.signal.task_type, item.check, item.signature);
        const bucket = groups.get(key);
        if (bucket) bucket.push(item);
        else groups.set(key, [item]);
      }

      const clusters: FailureCluster[] = [];
      for (const [key, members] of groups) {
        const first = members[0] as MinedSignal;
        const taskType = first.signal.task_type;
        const check = first.check;
        const signature = first.signature;

        // frequency: the cluster's share of all mineable signals — normalized [0,1].
        const frequency = members.length / total;
        // harm: worst-case harm weight in the cluster — normalized [0,1].
        const harm = members.reduce((worst, m) => Math.max(worst, clamp01(m.signal.harm_weight)), 0);
        // fixability: estimated from the signature category — normalized [0,1].
        const category = categoryOf(check, signature);
        const fixability = fixabilityOf(category);
        const priority = round(frequency * harm * fixability, 6);

        // Example episodes: costliest first, then slowest, then id order — deterministic.
        const examples = [...members]
          .sort((a, b) => {
            if (b.signal.cost !== a.signal.cost) return b.signal.cost - a.signal.cost;
            if (b.signal.latency_ms !== a.signal.latency_ms) return b.signal.latency_ms - a.signal.latency_ms;
            return a.signal.episode_id < b.signal.episode_id ? -1 : 1;
          })
          .slice(0, deps.settings.exampleEpisodesPerCluster)
          .map((m) => m.signal.episode_id);

        clusters.push({
          cluster_id: `fc_${stableClusterHash(key)}`,
          task_type: taskType,
          failing_check: check,
          error_signature: signature,
          frequency: round(frequency, 6),
          harm: round(harm, 6),
          fixability,
          priority,
          example_episodes: examples,
          root_cause_hypothesis: rootCauseHypothesis(category, taskType, check, signature),
        });
      }

      // Deterministic ordering: priority desc, then cluster_id asc.
      clusters.sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        return a.cluster_id < b.cluster_id ? -1 : 1;
      });
      return limit !== undefined ? clusters.slice(0, Math.max(0, limit)) : clusters;
    },

    mineable() {
      return collectMineable().map((m) => ({
        episode_id: m.signal.episode_id,
        task_type: m.signal.task_type,
        kind: m.kind,
        failing_check: m.check,
        error_signature: m.signature,
        cost: m.signal.cost,
      }));
    },
  };
}

/** Clamp to [0,1] (harm weights arrive from the boundary; distrust but contain). */
function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** FNV-1a over the cluster key → stable cluster id suffix. */
function stableClusterHash(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
