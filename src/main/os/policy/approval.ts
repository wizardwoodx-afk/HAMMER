/**
 * SelfImpulse OS — policy/approval
 *
 * The approval lifecycle: the pause between "the model wants to do
 * something" and "the user said yes". Approvals are REQUESTS, not blanket
 * permissions — each binds to a sha256 of the exact arguments, works
 * exactly ONCE, and expires (default 15 minutes, from the OS config).
 *
 * Deciding is one-shot, consuming is one-shot, and the one-time property
 * survives restarts: the consume step writes an 'approval.consumed' row
 * into the space's audit table, which doubles as the durable marker because
 * ApprovalStatus in shared.ts has no 'consumed' member (that contract file
 * is frozen). The lifecycle also memoizes consumed ids in memory and
 * re-hydrates from the audit table on cold start.
 */

import { createHash } from "node:crypto";
import { z } from "zod";
import { OsError, WallViolationError } from "../kernel/errors";
import { newId } from "../kernel/ids";
import { osConfig } from "../kernel/config";
import type { Clock } from "../kernel/clock";
import { parseIsoMs, systemClock } from "../kernel/clock";
import type { ApprovalRecord, AuditActor, AuditEntry } from "../schemas/shared";
import type { Space, SpaceContext } from "../kernel/space";
import type { SpaceStore, SpaceTable } from "../storage/types";
import type { ApprovalPreviewData, ApprovalRequestDraft, ApprovalStrength } from "./types";

/** Audit action the consume step writes; also the durable one-time-use marker. */
export const AUDIT_ACTION_APPROVAL_CONSUMED = "approval.consumed";

/** A human's answer to a pending approval. */
export type ApprovalDecision = "approved" | "rejected";

/* ------------------------------------------------------------------ */
/* Canonical serialization + argument hashing                          */
/* ------------------------------------------------------------------ */

/**
 * Canonical JSON serialization: object keys sorted recursively, arrays kept
 * in order, non-JSON values collapsed the way JSON.stringify treats them
 * (undefined properties drop, functions/symbols/bigints become null). Two
 * structurally equal argument objects always produce the same string, so
 * the hash below is stable regardless of key order at the call site.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  const kind = typeof value;
  if (kind === "number" || kind === "boolean" || kind === "string") return JSON.stringify(value);
  if (kind === "function" || kind === "symbol" || kind === "bigint") return "null";
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const item = record[key];
    if (item === undefined) continue; // JSON.stringify drops these
    parts.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
  }
  return `{${parts.join(",")}}`;
}

/**
 * sha256 hex of the canonical JSON of the arguments — THE binding between
 * an approval and the exact call it licenses. A different args object (even
 * a different key order of the same data is fine, a different value is not)
 * produces a different hash and the approval refuses to execute.
 */
export function hashArgs(args: unknown): string {
  return createHash("sha256").update(canonicalJson(args), "utf8").digest("hex");
}

/**
 * Convenience: compute the args hash from the RAW arguments and assemble a
 * complete ApprovalRequestDraft — this is where the loop's draft usually
 * comes from (the hash is computed, never trusted from the model).
 */
export function buildApprovalDraft(input: {
  tool: string;
  args: unknown;
  preview: ApprovalPreviewData;
  taskId?: string | null;
  reason: string;
  strength: ApprovalStrength;
}): ApprovalRequestDraft {
  return {
    tool: input.tool,
    argsHash: hashArgs(input.args),
    preview: input.preview,
    taskId: input.taskId ?? null,
    reason: input.reason,
    strength: input.strength,
  };
}

/* ------------------------------------------------------------------ */
/* Input validation (zod v4 — the only validator, unknown fails closed) */
/* ------------------------------------------------------------------ */

const previewSchema = z.object({
  headline: z.string().min(1).max(1000),
  recipient: z.string().max(300).nullable(),
  amountOrCount: z.string().max(120).nullable(),
  reversible: z.boolean(),
  dataDestination: z.string().max(300).nullable(),
});

const draftSchema = z.object({
  tool: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/),
  argsHash: z.string().regex(/^[0-9a-f]{64}$/),
  preview: previewSchema,
  taskId: z.string().min(1).nullable(),
  reason: z.string().min(1).max(500),
  strength: z.enum(["single", "with_unlock"]),
});

/* ------------------------------------------------------------------ */
/* The lifecycle                                                       */
/* ------------------------------------------------------------------ */

/** Construction options for the approval lifecycle (all injectable for tests). */
export interface ApprovalLifecycleOpts {
  /** The space's store — the approvals + audit tables live here. */
  store: SpaceStore;
  /** Injectable clock: fixedClock in tests, systemClock in production. */
  clock?: Clock;
  /** Approval lifetime in ms; defaults to the OS config (15 minutes). */
  ttlMs?: number;
}

