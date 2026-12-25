// runtime/runHandle.ts — the public per-run API (the shell's run object).
/**
 * {@link RunHandle} is what `createRun` / `getRun` / `resume` / `fork` hand
 * to the service shell: the full control surface of one run with NO internals
 * leaked — every method returns DTOs (records, strings, booleans), every
 * failure is a typed EngineError. Two flavors exist:
 *
 * - **Live** handles (createRun/resume/fork) bind the active {@link CoWorkRun}.
 * - **Detached** handles (getRun for settled/non-active runs) serve reads
 *   from storage (status, events, answer, checkpoints, replay view) and
 *   throw typed errors for control methods — the run's loop is not in this
 *   process (or already finished).
 */

import { EngineError } from "../shared/errors";
import type { EventEnvelope } from "../events/schema";
import type { RunStatus } from "../shared/run";
import type { PermissionChoice } from "../shared/tool";
import type { StoragePorts } from "../storage/ports";
import type {
  CheckpointRestoreOutcome,
  CheckpointSummary,
  PermissionRequest,
  PlanEdits,
  RunEventsPage,
  RunStats,
} from "./types";
import type { ReplayResult } from "./replay";
import { projectState } from "../executor";
import type { CoWorkRun } from "./runLoop";

// ---------------------------------------------------------------------------
// The handle contract
// ---------------------------------------------------------------------------

/** The public per-run API (Spec §7.4 — the IPC-facing run object). */
export interface RunHandle {
  /** The run's stable id. */
  readonly runId: string;
  /** The (possibly fork-patched) goal text. */
  readonly goal: string;
  /** Current status (storage-backed; fresh even for zombie handles). */
  status(): Promise<RunStatus>;
  /** Live statistics (steps, cost, tokens, replans, grade). */
  stats(): Promise<RunStats>;
  /** Events after a cursor (backfill for late subscribers). */
  events(afterSeq?: number): Promise<RunEventsPage>;
  /** Subscribe to live events; returns an unsubscribe function. */
  subscribe(listener: (event: EventEnvelope) => void): () => void;
  /** Interrupt the run (terminal — continue via api.resume). */
  interrupt(reason?: string): Promise<void>;
  /** Pause the run (resumable). */
  pause(reason?: string): Promise<void>;
  /** Resume the run (live paused → in-place; otherwise the durable path). */
  resume(): Promise<void>;
  /** Approve the plan awaiting review (optionally with edits). */
  approvePlan(edits?: PlanEdits): Promise<void>;
  /** Reject the plan awaiting review with feedback. */
  rejectPlan(feedback: string): Promise<void>;
  /** Answer a pending permission question for this run. */
  respondPermission(questionId: string, choice: PermissionChoice): Promise<void>;
  /** Pending permission questions for this run. */
  pendingPermissions(): Promise<PermissionRequest[]>;
  /** Checkpoints recorded for this run (content stripped). */
  checkpoints(): Promise<CheckpointSummary[]>;
  /** One-click restore (Spec §4.2) — live runs only. */
  restoreCheckpoint(checkpointId: string): Promise<CheckpointRestoreOutcome>;
  /** Bounded replay projections for the Trace UI scrubber. */
  replayView(): Promise<ReplayResult>;
  /** The final answer (completed runs), else null. */
  answer(): Promise<string | null>;
}

/** Thrown when a control method needs the run's live loop. */
export class RunNotActiveError extends EngineError {
  constructor(runId: string, status: string) {
    super(
      "runtime.run_not_active",
      `Run ${runId} is not active in this process (status: ${status}) — control methods need a live run; reads stay available`,
      { runId, status },
    );
  }
}

// ---------------------------------------------------------------------------
// Live handle
// ---------------------------------------------------------------------------

/**
 * Bind a live run into its public handle.
 *
 * @param run - the active run.
 * @param resumeThrough - the composition's resume path (handles paused-live
 *   runs in place and durable resumes otherwise); the handle's `resume`.
 * @param replayView - bounded replay projections (the composition's engine).
 * @returns the handle.
 */
export function createRunHandle(
  run: CoWorkRun,
  resumeThrough: (runId: string) => Promise<RunHandle>,
  replayView: (runId: string) => Promise<ReplayResult>,
): RunHandle {
  return {
    runId: run.runId,
    goal: run.goal,
    status: () => run.status(),
    stats: () => run.stats(),
    events: (afterSeq) => run.events(afterSeq),
    subscribe: (listener) => run.subscribe(listener),
    interrupt: (reason) => run.interrupt(reason),
    pause: (reason) => run.pause(reason),
    resume: async () => {
      await resumeThrough(run.runId);
    },
    approvePlan: (edits) => run.approvePlan(edits),
    rejectPlan: (feedback) => run.rejectPlan(feedback),
    respondPermission: async (questionId, choice) => {
      run.respondPermission(questionId, choice);
    },
    pendingPermissions: () => run.pendingPermissions(),
    checkpoints: () => run.checkpoints(),
    restoreCheckpoint: (checkpointId) => run.restoreCheckpoint(checkpointId),
    replayView: () => replayView(run.runId),
    answer: () => run.answer(),
  };
}

