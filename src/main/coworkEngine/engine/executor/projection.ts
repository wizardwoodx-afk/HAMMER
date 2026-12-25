// Event-log projection — rebuild executor state from replayed events (Spec §5.3 U3).
/**
 * Resume (interrupt + continue, even across app restarts) replays the event
 * log and reconstructs the run's state instead of holding it in memory —
 * "the event log is the checkpoint". {@link projectState} is the pure
 * reducer over that log for everything the EXECUTOR owns:
 *
 * - the latest plan (`plan.proposed`, then every `plan.replanned` delta
 *   applied in order — deltas, never silent rewrites, Spec §6.6);
 * - per-step statuses and attempt counts (`step.dispatched`,
 *   `step.outcome` in seq order);
 * - result refs per step (`tool.succeeded` — the ReWOO pointer the runtime
 *   hydrates into the binding results map on resume);
 * - passed check rows (`step.checks_evaluated`);
 * - touched workspace paths, reconstructed from the plan args of dispatched
 *   mutating steps (see `touchedPaths` on {@link ProjectedState} for the
 *   fidelity contract);
 * - the replan count (the anti-thrash guard's budget bookkeeping).
 *
 * The function is PURE over structurally-typed events
 * (`{ type, seq, payload }`) — it never imports runtime internals, so the
 * service shell can feed Prisma rows, the in-memory ledger's records, or
 * test fixtures through the same reducer.
 */

import { PlanDeltaSchema, PlanSchema, type Plan, type PlanDelta, type PlanStep, type StepStatus } from "../shared/plan";
import type { ArtifactStore } from "../storage/ports";
import { collectTouchedPaths } from "./journal";
import type { StepResultValue } from "./types";

// ---------------------------------------------------------------------------
// Structural event types (no runtime imports)
// ---------------------------------------------------------------------------

/** Minimal event shape the reducer accepts (LedgerRecord-compatible). */
export interface ProjectedEventLike {
  type: string;
  seq: number;
  payload: unknown;
  [key: string]: unknown;
}

/** A check row that passed, per step (advisory rows included, flagged). */
export interface PassedCheck {
  checkId: string;
  kind: string;
  strict: boolean;
}

/** Issues encountered while reducing (never thrown — resume must proceed). */
export interface ProjectionIssue {
  seq: number;
  type: string;
  reason: string;
}

