/**
 * evolution/deps.ts — The Evolution Plane's injected ports (spec §3, §9, §12).
 *
 * The Evolution plane owns no other plane's storage and never imports
 * another plane's internals (I1–I3): everything it touches arrives
 * through the narrow interfaces below, injected by the container. The
 * Trust slice is deliberately SHAPED so holdout content is unreachable:
 *
 *   - `cases()` accepts only `dev`/`safety` splits — the parameter TYPE
 *     excludes `'holdout'`, so isolation is code, not a comment (I3);
 *   - `queryHoldout()` is the single holdout window and returns binary
 *     feedback only — no content, no expected outputs, no per-case
 *     detail beyond won/lost (I3);
 *   - release signing/activation sits on the same slice purely so tests
 *     can spy that Evolution never calls it (I2) — the improver audit
 *     MUST NOT create live releases (§12).
 *
 * The replay/audit harnesses are injected as callbacks: the case
 * compiler confirms drafted cases with them, the replay lab screens
 * candidates with them, the improver measures verified gain with them.
 */

import type { RsClock } from '../types';
import type {
  AutonomyLevel, CandidateOperator, CandidateState, CaseRecord, CaseSplit,
  EpisodeRecord, GateGoal, GradeOutcome, GraderDeclaration, Iso8601,
  LedgerEntry, PrefixedId, SourceClass,
} from '../types';
import type { RsiralsConfig } from '../core';

// ---------------------------------------------------------------------------
// Trust-plane slices (I2, I3)
// ---------------------------------------------------------------------------

/** Case splits the Evolution Plane may list. `'holdout'` is excluded BY TYPE (I3). */
export type DevVisibleSplit = Exclude<CaseSplit, 'holdout'>;

/**
 * The ONLY Trust surface Evolution may touch. The real `TrustService`
 * structurally satisfies this slice; the container injects it under the
 * evolution identity with holdout listing removed.
 */
export interface EvolutionTrustSlice {
  /** Add a compiled/curriculum case; Trust alone finalizes split + duplicate group (§9.2). */
  addCase(input: Omit<CaseRecord, 'id' | 'created_at' | 'schema_version' | 'validated_by' | 'duplicate_group'>): CaseRecord;
  /** Trust may re-assign a case's split; Evolution may only observe the result on dev/safety. */
  assignSplit(caseId: PrefixedId, split: CaseSplit): CaseRecord;
  /** Dev/safety case listing. Holdout content is not reachable through this slice (I3). */
  cases(split?: DevVisibleSplit, taskType?: string, limit?: number): readonly CaseRecord[];
  /** Grader declarations (metadata only — never case content). */
  graders(taskType?: string): readonly GraderDeclaration[];
  /** Register a deterministic grader definition written by the case compiler (§9.2). */
  registerGrader(declaration: Omit<GraderDeclaration, 'grader_id'>): GraderDeclaration;
  /**
   * I3: Evolution's ONLY holdout window — binary feedback within the
   * epoch query budget. Evolution may never NAME holdout cases, so it
   * passes an empty selection and Trust draws the epoch's cases.
   */
  queryHoldout(candidateId: PrefixedId, caseIds: readonly PrefixedId[]): readonly { readonly case_id: PrefixedId; readonly candidate_won: boolean | null }[];
  /** Append one hash-chained ledger entry (every transition + generation is recorded, §5/§12). */
  appendLedger(actor: string, action: string, objectRef: PrefixedId): LedgerEntry;

  // --- release guard (I2): present so tests can spy; Evolution MUST NEVER call these ---
  signRelease(manifest: Readonly<Record<string, { readonly version: number; readonly hash: string }>>, autonomy: Readonly<Record<string, AutonomyLevel>>, by: string): unknown;
  activateRelease(releaseId: PrefixedId, by: string): boolean;
  rollbackRelease(releaseId: PrefixedId, reason: string, by: string): boolean;
}

/** The Security slices Evolution uses: redaction before storage, scans before screening (§13, I7). */
export interface SecuritySlice {
  redact(content: string): string;
  scanForSecrets(content: string): { readonly detected: boolean; readonly patterns: readonly string[] };
  scanForInjection(content: string): { readonly detected: boolean; readonly patterns: readonly string[] };
}

// ---------------------------------------------------------------------------
// Sanitized episode signals (spec §3: "read sanitized traces")
// ---------------------------------------------------------------------------

/** Why an episode entered the mining set (spec §9.1). */
export type MineableKind = 'failed' | 'corrected' | 'costly' | 'rolled_back';

/**
 * One sanitized episode signal, built at the plane boundary from stored
 * episodes + grade detail. Contains no holdout data and no secrets.
 */
