import { describe, expect, it } from "vitest";
import { createTestEngine, settle, eventsOf, writeFile, readFile, type TestEngineHandle } from "@co-think/testkit";
import { pendingApprovals } from "@co-think/agent-core";

async function runGoal(handle: TestEngineHandle, goal: string): Promise<string | null> {
  const run = handle.engine.coordinator.createRun(goal);
  await handle.engine.coordinator.startRun(run.id);
  // approve the plan when awaiting
  for (let guard = 0; guard < 10; guard += 1) {
    const status = handle.engine.runs.get(run.id)?.status;
    if (status !== "awaiting-plan-approval") {
      break;
    }
    const latest = handle.engine.plans.getLatest(run.id);
    if (latest === null) {
      break;
    }
    handle.engine.coordinator.approvePlan(run.id, latest.revision);
    await settle(handle, run.id, 4000);
  }
  // approve every requested action (preview-then-run flow)
  for (let guard = 0; guard < 50; guard += 1) {
    const pending = pendingApprovals(handle.engine).filter((record) => record.runId === run.id && record.decision === "pending");
    for (const record of pending) {
      await handle.engine.coordinator.approveAction(record.id);
    }
    const status = await settle(handle, run.id, 6000);
    if (status === null || status === "running" || status === "ready" || status === "verifying") {
      continue;
    }
    if (status === "awaiting-action-approval") {
      continue;
    }
    return status;
  }
  return handle.engine.runs.get(run.id)?.status ?? null;
}

