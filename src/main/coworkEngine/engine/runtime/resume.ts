// runtime/resume.ts — durable execution: resume a run from its event log.
/**
 * Spec §4.2/§5.3 (U3): "the event log is the checkpoint". {@link resumeRun}
 * reactivates an interrupted/paused/queued run by replaying its recorded
 * events through the executor's projection (`executor/projection.ts`),
 * rebuilding the plan (statuses, attempts, result refs), the `$ref` binding
 * map (hydrated from run-store artifacts), the touched-paths journal and the
 * compaction state (latest `context.compacted` cutoff), then continuing the
 * orchestration loop at the execution phase — done steps are never re-run.
 *
 * Integrity is verified first (`EventLedger.loadRecorded` recomputes the
 * hash chain); a broken chain refuses to resume — a tampered log must never
 * silently continue.
 */

import { EngineError, ValidationError } from "../shared/errors";
import { EventLedger } from "../events/ledger";
import type { LedgerRecord } from "../events/ledger";
import { HistoryProjector } from "../context";
import type { HistoryLine } from "../context";
import type { Plan, StepStatus } from "../shared/plan";
import { RunConfigSchema, type RunConfig } from "../shared/run";
import { hydrateResults, projectState } from "../executor";
import type { StepResultValue, ProjectedState } from "../executor";
import { historyFromLedger, CoWorkRun, type PreloadedRunState, type RuntimeDeps } from "./runLoop";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** The run cannot be resumed (missing, terminal, or corrupt). */
export class ResumeError extends EngineError {
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(code, message, details, { operational: true });
  }
}

// ---------------------------------------------------------------------------
// State loading
// ---------------------------------------------------------------------------

/** Everything {@link resumeRun} reconstructed from storage. */
export interface ResumableState {
  runId: string;
  config: RunConfig;
  record: import("../storage/ports").RunRecord;
  preloaded: PreloadedRunState;
}

/** Statuses a run may be resumed from (Spec §7.1 — the rest are terminal). */
export const RESUMABLE_STATUSES: readonly string[] = ["interrupted", "paused", "queued"];

/**
 * Load and validate everything needed to continue a run.
 *
 * @param deps - the runtime composition bundle.
 * @param runId - the run to resume.
 * @returns the reconstructed state (config, record, preloaded run state).
 * @throws {ResumeError} when the run is missing, terminal, its config is
 *   unparseable, or the event chain fails verification.
 */
export async function loadResumableState(deps: RuntimeDeps, runId: string): Promise<ResumableState> {
  if (!runId || typeof runId !== "string") {
    throw new ValidationError("runtime.resume", "runId must be a non-empty string");
  }
  const record = await deps.storage.runs.get(runId);
  if (!record) {
    throw new ResumeError("runtime.run_not_found", `No run record for "${runId}"`, { runId });
  }
  if (!RESUMABLE_STATUSES.includes(record.status)) {
    throw new ResumeError(
      "runtime.not_resumable",
      `Run ${runId} has terminal status "${record.status}" — only interrupted/paused/queued runs resume (fork it instead)`,
      { runId, status: record.status },
    );
  }

  // Replay + integrity-verify the recorded chain into a live ledger (the
  // sink stays attached so continuation events persist).
  const latest = await deps.storage.events.latestSeq(runId);
  const records: LedgerRecord[] =
    latest > 0 ? await deps.storage.events.readRange(runId, 1, latest) : [];
  const ledger = new EventLedger(runId, deps.host.crypto, deps.storage.events.sinkFor(runId));
  const loaded = ledger.loadRecorded(records);
  if (!loaded.ok) {
    throw new ResumeError(
      "runtime.chain_broken",
      `Event chain verification failed at seq ${loaded.brokenAtSeq} (${loaded.reason}) — refusing to resume a tampered log`,
      { runId, brokenAtSeq: loaded.brokenAtSeq, reason: loaded.reason },
    );
  }

  // Config: the stored configJson round-trips through the shared schema.
  let config: RunConfig;
  try {
    const parsedConfig = RunConfigSchema.safeParse(JSON.parse(record.configJson) as unknown);
    if (!parsedConfig.success) throw new Error(parsedConfig.error.issues.map((i) => i.message).join("; "));
    config = parsedConfig.data;
  } catch (error) {
    throw new ResumeError(
      "runtime.config_unreadable",
      `Stored run config for ${runId} failed validation: ${error instanceof Error ? error.message : String(error)}`,
      { runId },
    );
  }

  // Executor projection: plan, statuses, attempts, result refs, journal.
  const projection = projectState(
    // SAFETY: structural mapping — projectState accepts {type, seq, payload}.
    records.map((r) => ({ type: r.type, seq: r.seq, payload: r.payload })),
  );
  const plan = projection.plan ? applyProjectionToPlan(projection.plan, projection) : null;

  // $ref binding source: hydrate result envelopes from the artifact store.
  const { results } = await hydrateResults(projection.resultRefs, deps.storage.artifacts);

  // Compaction state: the latest cutoff + the attempt count.
  let cutoff = 0;
  let compactionAttempts = 0;
  for (const rec of records) {
    if (rec.type !== "context.compacted") continue;
    compactionAttempts += 1;
    const payload = rec.payload as { cutoffEventSeq?: unknown };
    if (typeof payload.cutoffEventSeq === "number" && payload.cutoffEventSeq > cutoff) {
      cutoff = payload.cutoffEventSeq;
    }
  }
  const history: HistoryLine[] = historyFromLedger(records, cutoff, new HistoryProjector());

  return {
    runId,
    config,
    record,
    preloaded: {
      ledger,
      plan,
      history,
      compactionAttempts,
      replansUsed: projection.replansUsed,
      initialResults: results.size > 0 ? results : undefined,
      journalPaths: projection.touchedPaths,
      recordStatus: record.status,
    },
  };
}

