// runtime/permissions.ts — the human round-trip bridge (Spec §4.2 C2, §3.4 F4).
/**
 * {@link PermissionBroker} implements governance's `UserPromptPort` for the
 * whole engine: every `ask(question)` registers a pending
 * `Deferred<PermissionAnswer>` keyed by the question id and resolves when a
 * human answers through the API (`respondPermission`).
 *
 * Division of labor with the gate (READ THIS — it differs from a naive
 * broker): `PermissionGateImpl.askUser` already (a) builds the question id
 * (`perm_…`), (b) redacts the args preview, (c) persists the approval record
 * via `storage.approvals.create` with `argsJson = stableStringify(redacted)`,
 * (d) emits `permission.requested`, and (e) enforces its own 300 s timeout.
 * The broker therefore does NOT duplicate any of that — it is the deferred
 * registry + the API's respond surface + a timeout SWEEPER that guarantees a
 * deny even if the gate's own timer is somehow disabled. The gate completes
 * the round trip (`permission.responded`, approvals resolution) when the
 * broker settles the deferred; a settled question is a no-op.
 */

import { deferred, type Deferred } from "../shared/async";
import { EngineError, ValidationError } from "../shared/errors";
import type { HostCrypto, HostTime } from "../host/types";
import type {
  PermissionAnswer,
  PermissionChoice,
  PermissionQuestion,
} from "../shared/tool";
import type { UserPromptPort } from "../governance";
import type { ApprovalStore } from "../storage/ports";
import type { PermissionRequest } from "./types";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One registered human round trip. */
interface PendingQuestion {
  question: PermissionQuestion;
  deferred: Deferred<PermissionAnswer>;
  askedAt: string;
  /** Sweeper timer handle (cleared on settlement). */
  timer: ReturnType<typeof setTimeout>;
}

/** How the settlement reached the gate. */
export type SettlementVia = "respond" | "sweeper" | "abandon";

/** One completed human round trip (bridge-level audit row). */
export interface PermissionSettlement {
  questionId: string;
  runId: string;
  tool: string;
  choice: PermissionChoice;
  via: SettlementVia;
  askedAt: string;
  answeredAt: string;
  /** Wall time the human (or the sweeper) took, ms. */
  waitMs: number;
}

/** Broker-level counters for health and dashboards. */
export interface BrokerStats {
  pending: number;
  settled: number;
  timedOut: number;
  answered: number;
  abandoned: number;
  /** Mean human answer latency (ms, 0 when nobody answered yet). */
  averageAnswerMs: number;
}

/** Mean of a numeric list (0 for empty input). */
function averageOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return Math.round(values.reduce((a, b) => a + b, 0) / values.length);
}

/** Max settlements retained in the audit ring. */
const SETTLEMENT_RING_SIZE = 200;

/** Answer unknown questions with a typed error (never a silent mismatch). */
export class UnknownQuestionError extends EngineError {
  constructor(questionId: string) {
    super(
      "runtime.unknown_question",
      `No pending permission question "${questionId}" (already answered, timed out, or never asked)`,
      { questionId },
    );
  }
}

// ---------------------------------------------------------------------------
// The broker
// ---------------------------------------------------------------------------

/**
 * The engine-wide permission broker. One instance per composition; safe for
 * concurrent asks across runs (all state is keyed by question id).
 *
 * Timeout policy: each ask arms a sweeper (default 300 s) that resolves the
 * deferred with a deny answer. The gate's own timeout normally fires at the
 * same deadline and wins the race; the sweeper exists so an unanswered
 * question can NEVER block a run forever even if the gate's timer is
 * removed or extended in a deployment.
 */
export class PermissionBroker implements UserPromptPort {
  private readonly pending = new Map<string, PendingQuestion>();
  private readonly approvals: ApprovalStore;
  private readonly crypto: HostCrypto;
  private readonly time: HostTime;
  private readonly timeoutMs: number;
  private closed = false;
  /** Bounded newest-first settlement audit ring. */
  private readonly settlements: PermissionSettlement[] = [];

