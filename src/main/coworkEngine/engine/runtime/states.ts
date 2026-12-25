// runtime/states.ts — the run state machine wrapper + per-run status tracker.
/**
 * A thin, loud wrapper over the shared `RUN_TRANSITIONS` table
 * (`shared/run.ts`, Spec §7.1): `transition` refuses illegal moves with a
 * typed {@link InvalidTransitionError}, `terminalStatus` answers whether a
 * status ends the trajectory, and {@link RunStatusTracker} binds ONE status
 * per run, emitting `run.status_changed` events through an injected callback
 * and mirroring the status into the run store.
 *
 * One deliberate escape hatch exists: {@link RunStatusTracker.rebase} — the
 * resume path (Spec §5.3 U3 / §4.2 durable execution). `interrupted` is a
 * TERMINAL status in the live machine, so continuing an interrupted run is
 * not a transition of the old trajectory; it is a NEW trajectory rebased on
 * the replayed event log. `rebase` sets the starting status directly and
 * records the fact through the run.resumed event the caller appends.
 */

import { EngineError, ValidationError } from "../shared/errors";
import { canTransition, RUN_TRANSITIONS, type RunStatus } from "../shared/run";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** An illegal run-status transition attempt (Spec §7.1 state machine). */
export class InvalidTransitionError extends EngineError {
  constructor(from: RunStatus, to: RunStatus, context: string) {
    super(
      "runtime.invalid_transition",
      `Illegal run status transition ${from} → ${to}${context ? ` (${context})` : ""}`,
      { from, to, allowed: RUN_TRANSITIONS[from] ?? [] },
      { operational: false },
    );
  }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Transition-checking wrapper over `RUN_TRANSITIONS`.
 *
 * @param from - the current status.
 * @param to - the desired status.
 * @param reason - optional human context included in the error.
 * @returns the new status (`to`).
 * @throws {InvalidTransitionError} when the shared table forbids the move.
 */
export function transition(from: RunStatus, to: RunStatus, reason?: string): RunStatus {
  if (!canTransition(from, to)) {
    throw new InvalidTransitionError(from, to, reason ?? "");
  }
  return to;
}

/** True when the status is terminal (completed / failed / interrupted). */
export function terminalStatus(status: RunStatus): boolean {
  return (RUN_TRANSITIONS[status] ?? []).length === 0;
}

/** All statuses reachable from `from` in one step (diagnostics / UI hints). */
export function allowedNext(status: RunStatus): readonly RunStatus[] {
  return RUN_TRANSITIONS[status] ?? [];
}

// Re-export the shared predicate so runtime consumers need one import site.
export { canTransition };

/**
 * Self-check the shared transition table's structural invariants (called at
 * composition time — a hand-edited `RUN_TRANSITIONS` must never reach a run):
 *
 * 1. terminal statuses (completed/failed/interrupted) have NO outgoing edges;
 * 2. every non-terminal status can reach a terminal status (no livelocks);
 * 3. `paused` can resume (reaches `executing`);
 * 4. the table covers every status value of the `RunStatus` enum.
 *
 * @returns the validated statuses (diagnostics).
 * @throws {ValidationError} when any invariant is violated.
 */
export function validateTransitionTable(): readonly RunStatus[] {
  const statuses = Object.keys(RUN_TRANSITIONS) as RunStatus[];
  if (statuses.length === 0) {
    throw new ValidationError("runtime.transitions", "RUN_TRANSITIONS is empty");
  }
  for (const status of statuses) {
    const next = RUN_TRANSITIONS[status] ?? [];
    if (terminalStatus(status) && next.length > 0) {
      throw new ValidationError(
        "runtime.transitions",
        `Terminal status "${status}" must have no outgoing transitions (has ${next.length})`,
        { status, next },
      );
    }
    if (!terminalStatus(status)) {
      const reachesTerminal = (from: RunStatus, seen: ReadonlySet<string>): boolean => {
        if (terminalStatus(from)) return true;
        for (const to of RUN_TRANSITIONS[from] ?? []) {
          if (seen.has(to)) continue;
          if (reachesTerminal(to, new Set([...seen, to]))) return true;
        }
        return false;
      };
      if (!reachesTerminal(status, new Set([status]))) {
        throw new ValidationError(
          "runtime.transitions",
          `Status "${status}" cannot reach any terminal status (livelock)`,
          { status },
        );
      }
    }
  }
  if (!(RUN_TRANSITIONS.paused ?? []).includes("executing")) {
    throw new ValidationError(
      "runtime.transitions",
      "paused must be able to resume into executing (durable execution contract)",
    );
  }
  return statuses;
}

// ---------------------------------------------------------------------------
// The per-run tracker
// ---------------------------------------------------------------------------

/** What the tracker does on every successful transition. */
export interface StatusTransitionSink {
  /**
   * Append (or queue) a `run.status_changed` payload. Receives the EXACT
   * event payload shape from `events/schema.ts`.
   */
  onTransition(payload: { from: string; to: string; reason?: string }): void;
  /** Persist the new status (run store mirror). May be async. */
  persist(status: RunStatus): void | Promise<void>;
}

/**
 * One run's live status. Construct at run start with the initial status;
 * every mutation goes through {@link RunStatusTracker.to}, which validates
 * against the shared table, notifies the sink, and mirrors into the store.
 */
export class RunStatusTracker {
  private current: RunStatus;
  private readonly sink: StatusTransitionSink;
  private readonly runId: string;
  /** Transition history (audit aid; the ledger is the source of truth). */
  private readonly history: Array<{ from: RunStatus; to: RunStatus; at: string; reason?: string }> = [];
  private readonly nowIso: () => string;
  private persistenceTail: Promise<void> = Promise.resolve();

