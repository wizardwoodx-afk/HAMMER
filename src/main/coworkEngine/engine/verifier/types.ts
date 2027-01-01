/**
 * Verifier module contracts — the three loop horizons of Spec §5.4 (U4).
 *
 * This file is the cross-file type surface for `src/verifier/`:
 * - {@link VerifierDeps} — injected capabilities (gateway, host fs, stores,
 *   clock, optional event-emission callbacks and event reader).
 * - {@link InnerSummary} / {@link StrictFailure} — horizon 1 (per step).
 * - {@link OuterEvidence} / {@link GradeOutcome} — horizon 2 (per run), the
 *   evaluator-optimizer loop with one fix-forward repair attempt.
 * - {@link FailureCluster} — horizon 3 (across runs), the compounding engine.
 *
 * Event payload aliases are taken from `../events/schema` as TYPES ONLY: the
 * verifier folds ledgers produced elsewhere, so payloads arrive as `unknown`
 * and are narrowed with local zod shapes at each parse boundary (see
 * `inner.ts` / `outer.ts` / `meta.ts`). The aliases below exist so the
 * emission callbacks match the catalog byte-for-byte.
 */

import type { EventPayloadMap } from "../events/schema";
import type { HostFs, HostTime } from "../host/types";
import type { MemoryStore, RunStore } from "../storage/ports";
import type { IGateway } from "../shared/gateway";
import type { Plan, StepStatus } from "../shared/plan";

// ---------------------------------------------------------------------------
// Event emission callbacks (payload shapes EXACTLY as the event catalog)
// ---------------------------------------------------------------------------

/** Payload of `verifier.inner` — the per-step check verdict. */
export type VerifierInnerPayload = EventPayloadMap["verifier.inner"];
/** Payload of `verifier.outer.grade` — the per-run grading verdict. */
export type VerifierOuterGradePayload = EventPayloadMap["verifier.outer.grade"];
/** Payload of `verifier.meta.found` — one mined failure cluster. */
export type VerifierMetaFoundPayload = EventPayloadMap["verifier.meta.found"];

/**
 * Callbacks the runtime wires to the run's `EventLedger.append`. Every
 * callback receives a payload that validates against the catalog schema for
 * the corresponding event, so the ledger never rejects it.
 */
export interface VerifierEvents {
  /** Called with the exact `verifier.inner` payload after a step's checks. */
  onInner?(payload: VerifierInnerPayload): void;
  /** Called with the exact `verifier.outer.grade` payload after grading. */
  onOuterGrade?(payload: VerifierOuterGradePayload): void;
  /** Called once per mined cluster with the exact `verifier.meta.found` payload. */
  onMetaFound?(payload: VerifierMetaFoundPayload): void;
}

// ---------------------------------------------------------------------------
// Ledger views (what the verifier consumes)
// ---------------------------------------------------------------------------

/**
 * Minimal event view returned by the {@link EventReader} port. The runtime
 * adapter maps storage `LedgerRecord`s to this shape; `payload` is `unknown`
 * because the verifier never trusts foreign ledgers.
 */
export interface ReaderEvent {
  type: string;
  payload: unknown;
}

/**
 * Full event input for the deterministic folds. `seq` is required so folds can
 * order events without relying on the caller's array order.
 */
export interface LedgerEventInput {
  type: string;
  seq: number;
  payload: unknown;
}

/**
 * Port through which the meta miner reads other runs' ledgers. Wired by the
 * runtime to storage; `to` is inclusive. Pass `Number.MAX_SAFE_INTEGER` as
 * `to` to read a whole ledger (the miner does exactly that).
 */
export interface EventReader {
  readRange(runId: string, from: number, to: number): Promise<readonly ReaderEvent[]>;
}

/**
 * The empty {@link EventReader} used when none is injected — the default the
 * factory installs. Mining then degrades to run-record-only failure signals
 * (documented in `meta.ts`).
 */
export const EMPTY_EVENT_READER: EventReader = {
  async readRange(): Promise<readonly ReaderEvent[]> {
    return [];
  },
};

/**
 * Normalize reader output (seq-less) into fold input by assigning sequence
 * numbers from array position. The reader contract guarantees `readRange`
 * returns events in ledger order, so position order == seq order.
 */
export function toLedgerEvents(events: readonly ReaderEvent[]): LedgerEventInput[] {
  return events.map((ev, index) => ({ type: ev.type, seq: index + 1, payload: ev.payload }));
}

/**
 * Deterministically order fold input: when every event carries a numeric seq,
 * sort by seq (stable for ties); otherwise assume the given order is intended.
 */