  constructor(deps: {
    approvals: ApprovalStore;
    crypto: HostCrypto;
    time: HostTime;
    /** Sweeper deadline per question (default 300 000 ms). */
    timeoutMs?: number;
  }) {
    this.approvals = deps.approvals;
    this.crypto = deps.crypto;
    this.time = deps.time;
    const timeout = deps.timeoutMs ?? 300_000;
    if (!Number.isFinite(timeout) || timeout < 1_000) {
      throw new ValidationError(
        "runtime.broker",
        `permission timeoutMs must be ≥ 1000, got ${timeout}`,
        { timeoutMs: timeout },
      );
    }
    this.timeoutMs = timeout;
  }

  // -- UserPromptPort --------------------------------------------------------

  /**
   * Register a question and return the promise the gate awaits. The question
   * arrives fully built and persisted by the gate; the broker only tracks
   * the round trip. Rejections are never used to mean "no" (port contract).
   *
   * @param question - the gate-built question (id already `perm_…`).
   * @returns resolves with the human's answer (or the sweeper's deny).
   */
  ask(question: PermissionQuestion): Promise<PermissionAnswer> {
    if (this.closed) {
      // Closed engine: deny immediately rather than blocking forever.
      return Promise.resolve({
        questionId: question.questionId,
        choice: "deny",
        at: this.time.nowIso(),
      });
    }
    const existing = this.pending.get(question.questionId);
    if (existing) {
      // Duplicate ask with the same id is a gate bug — surface it loudly but
      // never crash the security path: return the SAME deferred.
      return existing.deferred.promise;
    }
    const entry: PendingQuestion = {
      question,
      deferred: deferred<PermissionAnswer>(),
      askedAt: this.time.nowIso(),
      timer: setTimeout(() => this.sweep(question.questionId), this.timeoutMs),
    };
    this.pending.set(question.questionId, entry);
    return entry.deferred.promise;
  }

  // -- the API surface ---------------------------------------------------------

  /**
   * Answer a pending question (the `permission.respond` IPC channel).
   *
   * @param questionId - the pending question's id.
   * @param choice - the human's choice (validated against the vocabulary).
   * @throws {UnknownQuestionError} when nothing is pending under that id.
   * @throws {ValidationError} when the choice is not a legal option for the
   *   question (each question carries its allowed options).
   */
  respond(questionId: string, choice: PermissionChoice): void {
    const entry = this.pending.get(questionId);
    if (!entry || entry.deferred.settled) {
      throw new UnknownQuestionError(questionId);
    }
    if (!entry.question.options.includes(choice)) {
      throw new ValidationError(
        "runtime.broker",
        `Choice "${choice}" is not one of the question's options (${entry.question.options.join(", ")})`,
        { questionId, choice, options: entry.question.options },
      );
    }
    this.settle(entry, { questionId, choice, at: this.time.nowIso() });
  }

  /** Pending questions for one run, oldest first (the UI's prompt queue). */
  pendingFor(runId: string): PermissionRequest[] {
    const out: PermissionRequest[] = [];
    for (const entry of this.pending.values()) {
      if (entry.question.runId === runId && !entry.deferred.settled) {
        out.push(this.toRequest(entry));
      }
    }
    return out;
  }

  /** All pending questions across runs (admin console). */
  pendingAll(): PermissionRequest[] {
    const out: PermissionRequest[] = [];
    for (const entry of this.pending.values()) {
      if (!entry.deferred.settled) out.push(this.toRequest(entry));
    }
    return out;
  }