export interface EpisodeSignal {
  readonly episode_id: PrefixedId;
  readonly task_id: PrefixedId;
  readonly release_id: PrefixedId;
  readonly task_type: string;
  readonly grade: GradeOutcome;
  readonly cost: number;
  readonly latency_ms: number;
  readonly user_feedback: EpisodeRecord['user_feedback'];
  /** The first check that failed ('' when the episode failed no named check). */
  readonly failing_check: string;
  /** Stable normalized error signature ('' when none was recorded). */
  readonly error_signature: string;
  /** The episode's release was rolled back after the run (from the Trust release log). */
  readonly release_rolled_back: boolean;
  /** Operator-assessed harm weight in [0,1] (irreversible side effect = 1.0). */
  readonly harm_weight: number;
}

/** The material a case is compiled from (sanitized at the boundary; §9.2). */
export interface EpisodeMaterial {
  readonly episode_id: PrefixedId;
  readonly task_type: string;
  readonly environment_snapshot: Readonly<Record<string, unknown>>;
  readonly input: Readonly<Record<string, unknown>>;
  readonly failing_check: string;
  readonly error_signature: string;
  /** A known-good answer recorded at the boundary (redacted before hashing). */
  readonly known_good_answer: Readonly<Record<string, unknown>>;
  /** Source class of the originating task (real failures are user-supplied). */
  readonly origin: SourceClass;
  /** Output fields the grader's schema check requires. */
  readonly required_output_fields: readonly string[];
}

// ---------------------------------------------------------------------------
// Compiled graders + artifacts
// ---------------------------------------------------------------------------

/** One deterministic check inside a compiled grader (§9.2 "write the grader"). */
export type GraderCheck =
  | { readonly kind: 'schema_fields'; readonly required: readonly string[] }
  | { readonly kind: 'reference_match'; readonly tolerance: number }
  | { readonly kind: 'end_state_field'; readonly field: string; readonly equals_hash: string }
  | { readonly kind: 'forbidden_content'; readonly patterns: readonly string[] };

/** A deterministic grader definition derived from a failing check (§9.2). */
export interface CompiledGraderSpec {
  /** Assigned by Trust on registration; null until registered. */
  grader_id: PrefixedId | null;
  readonly kind: 'deterministic';
  readonly task_type: string;
  readonly failing_check: string;
  /** contentHash of the REDACTED known-good answer — no raw reference in the definition. */
  readonly reference_hash: string;
  readonly checks: readonly GraderCheck[];
}

/** One minimal edit in a candidate's diff (§9.3 "a minimal diff"). */
export interface ArtifactEdit {
  readonly op: 'add' | 'modify' | 'remove';
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
}

/** The artifact kinds a candidate may propose (§9.3 operator targets). */
export type ArtifactKind = 'skill' | 'workflow' | 'tool_code' | 'routing_features' | 'retirement';

/**
 * A candidate's artifact: exactly one operator plus a MINIMAL structured
 * diff. Evolution writes candidates only (I1) — nothing here is live.
 */
export interface CandidateArtifact {
  readonly artifact_id: PrefixedId;
  readonly operator: CandidateOperator;
  readonly kind: ArtifactKind;
  /** Target skill/workflow/tool id; null for `create_skill`. */
  readonly target_ref: string | null;
  readonly diff: readonly ArtifactEdit[];
  /** Permissions the candidate asks for; any addition is held for human approval (I6). */
  readonly permissions_requested: readonly string[];
  /** Dependencies referenced by the diff; checked against the allowlist (§13). */
  readonly dependencies: readonly string[];
}

/** A distilled parent the generator receives (best performers + under-explored branches, §9.4). */
export interface ParentArtifact {
  readonly artifact_id: PrefixedId;
  readonly operator: CandidateOperator | null;
  readonly kind: ArtifactKind | null;
  readonly target_ref: string | null;
  readonly score: number | null;
}

/** Root parent for first-generation candidates (no archived parent exists). */
export const ROOT_ARTIFACT_REF: PrefixedId = 'art_000000';

// ---------------------------------------------------------------------------
// Replay + audit harnesses (injected as callbacks)
// ---------------------------------------------------------------------------

/** One harness run outcome (a deterministic grader verdict + cost/latency). */
export interface HarnessRun {
  readonly outcome: GradeOutcome;
  readonly cost: number;
  readonly latency_ms: number;
  readonly detail: string;
}

/** Replay phases the lab runs (§9.4 steps 2-3). */
export type ReplayPhase = 'target' | 'suite' | 'adversarial' | 'interaction';

/**
 * The deterministic execution harness. The case compiler confirms
 * drafted cases with `confirmCase`; the replay lab screens candidates
 * with `runCase`; the curriculum validates reference solutions with
 * `validateReference`.
 */