export function orderedLedgerEvents(events: readonly LedgerEventInput[]): LedgerEventInput[] {
  const allNumbered = events.every((ev) => typeof ev.seq === "number" && Number.isFinite(ev.seq));
  if (!allNumbered) return [...events];
  return [...events].sort((a, b) => a.seq - b.seq);
}

// ---------------------------------------------------------------------------
// Injected dependencies
// ---------------------------------------------------------------------------

/**
 * Everything the three verifier horizons need, injected by the composition
 * root. The engine core stays pure: no Node built-ins, no direct provider
 * access — the gateway is reached only through the shared {@link IGateway}
 * port (CONVENTIONS §1).
 */
export interface VerifierDeps {
  /** Model gateway — used ONLY by the outer horizon's grading call. */
  gateway: IGateway;
  /** Read-only host filesystem access for evidence collection (32KB bounded). */
  fs: HostFs;
  /** Memory store — the meta horizon records lessons here. */
  memory: MemoryStore;
  /** Run store — the meta horizon lists failed/interrupted/completed runs. */
  runs: RunStore;
  /** Injectable clock; never `Date.now()` inside the engine. */
  clock: HostTime;
  /** Optional emission callbacks wired to the run's event ledger. */
  events?: VerifierEvents;
  /** Optional ledger reader for other runs; defaults to {@link EMPTY_EVENT_READER}. */
  eventReader?: EventReader;
}

// ---------------------------------------------------------------------------
// Horizon 1 — inner (per step)
// ---------------------------------------------------------------------------

/** One check result as folded from a `step.checks_evaluated` payload. */
export interface StepCheckResultInput {
  checkId: string;
  kind: string;
  passed: boolean;
  strict: boolean;
  detail?: string;
}

/**
 * A strict (blocking) check failure on one step. `detail` is the check's own
 * failure message or the recorded failure note; never empty.
 */
export interface StrictFailure {
  stepId: string;
  checkId: string;
  kind: string;
  detail: string;
}

/**
 * Deterministic fold of one run's inner horizon. Built by `summarizeInner`
 * from `step.checks_evaluated` + `verifier.inner` events; consumed by
 * dashboards, the outer verifier's local pre-checks, and the meta miner.
 */
export interface InnerSummary {
  /** Distinct steps that produced check or inner-verdict events. */
  stepsChecked: number;
  /** Steps whose final inner verdict was `passed`. */
  stepsPassed: number;
  /** Failed checks (strict and advisory) plus inner-verdict failures, by kind. */
  failuresByCheckKind: Record<string, number>;
  /** Strict failures in event order — the blocking signal. */
  strictFailures: StrictFailure[];
}

/**
 * Per-step fold state: all check results seen for the step (across retries)
 * plus the latest step-level verdicts. `allPassed` mirrors the executor's
 * `step.checks_evaluated.allPassed`; `innerVerdict` mirrors the latest
 * `verifier.inner.passed`. Both `null` when the corresponding event never
 * fired for the step.
 */
export interface StepCheckFold {
  stepId: string;
  checkResults: StepCheckResultInput[];
  allPassed: boolean | null;
  innerVerdict: boolean | null;
  innerFailures: string[];
}

// ---------------------------------------------------------------------------
// Horizon 2 — outer (per run)
// ---------------------------------------------------------------------------

/** Terminal-status tally over the plan's steps (zero-sum sanity input). */
export interface StepTally {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  /** Steps still pending/ready/running/awaiting_approval at grading time. */
  open: number;
}

/** A file promised by a `file_exists`/`file_contains` check on a done step. */
export interface PromisedFileCheck {
  stepId: string;
  checkId: string;
  kind: string;
  /** Workspace-relative path as written in the check spec. */
  path: string;
  /** Whether the file exists at verification time (re-checked, not trusted). */
  exists: boolean;
}

/** A world-changing step and whether it earned a passing strict check. */
export interface WorldChangingStepCheck {
  stepId: string;
  /** Plan step action (tool name) — e.g. `fs.patch`, `shell.run`. */
  tool: string;
  status: StepStatus;
  /**
   * `true`  — ≥1 strict check passed and no strict check failed.
   * `false` — no passing strict check (or a strict failure) — hard failure.
   * `null`  — no inner data at all (no ledger events supplied) — treated as
   *            a hard failure too (deny-by-default: no benefit of the doubt).
   */
  hasPassedStrictCheck: boolean | null;
}

/** A recorded observation for a step — the outer horizon NEVER re-runs tools. */
export interface ObservationDigest {
  stepId: string;
  tool: string;
  ok: boolean;
  digest: string;
  truncated: boolean;
  durationMs: number;
  resultRef: string | null;
}

