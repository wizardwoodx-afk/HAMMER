import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildEngine, startupEngine, type Engine, type EngineOptions } from "@co-think/agent-core";
import { FakeAdapter, InMemorySecretsResolver } from "@co-think/providers";
import { TEST_MODEL_CONFIG, sleep } from "@co-think/testkit";
import { nowIso, type PlanGeneration } from "@co-think/contracts";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function plan(goal = "Create a note"): PlanGeneration {
  return {
    goal,
    assumptions: [],
    questionsForUser: [],
    workspaceScopes: [],
    steps: [
      { id: "read", title: "Read", objective: "Read input", dependsOn: [], optional: false, allowedTools: ["fs.read"], expectedOutputs: ["input"], verification: ["read"], risk: "read" },
      { id: "write", title: "Write", objective: "Create note", dependsOn: ["read"], optional: false, allowedTools: ["fs.create"], expectedOutputs: ["note"], verification: ["note exists"], risk: "reversible-write" },
    ],
    completionCriteria: ["The note exists in the granted workspace"],
    limits: { maxToolCalls: 10, maxModelCalls: 10, maxWallTimeSeconds: 120 },
  };
}

function environment(dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cothink-fix-db-")), "engine.db")): { engine: Engine; workspace: string; dbPath: string } {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cothink-fix-ws-"));
  roots.push(workspace, path.dirname(dbPath));
  fs.writeFileSync(path.join(workspace, "input.txt"), "input");
  const options: EngineOptions = {
    dbOptions: { path: dbPath, synchronous: "OFF" },
    appVersion: "test",
    modelConfig: () => TEST_MODEL_CONFIG,
    secrets: new InMemorySecretsResolver(),
  };
  const engine = buildEngine(options);
  startupEngine(engine);
  engine.grants.add({ path: workspace, label: "workspace", operations: ["read", "list", "search", "create", "edit", "move"] });
  engine.gateway.registerOverride("fake", new FakeAdapter({
    scriptedPlan: plan(),
    scriptedProposals: [
      { stepId: "read", proposal: { kind: "tool_call", toolId: "fs.read", args: { path: path.join(workspace, "input.txt") }, rationale: "read input" } },
      { stepId: "read", proposal: { kind: "complete", summary: "read done", artifactIds: [], actionsNotTaken: [] } },
      { stepId: "write", proposal: { kind: "tool_call", toolId: "fs.create", args: { path: path.join(workspace, "note.txt"), content: "durable note" }, rationale: "create note" } },
      { stepId: "write", proposal: { kind: "complete", summary: "write done", artifactIds: [], actionsNotTaken: [] } },
    ],
  }));
  return { engine, workspace, dbPath };
}

function close(engine: Engine): void {
  engine.lock.release();
  engine.db.close();
}

async function waitFor(engine: Engine, runId: string, status: string, timeout = 4000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (engine.runs.get(runId)?.status === status) return;
    await sleep(10);
  }
  const failure = engine.events.read(runId, 0, 500).find((event) => event.type === "run.failed");
  throw new Error(`run did not reach ${status}; actual ${engine.runs.get(runId)?.status}; failure ${JSON.stringify(failure?.payload)}; events ${JSON.stringify(engine.events.read(runId, 0, 500).slice(-6))}`);
}

async function start(engine: Engine, generation = plan()): Promise<string> {
  const run = engine.coordinator.createRun(generation.goal);
  await engine.coordinator.startFromPlan(run.id, generation, "regression");
  engine.coordinator.approvePlan(run.id, 0);
  return run.id;
}