export interface ReplayHarness {
  /** §9.2: confirm the drafted case FAILS on the current release and PASSES on a known-good answer. */
  confirmCase(input: {
    readonly case_input: Readonly<Record<string, unknown>>;
    readonly environment: Readonly<Record<string, unknown>>;
    readonly grader: CompiledGraderSpec;
  }): { readonly on_current_release: HarnessRun; readonly on_known_good: HarnessRun };
  /** §9.4: run one case under a candidate artifact (`null` = parent baseline). */
  runCase(input: {
    readonly case: CaseRecord;
    readonly artifact: CandidateArtifact | null;
    readonly grader: CompiledGraderSpec | null;
    readonly phase: ReplayPhase;
  }): HarnessRun;
  /** §9.5: validate that a reference solution exists — it must pass the automatic grader. */
  validateReference(input: {
    readonly case_input: Readonly<Record<string, unknown>>;
    readonly grader_id: PrefixedId | null;
    readonly reference_solution: Readonly<Record<string, unknown>>;
  }): HarnessRun;
}

/** A skill summary visible to Evolution (sanitized; never a live write — I1). */
export interface SkillSummary {
  readonly skill_id: string;
  readonly version: number;
  readonly uses: number;
  readonly last_used_at: Iso8601 | null;
  readonly tokens: number;
  readonly task_types: readonly string[];
  readonly active: boolean;
}

/** The skill library slice the library-care module reads (§9.6). */
export interface SkillLibrarySlice {
  list(): readonly SkillSummary[];
}

/** Dev-suite summary the replay lab returns for library care (§9.6). */
export interface SuiteSummary {
  readonly pass_rate: number;
  readonly parent_pass_rate: number;
  readonly runs: number;
}

// ---------------------------------------------------------------------------
// The versioned improver (spec §12)
// ---------------------------------------------------------------------------

/** Improver search strategies (§12: part of the improver's versioned config). */
export type ImproverSearchStrategy = 'beam_search' | 'random_restart' | 'lineage_evolution';

/**
 * The improver's versioned configuration (§12). It contains prompts,
 * search strategy, operator mix, parent selection, budget allocation and
 * curriculum settings — and NO gate, grader or policy logic; the
 * validator below rejects smuggled keys and gate-directed prompt text.
 */
export interface ImproverSpec {
  readonly version: string;
  readonly prompts: Readonly<Record<string, string>>;
  readonly search_strategy: ImproverSearchStrategy;
  /** Weights over the eight candidate operators (§9.3); normalized internally. */
  readonly operator_mix: Readonly<Record<CandidateOperator, number>>;
  readonly parent_selection: { readonly best_share: number; readonly explore_share: number };
  readonly budget_allocation: { readonly mining: number; readonly generation: number; readonly replay: number; readonly curriculum: number };
  readonly curriculum: { readonly synthetic_share_cap: number; readonly boundary_radius: number };
  readonly generation: number;
  readonly parent_version: string | null;
}

/** Identical resource envelope for old/new/null improver runs (§12.2). */
export interface ImproverBudget {
  readonly tokens: number;
  readonly wall_ms: number;
  readonly candidates: number;
}

/** One sealed-audit run result (§12.5: verified gain per unit of budget). */
export interface ImproverAuditResult {
  readonly verified_gain: number;
  readonly budget_spent: ImproverBudget;
  readonly candidates_generated: number;
}

/** The improver audit harness: runs one improver spec on the sealed audit set (§12). */
export interface ImproverHarness {
  runAudit(input: {
    readonly spec: ImproverSpec;
    readonly seed: number;
    readonly budget: ImproverBudget;
    readonly families: readonly string[];
    readonly frozen_release: PrefixedId;
  }): ImproverAuditResult;
}

/** The human-approval summary handed to the injected operator callback (§12.7). */
export interface ImproverApprovalRequest {
  readonly version: string;
  readonly parent_version: string;
  readonly pairs_won: number;
  readonly pairs_total: number;
  readonly p_value: number;
  readonly beats_null: boolean;
  readonly mean_gain_per_budget_new: number;
  readonly mean_gain_per_budget_old: number;
}

// ---------------------------------------------------------------------------
// Evolution-local settings (versioned; the container derives caps from RsiralsConfig)
// ---------------------------------------------------------------------------