/**
 * Read-only evidence bundle collected over the finished run. Everything the
 * grader model is allowed to see, in deterministic digest-line form plus the
 * structured fields the local pre-checks consume.
 */
export interface OuterEvidence {
  workspaceRoot: string;
  /** Clock time of collection (ISO) — for audit lines only. */
  collectedAt: string;
  /** Digest lines per `EVIDENCE_FORMAT` (rubrics.ts), plan-step order. */
  digestLines: string[];
  /** Inner-horizon fold of the run's ledger (empty when no events supplied). */
  inner: InnerSummary;
  stepTally: StepTally;
  promisedFiles: PromisedFileCheck[];
  worldChanging: WorldChangingStepCheck[];
  observations: ObservationDigest[];
  /** Run-store artifact pointers (resultRef values), deduplicated, capped. */
  artifactRefs: string[];
}

/** Input to `collectEvidence`. */
export interface CollectEvidenceInput {
  /** Absolute workspace root; all plan paths are confined inside it. */
  workspaceRoot: string;
  /** The executed plan projection (statuses updated by the executor). */
  plan: Plan;
  /** Extra workspace-relative paths touched during the run (beyond plan args). */
  touchedPaths?: readonly string[];
  /**
   * The run's ledger events. STRONGLY RECOMMENDED: without them the
   * world-changing pre-check cannot verify anything and fails closed
   * (deny-by-default). Pass the ledger slice from `run.started` onward.
   */
  events?: readonly LedgerEventInput[];
  /** Precomputed inner summary (used only when `events` is absent). */
  inner?: InnerSummary;
  /** Cooperative cancellation; checked between file reads. */
  signal?: AbortSignal;
}

/** Kinds of deterministic local pre-check failures (ground truth for grading). */
export type LocalFailureKind =
  | "world_changing_unverified"
  | "promised_file_missing"
  | "zero_sum_violation";

/** One local pre-check failure with machine-readable location data. */
export interface LocalFailure {
  kind: LocalFailureKind;
  stepId?: string;
  path?: string;
  detail: string;
}

/** Result of the deterministic pre-checks that run BEFORE the grading model. */
export interface LocalVerdict {
  passed: boolean;
  failures: LocalFailure[];
  /** Non-blocking observations (never empty-data hard failures). */
  warnings: string[];
}

/**
 * The grading model's structured output AFTER deterministic clamping to the
 * contract bounds (notes ≤500 chars, gaps ≤5, fix ≤400 chars, score ∈ [0,1]).
 */
export interface ModelGrade {
  passed: boolean;
  score: number;
  notes: string;
  evidenceGaps: string[];
  suggestedFix: string;
}

/** Input to `OuterVerifier.grade` — the whole evaluator-optimizer pass. */
export interface GradeInput {
  /** The original goal, re-stated verbatim (goal-drift guard, Spec §6.6). */
  goal: string;
  /** The executed plan projection. */
  plan: Plan;
  /** Evidence collected via {@link collectEvidence}. */
  evidence: OuterEvidence;
  /** The synthesized answer under review. */
  answer: string;
  /** Run id — used for gateway notes and event emission context. */
  runId: string;
  signal?: AbortSignal;
}

/**
 * Final grading verdict. The first five fields map 1:1 onto the
 * `verifier.outer.grade` event payload; `suggestedFix` is the extra
 * machine-readable repair hint the runtime turns into a replan when
 * `repairAttempted` is `true` (Spec §5.4: ONE fix-forward, never a loop).
 */
export interface GradeOutcome {
  passed: boolean;
  /** Calibrated 0..1 — capped below 0.5 whenever local pre-checks fail. */
  score: number;
  /** ≤500 chars: local failure summary + model notes + repair marker. */
  notes: string;
  /** Evidence lines: local failures first, then model-identified gaps (≤10). */
  evidence: string[];
  /** True when a single repair attempt was prepared (fix note attached). */
  repairAttempted: boolean;
  /** Present iff `repairAttempted` — the self-critique fix note (≤400 chars). */
  suggestedFix?: string;
}

// ---------------------------------------------------------------------------
// Horizon 3 — meta (across runs)
// ---------------------------------------------------------------------------

/** What the meta loop proposes doing about a recurring failure pattern. */
export type ProposalKind = "check" | "skill" | "policy" | "eval";

/**
 * A cluster of failures sharing one signature, plus the proposed systemic
 * response. Occurrences ≥ 2 by construction (singleton failures are noise).
 */
