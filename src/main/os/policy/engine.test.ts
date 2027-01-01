/**
 * PolicyEngine tests — the decision table: default deny, allow tiers,
 * approval strengths, untrusted-provenance escalation (notify→confirm,
 * confirm→unlock, unlock→never), never-level refusal, the trusted-ledger
 * non-escalation, and the wall guard between spaces.
 */

import { describe, expect, it } from "vitest";
import { fixedClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { WallViolationError } from "@/main/os/kernel/errors";
import type { Space } from "@/main/os/kernel/space";
import type { SpaceContext } from "@/main/os/kernel/space";
import type { SpaceStore, SpaceTable, TableQuery } from "@/main/os/storage/types";
import type { TableName } from "@/main/os/schemas/shared";
import type { ApprovalRecord } from "@/main/os/schemas/shared";
import {
  DESK_POLICY_SEED,
  HOME_POLICY_SEED,
  PolicyEngine,
  agentLedger,
  buildApprovalDraft,
  userLedger,
} from "@/main/os/policy";
import type { PolicyCheckInput, ProvenanceTag } from "./types";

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

const clock: Clock = fixedClock("2025-06-01T08:00:00Z");
const store = await openTestStore("home");
const deskStore = await openTestStore("desk");
const engine = new PolicyEngine({ table: HOME_POLICY_SEED, store, clock });
const deskEngine = new PolicyEngine({ table: DESK_POLICY_SEED, store: deskStore, clock });

const userTags = userLedger("usr_msg_home_1", clock);
const webTags: readonly ProvenanceTag[] = [
  { origin: "web", ref: "https://example.com/briefing", at: clock.iso() },
];
const emailTags: readonly ProvenanceTag[] = [{ origin: "email", ref: "eml_1234", at: clock.iso() }];

function check(tool: string, provenance: readonly ProvenanceTag[], externalSideEffect: boolean): PolicyCheckInput {
  return { tool, space: "home", args: {}, provenance, externalSideEffect };
}

/* ------------------------------------------------------------------ */
/* The decision table                                                  */
/* ------------------------------------------------------------------ */

describe("PolicyEngine.check", () => {
  it("denies unknown tools (default deny)", () => {
    const d = engine.check(check("telepathy_beam", userTags, false));
    expect(d.verdict).toBe("deny");
    if (d.verdict === "deny") {
      expect(d.reason).toContain("unknown tool");
      expect(d.level).toBe("never");
    }
  });

  it("allows free and notify levels without interaction", () => {
    expect(engine.check(check("trip_option_draft", userTags, false))).toEqual({ verdict: "allow", level: "free" });
    expect(engine.check(check("journal_entry_write", userTags, false))).toEqual({ verdict: "allow", level: "notify" });
  });

  it("confirm / unlock produce approve decisions with the right strength", () => {
    const confirmDecision = engine.check(check("message_send", userTags, true));
    expect(confirmDecision).toMatchObject({ verdict: "approve", strength: "single", escalated: false });
    const unlockDecision = engine.check(check("payment_initiate", userTags, true));
    expect(unlockDecision).toMatchObject({ verdict: "approve", strength: "with_unlock", escalated: false });
    if (confirmDecision.verdict === "approve") {
      expect(confirmDecision.reason).toContain("message_send");
      expect(confirmDecision.reason).toContain("user confirmation required");
    }
  });

  it("escalates confirm → unlock when untrusted provenance rides an external action", () => {
    const d = engine.check(check("message_send", webTags, true));
    expect(d).toMatchObject({ verdict: "approve", strength: "with_unlock", escalated: true });
    if (d.verdict === "approve") expect(d.reason).toMatch(/untrusted provenance/i);
  });

  it("escalates from the tool's own externalSideEffect row even when the call reports none", () => {
    const d = engine.check(check("message_send", emailTags, false));
    expect(d).toMatchObject({ verdict: "approve", strength: "with_unlock", escalated: true });
  });

  it("escalates notify → confirm on untrusted + external", () => {
    const d = engine.check(check("journal_entry_write", emailTags, true));
    expect(d).toMatchObject({ verdict: "approve", strength: "single", escalated: true });
    if (d.verdict === "approve") expect(d.reason).toMatch(/notify escalated to confirm/);
  });

  it("escalates free → notify (still an allow) under untrusted + external", () => {
    expect(engine.check(check("trip_option_draft", webTags, true))).toEqual({ verdict: "allow", level: "notify" });
  });

  it("refuses unlock-level actions outright when fed untrusted content (unlock → never)", () => {
    const d = engine.check(check("payment_initiate", webTags, true));
    expect(d.verdict).toBe("deny");
    if (d.verdict === "deny") expect(d.reason).toMatch(/untrusted provenance/i);
  });

  it("never-level tools always deny", () => {
    for (const tool of ["self_permission_edit", "audit_log_edit"]) {
      const d = deskEngine.check({
        tool,
        space: "desk",
        args: {},
        provenance: userLedger("usr_msg_desk_1", clock),
        externalSideEffect: false,
      });
      expect(d.verdict).toBe("deny");
      if (d.verdict === "deny") expect(d.reason).toContain("never");
    }
  });

  it("a trusted (user / agent) ledger never escalates", () => {
    const trusted = [...userTags, ...agentLedger("agent_reply_1", clock)];
    const d = engine.check(check("message_send", trusted, true));
    expect(d).toMatchObject({ verdict: "approve", strength: "single", escalated: false });
  });

  it("refuses checks from the other space (wall)", () => {
    expect(() =>
      engine.check({ tool: "message_send", space: "desk", args: {}, provenance: userTags, externalSideEffect: true }),
    ).toThrowError(WallViolationError);
  });

  it("levelOf defaults to never for unregistered tools", () => {
    expect(engine.levelOf("payment_initiate")).toBe("unlock");
    expect(engine.levelOf("not_a_tool")).toBe("never");
    expect(engine.policyFor("message_send")).toEqual({
      level: "confirm",
      reversible: false,
      externalSideEffect: true,
    });
    expect(engine.policyFor("not_a_tool")).toBeNull();
  });

  it("allowedTools lists registered tools but never 'never' rows", () => {
    const names = deskEngine.allowedTools();
    expect(names).toContain("email_send");
    expect(names).toContain("deploy_or_sign");
    expect(names).not.toContain("self_permission_edit");
    expect(names).not.toContain("audit_log_edit");
    expect(new Set(names).size).toBe(names.length);
  });

  it("exposes an approval lifecycle bound to the same store", async () => {
    const ctx: SpaceContext = { space: "home", userId: "usr_policy_wiring", sessionId: "ses_1", traceId: "trc_1" };
    const draft = buildApprovalDraft({
      tool: "message_send",
      args: { to: "eml_1", n: 1 },
      preview: {
        headline: "Send one message",
        recipient: "eml_1",
        amountOrCount: "1 message",
        reversible: false,
        dataDestination: "email",
      },
      reason: "engine wiring test",
      strength: "single",
    });
    const record = await engine.approvals.create(draft, ctx);
    expect(record.status).toBe("pending");
    const pending = await engine.approvals.findPending();
    expect(pending.some((p) => p.id === record.id)).toBe(true);
    const persisted = await store.table<ApprovalRecord>("approvals").get(record.id);
    expect(persisted?.space).toBe("home");
  });
});