describe("Home backend remediation", () => {
  it("C-04/M-06: restart at approval does not repeat a verified step and emits only real artifact ids", async () => {
    const first = environment();
    const runId = await start(first.engine);
    await waitFor(first.engine, runId, "awaiting-action-approval");
    expect(first.engine.invocations.listForRun(runId).map((entry) => entry.stepId)).toEqual(["read"]);
    close(first.engine);

    const second = environment(first.dbPath);
    try {
      const approval = second.engine.approvalBroker.pending(nowIso()).find((entry) => entry.runId === runId)!;
      await second.engine.coordinator.approveAction(approval.id);
      await waitFor(second.engine, runId, "completed");
      expect(second.engine.invocations.listForRun(runId).map((entry) => entry.stepId)).toEqual(["read", "write"]);
      const artifactEvents = second.engine.events.read(runId, 0, 500).filter((event) => event.type === "artifact.registered");
      expect(artifactEvents).toHaveLength(1);
      expect(artifactEvents[0]!.payload.artifactId).not.toBe("pending");
    } finally {
      close(second.engine);
    }
  });

  it("C-05: a concrete file completion criterion reaches completed", async () => {
    const handle = environment();
    try {
      const runId = await start(handle.engine);
      await waitFor(handle.engine, runId, "awaiting-action-approval");
      await handle.engine.coordinator.approveAction(handle.engine.approvalBroker.pending(nowIso())[0]!.id);
      await waitFor(handle.engine, runId, "completed");
      const result = handle.engine.events.read(runId, 0, 500).find((event) => event.type === "verification.result");
      expect(result?.payload.passed).toBe(true);
      expect(result?.payload.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "file-exists", passed: true })]));
    } finally {
      close(handle.engine);
    }
  });

  it("H-10: approval expiry denies the action and continues the run", async () => {
    const handle = environment();
    try {
      const runId = await start(handle.engine);
      await waitFor(handle.engine, runId, "awaiting-action-approval");
      const approval = handle.engine.approvalBroker.pending(nowIso())[0]!;
      handle.engine.db.prepare("UPDATE approvals SET expires_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", approval.id);
      expect(handle.engine.approvalBroker.pending(nowIso())).toEqual([]);
      await waitFor(handle.engine, runId, "partial");
      expect(handle.engine.actions.get(approval.actionId)?.status).toBe("denied");
      expect(handle.engine.approvals.get(approval.id)?.decision).toBe("expired");
      expect(handle.engine.events.read(runId, 0, 500).some((event) => event.type === "approval.expired")).toBe(true);
    } finally {
      close(handle.engine);
    }
  });

  it("H-11: resolving an interrupted action reaches ready and can resume without replay", async () => {
    const first = environment();
    const runId = await start(first.engine);
    await waitFor(first.engine, runId, "awaiting-action-approval");
    const approval = first.engine.approvalBroker.pending(nowIso())[0]!;
    const action = first.engine.actions.get(approval.actionId)!;
    fs.writeFileSync(path.join(first.workspace, "note.txt"), "durable note");
    first.engine.runs.updateStatus(runId, "interrupted", nowIso());
    first.engine.actions.updateStatus(action.actionId, "executing", nowIso());
    first.engine.invocations.start({ id: "inv-interrupted", runId, stepId: action.stepId, actionId: action.actionId, toolId: action.toolId, inputDigest: action.digest, idempotencyKey: action.idempotencyKey, attempt: 1, at: nowIso() });
    close(first.engine);

    const second = environment(first.dbPath);
    try {
      expect(second.engine.runs.get(runId)?.status).toBe("interrupted");
      expect(second.engine.cards.listOpen()).toHaveLength(1);
      second.engine.coordinator.resolveRecovery(action.actionId, "reconcile");
      expect(second.engine.runs.get(runId)?.status).toBe("ready");
      second.engine.coordinator.resume(runId);
      await waitFor(second.engine, runId, "completed");
      expect(second.engine.invocations.listForRun(runId).filter((entry) => entry.stepId === "write")).toHaveLength(0);
    } finally {
      close(second.engine);
    }
  });

  it("M-04: a planning failure durably fails the run", async () => {
    const handle = environment();
    try {
      vi.spyOn(handle.engine.gateway, "plan").mockRejectedValue(new Error("provider unavailable"));
      const run = handle.engine.coordinator.createRun("planning failure");
      await expect(handle.engine.coordinator.startRun(run.id)).rejects.toThrow();
      expect(handle.engine.runs.get(run.id)?.status).toBe("failed");
      expect(handle.engine.events.read(run.id, 0, 100).some((event) => event.type === "run.failed")).toBe(true);
    } finally {
      close(handle.engine);
    }
  });

  it("M-05: pause aborts and awaits in-flight model work before publishing ready", async () => {
    const handle = environment();
    try {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      vi.spyOn(handle.engine.gateway, "nextAction").mockImplementation(async (_input, meta) => {
        await Promise.race([gate, new Promise<never>((_, reject) => meta.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }))]);
        return { proposal: { kind: "complete", summary: "done", artifactIds: [], actionsNotTaken: [] }, rawText: null };
      });
      const runId = await start(handle.engine);
      await sleep(20);
      let settled = false;
      const pausing = handle.engine.coordinator.pause(runId).then(() => { settled = true; });
      await sleep(20);
      expect(settled).toBe(false);
      release();
      await pausing;
      expect(handle.engine.runs.get(runId)?.status).toBe("ready");
      expect(handle.engine.events.read(runId, 0, 500).some((event) => event.type === "run.cancelled")).toBe(false);
    } finally {
      close(handle.engine);
    }
  });
});
