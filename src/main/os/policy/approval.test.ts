/**
 * ApprovalLifecycle tests — the one-time contract: create → decide → consume
 * happy path, args-hash binding (approval_mismatch on drift), one-shot
 * decisions, expiry sweep, one-shot consumption, cold-start rehydration
 * from the audit trail, and the approvals inbox queries.
 */

import { describe, expect, it } from "vitest";
import { fixedClock, parseIsoMs } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import type { Space } from "@/main/os/kernel/space";
import type { SpaceContext } from "@/main/os/kernel/space";
import type { SpaceStore, SpaceTable, TableQuery } from "@/main/os/storage/types";
import type { TableName } from "@/main/os/schemas/shared";
import type { ApprovalRecord, AuditEntry } from "@/main/os/schemas/shared";
import { ApprovalLifecycle, buildApprovalDraft, canonicalJson, hashArgs } from "@/main/os/policy";
import type { ApprovalPreviewData, ApprovalRequestDraft } from "./types";

/* ------------------------------------------------------------------ */
/* Storage fallback: the storage module lands in parallel. Prefer its   */
/* testStore('@/main/os/storage') when present; otherwise a minimal local   */
/* in-memory fake of SpaceStore + SpaceTable (typed to the contract).   */
/* ------------------------------------------------------------------ */

function fakeTable<R extends { id: string }>(name: TableName, space: Space, rows: Map<string, R>): SpaceTable<R> {
  const matches = (row: R, where?: Record<string, unknown>): boolean =>
    !where || Object.entries(where).every(([k, v]) => (row as unknown as Record<string, unknown>)[k] === v);
  const list = (): R[] => [...rows.values()];
  let lastWriteAt: string | null = null;
  const note = (): void => {
    lastWriteAt = new Date().toISOString();
  };
  return {
    table: name,
    space,
    async get(id) {
      return rows.get(id) ?? null;
    },
    async put(row) {
      rows.set(row.id, row);
      note();
    },
    async delete(id) {
      return rows.delete(id);
    },
    async count(where) {
      return list().filter((r) => matches(r, where)).length;
    },
    async find(query: TableQuery) {
      let out = list().filter((r) => matches(r, query.where));
      if (query.orderBy) {
        const { field, order } = query.orderBy;
        out = [...out].sort((a, b) => {
          const av = (a as unknown as Record<string, unknown>)[field] as string | null;
          const bv = (b as unknown as Record<string, unknown>)[field] as string | null;
          const cmp = av === bv ? 0 : av !== null && bv !== null && av > bv ? 1 : -1;
          return order === "asc" ? cmp : -cmp;
        });
      }
      const offset = query.offset ?? 0;
      const limit = query.limit ?? out.length - offset;
      return out.slice(offset, offset + limit);
    },
    async first(where) {
      return list().find((r) => matches(r, where)) ?? null;
    },
    async update(id, fn) {
      const row = rows.get(id);
      if (!row) return null;
      const next = fn(row);
      if (next === null) {
        rows.delete(id);
        return null;
      }
      rows.set(next.id, next);
      note();
      return next;
    },
    async all() {
      return list();
    },
    async stats() {
      return { table: name, rows: rows.size, bytesOnDisk: rows.size * 96, lastWriteAt };
    },
  };
}

function fakeStore(space: Space): SpaceStore {
  const rowsByTable = new Map<TableName, Map<string, { id: string }>>();
  return {
    space,
    root: `.data/os-test-policy/${space}`,
    table<R extends { id: string }>(name: TableName): SpaceTable<R> {
      let rows = rowsByTable.get(name);
      if (!rows) {
        rows = new Map();
        rowsByTable.set(name, rows);
      }
      return fakeTable<R>(name, space, rows as unknown as Map<string, R>);
    },
    async flush() {
      /* in-memory: nothing to fsync */
    },
    async exportEnvelope() {
      return JSON.stringify([...rowsByTable.entries()].map(([t, rows]) => [t, [...rows.values()]]));
    },
    async destroy() {
      rowsByTable.clear();
    },
    async stats() {
      return [...rowsByTable.keys()].map((table) => ({
        table,
        rows: rowsByTable.get(table)?.size ?? 0,
        bytesOnDisk: 96,
        lastWriteAt: null,
      }));
    },
  };
}