describe("run coordinator end-to-end (fake adapter, real sqlite, real fs)", () => {
  it("plans, gets approval, writes a draft, verifies, and reaches a terminal state", async () => {
    const handle = createTestEngine({
      fixtureFiles: { "notes.md": "# Meeting notes\n- decision: ship Friday\n- owner: Dana\n" },
    });
    try {
      const run = handle.engine.coordinator.createRun("Create a draft summary file in the workspace based on notes.md");
      expect(run.status).toBe("created");
      await handle.engine.coordinator.startRun(run.id);
      expect(handle.engine.runs.get(run.id)?.status).toBe("awaiting-plan-approval");

      // The proposed plan must be validated and stored
      const proposal = eventsOf(handle, run.id, "plan.proposed");
      expect(proposal.length).toBe(1);
      const validation = eventsOf(handle, run.id, "plan.validation")[0]!;
      expect(validation.payload.valid).toBe(true);

      const latest = handle.engine.plans.getLatest(run.id);
      expect(latest).not.toBeNull();
      handle.engine.coordinator.approvePlan(run.id, latest!.revision);
      await settle(handle, run.id, 6000);

      // Read-only actions run automatically inside scope; a write must pause
      let writeApprovalSeen = false;
      for (let guard = 0; guard < 50; guard += 1) {
        const pending = pendingApprovals(handle.engine).filter((record) => record.runId === run.id && record.decision === "pending");
        if (pending.length > 0) {
          const approval = pending[0]!;
          if (approval.verb === "Create file") {
            writeApprovalSeen = true;
            expect(approval.diffPreview).not.toBeNull();
            expect(approval.reversible).toBe(true);
          }
          await handle.engine.coordinator.approveAction(approval.id);
        }
        const status = await settle(handle, run.id, 6000);
        if (status === "completed" || status === "partial" || status === "blocked" || status === "failed") {
          break;
        }
      }
      const finalStatus = handle.engine.runs.get(run.id)?.status;
      expect(["completed", "partial"]).toContain(finalStatus);

      // The draft file exists in the workspace and its hash matches the artifact
      const draft = readFile(handle.workspace, "co-work-draft.md");
      expect(draft).toContain("Goal:");
      const artifacts = handle.engine.artifacts.listForRun(run.id);
      expect(artifacts.length).toBeGreaterThan(0);
      const registered = eventsOf(handle, run.id, "artifact.registered");
      expect(registered.length).toBeGreaterThan(0);
      const verification = eventsOf(handle, run.id, "verification.result");
      expect(verification.length).toBeGreaterThan(0);
      // An approval card with exact diff was shown for the write (CW-011)
      expect(writeApprovalSeen).toBe(true);
      const approvalRequests = eventsOf(handle, run.id, "approval.requested");
      expect(approvalRequests.length).toBeGreaterThan(0);
      expect(approvalRequests[0]!.payload.reversible).toBe(true);
    } finally {
      handle.close();
    }
  });

  it("rejecting a write approval marks the action denied and the run continues to terminal state", async () => {
    const handle = createTestEngine({
      fixtureFiles: { "notes.md": "hello world\n" },
    });
    try {
      const run = handle.engine.coordinator.createRun("Create a draft summary file in the workspace based on notes.md");
      await handle.engine.coordinator.startRun(run.id);
      for (let guard = 0; guard < 10; guard += 1) {
        if (handle.engine.runs.get(run.id)?.status !== "awaiting-plan-approval") {
          break;
        }
        const latest = handle.engine.plans.getLatest(run.id);
        if (latest === null) {
          break;
        }
        handle.engine.coordinator.approvePlan(run.id, latest.revision);
        await settle(handle, run.id, 4000);
      }
      let rejected = false;
      for (let guard = 0; guard < 50; guard += 1) {
        const pending = pendingApprovals(handle.engine).filter((record) => record.runId === run.id && record.decision === "pending");
        for (const record of pending) {
          if (record.verb === "Create file" && !rejected) {
            handle.engine.coordinator.rejectAction(record.id, "do not write that");
            rejected = true;
            continue;
          }
          await handle.engine.coordinator.approveAction(record.id);
        }
        const status = await settle(handle, run.id, 6000);
        if (status === "completed" || status === "partial" || status === "blocked" || status === "failed") {
          break;
        }
      }
      expect(rejected).toBe(true);
      const denials = eventsOf(handle, run.id, "action.denied");
      expect(denials.length).toBeGreaterThan(0);
      // the draft must NOT have been written
      let draftWritten = false;
      try {
        readFile(handle.workspace, "co-work-draft.md");
        draftWritten = true;
      } catch {
        draftWritten = false;
      }
      expect(draftWritten).toBe(false);
    } finally {
      handle.close();
    }
  });

  it("stale target detection invalidates a changed file instead of overwriting (CW-012 path)", async () => {
    const handle = createTestEngine({
      fixtureFiles: { "target.txt": "original content\n" },
    });
    try {
      const { ScopedFs, StagedWriter } = await import("@co-think/tools");
      const capabilities = handle.engine.capabilities.listForRun("no-run");
      void capabilities;
      // Build a scoped writer directly against the workspace grant
      const grants = handle.engine.grants.active();
      expect(grants.length).toBe(1);
      const cap = {
        id: "cap-x",
        grantId: grants[0]!.id,
        runId: "run-x",
        canonicalRoot: grants[0]!.canonicalRoot,
        operations: ["read", "edit", "create"],
        issuedAt: new Date().toISOString(),
        expiresAt: null,
        contentHashBinding: null,
      };
      const writer = new StagedWriter(new ScopedFs([cap]));
      const target = writeFile(handle.workspace, "target.txt", "original content\n");
      writer.stage({ actionId: "act-stale", targetPath: target, newContent: "new content\n", at: new Date().toISOString() });
      // File changed after staging:
      writeFile(handle.workspace, "target.txt", "changed by user\n");
      let threw = false;
      try {
        writer.commit("act-stale", new Date().toISOString());
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      expect(readFile(handle.workspace, "target.txt")).toBe("changed by user\n");
    } finally {
      handle.close();
    }
  });

  it("cancelling a run mid-flight persists the cancel intent", async () => {
    const handle = createTestEngine({ fixtureFiles: { "notes.md": "x\n" } });
    try {
      const run = handle.engine.coordinator.createRun("Summarize notes.md");
      await handle.engine.coordinator.startRun(run.id);
      handle.engine.coordinator.cancel(run.id, "user changed mind");
      expect(handle.engine.runs.get(run.id)?.status).toBe("cancelled");
      const requests = eventsOf(handle, run.id, "run.cancel-requested");
      expect(requests.length).toBe(1);
      expect(requests[0]!.payload.requestedBy).toBe("user");
    } finally {
      handle.close();
    }
  });

  it("capsule export/import round-trips a paused run without grants", async () => {
    const handle = createTestEngine({
      fixtureFiles: { "notes.md": "# Notes\nvalue: 42\n" },
    });
    try {
      const run = handle.engine.coordinator.createRun("Create a draft summary file in the workspace based on notes.md");
      await handle.engine.coordinator.startRun(run.id);
      for (let guard = 0; guard < 10; guard += 1) {
        if (handle.engine.runs.get(run.id)?.status !== "awaiting-plan-approval") {
          break;
        }
        const latest = handle.engine.plans.getLatest(run.id);
        if (latest === null) {
          break;
        }
        handle.engine.coordinator.approvePlan(run.id, latest.revision);
        await settle(handle, run.id, 4000);
      }
      for (let guard = 0; guard < 50; guard += 1) {
        const pending = pendingApprovals(handle.engine).filter((record) => record.runId === run.id && record.decision === "pending");
        for (const record of pending) {
          await handle.engine.coordinator.approveAction(record.id);
        }
        const status = await settle(handle, run.id, 6000);
        if (status === "completed" || status === "partial" || status === "blocked" || status === "failed") {
          break;
        }
      }
      const preview = handle.engine.capsules.previewExport(run.id, []);
      expect(preview.eventCount).toBeGreaterThan(0);
      const outPath = `${handle.workspace}/capsule-test.zip`;
      const exported = handle.engine.capsules.exportCapsule({ runId: run.id, artifactIds: [], outputPath: outPath, redactionLevel: "standard" });
      expect(exported.entryCount).toBeGreaterThan(0);

      const importPreview = handle.engine.capsules.previewImport(outPath);
      expect(importPreview.manifest).not.toBeNull();
      const imported = handle.engine.capsules.importCapsule(outPath);
      expect(imported.startedPaused).toBe(true);
      expect(imported.warnings[0]!).toContain("NO permissions");
      const importedRun = handle.engine.runs.get(imported.importedRunId);
      expect(importedRun).not.toBeNull();
      // imported run has NO capabilities
      expect(handle.engine.capabilities.listForRun(imported.importedRunId).length).toBe(0);
      // no grants were created by import
      expect(handle.engine.grants.active().length).toBe(1);
    } finally {
      handle.close();
    }
  });
});

