// runtime/replay.ts — deterministic replay, time-travel views, forking (U3).
/**
 * Spec §5.3: replays are INSTANT, OFFLINE and FREE — no model calls, no tool
 * calls. {@link ReplayEngine.replay} loads a run's events, verifies the hash
 * chain (audit-style, via the governance AuditService), and folds a
 * read-only projection (plan digest + step statuses) at every event. Nothing
 * is appended to the run's ledger by a pure replay.
 *
 * {@link ReplayEngine.fork} creates a CHILD run whose ledger starts with the
 * parent's event prefix RE-HASHED under the child's run id (`clonePrefix` —
 * the hash covers the run id, so verbatim copies would not verify), then
 * diverges: an optional goal patch triggers one `user_input` replan before
 * execution continues from the reconstructed state.
 */

import { EngineError, ValidationError } from "../shared/errors";
import { stableStringify } from "../shared/json";
import { opaqueId } from "../shared/ids";
import { EventLedger } from "../events/ledger";
import type { LedgerRecord } from "../events/ledger";
import type { HostCrypto } from "../host/types";
import type { AuditService } from "../governance";
import type { RunConfig } from "../shared/run";
import { RunConfigSchema } from "../shared/run";
import type { Plan, StepStatus } from "../shared/plan";
import type { RunRecord, StoragePorts } from "../storage/ports";
import { CoWorkRun, type RuntimeDeps } from "./runLoop";
import { loadResumableState } from "./resume";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The projection state at one event position. */
export interface ReplayProjectionPoint {
  seq: number;
  at: string;
  type: string;
  /** 16-char digest of the current plan revision (present once proposed). */
  planDigest?: string;
  /** Step id → status at this point (present once a plan exists). */
  stepStatuses: Record<string, string>;
}

/** Chain verdict + the folded projections. */
export interface ReplayResult {
  ok: boolean;
  runId: string;
  eventsReplayed: number;
  integrity: { intact: boolean; reason?: string; brokenAtSeq?: number };
  projections: ReplayProjectionPoint[];
}

/** Replay/fork errors (missing runs, bad ranges, broken chains). */
export class ReplayError extends EngineError {
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(code, message, details, { operational: true });
  }
}

/** What the composition injects to continue a forked run. */
export type ForkSpawner = (init: {
  childRunId: string;
  parentRunId: string;
  config: RunConfig;
  record: RunRecord;
  fromSeq: number;
  patch: { goal?: string };
}) => Promise<CoWorkRun>;

/** Replay engine dependencies. */
export interface ReplayDeps {
  storage: StoragePorts;
  crypto: HostCrypto;
  audit: AuditService;
  /** The runtime bundle (fork continuation). */
  runtime: RuntimeDeps;
  /** Fork continuation (defaults to the runtime-based spawner below). */
  spawn?: ForkSpawner;
}

// ---------------------------------------------------------------------------
// Sampling bounds
// ---------------------------------------------------------------------------

/** Above this event count, replayView samples instead of folding every seq. */
export const REPLAY_SAMPLE_THRESHOLD = 500;
/** Sampling stride for long runs. */
export const REPLAY_SAMPLE_STRIDE = 5;
/** Events always kept in sampled views regardless of stride. */
const ALWAYS_KEPT_TYPES: readonly string[] = [
  "run.completed",
  "run.failed",
  "run.interrupted",
];

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

/**
 * Read-only replay + fork operations over the event store.
 */
export class ReplayEngine {
  private readonly storage: StoragePorts;
  private readonly crypto: HostCrypto;
  private readonly audit: AuditService;
  private readonly runtime: RuntimeDeps;
  private readonly spawn: ForkSpawner;

  constructor(deps: ReplayDeps) {
    this.storage = deps.storage;
    this.crypto = deps.crypto;
    this.audit = deps.audit;
    this.runtime = deps.runtime;
    this.spawn = deps.spawn ?? defaultForkSpawner(deps.runtime);
  }

  /** Load a run's records (ordered) or throw a typed error. */
  private async loadRecords(runId: string): Promise<LedgerRecord[]> {
    const latest = await this.storage.events.latestSeq(runId);
    if (latest <= 0) return [];
    return this.storage.events.readRange(runId, 1, latest);
  }