// ---------------------------------------------------------------------------
// Detached (read-only) handle
// ---------------------------------------------------------------------------

/** Reads the detached handle needs from storage. */
export interface DetachedHandleDeps {
  storage: StoragePorts;
  /** Bounded replay view (the composition's ReplayEngine). */
  replayView(runId: string): Promise<ReplayResult>;
}

/**
 * Build a read-only handle for a persisted, non-active run: status, events,
 * checkpoints, replay view and answer work from storage; every control
 * method throws {@link RunNotActiveError}.
 *
 * @param deps - storage + replay view access.
 * @param runId - the persisted run.
 * @param goal - the run's goal (from its record).
 * @returns the detached handle.
 */
export function createDetachedHandle(deps: DetachedHandleDeps, runId: string, goal: string): RunHandle {
  const notActive = (method: string): never => {
    throw new RunNotActiveError(runId, `method ${method} on a non-active run`);
  };
  return {
    runId,
    goal,
    async status(): Promise<RunStatus> {
      const record = await deps.storage.runs.get(runId);
      if (!record) {
        throw new EngineError("runtime.run_not_found", `No run record for "${runId}"`, { runId });
      }
      return record.status;
    },
    async stats(): Promise<RunStats> {
      const record = await deps.storage.runs.get(runId);
      if (!record) {
        throw new EngineError("runtime.run_not_found", `No run record for "${runId}"`, { runId });
      }
      const [totals, latest] = await Promise.all([
        deps.storage.budget.totals(runId),
        deps.storage.events.latestSeq(runId),
      ]);
      // Event-sourced fold (design review): settled runs still owe the UI
      // real step stats — derive them from the log, never hardcode zeros.
      const records = latest > 0 ? await deps.storage.events.readRange(runId, 1, latest) : [];
      const projection = projectState(
        records.map((e) => ({ type: e.type, seq: e.seq, payload: e.payload })),
      );
      const stepStats = { total: 0, done: 0, failed: 0, skipped: 0, running: 0 };
      for (const status of projection.stepStatuses.values()) {
        if (status === "done") stepStats.done += 1;
        else if (status === "failed") stepStats.failed += 1;
        else if (status === "skipped") stepStats.skipped += 1;
        else if (status === "running") stepStats.running += 1;
      }
      stepStats.total = projection.stepStatuses.size;
      const replansUsed = records.filter((e) => e.type === "plan.replanned").length;
      return {
        runId,
        status: record.status,
        mode: record.mode,
        stepStats,
        replansUsed,
        costUsd: totals.costUsd,
        tokens: {
          input: totals.inputTokens,
          output: totals.outputTokens,
          cached: totals.cachedInputTokens,
        },
        events: latest,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      };
    },
    async events(afterSeq = 0): Promise<RunEventsPage> {
      const latest = await deps.storage.events.latestSeq(runId);
      const records =
        latest > afterSeq
          ? await deps.storage.events.readRange(runId, afterSeq + 1, latest)
          : [];
      // SAFETY: LedgerRecord structurally extends EventEnvelope.
      return { events: records as unknown as EventEnvelope[], lastSeq: latest };
    },
    subscribe(): () => void {
      return notActive("subscribe");
    },
    async interrupt(): Promise<void> {
      notActive("interrupt");
    },
    async pause(): Promise<void> {
      notActive("pause");
    },
    async resume(): Promise<void> {
      notActive("resume");
    },
    async approvePlan(): Promise<void> {
      notActive("approvePlan");
    },
    async rejectPlan(): Promise<void> {
      notActive("rejectPlan");
    },
    async respondPermission(): Promise<void> {
      notActive("respondPermission");
    },
    async pendingPermissions(): Promise<PermissionRequest[]> {
      return [];
    },
    async checkpoints(): Promise<CheckpointSummary[]> {
      const rows = await deps.storage.checkpoints.listByRun(runId);
      return rows.map(({ content, ...rest }) => {
        void content;
        return rest;
      });
    },
    async restoreCheckpoint(): Promise<CheckpointRestoreOutcome> {
      return notActive("restoreCheckpoint");
    },
    replayView: () => deps.replayView(runId),
    async answer(): Promise<string | null> {
      const record = await deps.storage.runs.get(runId);
      return record?.answer ?? null;
    },
  };
}