/**
 * Overlay the projected statuses/attempts/resultRefs onto the plan revision
 * (the plan document itself carries planning-time statuses; events are newer).
 * Non-terminal statuses (`ready`/`running`) reset to `pending` — resume truth
 * is the event log, and a step without a recorded `step.outcome` never
 * finished (mirrors the runner's own entry normalization).
 *
 * @param plan - the latest projected plan revision.
 * @param projection - the event-log projection.
 * @returns the plan with execution state applied.
 */
export function applyProjectionToPlan(plan: Plan, projection: ProjectedState): Plan {
  return {
    ...plan,
    steps: plan.steps.map((step) => {
      const status = projection.stepStatuses.get(step.id);
      const attempts = projection.attempts.get(step.id);
      const resultRef = projection.resultRefs.get(step.id);
      const normalized: StepStatus | undefined =
        status === "ready" || status === "running" ? "pending" : status;
      return {
        ...step,
        ...(normalized !== undefined ? { status: normalized } : {}),
        ...(attempts !== undefined ? { attempts } : {}),
        ...(resultRef !== undefined ? { resultRef } : {}),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Reactivation
// ---------------------------------------------------------------------------

/**
 * Resume a run: load the resumable state and continue the orchestration loop
 * from the execution phase (or planning, when no plan was ever proposed).
 *
 * @param deps - the runtime composition bundle.
 * @param runId - the run to resume.
 * @returns the reactivated run (its loop is already running).
 * @throws {ResumeError} see {@link loadResumableState}.
 */
export async function resumeRun(deps: RuntimeDeps, runId: string): Promise<CoWorkRun> {
  const state = await loadResumableState(deps, runId);
  // The scratchpad must exist before execution writes todo/notes (a resumed
  // workspace may have been cleaned); ensure is idempotent.
  await deps.scratchpadFor(state.config.workspaceRoot).ensure(runId);
  return CoWorkRun.startPreloaded(deps, {
    runId,
    config: state.config,
    record: state.record,
    entry: "resume",
    preloaded: state.preloaded,
  });
}

/**
 * Dry-run resume probe: everything the resume path WOULD reconstruct, without
 * starting the loop. The UI uses this for the "resumable" badge and the
 * resume preview (steps done/failed, replans consumed, event count).
 *
 * @param deps - the runtime composition bundle.
 * @param runId - the run to probe.
 * @returns the probe verdict (never starts execution).
 */
export async function probeResumable(
  deps: RuntimeDeps,
  runId: string,
): Promise<ResumableProbe> {
  const state = await loadResumableState(deps, runId);
  const plan = state.preloaded.plan;
  const counts = new Map<string, number>();
  for (const status of state.preloaded.plan?.steps.map((s) => s.status) ?? []) {
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return {
    runId,
    status: state.record.status,
    resumable: true,
    hasPlan: plan !== null,
    stepCounts: Object.fromEntries(counts),
    replansUsed: state.preloaded.replansUsed,
    compactionAttempts: state.preloaded.compactionAttempts,
    resultRefs: state.preloaded.initialResults?.size ?? 0,
    journalPaths: state.preloaded.journalPaths.length,
    historyLines: state.preloaded.history.length,
    lastEventSeq: state.preloaded.ledger.stats().lastSeq ?? 0,
    issues: [],
  };
}

/** The probe verdict (all fields informational; `resumable` mirrors success). */
export interface ResumableProbe {
  runId: string;
  status: string;
  resumable: boolean;
  hasPlan: boolean;
  stepCounts: Record<string, number>;
  replansUsed: number;
  compactionAttempts: number;
  resultRefs: number;
  journalPaths: number;
  historyLines: number;
  lastEventSeq: number;
  issues: string[];
}

/** Re-export for the composition's live-vs-durable resume decision. */
export type { StepResultValue };