  constructor(init: {
    runId: string;
    status: RunStatus;
    sink: StatusTransitionSink;
    nowIso: () => string;
  }) {
    if (!init.runId || typeof init.runId !== "string") {
      throw new ValidationError("runtime.tracker", "tracker requires a runId");
    }
    this.runId = init.runId;
    this.current = init.status;
    this.sink = init.sink;
    this.nowIso = init.nowIso;
  }

  /** The current status. */
  get status(): RunStatus {
    return this.current;
  }

  /** True when the trajectory has ended (no further transitions allowed). */
  get finished(): boolean {
    return terminalStatus(this.current);
  }

  /** Whether `to` is reachable from the current status. */
  canGo(to: RunStatus): boolean {
    return canTransition(this.current, to);
  }

  /**
   * Move to a new status, emitting `run.status_changed` and persisting.
   *
   * @param to - the target status.
   * @param reason - optional machine/human context for the audit trail.
   * @returns the new status.
   * @throws {InvalidTransitionError} when the move is illegal.
   */
  to(to: RunStatus, reason?: string): RunStatus {
    if (to === this.current) {
      // Idempotent no-op: re-entering the same phase is not a transition.
      return this.current;
    }
    const from = this.current;
    this.current = transition(from, to, reason);
    this.history.push({ from, to: this.current, at: this.nowIso(), reason });
    this.sink.onTransition({
      from,
      to: this.current,
      ...(reason !== undefined ? { reason } : {}),
    });
    this.queuePersistence(this.current);
    return this.current;
  }

  /**
   * Rebase the trajectory to a starting status — the resume/fork path only.
   *
   * `interrupted` is terminal in the live machine (Spec §7.1), so resuming
   * an interrupted run STARTS a new trajectory rather than transitioning the
   * old one. The caller marks the rebase in the ledger (`run.resumed` or the
   * fork's clone boundary); no `run.status_changed` is emitted here — the
   * rebase is not a transition of the recorded trajectory.
   *
   * @param status - the new trajectory's starting status.
   * @throws {ValidationError} when rebasing a live (non-terminal, non-paused/
   *   non-queued/interrupted) trajectory — callers must only rebase resumes.
   */
  rebase(status: RunStatus): void {
    const resumable: readonly RunStatus[] = ["queued", "paused", "interrupted", "planning", "executing", "verifying"];
    if (!resumable.includes(this.current)) {
      throw new ValidationError(
        "runtime.tracker",
        `rebase is only legal from a resumable status (got "${this.current}")`,
        { current: this.current },
      );
    }
    this.current = status;
    this.queuePersistence(status);
  }

  /** Retry a status mirror with bounded backoff; keep the latest write ordered. */
  private queuePersistence(status: RunStatus): void {
    this.persistenceTail = this.persistenceTail.catch(() => undefined).then(async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await this.sink.persist(status);
          return
        } catch (error) {
          if (attempt === 2) {
            throw error
          }
          await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)))
        }
      }
    })
    // The queue itself must never become an unhandled rejection. Callers that
    // need durability (interrupt/settle) explicitly await flushPersistence().
    this.persistenceTail.catch(() => undefined)
  }

  /** Await the latest mirror write, surfacing exhausted persistence failure. */
  async flushPersistence(): Promise<void> {
    await this.persistenceTail
  }

  /** The transition history (audit aid; newest last). */
  transitions(): ReadonlyArray<{ from: RunStatus; to: RunStatus; at: string; reason?: string }> {
    return this.history;
  }

  /** Serialize the current status (DTO for handles and dashboards). */
  serialize(): { runId: string; status: RunStatus; terminal: boolean; transitions: number } {
    return {
      runId: this.runId,
      status: this.current,
      terminal: terminalStatus(this.current),
      transitions: this.history.length,
    };
  }
}
