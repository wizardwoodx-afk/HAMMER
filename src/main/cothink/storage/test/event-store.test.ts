import { describe, expect, it, beforeEach } from "vitest";
import { nowIso } from "@co-think/contracts";
import { openDatabase, expectedSchemaVersion, runMigrations, SqliteEventStore, RunRepository, PlanVersionRepository, type SqliteDatabase } from "@co-think/storage";

let db: SqliteDatabase;
let store: SqliteEventStore;
let runs: RunRepository;
let plans: PlanVersionRepository;

beforeEach(() => {
  db = openDatabase({ path: ":memory:", synchronous: "OFF" });
  runMigrations(db, nowIso());
  store = new SqliteEventStore(db);
  runs = new RunRepository(db);
  plans = new PlanVersionRepository(db);
  runs.create({
    id: "run-1",
    title: "Test run",
    goal: "test goal",
    status: "created",
    createdAt: nowIso(),
    updatedAt: nowIso(),
    modelConfigRef: null,
    contractVersion: 0,
    generation: 1,
    budget: { maxToolCalls: 10, maxModelCalls: 10, maxWallTimeSeconds: 600, maxOutputBytes: 1000, maxCostMicros: null },
  });
});

describe("event store", () => {
  it("appends with gap-free sequences and replays in order", () => {
    store.append("run-1", "run.created", { title: "t", goal: "g", budget: { maxToolCalls: 1, maxModelCalls: 1, maxWallTimeSeconds: 1, maxOutputBytes: 1, maxCostMicros: null } }, nowIso());
    store.append("run-1", "user.message", { text: "hello", attachments: [] }, nowIso());
    const all = store.readAll("run-1");
    expect(all.map((event) => event.seq)).toEqual([0, 1]);
    expect(store.latestSeq("run-1")).toBe(1);
  });

  it("rejects invalid payloads against contract schemas", () => {
    expect(() => store.appendUnsafe("run-1", "user.message", { wrong: "shape" }, nowIso())).toThrow();
  });

  it("rejects appends for unknown runs", () => {
    expect(() => store.appendUnsafe("run-none", "user.message", { text: "x", attachments: [] }, nowIso())).toThrow();
  });

  it("detects corruption gaps on replay", () => {
    store.append("run-1", "user.message", { text: "a", attachments: [] }, nowIso());
    store.append("run-1", "user.message", { text: "b", attachments: [] }, nowIso());
    expect(() => store.assertNoGaps("run-1")).not.toThrow();
    db.prepare(`DELETE FROM run_events WHERE run_id = ? AND seq = 0`).run("run-1");
    expect(() => store.assertNoGaps("run-1")).toThrow();
  });

  it("indexes events into FTS and searches safely", () => {
    store.append("run-1", "user.message", { text: "quarterly invoice totals discussion", attachments: [] }, nowIso());
    store.append("run-1", "user.message", { text: "weather is nice", attachments: [] }, nowIso());
    const hits = store.searchEvents("invoice totals", 10);
    expect(hits.length).toBe(1);
    // FTS syntax injection must not throw or escape the query
    const weird = store.searchEvents('"; DROP TABLE run_events; --', 10);
    expect(Array.isArray(weird)).toBe(true);
  });

  it("cursors with read(afterSeq, limit)", () => {
    for (let i = 0; i < 5; i += 1) {
      store.append("run-1", "user.message", { text: `msg ${i}`, attachments: [] }, nowIso());
    }
    const page = store.read("run-1", 2, 2);
    expect(page.map((event) => event.seq)).toEqual([3, 4]);
  });

  it("updates the projection transactionally with the append", () => {
    runs.updateStatus("run-1", "planning", nowIso());
    store.append("run-1", "run.status-changed", { from: "created", to: "planning" }, nowIso());
    const projection = db.prepare(`SELECT * FROM run_projection WHERE run_id = ?`).get("run-1") as Record<string, unknown>;
    expect(Number(projection["event_count"])).toBe(1);
    expect(String(projection["status"])).toBe("planning");
  });
});

describe("repositories", () => {
  it("round-trips run records through strict schemas", () => {
    const record = runs.get("run-1");
    expect(record).not.toBeNull();
    expect(record?.budget.maxToolCalls).toBe(10);
    runs.updateStatus("run-1", "planning", nowIso());
    expect(runs.get("run-1")?.status).toBe("planning");
  });

  it("plan versions keep revision uniqueness", () => {
    const plan = {
      schemaVersion: 2,
      goal: "g",
      assumptions: [],
      questionsForUser: [],
      workspaceScopes: ["/tmp"],
      steps: [
        {
          id: "only",
          title: "Only step",
          objective: "do the thing",
          dependsOn: [],
          optional: false,
          allowedTools: ["fs.read"],
          expectedOutputs: ["x"],
          verification: ["y"],
          risk: "read" as const,
        },
      ],
      completionCriteria: [{ kind: "human-review" as const, prompt: "ok?" }],
      limits: { maxToolCalls: 5, maxModelCalls: 5, maxWallTimeSeconds: 60 },
    };
    plans.insert("run-1", 0, plan, { revision: 0, createdAt: nowIso(), createdBy: "model", replacesRevision: null, changeSummary: "initial" }, nowIso());
    plans.insert("run-1", 1, plan, { revision: 1, createdAt: nowIso(), createdBy: "model", replacesRevision: 0, changeSummary: "revised" }, nowIso());
    expect(plans.latestRevisionNumber("run-1")).toBe(1);
    expect(plans.getLatest("run-1")?.revision).toBe(1);
    expect(() =>
      plans.insert("run-1", 1, plan, { revision: 1, createdAt: nowIso(), createdBy: "model", replacesRevision: null, changeSummary: "dup" }, nowIso()),
    ).toThrow();
  });
});

describe("migrations", () => {
  it("are idempotent and report the current version", () => {
    const result = runMigrations(db, nowIso());
    expect(result.alreadyCurrent).toBe(true);
    expect(result.finalVersion).toBe(expectedSchemaVersion());
  });
});
