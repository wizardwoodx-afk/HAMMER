import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { describe, expect, it } from "vitest";
import { nowIso, addSeconds } from "@co-think/contracts";
import {
  ApprovalBroker,
  MemoryApprovalStore,
  MemoryCapabilityLedger,
  MemoryGrantStore,
  PolicyEngine,
  DEFAULT_APPROVAL_POLICY_SETTINGS,
  diffContracts,
  LoopDetector,
  redactText,
} from "@co-think/policy";
import type { PlanContract } from "@co-think/contracts";

const ROOT = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-policy-"));
const CONTRACT: PlanContract = {
  runId: "run-1",
  revision: 1,
  roots: [ROOT],
  connectorAccounts: [],
  allowedOperationClasses: ["filesystem.read", "filesystem.list", "filesystem.search", "filesystem.create", "filesystem.edit"],
  maxCostMicros: null,
  maxCalls: 50,
  deadline: null,
  approvedAt: nowIso(),
  writePolicy: "preview-approve",
};

function makeEngine() {
  const grants = new MemoryGrantStore();
  const capabilities = new MemoryCapabilityLedger();
  const grant = grants.add({ path: ROOT, operations: ["read", "list", "search", "create", "edit"] });
  return { grants, capabilities, grant };
}

describe("PolicyEngine", () => {
  it("allows read actions inside granted scope and issues capabilities", () => {
    const { grants, capabilities } = makeEngine();
    const engine = new PolicyEngine({ grants, capabilities, settings: DEFAULT_APPROVAL_POLICY_SETTINGS, networkFetchAllowed: false, mcpAllowed: false });
    const decision = engine.authorize(
      {
        runId: "run-1",
        stepId: "s1",
        toolId: "fs.read",
        risk: "read",
        operations: ["filesystem.read"],
        targets: [{ kind: "file", id: `${ROOT}/notes.md` }],
        contract: CONTRACT,
      },
      nowIso(),
    );
    expect(decision.kind).toBe("allow");
    if (decision.kind === "allow") {
      expect(decision.capabilities.length).toBeGreaterThan(0);
    }
  });

  it("denies paths outside every grant", () => {
    const { grants, capabilities } = makeEngine();
    const engine = new PolicyEngine({ grants, capabilities, settings: DEFAULT_APPROVAL_POLICY_SETTINGS, networkFetchAllowed: false, mcpAllowed: false });
    const decision = engine.authorize(
      {
        runId: "run-1",
        stepId: "s1",
        toolId: "fs.read",
        risk: "read",
        operations: ["filesystem.read"],
        targets: [{ kind: "file", id: process.platform === "win32" ? "C:/definitely/not/granted" : "/etc/passwd" }],
        contract: CONTRACT,
      },
      nowIso(),
    );
    expect(decision.kind).toBe("deny");
    if (decision.kind === "deny") {
      expect(decision.code).toBe("policy/no-grant");
    }
  });

  it("denies operations outside the plan contract", () => {
    const { grants, capabilities } = makeEngine();
    const engine = new PolicyEngine({ grants, capabilities, settings: DEFAULT_APPROVAL_POLICY_SETTINGS, networkFetchAllowed: false, mcpAllowed: false });
    const decision = engine.authorize(
      {
        runId: "run-1",
        stepId: "s1",
        toolId: "net.fetch",
        risk: "read",
        operations: ["network.fetch"],
        targets: [{ kind: "network", id: "https://example.com" }],
        contract: CONTRACT,
      },
      nowIso(),
    );
    expect(decision.kind).toBe("deny");
    if (decision.kind === "deny") {
      expect(decision.code).toBe("policy/contract-violation");
    }
  });

  it("denies destructive operations by default and requires approval for reversible writes", () => {
    const { grants, capabilities } = makeEngine();
    const settings = { ...DEFAULT_APPROVAL_POLICY_SETTINGS };
    const engine = new PolicyEngine({ grants, capabilities, settings, networkFetchAllowed: false, mcpAllowed: false });
    const destructive = engine.authorize(
      {
        runId: "run-1",
        stepId: "s1",
        toolId: "fs.delete",
        risk: "destructive",
        operations: ["filesystem.delete"],
        targets: [{ kind: "file", id: `${ROOT}/x.txt` }],
        contract: { ...CONTRACT, allowedOperationClasses: [...CONTRACT.allowedOperationClasses, "filesystem.delete"] },
      },
      nowIso(),
    );
    expect(destructive.kind).toBe("deny");
    const write = engine.authorize(
      {
        runId: "run-1",
        stepId: "s2",
        toolId: "fs.edit",
        risk: "reversible-write",
        operations: ["filesystem.edit"],
        targets: [{ kind: "file", id: `${ROOT}/notes.md` }],
        contract: CONTRACT,
      },
      nowIso(),
    );
    expect(write.kind).toBe("allow-with-approval");
  });

  it("denies internal directories even inside granted roots", () => {
    const { grants, capabilities } = makeEngine();
    const engine = new PolicyEngine({ grants, capabilities, settings: DEFAULT_APPROVAL_POLICY_SETTINGS, networkFetchAllowed: false, mcpAllowed: false });
    const decision = engine.authorize(
      {
        runId: "run-1",
        stepId: "s1",
        toolId: "fs.read",
        risk: "read",
        operations: ["filesystem.read"],
        targets: [{ kind: "file", id: `${ROOT}/.cowork-staging/x.tmp` }],
        contract: CONTRACT,
      },
      nowIso(),
    );
    expect(decision.kind).toBe("deny");
  });
});

