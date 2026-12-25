import { afterAll, describe, expect, it } from "vitest";
import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { nowIso, type PlanGeneration } from "@co-think/contracts";
import { InMemorySecretsResolver } from "@co-think/providers";
import { buildEngine, startupEngine, type Engine } from "@co-think/agent-core";
import { TEST_MODEL_CONFIG } from "@co-think/testkit";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) {
    nodeFs.rmSync(root, { recursive: true, force: true });
  }
});

function environment(): { engine: Engine; dbPath: string; workspace: string } {
  const workspace = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-resume-ws-"));
  const dbDir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-resume-db-"));
  roots.push(workspace, dbDir);
  const dbPath = nodePath.join(dbDir, "resume.db");
  const engine = buildEngine({
    dbOptions: { path: dbPath, synchronous: "OFF" },
    appVersion: "test",
    modelConfig: () => TEST_MODEL_CONFIG,
    secrets: new InMemorySecretsResolver(),
  });
  startupEngine(engine);
  engine.grants.add({ path: workspace, label: "resume-workspace" });
  return { engine, dbPath, workspace };
}

const plan: PlanGeneration = {
  goal: "Write a resume note",
  assumptions: ["The folder is granted"],
  questionsForUser: [],
  workspaceScopes: [],
  steps: [
    {
      id: "note",
      title: "Write the note",
      objective: "Create a short note in the granted folder.",
      dependsOn: [],
      optional: false,
      allowedTools: ["fs.create"],
      expectedOutputs: ["A Markdown note"],
      verification: ["The note exists"],
      risk: "reversible-write",
    },
  ],
  completionCriteria: ["A note exists in the granted workspace"],
  limits: { maxToolCalls: 6, maxWallTimeSeconds: 120, maxModelCalls: 4 },
};

describe("plan durability", () => {
  it("keeps plan review across a restart and approves the stored revision", async () => {
    const first = environment();
    plan.workspaceScopes = [first.workspace];
    const run = first.engine.coordinator.createRun(plan.goal);
    await first.engine.coordinator.startFromPlan(run.id, plan, "test playbook");
    expect(first.engine.runs.get(run.id)?.status).toBe("awaiting-plan-approval");
    first.engine.lock.release();
    first.engine.db.close();

    const reopened = buildEngine({
      dbOptions: { path: first.dbPath, synchronous: "OFF" },
      appVersion: "test",
      modelConfig: () => TEST_MODEL_CONFIG,
      secrets: new InMemorySecretsResolver(),
    });
    try {
      startupEngine(reopened);
      expect(reopened.runs.get(run.id)?.status).toBe("awaiting-plan-approval");
      expect(reopened.plans.getLatest(run.id)?.revision).toBe(0);
      expect(() => reopened.coordinator.approvePlan(run.id, 0)).not.toThrow();
      const events = reopened.events.read(run.id, 0, 500).map((event) => event.type);
      expect(events).toContain("plan.approved");
      expect(reopened.runs.get(run.id)?.status).not.toBe("awaiting-plan-approval");
      // Let the drive loop reach its next human gate before closing the db.
      for (let index = 0; index < 200; index += 1) {
        const status = reopened.runs.get(run.id)?.status;
        if (status === "awaiting-action-approval" || status === "completed" || status === "partial" || status === "failed") {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      reopened.lock.release();
      reopened.db.close();
    }
  });
});