/**
 * ApprovalLifecycle — create / decide / expire / consumeForExecution over
 * the space's approvals table. Every state change is persisted; nothing is
 * ever emitted on a bus (the caller's bus owns events). One instance per
 * space, constructed directly or reached via PolicyEngine.approvals.
 */
export class ApprovalLifecycle {
  private readonly store: SpaceStore;
  private readonly clock: Clock;
  private readonly ttlMs: number;
  private readonly approvals: SpaceTable<ApprovalRecord>;
  private readonly audit: SpaceTable<AuditEntry>;
  /** Memoized consumed ids — the audit row is the source of truth. */
  private readonly consumed: Set<string> = new Set();

  constructor(opts: ApprovalLifecycleOpts) {
    this.store = opts.store;
    this.clock = opts.clock ?? systemClock;
    this.ttlMs = opts.ttlMs ?? osConfig().limits.approvalTtlMs;
    this.approvals = opts.store.table<ApprovalRecord>("approvals");
    this.audit = opts.store.table<AuditEntry>("audit");
  }

  /** The space this lifecycle guards (always the store's space). */
  get space(): Space {
    return this.store.space;
  }

  /** Fetch one approval row (null when absent). */
  async get(approvalId: string): Promise<ApprovalRecord | null> {
    return this.approvals.get(approvalId);
  }

  /**
   * Create + persist a pending approval bound to the draft's args hash.
   * The preview is stored as canonical JSON of the structured preview
   * (headline / recipient / amount / reversibility / destination) — never
   * the raw arguments. expiresAt = now + TTL (injected config, default
   * 15 minutes). Draft shape is zod-validated; junk fails closed.
   */
  async create(draft: ApprovalRequestDraft, ctx: SpaceContext): Promise<ApprovalRecord> {
    const parsed = draftSchema.safeParse(draft);
    if (!parsed.success) {
      throw new OsError("schema_invalid", "approval draft failed validation", { tool: draft.tool });
    }
    if (ctx.space !== this.store.space) {
      throw new WallViolationError(
        `approvals(${this.store.space})`,
        `create:${ctx.space}`,
        "approval create crossed spaces",
      );
    }
    const createdAt = this.clock.iso();
    const expiresAt = new Date(this.clock.epochMs() + this.ttlMs).toISOString();
    const record: ApprovalRecord = {
      id: newId.approvalId(),
      taskId: draft.taskId,
      userId: ctx.userId,
      space: ctx.space,
      tool: draft.tool,
      argsHash: draft.argsHash,
      previewJson: canonicalJson(draft.preview),
      status: "pending",
      expiresAt,
      decidedAt: null,
      decidedBy: null,
      createdAt,
    };
    await this.approvals.put(record);
    return record;
  }

  /**
   * One-time decision by a human (or the bridge acting for them): pending →
   * approved / rejected, stamped with decidedAt + decidedBy. A second
   * decision, an already-expired approval, or a decision after the window
   * elapsed all throw — decisions are one-shot. Emits nothing: the caller's
   * bus owns the 'approval.decided' event.
   */
  async decide(
    approvalId: string,
    decision: ApprovalDecision,
    actor: AuditActor,
  ): Promise<ApprovalRecord> {
    const row = await this.approvals.get(approvalId);
    if (!row) throw new OsError("not_found", `approval ${approvalId} not found`);
    if (row.status === "expired") {
      throw new OsError("approval_expired", `approval ${approvalId} already expired`);
    }
    if (row.status === "approved" || row.status === "rejected") {
      throw new OsError("bad_request", `approval ${approvalId} already decided (${row.status}) — decisions are one-time`);
    }
    if (this.isPastWindow(row)) {
      await this.markExpired(row);
      throw new OsError("approval_expired", `approval ${approvalId} window elapsed before decision — re-request`);
    }
    const at = this.clock.iso();
    const saved = await this.approvals.update(approvalId, (current) => {
      if (current.status !== "pending") return current; // raced: left untouched, detected below
      return { ...current, status: decision, decidedAt: at, decidedBy: actor };
    });
    if (!saved) throw new OsError("not_found", `approval ${approvalId} vanished mid-decision`);
    if (saved.status !== decision) {
      throw new OsError("bad_request", `approval ${approvalId} decision raced — already ${saved.status}`);
    }
    return saved;
  }