/** Prefer the real in-memory driver via @/main/os/storage's testStore; fall back to the local fake when that module has not landed yet. */
async function openTestStore(space: Space): Promise<SpaceStore> {
  try {
    const specifier = "@/main/os/storage";
    const mod = (await import(specifier)) as { testStore?: unknown };
    if (typeof mod.testStore === "function") {
      const made = (mod.testStore as (s: Space) => SpaceStore | Promise<SpaceStore>)(space);
      return made instanceof Promise ? await made : made;
    }
  } catch {
    /* storage module absent (parallel build) — use the local fake */
  }
  return fakeStore(space);
}

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const clock = fixedClock("2025-06-01T09:00:00Z") as Clock & { advance(ms: number): void };
const store = await openTestStore("home");
const ctx: SpaceContext = { space: "home", userId: "usr_approvals", sessionId: "ses_1", traceId: "trc_1" };

const preview: ApprovalPreviewData = {
  headline: "Send a message to the recipient",
  recipient: "eml_1",
  amountOrCount: "1 message",
  reversible: false,
  dataDestination: "email",
};

function draftFor(args: unknown): ApprovalRequestDraft {
  return buildApprovalDraft({ tool: "message_send", args, preview, reason: "send a message", strength: "single" });
}

/* ------------------------------------------------------------------ */
/* The lifecycle                                                       */
/* ------------------------------------------------------------------ */