/** The rebuilt executor state. */
export interface ProjectedState {
  /** Latest plan revision (null when no `plan.proposed` was ever seen). */
  plan: Plan | null;
  /** Step id → last known status. */
  stepStatuses: Map<string, StepStatus>;
  /** Step id → attempts consumed (highest dispatched attempt). */
  attempts: Map<string, number>;
  /** Step id → run-store ref of its successful output (binding hydration). */
  resultRefs: Map<string, string>;
  /** Step id → its passed check rows. */
  completedChecks: Map<string, PassedCheck[]>;
  /** Workspace paths mutated during the run (journal rebuild source). */
  touchedPaths: string[];
  /** Replans applied so far (guard budget: max 3 per run, Spec §6.6). */
  replansUsed: number;
  /** Highest seq consumed (resume cursor for the next projection). */
  lastEventSeq: number;
  /** Non-fatal reduction problems (malformed payloads, unknown types). */
  issues: ProjectionIssue[];
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Rebuild executor state from a replayed event list.
 *
 * Events are sorted by `seq` first (defensive: stores may return ranges out
 * of order); each event reduces the state monotonically. Malformed payloads
 * and unknown event types are recorded in `issues` and skipped — a damaged
 * tail must not prevent resuming the prefix that is intact (Spec §5.3: the
 * integrity check is the ledger's job; this reducer stays constructive).
 *
 * @param events - the run's events (any superset of the structural type).
 * @returns the projected state; `plan` is null only when no plan was ever
 *   proposed.
 *
 * @example
 * ```ts
 * const state = projectState(await store.readRange(runId, 1, await store.latestSeq(runId)));
 * const resumeResults = hydrateResults(state.resultRefs, artifacts);
 * ```
 */
export function projectState(events: ReadonlyArray<ProjectedEventLike>): ProjectedState {
  const state: ProjectedState = {
    plan: null,
    stepStatuses: new Map(),
    attempts: new Map(),
    resultRefs: new Map(),
    completedChecks: new Map(),
    touchedPaths: [],
    replansUsed: 0,
    lastEventSeq: 0,
    issues: [],
  };

  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const seenPaths = new Set<string>();

  for (const event of ordered) {
    state.lastEventSeq = Math.max(state.lastEventSeq, event.seq);
    reduceEvent(state, event, seenPaths);
  }

  state.touchedPaths = [...seenPaths];
  return state;
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

/** Reduce one event into the state (mutates `state`; pure per event). */
function reduceEvent(state: ProjectedState, event: ProjectedEventLike, seenPaths: Set<string>): void {
  switch (event.type) {
    case "plan.proposed":
      reducePlanProposed(state, event);
      return;
    case "plan.replanned":
      reducePlanReplanned(state, event);
      return;
    case "step.dispatched":
      reduceStepDispatched(state, event);
      return;
    case "step.outcome":
      reduceStepOutcome(state, event);
      return;
    case "tool.succeeded":
      reduceToolSucceeded(state, event, seenPaths);
      return;
    case "step.checks_evaluated":
      reduceChecksEvaluated(state, event);
      return;
    case "checkpoint.created":
      // Checkpoints prove a mutating step ran; the paths themselves come
      // from the plan args sweep at the end (see collectTouchedPaths).
      return;
    case "todo.updated":
      reduceTodoUpdated(seenPaths, event);
      return;
    default:
      // Unknown types (other modules' events) are skipped silently — this
      // reducer owns only the executor's slice of the log.
      return;
  }
}

/** `plan.proposed`: adopt the (validated) plan as the current revision. */
function reducePlanProposed(state: ProjectedState, event: ProjectedEventLike): void {
  const payload = recordOf(event.payload);
  const candidate = payload?.["plan"];
  const parsed = PlanSchema.safeParse(candidate);
  if (!parsed.success) {
    state.issues.push({
      seq: event.seq,
      type: event.type,
      reason: `plan.proposed payload failed PlanSchema: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    });
    return;
  }
  state.plan = parsed.data;
  seedStatusesFromPlan(state, parsed.data.steps);
}

/** `plan.replanned`: validate + apply the delta to the current plan. */
function reducePlanReplanned(state: ProjectedState, event: ProjectedEventLike): void {
  const payload = recordOf(event.payload);
  const parsed = PlanDeltaSchema.safeParse(payload?.["delta"]);
  if (!parsed.success) {
    state.issues.push({
      seq: event.seq,
      type: event.type,
      reason: `plan.replanned delta failed PlanDeltaSchema: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    });
    return;
  }
  if (!state.plan) {
    state.issues.push({ seq: event.seq, type: event.type, reason: "plan.replanned before any plan.proposed" });
    return;
  }
  const next = applyPlanDelta(state.plan, parsed.data);
  if (next === null) {
    state.issues.push({ seq: event.seq, type: event.type, reason: `delta application failed (revision mismatch or unknown step)` });
    return;
  }
  state.plan = next;
  state.replansUsed += 1;
  seedStatusesFromPlan(state, next.steps);
}

/** `step.dispatched`: mark running, record the attempt number. */
function reduceStepDispatched(state: ProjectedState, event: ProjectedEventLike): void {
  const payload = recordOf(event.payload);
  const stepId = stringOf(payload?.["stepId"]);
  const attempt = numberOf(payload?.["attempt"]);
  if (!stepId || attempt === null) return;
  state.stepStatuses.set(stepId, "running");
  state.attempts.set(stepId, Math.max(attempt, state.attempts.get(stepId) ?? 0));
}

/** `step.outcome`: apply the terminal status. */
function reduceStepOutcome(state: ProjectedState, event: ProjectedEventLike): void {
  const payload = recordOf(event.payload);
  const stepId = stringOf(payload?.["stepId"]);
  const status = stringOf(payload?.["status"]);
  const attempts = numberOf(payload?.["attempts"]);
  if (!stepId) return;
  if (status === "done" || status === "failed" || status === "skipped") {
    state.stepStatuses.set(stepId, status);
  }
  if (attempts !== null) {
    state.attempts.set(stepId, Math.max(attempts, state.attempts.get(stepId) ?? 0));
  }
  if (status === "failed" || status === "skipped") {
    // A failed/skipped step's output ref (if any) is NOT binding material.
    state.resultRefs.delete(stepId);
  }
}

/** `tool.succeeded`: record the result ref for the step (binding source). */
function reduceToolSucceeded(state: ProjectedState, event: ProjectedEventLike, seenPaths: Set<string>): void {
  const payload = recordOf(event.payload);
  const stepId = stringOf(payload?.["stepId"]);
  const resultRef = payload?.["resultRef"];
  if (!stepId) return;
  if (typeof resultRef === "string" && resultRef.length > 0) {
    state.resultRefs.set(stepId, resultRef);
  }
  // Sweep the step's plan args for touched paths (mutating steps only; the
  // fidelity contract is documented on ProjectedState.touchedPaths).
  sweepTouchedPaths(state, seenPaths, stepId);
}

/** `step.checks_evaluated`: record passed rows for the step. */
function reduceChecksEvaluated(state: ProjectedState, event: ProjectedEventLike): void {
  const payload = recordOf(event.payload);
  const stepId = stringOf(payload?.["stepId"]);
  // SAFETY: Array.isArray guard above; rows are validated field-by-field below.
  const rows = Array.isArray(payload?.["results"]) ? (payload?.["results"] as unknown[]) : [];
  if (!stepId) return;
  const passed: PassedCheck[] = [];
  for (const row of rows) {
    const record = recordOf(row);
    if (!record) continue;
    const checkId = stringOf(record["checkId"]);
    const kind = stringOf(record["kind"]);
    if (!checkId || !kind) continue;
    if (record["passed"] !== true) continue;
    passed.push({ checkId, kind, strict: record["strict"] === true });
  }
  if (passed.length > 0) {
    const existing = state.completedChecks.get(stepId) ?? [];
    state.completedChecks.set(stepId, [...existing, ...passed]);
  }
}

/** `todo.updated`: the todo.md file itself is a touched workspace path. */
function reduceTodoUpdated(seenPaths: Set<string>, event: ProjectedEventLike): void {
  const payload = recordOf(event.payload);
  const path = stringOf(payload?.["path"]);
  if (path) seenPaths.add(path);
}

// ---------------------------------------------------------------------------
// Plan delta application
// ---------------------------------------------------------------------------

/**
 * Apply a plan delta to a plan (Spec §6.6: add/remove/modify/restatus with
 * reasons; revision numbers must line up). Pure: returns a new Plan.
 *
 * @param plan - the current plan.
 * @param delta - the validated delta.
 * @returns the new plan revision, or null when the revision chain is broken
 *   (`revisionFrom` mismatch) or an op names an unknown step.
 */
export function applyPlanDelta(plan: Plan, delta: PlanDelta): Plan | null {
  if (delta.revisionFrom !== plan.revision) return null;
  let steps = [...plan.steps];

  for (const op of delta.ops) {
    switch (op.op) {
      case "add": {
        steps = insertStep(steps, op.step, op.afterStepId);
        break;
      }
      case "remove": {
        const before = steps.length;
        steps = steps.filter((s) => s.id !== op.stepId);
        if (steps.length === before) return null; // unknown step id
        break;
      }
      case "modify": {
        let found = false;
        steps = steps.map((s) => {
          if (s.id !== op.stepId) return s;
          found = true;
          // SAFETY: op.patch came through PlanDeltaSchema (modify patch is a
          // JSON record); the spread intentionally applies plan-shaped keys —
          // malformed patches surface as shape issues downstream, never as
          // crashes here (PlanStep fields are all JSON-typed).
          return { ...s, ...op.patch } as PlanStep;
        });
        if (!found) return null;
        break;
      }
      case "restatus": {
        let found = false;
        steps = steps.map((s) => {
          if (s.id !== op.stepId) return s;
          found = true;
          return { ...s, status: op.status };
        });
        if (!found) return null;
        break;
      }
      default:
        return null; // unknown op kind — the delta schema should prevent this
    }
  }

  return { ...plan, steps, revision: delta.revisionTo };
}

/** Insert a step after the hint id (or append when the hint is null/unknown). */
function insertStep(steps: PlanStep[], step: PlanStep, afterStepId: string | null): PlanStep[] {
  const fresh = [...steps];
  if (!afterStepId) {
    fresh.push(step);
    return fresh;
  }
  const at = fresh.findIndex((s) => s.id === afterStepId);
  if (at === -1) {
    fresh.push(step);
    return fresh;
  }
  fresh.splice(at + 1, 0, step);
  return fresh;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Seed statuses for plan steps from the (fresh) plan revision. Plan truth
 * overwrites event-derived statuses because a replan delta is chronologically
 * NEWER than the outcomes that preceded it; events after the replan keep
 * overriding afterwards. Attempt counts keep the maximum (history never
 * rewinds). Steps absent from the new revision keep their last event state.
 */
function seedStatusesFromPlan(state: ProjectedState, steps: PlanStep[]): void {
  for (const step of steps) {
    state.stepStatuses.set(step.id, step.status);
    state.attempts.set(step.id, Math.max(step.attempts, state.attempts.get(step.id) ?? 0));
  }
}

/**
 * Collect the workspace paths a dispatched step's plan args point at — the
 * journal's resume approximation. Tools that reported meta paths during the
 * original run recorded them in artifacts (not events); arg-derived paths
 * cover the built-in fs.* families exactly and are a conservative subset
 * for everything else.
 */
function sweepTouchedPaths(state: ProjectedState, seenPaths: Set<string>, stepId: string): void {
  const step = state.plan?.steps.find((s) => s.id === stepId);
  if (!step) return;
  const status = state.stepStatuses.get(stepId);
  if (status !== undefined && status !== "running" && status !== "done") return;
  for (const path of collectTouchedPaths(step.action, step.args, null)) {
    seenPaths.add(path);
  }
}

/** Narrow an unknown payload to a plain record (null for non-objects). */
function recordOf(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  // SAFETY: arrays excluded above; every remaining non-null object is
  // indexable by string keys for the purpose of payload field access.
  return value as Record<string, unknown>;
}

/** Narrow to a non-empty string (null otherwise). */
function stringOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Narrow to a finite number (null otherwise). */
function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Result hydration (resume: refs → envelopes)
// ---------------------------------------------------------------------------

/** Outcome of {@link hydrateResults}. */
export interface HydratedResults {
  /** Successfully parsed envelopes, keyed by step id. */
  results: Map<string, StepResultValue>;
  /** Refs that could not be hydrated, with reasons. */
  failures: Array<{ stepId: string; resultRef: string; reason: "read_error" | "parse_error" | "shape_error" }>;
}

/**
 * Hydrate the `$ref` binding source from projected result refs — the resume
 * companion to {@link projectState}. Reads each step's full output from the
 * artifact store and parses it back into a {@link StepResultValue} envelope.
 *
 * Failures are ISOLATED per step: one unreadable artifact must not sink the
 * whole resume — the affected step's dependents will fail binding loudly
 * (Spec §6.5 never-guess) instead of the run dying at startup.
 *
 * @param resultRefs - the projection's `resultRefs` map.
 * @param artifacts - the run's artifact store.
 * @returns hydrated envelopes plus per-ref failures.
 *
 * @example
 * ```ts
 * const state = projectState(events);
 * const { results } = await hydrateResults(state.resultRefs, artifacts);
 * await runPlan(state.plan!, deps, { replan, initialResults: results });
 * ```
 */
export async function hydrateResults(
  resultRefs: ReadonlyMap<string, string>,
  artifacts: Pick<ArtifactStore, "read">,
): Promise<HydratedResults> {
  const results = new Map<string, StepResultValue>();
  const failures: HydratedResults["failures"] = [];

  for (const [stepId, ref] of resultRefs) {
    let content: string;
    try {
      const read = await artifacts.read(ref);
      if (!read) {
        failures.push({ stepId, resultRef: ref, reason: "read_error" });
        continue;
      }
      content = read.content;
    } catch {
      failures.push({ stepId, resultRef: ref, reason: "read_error" });
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      failures.push({ stepId, resultRef: ref, reason: "parse_error" });
      continue;
    }

    if (!isResultEnvelope(parsed)) {
      failures.push({ stepId, resultRef: ref, reason: "shape_error" });
      continue;
    }
    results.set(stepId, parsed);
  }
  return { results, failures };
}

/**
 * Structural check of a hydrated envelope: must be an object with a boolean
 * `ok` and, when present, error/meta objects (Spec §3.2 ToolResult shape —
 * checked structurally because the envelope crossed a JSON boundary).
 */
function isResultEnvelope(value: unknown): value is StepResultValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  // SAFETY: non-null non-array object — indexable by string for field checks.
  const record = value as Record<string, unknown>;
  if (typeof record["ok"] !== "boolean") return false;
  const error = record["error"];
  if (error !== undefined && (error === null || typeof error !== "object")) return false;
  const meta = record["meta"];
  if (meta !== undefined && (meta === null || typeof meta !== "object")) return false;
  return true;
}

/**
 * One-line resume summary of a projection for the trace console:
 * `projection: plan r2 · 5 steps (3 done, 1 failed, 1 pending) · 3 refs · 2 replans`.
 *
 * @param state - a projection from {@link projectState}.
 * @returns compact single-line summary.
 */
export function summarizeProjection(state: ProjectedState): string {
  if (!state.plan) return "projection: no plan (nothing proposed yet)";
  const counts = new Map<string, number>();
  for (const status of state.stepStatuses.values()) {
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  const parts = [...counts.entries()].map(([status, n]) => `${n} ${status}`).join(", ");
  return `projection: plan r${state.plan.revision} · ${state.plan.steps.length} steps (${parts}) · ${state.resultRefs.size} refs · ${state.replansUsed} replans · ${state.issues.length} issue(s)`;
}