  /**
   * Settle every pending question of a run with a deny — called when a run
   * terminates (interrupt/complete/fail) so no zombie prompt outlives its run.
   *
   * @param runId - the run being torn down.
   * @returns how many questions were settled.
   */
  abandonRun(runId: string): number {
    let settled = 0;
    for (const entry of this.pending.values()) {
      if (entry.question.runId === runId && !entry.deferred.settled) {
        this.settle(
          entry,
          { questionId: entry.question.questionId, choice: "deny", at: this.time.nowIso() },
          "abandon",
        );
        settled += 1;
      }
    }
    return settled;
  }

  /** Stop the sweeper and deny everything still pending (engine close). */
  close(): void {
    this.closed = true;
    for (const entry of this.pending.values()) {
      if (!entry.deferred.settled) {
        this.settle(entry, {
          questionId: entry.question.questionId,
          choice: "deny",
          at: this.time.nowIso(),
        });
      }
    }
  }

  /** Number of live pending questions (health/metrics). */
  get size(): number {
    let n = 0;
    for (const entry of this.pending.values()) {
      if (!entry.deferred.settled) n += 1;
    }
    return n;
  }

  /**
   * Recent settlements, newest first (bounded ring, default 50). The audit
   * surface behind `permission.responded` events: the gate owns the ledger,
   * the broker owns the bridge-level trace (who answered, when, how long the
   * human took) — the numbers the "permission latency" dashboard plots.
   *
   * @param limit - max rows returned.
   * @returns settlement rows (never throws).
   */
  recentSettlements(limit = 50): PermissionSettlement[] {
    return this.settlements.slice(0, Math.max(1, limit));
  }

  /** Broker-level stats (health + the settings UI's permission panel). */
  stats(): BrokerStats {
    return {
      pending: this.size,
      settled: this.settlements.length,
      timedOut: this.settlements.filter((s) => s.via === "sweeper").length,
      answered: this.settlements.filter((s) => s.via === "respond").length,
      abandoned: this.settlements.filter((s) => s.via === "abandon").length,
      averageAnswerMs: averageOf(this.settlements.filter((s) => s.via === "respond").map((s) => s.waitMs)),
    };
  }

  // -- internals ----------------------------------------------------------------

  /** The sweeper: deny-on-timeout safety net (the gate's timer usually wins). */
  private sweep(questionId: string): void {
    const entry = this.pending.get(questionId);
    if (!entry || entry.deferred.settled) return;
    this.settle(entry, { questionId, choice: "deny", at: this.time.nowIso() }, "sweeper");
  }

  /** Settle + clean up + mirror into the approval store's resolve path. */
  private settle(entry: PendingQuestion, answer: PermissionAnswer, via: SettlementVia = "respond"): void {
    clearTimeout(entry.timer);
    entry.deferred.resolve(answer);
    // Bridge-level audit row (bounded; the ledger's permission.responded
    // event is the tamper-evident record — this ring is the latency trace).
    this.settlements.unshift({
      questionId: answer.questionId,
      runId: entry.question.runId,
      tool: entry.question.tool,
      choice: answer.choice,
      via,
      askedAt: entry.askedAt,
      answeredAt: answer.at,
      waitMs: Math.max(0, Date.parse(answer.at) - Date.parse(entry.askedAt)) || 0,
    });
    if (this.settlements.length > SETTLEMENT_RING_SIZE) {
      this.settlements.length = SETTLEMENT_RING_SIZE;
    }
    // Best-effort store mirror for sweeper/abandon denials the gate never
    // sees (the gate mirrors its own answered/timeout paths). Never throws.
    void this.approvals
      .resolve(answer.questionId, answer.choice, answer.at)
      .catch(() => undefined);
    this.pending.delete(answer.questionId);
  }

  /** Map a pending entry to the runtime DTO. */
  private toRequest(entry: PendingQuestion): PermissionRequest {
    return {
      questionId: entry.question.questionId,
      runId: entry.question.runId,
      tool: entry.question.tool,
      riskLevel: entry.question.riskLevel,
      consequence: entry.question.consequence,
      argsPreview: entry.question.argsPreview,
      options: [...entry.question.options],
      askedAt: entry.askedAt,
    };
  }
}