describe("ApprovalLifecycle", () => {
  it("create → decide → consume happy path", async () => {
    const life = new ApprovalLifecycle({ store, clock, ttlMs: 900_000 });
    const args = { to: "eml_1", body: "see you tomorrow", when: "2025-06-02" };
    const draft = draftFor(args);
    const record = await life.create(draft, ctx);
    expect(record.status).toBe("pending");
    expect(record.argsHash).toBe(hashArgs(args));
    expect(record.previewJson).toBe(canonicalJson(preview));
    expect(record.taskId).toBeNull();
    expect(record.userId).toBe(ctx.userId);
    expect(parseIsoMs(record.expiresAt)! - parseIsoMs(record.createdAt)!).toBe(900_000);

    const decided = await life.decide(record.id, "approved", "user");
    expect(decided.status).toBe("approved");
    expect(decided.decidedBy).toBe("user");
    expect(decided.decidedAt).toBe(clock.iso());

    const consumed = await life.consumeForExecution(record.id, draft.argsHash);
    expect(consumed.id).toBe(record.id);
    await expect(life.isConsumed(record.id)).resolves.toBe(true);

    // The approval row keeps status 'approved'; the durable consume marker is the audit row.
    const persisted = await store.table<ApprovalRecord>("approvals").get(record.id);
    expect(persisted?.status).toBe("approved");
    const auditRows = await store.table<AuditEntry>("audit").find({ where: { action: "approval.consumed" } });
    expect(auditRows.some((r) => r.objectRef === record.id)).toBe(true);
  });

  it("defaults the TTL to the OS config's 15 minutes", async () => {
    const life = new ApprovalLifecycle({ store, clock });
    const record = await life.create(draftFor({ ttl: "default" }), ctx);
    expect(parseIsoMs(record.expiresAt)! - parseIsoMs(record.createdAt)!).toBe(15 * 60_000);
  });

  it("refuses consume when the args hash differs (approval_mismatch)", async () => {
    const life = new ApprovalLifecycle({ store, clock, ttlMs: 900_000 });
    const record = await life.create(draftFor({ a: 1 }), ctx);
    await life.decide(record.id, "approved", "user");
    await expect(life.consumeForExecution(record.id, hashArgs({ a: 2 }))).rejects.toMatchObject({
      code: "approval_mismatch",
    });
    // A failed binding check must NOT burn the approval: the correct hash still consumes.
    await expect(life.consumeForExecution(record.id, hashArgs({ a: 1 }))).resolves.toMatchObject({ id: record.id });
  });

  it("refuses a second decision (decisions are one-time)", async () => {
    const life = new ApprovalLifecycle({ store, clock, ttlMs: 900_000 });
    const record = await life.create(draftFor({ b: 1 }), ctx);
    await life.decide(record.id, "approved", "user");
    await expect(life.decide(record.id, "rejected", "user")).rejects.toMatchObject({ code: "bad_request" });
    const row = await life.get(record.id);
    expect(row?.status).toBe("approved");
  });

  it("a rejected approval can never be consumed", async () => {
    const life = new ApprovalLifecycle({ store, clock, ttlMs: 900_000 });
    const record = await life.create(draftFor({ y: 2 }), ctx);
    await life.decide(record.id, "rejected", "user");
    await expect(life.consumeForExecution(record.id, hashArgs({ y: 2 }))).rejects.toMatchObject({
      code: "bad_request",
    });
    await expect(life.isConsumed(record.id)).resolves.toBe(false);
  });

  it("expiry sweep flips stale pending approvals to expired", async () => {
    const life = new ApprovalLifecycle({ store, clock, ttlMs: 100 });
    const record = await life.create(draftFor({ z: 1 }), ctx);
    clock.advance(250);
    const expired = await life.expire();
    expect(expired.map((r) => r.id)).toContain(record.id);
    const after = await life.get(record.id);
    expect(after?.status).toBe("expired");
    await expect(life.decide(record.id, "approved", "user")).rejects.toMatchObject({ code: "approval_expired" });
    await expect(life.consumeForExecution(record.id, hashArgs({ z: 1 }))).rejects.toMatchObject({
      code: "approval_expired",
    });
  });

  it("an approved but stale approval is swept and refused at consume", async () => {
    const life = new ApprovalLifecycle({ store, clock, ttlMs: 100 });
    const record = await life.create(draftFor({ q: 1 }), ctx);
    await life.decide(record.id, "approved", "user");
    clock.advance(250);
    await life.expire();
    const after = await life.get(record.id);
    expect(after?.status).toBe("expired");
    await expect(life.consumeForExecution(record.id, hashArgs({ q: 1 }))).rejects.toMatchObject({
      code: "approval_expired",
    });
  });

  it("a consumed approval cannot be consumed again (one-time)", async () => {
    const life = new ApprovalLifecycle({ store, clock, ttlMs: 900_000 });
    const record = await life.create(draftFor({ n: 1 }), ctx);
    await life.decide(record.id, "approved", "user");
    await life.consumeForExecution(record.id, hashArgs({ n: 1 }));
    let code: string | null = null;
    try {
      await life.consumeForExecution(record.id, hashArgs({ n: 1 }));
    } catch (error) {
      code = (error as { code?: string }).code ?? "unknown";
      expect((error as Error).message).toMatch(/already consumed/);
    }
    expect(code).toBe("approval_expired");
  });

  it("a cold-started lifecycle still refuses consumed approvals (audit scan)", async () => {
    const life = new ApprovalLifecycle({ store, clock, ttlMs: 900_000 });
    const record = await life.create(draftFor({ c: 1 }), ctx);
    await life.decide(record.id, "approved", "user");
    await life.consumeForExecution(record.id, hashArgs({ c: 1 }));

    const cold = new ApprovalLifecycle({ store, clock, ttlMs: 900_000 });
    await expect(cold.isConsumed(record.id)).resolves.toBe(true); // audit-based, no in-memory set
    await expect(cold.consumeForExecution(record.id, hashArgs({ c: 1 }))).rejects.toMatchObject({
      code: "approval_expired",
    });
    expect(await cold.rehydrateConsumed()).toBeGreaterThanOrEqual(1);
  });

  it("findPending and list serve the approvals inbox", async () => {
    const life = new ApprovalLifecycle({ store, clock, ttlMs: 900_000 });
    const a = await life.create(draftFor({ inbox: 1 }), ctx);
    const b = await life.create({ ...draftFor({ inbox: 2 }), taskId: "tsk_inbox" }, ctx);
    const pending = await life.findPending();
    expect(pending.map((r) => r.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(pending.every((r) => r.status === "pending")).toBe(true);

    await life.decide(a.id, "approved", "user");
    const stillPending = await life.findPending();
    expect(stillPending.map((r) => r.id)).not.toContain(a.id);

    const recent = await life.list(10);
    expect(recent.length).toBeGreaterThanOrEqual(2);
    expect(recent[0].createdAt >= recent[recent.length - 1].createdAt).toBe(true); // newest first
    const bRow = recent.find((r) => r.id === b.id);
    expect(bRow?.taskId).toBe("tsk_inbox");
  });

  it("refuses junk drafts and cross-space creates", async () => {
    const life = new ApprovalLifecycle({ store, clock, ttlMs: 900_000 });
    const badHash = { ...draftFor({ bad: 1 }), argsHash: "not-a-hash" };
    await expect(life.create(badHash, ctx)).rejects.toMatchObject({ code: "schema_invalid" });
    const wrongSpace: SpaceContext = { ...ctx, space: "desk" };
    await expect(life.create(draftFor({ bad: 2 }), wrongSpace)).rejects.toMatchObject({ code: "wall_violation" });
  });
});

describe("canonicalJson", () => {
  it("is key-order stable and hash-equal for structurally equal args", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] })).toBe(canonicalJson({ a: [2, { c: 3, d: 4 }], b: 1 }));
    expect(hashArgs({ x: "y" })).toBe(hashArgs({ x: "y" }));
    expect(hashArgs({ x: "y" })).not.toBe(hashArgs({ x: "z" }));
    expect(canonicalJson({ u: undefined, n: null })).toBe('{"n":null}');
    expect(canonicalJson([1, null])).toBe("[1,null]");
  });
});