  /**
   * Scheduler sweep: flip every stale row — pending OR still-unconsumed
   * approved — whose window has elapsed to 'expired'. Returns exactly the
   * rows it expired so the scheduler can audit the sweep.
   */
  async expire(): Promise<ApprovalRecord[]> {
    const open = await this.approvals.find({ where: { status: "pending" } });
    const granted = await this.approvals.find({ where: { status: "approved" } });
    const expired: ApprovalRecord[] = [];
    for (const row of [...open, ...granted]) {
      if (!this.isPastWindow(row)) continue;
      const updated = await this.approvals.update(row.id, (current) =>
        (current.status === "pending" || current.status === "approved") && this.isPastWindow(current)
          ? { ...current, status: "expired" }
          : current,
      );
      if (updated && updated.status === "expired") expired.push(updated);
    }
    return expired;
  }

  /**
   * THE binding check at execution time. The approval must be approved, not
   * already consumed, inside its window, and the live argsHash must EXACTLY
   * equal the approved hash — otherwise the approval is void. On success
   * the consumption is recorded durably (audit row 'approval.consumed',
   * actor 'agent' — the agent is the one spending the user's grant) and
   * memoized in memory. The returned record still reads status 'approved':
   * the consume marker is the audit row, because ApprovalStatus has no
   * 'consumed' member and shared.ts is frozen.
   */
  async consumeForExecution(approvalId: string, argsHash: string): Promise<ApprovalRecord> {
    const row = await this.approvals.get(approvalId);
    if (!row) throw new OsError("not_found", `approval ${approvalId} not found`);
    if (await this.isConsumed(approvalId)) {
      throw new OsError("approval_expired", `approval ${approvalId} already consumed — approvals bind exactly one execution`);
    }
    if (row.status === "pending") {
      throw new OsError("bad_request", `approval ${approvalId} is still pending a decision`);
    }
    if (row.status === "rejected") {
      throw new OsError("bad_request", `approval ${approvalId} was rejected — execution refused`);
    }
    if (row.status === "expired") {
      throw new OsError("approval_expired", `approval ${approvalId} expired before execution`);
    }
    if (this.isPastWindow(row)) {
      await this.markExpired(row);
      throw new OsError("approval_expired", `approval ${approvalId} window elapsed — re-request before executing`);
    }
    if (row.argsHash !== argsHash) {
      throw new OsError("approval_mismatch", `args hash differs from the approved arguments — approval ${approvalId} is void`, {
        tool: row.tool,
      });
    }
    this.consumed.add(approvalId);
    const entry: AuditEntry = {
      id: newId.auditId(),
      userId: row.userId,
      space: row.space,
      actor: "agent",
      action: AUDIT_ACTION_APPROVAL_CONSUMED,
      objectRef: approvalId,
      result: "ok",
      createdAt: this.clock.iso(),
    };
    await this.audit.put(entry);
    return row;
  }

  /**
   * True when this approval has already been consumed — in-memory set OR an
   * 'approval.consumed' audit row (the durable marker, so a restarted
   * process still refuses second consumptions). Hits are memoized.
   */
  async isConsumed(approvalId: string): Promise<boolean> {
    if (this.consumed.has(approvalId)) return true;
    const rows = await this.audit.find({
      where: { action: AUDIT_ACTION_APPROVAL_CONSUMED, objectRef: approvalId },
      limit: 1,
    });
    if (rows.length > 0) {
      this.consumed.add(approvalId);
      return true;
    }
    return false;
  }

  /**
   * Cold-start rehydration: preload the consumed set from the audit table
   * so the lifecycle refuses repeat consumptions without re-scanning audit
   * per call. Returns how many consumed ids were loaded.
   */
  async rehydrateConsumed(): Promise<number> {
    const rows = await this.audit.find({ where: { action: AUDIT_ACTION_APPROVAL_CONSUMED } });
    for (const row of rows) this.consumed.add(row.objectRef);
    return rows.length;
  }

  /** The approvals inbox: pending requests, oldest first. */
  async findPending(): Promise<ApprovalRecord[]> {
    return this.approvals.find({
      where: { status: "pending" },
      orderBy: { field: "createdAt", order: "asc" },
    });
  }

  /** Recent approvals for the inbox history, newest first (default 50). */
  async list(limit = 50): Promise<ApprovalRecord[]> {
    return this.approvals.find({
      orderBy: { field: "createdAt", order: "desc" },
      limit: Math.max(1, limit),
    });
  }

  /** True when the row's window is over (junk expiresAt fails closed). */
  private isPastWindow(row: ApprovalRecord): boolean {
    const expMs = parseIsoMs(row.expiresAt);
    return expMs === null || this.clock.epochMs() > expMs;
  }

  /** Flip a pending/approved row past its window to 'expired' (idempotent). */
  private async markExpired(row: ApprovalRecord): Promise<void> {
    await this.approvals.update(row.id, (current) =>
      (current.status === "pending" || current.status === "approved") && this.isPastWindow(current)
        ? { ...current, status: "expired" }
        : current,
    );
  }
}