describe("ApprovalBroker", () => {
  function broker() {
    return new ApprovalBroker(new MemoryApprovalStore(), 3);
  }

  const requestInput = {
    runId: "run-1",
    actionId: "act-1",
    actionDigest: "sha256:aaaa",
    verb: "Overwrite file",
    targetSummary: "File: /tmp/cothink-granted/notes.md",
    contentPreview: null,
    diffPreview: "- old\n+ new",
    risk: "reversible-write" as const,
    reversible: true,
    sourceStepId: "draft",
    sourceToolId: "fs.edit",
    ttlSeconds: 900,
  };

  it("grants, consumes exactly once, then rejects replay", () => {
    const b = broker();
    const now = nowIso();
    const approval = b.request(requestInput, now);
    expect(approval.decision).toBe("pending");
    b.decide(approval.id, "approved", now);
    const consumed = b.consume(approval.id, "act-1", "sha256:aaaa", now);
    expect(consumed.decision).toBe("consumed");
    expect(() => b.consume(approval.id, "act-1", "sha256:aaaa", now)).toThrow();
  });

  it("invalidates approval when the action digest changes", () => {
    const b = broker();
    const now = nowIso();
    const approval = b.request(requestInput, now);
    b.decide(approval.id, "approved", now);
    const result = b.invalidateForDigestChange("act-1", "sha256:bbbb", now);
    expect(result).not.toBeNull();
    expect(() => b.consume(approval.id, "act-1", "sha256:bbbb", now)).toThrow();
  });

  it("expires approvals past their TTL", () => {
    const b = broker();
    const now = nowIso();
    const approval = b.request({ ...requestInput, ttlSeconds: 30 }, now);
    const later = addSeconds(now, 120);
    const swept = b.sweepExpired(later);
    expect(swept.length).toBe(1);
    expect(() => b.consume(approval.id, "act-1", "sha256:aaaa", later)).toThrow();
  });

  it("rejects decisions on non-pending approvals", () => {
    const b = broker();
    const now = nowIso();
    const approval = b.request(requestInput, now);
    b.decide(approval.id, "rejected", now);
    expect(() => b.decide(approval.id, "approved", now)).toThrow();
  });
});

describe("contract diffing", () => {
  it("flags scope expansion as requiring consent", () => {
    const expanded = { ...CONTRACT, roots: [...CONTRACT.roots, "/tmp/other"], revision: 2 };
    const diff = diffContracts(CONTRACT, expanded);
    expect(diff.expandsScope).toBe(true);
    expect(diff.requiresUserConsent).toBe(true);
  });

  it("treats narrowing as safe", () => {
    const narrowed = { ...CONTRACT, allowedOperationClasses: ["filesystem.read"], revision: 2 };
    const diff = diffContracts(CONTRACT, narrowed as PlanContract);
    expect(diff.expandsScope).toBe(false);
    expect(diff.requiresUserConsent).toBe(false);
  });
});

describe("LoopDetector", () => {
  it("stops after three identical failures", () => {
    const detector = new LoopDetector();
    const now = nowIso();
    expect(detector.record({ toolId: "fs.edit", targetIds: ["/a"], argumentDigest: "d", errorClass: "policy", seenAt: now }).shouldStop).toBe(false);
    expect(detector.record({ toolId: "fs.edit", targetIds: ["/a"], argumentDigest: "d", errorClass: "policy", seenAt: now }).shouldStop).toBe(false);
    expect(detector.record({ toolId: "fs.edit", targetIds: ["/a"], argumentDigest: "d", errorClass: "policy", seenAt: now }).shouldStop).toBe(true);
  });

  it("different arguments reset the count", () => {
    const detector = new LoopDetector();
    const now = nowIso();
    detector.record({ toolId: "fs.edit", targetIds: ["/a"], argumentDigest: "d1", errorClass: "policy", seenAt: now });
    detector.record({ toolId: "fs.edit", targetIds: ["/a"], argumentDigest: "d2", errorClass: "policy", seenAt: now });
    expect(detector.record({ toolId: "fs.edit", targetIds: ["/a"], argumentDigest: "d2", errorClass: "policy", seenAt: now }).occurrences).toBe(2);
  });
});

describe("redaction", () => {
  it("scrubs credentials and emails at standard level", () => {
    const redacted = redactText("Bearer sk-abcdefghijklmnop1234 mail me at jane@corp.example", "standard");
    expect(redacted).not.toContain("sk-abcdefghijklmnop1234");
    expect(redacted).not.toContain("jane@corp.example");
    expect(redacted).toContain("<redacted");
  });
});