export interface FailureCluster {
  /** Deterministic id derived from the signature — stable across mining runs. */
  clusterId: string;
  /** `${tool}::${checkKind || errorCode}::${firstErrorToken}` (or `seq::...`). */
  signature: string;
  /** Total occurrences across runs. */
  occurrences: number;
  /** Up to 5 sample run ids, first-seen order. */
  sampleRunIds: string[];
  proposal: {
    kind: ProposalKind;
    description: string;
  };
  /**
   * Machine-usable form of the proposal (a check template, policy draft,
   * eval case or skill outline) — present whenever the kind has one.
   * Optional so older consumers of the cluster shape are unaffected.
   */
  artifact?: ClusterArtifact;
}

/**
 * The structured artifact a proposal carries — what the runtime feeds into
 * the planner's check library, the policy review queue, the eval suite or
 * the skill capture pipeline (Spec §5.4 row 3 + §5.2 U2).
 */
export interface ClusterArtifact {
  /** For `check` proposals: a strict check the planner can attach verbatim. */
  checkTemplate?: CheckTemplate;
  /** For `policy` proposals: a scoped policy-rule draft for review. */
  policyDraft?: string;
  /** For `eval` proposals: an eval-suite case reproducing the failure. */
  evalCase?: EvalCase;
  /** For `skill` proposals: a SKILL.md outline for the capture pipeline. */
  skillOutline?: SkillOutline;
}

/**
 * A strict acceptance-check template mined from a failure cluster. Spec
 * fields use `"<placeholder>"` tokens the planner binds when attaching the
 * check to a concrete step (the template is a CONTRACT, not a filled spec).
 */
export interface CheckTemplate {
  /** Check kind (from `StepCheckKind` vocabulary or a tool-specific kind). */
  kind: string;
  /** Partial check spec with placeholder tokens (path/pattern/command). */
  spec: Record<string, unknown>;
  /** The tool whose steps this check should follow (or precede, pre-flight). */
  attachTo: string;
  /** Pre-flight checks run BEFORE the tool; post checks after it. */
  placement: "before" | "after";
  /** Always true — mined checks exist to block, not to advise. */
  strict: true;
  /** Why this template exists (the mined recurrence, one line). */
  rationale: string;
}

/** An eval-suite case reproducing a mined failure class (Spec §4.3). */
export interface EvalCase {
  /** Deterministic case name (slug of the signature). */
  name: string;
  /** What the fixture run must attempt. */
  goal: string;
  /** Runs that exhibited the failure — the replay/fork corpus (Spec §5.3). */
  fixtureRunIds: string[];
  /** Pass assertions, human-readable but mechanically checkable. */
  expected: string[];
}

/** A SKILL.md outline mined from a repeated action sequence (Spec §5.2 U2). */
export interface SkillOutline {
  /** Deterministic skill name (slug of the chain). */
  name: string;
  /** One-line description for the retrieval index (progressive disclosure). */
  description: string;
  /** The procedure: one entry per tool in the chain, in order. */
  steps: Array<{ tool: string; purpose: string }>;
  /** Where this outline was mined from. */
  provenance: { runIds: string[]; support: number };
}

/** Input to `MetaMiner.mine`. */
export interface MineInput {
  /** Only mine runs created at/after this ISO timestamp (lexicographic compare). */
  since?: string;
  /** Max failed/interrupted runs to fold (default 50, most recent first). */
  limit?: number;
}

/** Mining pass statistics (audit + the "is the meta loop compounding?" chart). */
export interface MineStats {
  /** Failed/interrupted runs examined (after `since` filter). */
  failedRunsExamined: number;
  /** Completed runs loaded for sequence mining. */
  completedRunsExamined: number;
  /** Runs whose ledgers were read through the event reader. */
  runsReadFromLedger: number;
  /** Terminal failure records folded. */
  failureRecordsFolded: number;
  /** Repeated action sequences mined. */
  sequencesMined: number;
  /** Clusters above the occurrence floor. */
  clustersFound: number;
  /** Clusters by proposal kind. */
  clustersByKind: Record<ProposalKind, number>;
  /** Lessons newly recorded this pass. */
  lessonsRecorded: number;
  /** Clusters skipped because their lesson already exists UNCHANGED. */
  lessonsUnchanged: number;
  /** `verifier.meta.found` events emitted this pass. */
  eventsEmitted: number;
  /** Wall-clock duration of the pass (ms, monotonic clock). */
  durationMs: number;
}

/** Rich mining result: the clusters plus the pass statistics. */
export interface MineResult {
  clusters: FailureCluster[];
  stats: MineStats;
}