  /**
   * Deterministic replay: integrity verification + a read-only projection
   * at every event. NO model calls, NO tool calls, NO appends.
   *
   * @param runId - the run to replay.
   * @param options - `fromSeq` folds the projection from that event onward
   *   (integrity still verifies the whole chain).
   * @returns the replay result with per-seq projections.
   */
  async replay(runId: string, options?: { fromSeq?: number }): Promise<ReplayResult> {
    if (!runId || typeof runId !== "string") {
      throw new ValidationError("runtime.replay", "runId must be a non-empty string");
    }
    const record = await this.storage.runs.get(runId);
    if (!record) {
      throw new ReplayError("runtime.run_not_found", `No run record for "${runId}"`, { runId });
    }
    const records = await this.loadRecords(runId);
    const verification = this.audit.verifyRunChain(records);
    const fromSeq = options?.fromSeq ?? 0;
    if (fromSeq < 0 || fromSeq > records.length) {
      throw new ReplayError(
        "runtime.replay_range",
        `fromSeq ${fromSeq} is outside the run's event range (0..${records.length})`,
        { runId, fromSeq, events: records.length },
      );
    }
    const projections = this.foldProjections(records, fromSeq);
    return {
      ok: verification.intact,
      runId,
      eventsReplayed: records.length,
      integrity: verification.intact
        ? { intact: true }
        : {
            intact: false,
            ...(verification.reason !== undefined ? { reason: verification.reason } : {}),
          },
      projections,
    };
  }

  /**
   * The Trace UI scrubber view: full projections for short runs; for runs
   * beyond {@link REPLAY_SAMPLE_THRESHOLD} events, every 5th seq plus every
   * terminal event (bounded payload, same integrity verdict).
   *
   * @param runId - the run to view.
   * @returns the (possibly sampled) replay result.
   */
  async replayView(runId: string): Promise<ReplayResult> {
    const full = await this.replay(runId);
    if (full.projections.length <= REPLAY_SAMPLE_THRESHOLD) return full;
    const sampled: ReplayProjectionPoint[] = [];
    for (let i = 0; i < full.projections.length; i++) {
      const point = full.projections[i]!;
      const isLast = i === full.projections.length - 1;
      if (i % REPLAY_SAMPLE_STRIDE === 0 || ALWAYS_KEPT_TYPES.includes(point.type) || isLast) {
        sampled.push(point);
      }
    }
    return { ...full, projections: sampled };
  }

  /**
   * Fold the per-event projection state (plan digest + step statuses).
   *
   * @param records - the run's records in seq order.
   * @param fromSeq - fold points from this seq onward (integrity is checked
   *   separately over the whole chain).
   */
  private foldProjections(records: readonly LedgerRecord[], fromSeq: number): ReplayProjectionPoint[] {
    const points: ReplayProjectionPoint[] = [];
    let plan: Plan | null = null;
    let planDigest: string | undefined;
    const stepStatuses = new Map<string, StepStatus>();
    for (const rec of records) {
      const payload = asRecord(rec.payload);
      switch (rec.type) {
        case "plan.proposed": {
          const candidate = payload?.["plan"];
          const parsed = planSchemaSafeParse(candidate);
          if (parsed) {
            plan = parsed;
            planDigest = this.crypto.sha256Hex(stableStringify(parsed)).slice(0, 16);
            stepStatuses.clear();
            for (const step of parsed.steps) stepStatuses.set(step.id, step.status);
          }
          break;
        }
        case "plan.replanned": {
          // The delta application mirrors the executor projection: apply the
          // validated delta onto the current revision (failures skip).
          const delta = deltaSafeParse(payload?.["delta"]);
          if (delta && plan) {
            const next = applyDeltaLite(plan, delta);
            if (next) {
              plan = next;
              planDigest = this.crypto.sha256Hex(stableStringify(next)).slice(0, 16);
              for (const step of next.steps) {
                stepStatuses.set(step.id, step.status);
              }
            }
          }
          break;
        }
        case "step.dispatched": {
          const stepId = strOf(payload?.["stepId"]);
          if (stepId) stepStatuses.set(stepId, "running");
          break;
        }
        case "step.outcome": {
          const stepId = strOf(payload?.["stepId"]);
          const status = strOf(payload?.["status"]);
          if (stepId && (status === "done" || status === "failed" || status === "skipped")) {
            stepStatuses.set(stepId, status);
          }
          break;
        }
        default:
          break;
      }
      if (rec.seq < fromSeq) continue;
      points.push({
        seq: rec.seq,
        at: rec.at,
        type: rec.type,
        ...(planDigest !== undefined ? { planDigest } : {}),
        stepStatuses: Object.fromEntries(stepStatuses),
      });
    }
    return points;
  }