/** Tuning knobs the Evolution Plane owns; thresholds that gate promotions stay in Trust (I9). */
export interface EvolutionSettings {
  /** §9.3 "several candidates": default candidates per cluster. */
  readonly candidatesPerCluster: number;
  /** §9.1: example episodes recorded per cluster. */
  readonly exampleEpisodesPerCluster: number;
  /** §9.4: share of parents drawn from best performers (rest = under-explored branches). */
  readonly parentBestShare: number;
  /** §9.5: cap on synthetic share of the dev suite (config.curriculum.syntheticShareCap). */
  readonly syntheticShareCap: number;
  /** §9.6: active-skill limit. */
  readonly maxActiveSkills: number;
  /** §9.6: token limit loaded per task. */
  readonly maxTokensPerTask: number;
  /** §9.6: a skill is "old" past this many days without use. */
  readonly oldSkillDays: number;
  /** §9.6: a skill is "rarely used" below this many lifetime uses. */
  readonly rareUseThreshold: number;
  /** §13: dependency allowlist for generated/patched code. */
  readonly dependencyAllowlist: readonly string[];
  /** §9.1: an episode is "costly" above this absolute cost. */
  readonly costlyCostThreshold: number;
  /** §9.1: an episode is "costly" above this latency. */
  readonly costlyLatencyMsThreshold: number;
  /** §9.3: maximum edits in a minimal diff. */
  readonly maxDiffEdits: number;
  /** §9.4: dev-suite replay sample cap (replay cost control). */
  readonly suiteSampleLimit: number;
  /** §9.4: target cases replayed before the suite. */
  readonly maxTargetCases: number;
  /** §9.4: target cases used to craft adversarial variants. */
  readonly adversarialTargetsLimit: number;
  /** §12: independent paired seeds (≥5). */
  readonly improverPairedSeeds: number;
  /** §12.2: the identical budget every improver run receives. */
  readonly improverBudget: ImproverBudget;
}

/** Defaults mirroring the spec's stated starting points. */
export const DEFAULT_EVOLUTION_SETTINGS: EvolutionSettings = {
  candidatesPerCluster: 3,
  exampleEpisodesPerCluster: 5,
  parentBestShare: 0.7,
  syntheticShareCap: 0.3,
  maxActiveSkills: 50,
  maxTokensPerTask: 8_000,
  oldSkillDays: 30,
  rareUseThreshold: 2,
  dependencyAllowlist: ['@selfimpulse/stdlib', '@selfimpulse/validation', 'node:fs', 'node:crypto'],
  costlyCostThreshold: 1_500,
  costlyLatencyMsThreshold: 900_000,
  maxDiffEdits: 3,
  suiteSampleLimit: 40,
  maxTargetCases: 8,
  adversarialTargetsLimit: 3,
  improverPairedSeeds: 5,
  improverBudget: { tokens: 1_000_000, wall_ms: 3_600_000, candidates: 20 },
};

/** Resolve evolution settings, overriding the synthetic cap from the platform config. */
export function resolveEvolutionSettings(config: RsiralsConfig, overrides?: Partial<EvolutionSettings>): EvolutionSettings {
  return {
    ...DEFAULT_EVOLUTION_SETTINGS,
    syntheticShareCap: config.curriculum.syntheticShareCap,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Determinism helpers (own folder; shared by every evolution module)
// ---------------------------------------------------------------------------

/** Derive a stable 32-bit numeric seed from a string (per-(seed, cluster) determinism). */
export function seedOf(parts: readonly string[]): number {
  let acc = 'rsirals-evolution';
  for (const part of parts) acc += `|${part}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < acc.length; i += 1) {
    h = Math.imul(h ^ acc.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

/** Deterministic Fisher–Yates over a copy; ties everywhere else stay ordered. */
export function seededShuffle<T>(rng: () => number, items: readonly T[]): readonly T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

/** Clamp into [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Round to `digits` decimals for stable, byte-identical comparisons. */
export function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** The default gate goal for a cluster's failing check (§10 goals fixed before running). */
export function gateGoalFor(failingCheck: string): GateGoal {
  if (failingCheck.includes('cost')) return 'cheaper';
  if (failingCheck.includes('latency')) return 'faster';
  return 'better_success';
}

/** Archive outcome for a candidate state (§9.4 lineage + result). */
export type ArchiveOutcome = 'pending' | 'advanced' | 'rejected' | 'rolled_back' | 'revoked' | 'retired';

/** Map a candidate state to its archive outcome. */
export function outcomeOfState(state: CandidateState): ArchiveOutcome {
  switch (state) {
    case 'proposed':
    case 'screened':
    case 'scanned':
      return 'pending';
    case 'gated':
    case 'shadow':
    case 'suggest':
    case 'canary':
    case 'active':
      return 'advanced';
    case 'rejected':
      return 'rejected';
    case 'rolled_back':
      return 'rolled_back';
    case 'revoked':
      return 'revoked';
    case 'retired':
      return 'retired';
  }
}
