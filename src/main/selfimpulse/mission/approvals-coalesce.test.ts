import { describe, expect, it } from "vitest";
import {
  ApprovalGateService,
  coalesceKey,
  stableStringify,
  type ApprovalGateInput,
} from "./approvals";
import type { Mission } from "./types";

function makeMission(missionId = "m-1"): Mission {
  return {
    missionId,
    name: "test",
    objective: "test",
    description: "",
    constraints: [],
    successCriteria: [],
    deadline: null,
    budget: {} as never,
    riskPolicy: {
      autonomy: "HUMAN_ONLY",
      approvalThreshold: "HIGH",
      allowGraphMutation: false,
      allowReorganization: false,
      allowHarnessSwitch: false,
      measureCandidates: false,
    },
    boundary: {} as never,
    allowedHarnesses: [],
    allowedTools: [],
    allowedMcpServers: [],
    allowedAgents: [],
    preferredFramework: null,
    workspace: "/workspace",
  } as unknown as Mission;
}

function makeInput(overrides: Partial<ApprovalGateInput> = {}): ApprovalGateInput {
  return {
    mission: makeMission(),
    requestedBy: "operator",
    action: "write file",
    toolName: "fs.write_file",
    changes: ["/tmp/a.txt"],
    evidence: ["e1"],
    expectedOutcome: "file written",
    reversible: true,
    ...overrides,
  };
}

function pending(service: ApprovalGateService, input: ApprovalGateInput): string {
  const decision = service.evaluate(input);
  if (decision.request === null) throw new Error("expected a pending approval");
  return decision.request.id;
}

describe("canonical coalesce key", () => {
  it("stableStringify sorts object keys recursively and preserves array order", () => {
    expect(
      stableStringify({ z: 1, a: { y: 2, b: [3, 4] } }),
    ).toBe(stableStringify({ a: { b: [3, 4], y: 2 }, z: 1 }));
    expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
    expect(stableStringify({ n: -0, bad: Number.NaN })).toBe('{"bad":null,"n":0}');
  });

  it("coalesceKey is equal for equivalent intents regardless of field insertion order", () => {
    const first = coalesceKey(makeInput());
    const reordered: ApprovalGateInput = {
      reversible: true,
      expectedOutcome: "file written",
      evidence: ["e1"],
      changes: ["/tmp/a.txt"],
      toolName: "fs.write_file",
      action: "write file",
      requestedBy: "someone-else",
      mission: makeMission(),
    };
    expect(coalesceKey(reordered)).toBe(first);
  });

  it("coalesceKey differs when the intent differs", () => {
    const base = coalesceKey(makeInput());
    expect(coalesceKey(makeInput({ action: "read file" }))).not.toBe(base);
    expect(coalesceKey(makeInput({ toolName: "shell.exec" }))).not.toBe(base);
    expect(coalesceKey(makeInput({ changes: ["/tmp/b.txt"] }))).not.toBe(base);
    expect(
      coalesceKey(makeInput({ mission: makeMission("m-2") })),
    ).not.toBe(base);
  });
});

describe("approval coalescing", () => {
  it("identical intents share one pending card", () => {
    const service = new ApprovalGateService({ coalesce: true });
    const first = service.evaluate(makeInput());
    const second = service.evaluate(makeInput());
    expect(first.request).not.toBeNull();
    expect(second.request).not.toBeNull();
    expect(second.request!.id).toBe(first.request!.id);
    expect(second.coalesced).toBe(true);
    expect(service.pending()).toHaveLength(1);
  });

  it("different intents keep separate cards", () => {
    const service = new ApprovalGateService({ coalesce: true });
    const first = pending(service, makeInput());
    const otherTool = pending(service, makeInput({ toolName: "shell.exec" }));
    const otherChange = pending(service, makeInput({ changes: ["/tmp/b.txt"] }));
    expect(new Set([first, otherTool, otherChange]).size).toBe(3);
    expect(service.pending()).toHaveLength(3);
  });

  it("all awaiters of a coalesced card receive the same decision", async () => {
    const service = new ApprovalGateService({ coalesce: true });
    const id = pending(service, makeInput());
    expect(pending(service, makeInput())).toBe(id);

    const firstWait = service.waitFor(id, 5_000);
    const secondWait = service.waitFor(id, 5_000);
    service.decide(id, "APPROVED", "operator", "agreed");
    expect(await firstWait).toBe("APPROVED");
    expect(await secondWait).toBe("APPROVED");
    expect(service.get(id)!.status).toBe("APPROVED");
  });

  it("after a decision a new duplicate mints a fresh card", () => {
    const service = new ApprovalGateService({ coalesce: true });
    const first = pending(service, makeInput());
    service.decide(first, "REJECTED", "operator", "no");
    const second = pending(service, makeInput());
    expect(second).not.toBe(first);
    expect(service.pending()).toHaveLength(1);
  });

  it("coalescing is opt-in and off by default", () => {
    const service = new ApprovalGateService();
    const first = pending(service, makeInput());
    const second = pending(service, makeInput());
    expect(second).not.toBe(first);
    expect(service.pending()).toHaveLength(2);
    expect(service.evaluate(makeInput()).coalesced).toBeUndefined();
  });

  it("autonomous decisions are unaffected by coalescing", () => {
    const input = makeInput({
      mission: makeMission("auto"),
    });
    input.mission.riskPolicy.autonomy = "AUTONOMOUS";
    const service = new ApprovalGateService({ coalesce: true });
    const decision = service.evaluate(input);
    expect(decision.autonomous).toBe(true);
    expect(decision.request).toBeNull();
    expect(service.pending()).toHaveLength(0);
  });
});