  // -- forking ---------------------------------------------------------------

  /**
   * Fork a child run from a historical event: copy the parent's prefix
   * (re-hashed under the child's run id) into a NEW ledger, create the child
   * run record (parentRunId set), and continue execution from the
   * reconstructed state — optionally under a patched goal (one `user_input`
   * replan before execution).
   *
   * @param runId - the parent run.
   * @param fromSeq - the last parent event copied (1..latestSeq).
   * @param patch - optional divergence (goal change).
   * @returns the spawned child run.
   * @throws {ReplayError} when the parent is missing, the range is invalid,
   *   or the parent chain fails verification.
   */
  async fork(
    runId: string,
    fromSeq: number,
    patch: { goal?: string } = {},
  ): Promise<CoWorkRun> {
    if (!runId || typeof runId !== "string") {
      throw new ValidationError("runtime.fork", "runId must be a non-empty string");
    }
    if (patch.goal !== undefined && (typeof patch.goal !== "string" || patch.goal.trim().length === 0)) {
      throw new ValidationError("runtime.fork", "patch.goal must be a non-empty string when present");
    }
    const parent = await this.storage.runs.get(runId);
    if (!parent) {
      throw new ReplayError("runtime.run_not_found", `No run record for "${runId}"`, { runId });
    }
    const records = await this.loadRecords(runId);
    if (fromSeq < 1 || fromSeq > records.length) {
      throw new ReplayError(
        "runtime.fork_range",
        `fromSeq ${fromSeq} is outside the forkable range (1..${records.length})`,
        { runId, fromSeq, events: records.length },
      );
    }
    const verification = this.audit.verifyRunChain(records);
    if (!verification.intact) {
      throw new ReplayError(
        "runtime.chain_broken",
        `Parent chain verification failed (${verification.reason ?? "unknown"}) — refusing to fork a tampered log`,
        { runId },
      );
    }

    // Child identity + record (parentRunId set; goal patched for display).
    const childRunId = opaqueId("run", (n) => this.crypto.randomBytes(n));
    const now = this.runtime.host.time.nowIso();
    const childRecord: RunRecord = {
      runId: childRunId,
      goal: patch.goal ?? parent.goal,
      workspaceRoot: parent.workspaceRoot,
      principal: parent.principal,
      status: "queued",
      mode: parent.mode,
      configJson: parent.configJson,
      createdAt: now,
      updatedAt: now,
      endedAt: null,
      answer: null,
      failure: null,
      costUsd: 0,
      parentRunId: parent.runId,
    };
    await this.storage.runs.upsert(childRecord);

    // Clone the prefix: re-hash every record under the child's run id and
    // persist through the child's sink; verify with the child ledger.
    const prefix = clonePrefix(records.slice(0, fromSeq), childRunId, this.crypto);
    const childLedger = new EventLedger(
      childRunId,
      this.crypto,
      this.storage.events.sinkFor(childRunId),
    );
    for (const rec of prefix) {
      await this.storage.events.sinkFor(childRunId).write(rec);
    }
    const loaded = childLedger.loadRecorded(prefix);
    if (!loaded.ok) {
      throw new ReplayError(
        "runtime.fork_clone",
        `Cloned prefix failed verification at seq ${loaded.brokenAtSeq} (${loaded.reason})`,
        { runId, childRunId, fromSeq },
      );
    }

    // Child config: the parent's stored config (validated), patched goal.
    let config: RunConfig;
    try {
      const parsedConfig = RunConfigSchema.safeParse(JSON.parse(parent.configJson) as unknown);
      if (!parsedConfig.success) throw new Error(parsedConfig.error.issues.map((i) => i.message).join("; "));
      config = parsedConfig.data;
    } catch (error) {
      throw new ReplayError(
        "runtime.config_unreadable",
        `Parent run config for ${runId} failed validation: ${error instanceof Error ? error.message : String(error)}`,
        { runId },
      );
    }

    // Continue the child: the spawner preloads the child's state from the
    // cloned events and enters the loop at execution (goal patch → replan).
    return await this.spawn({
      childRunId,
      parentRunId: runId,
      config,
      record: childRecord,
      fromSeq,
      patch,
    });
  }
}

// ---------------------------------------------------------------------------
// The default fork spawner (runtime-based continuation)
// ---------------------------------------------------------------------------

/**
 * Continue a forked child run: preload its state from the cloned events and
 * enter the loop at execution (goal patch → one user_input replan).
 */
function defaultForkSpawner(runtime: RuntimeDeps): ForkSpawner {
  return async (init) => {
    const state = await loadResumableState(runtime, init.childRunId);
    return CoWorkRun.startPreloaded(runtime, {
      runId: init.childRunId,
      config: init.config,
      record: init.record,
      entry: "fork",
      preloaded: {
        ...state.preloaded,
        ...(init.patch.goal !== undefined ? { forkGoalPatch: init.patch.goal } : {}),
      },
    });
  };
}

// ---------------------------------------------------------------------------
// Prefix cloning
// ---------------------------------------------------------------------------

/**
 * Copy parent records into a child chain: seq, type, at, id and payload are
 * preserved verbatim; `runId`, `prevHash` and `hash` are RE-COMPUTED under
 * the child's identity (the ledger hash covers the run id — a verbatim copy
 * would not verify). Mirrors `EventLedger.buildEnvelope` exactly.
 *
 * @param parentRecords - the prefix to copy, in seq order.
 * @param childRunId - the child run identity.
 * @param crypto - the injected hash source.
 * @returns the child records (not yet persisted).
 */
export function clonePrefix(
  parentRecords: readonly LedgerRecord[],
  childRunId: string,
  crypto: HostCrypto,
): LedgerRecord[] {
  const out: LedgerRecord[] = [];
  let prevHash: string | null = null;
  for (const rec of parentRecords) {
    const payloadDigest = crypto.sha256Hex(stableStringify(rec.payload)).slice(0, 16);
    const hash = crypto.sha256HexOfParts([
      childRunId,
      String(rec.seq),
      rec.type,
      prevHash ?? "genesis",
      payloadDigest,
    ]);
    out.push({ ...rec, runId: childRunId, prevHash, hash });
    prevHash = hash;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Small payload readers (structural, no imports from the executor)
// ---------------------------------------------------------------------------

/** Narrow an unknown payload to a record (null otherwise). */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    // SAFETY: non-null non-array object — string-indexable for field reads.
    return value as Record<string, unknown>;
  }
  return null;
}

/** Narrow to a non-empty string ("" otherwise). */
function strOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// Lazy schema singletons (imported once; the shared plan module is tiny).
import { PlanSchema, PlanDeltaSchema, type PlanDelta } from "../shared/plan";

/** Parse a plan document from a `plan.proposed` payload (null on failure). */
function planSchemaSafeParse(candidate: unknown): Plan | null {
  const parsed = PlanSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/** Parse a delta from a `plan.replanned` payload (null on failure). */
function deltaSafeParse(candidate: unknown): PlanDelta | null {
  const parsed = PlanDeltaSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * Apply a plan delta for the replay projection — a minimal mirror of the
 * executor's `applyPlanDelta` (revision check, add/remove/modify/restatus).
 * Returns null when the revision chain does not line up.
 */
function applyDeltaLite(plan: Plan, delta: PlanDelta): Plan | null {
  if (delta.revisionFrom !== plan.revision) return null;
  let steps = [...plan.steps];
  for (const op of delta.ops) {
    switch (op.op) {
      case "add": {
        const at = op.afterStepId ? steps.findIndex((s) => s.id === op.afterStepId) : -1;
        if (at === -1) steps.push(op.step);
        else steps.splice(at + 1, 0, op.step);
        break;
      }
      case "remove": {
        const before = steps.length;
        steps = steps.filter((s) => s.id !== op.stepId);
        if (steps.length === before) return null;
        break;
      }
      case "modify": {
        let found = false;
        steps = steps.map((s) => {
          if (s.id !== op.stepId) return s;
          found = true;
          // SAFETY: the delta schema validated the patch as a JSON record;
          // the spread intentionally applies plan-shaped keys.
          return { ...s, ...op.patch } as Plan["steps"][number];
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
        return null;
    }
  }
  return { ...plan, steps, revision: delta.revisionTo };
}
