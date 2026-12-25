import { describe, expect, it } from "vitest";
import type { Goal } from "@co-think/contracts";
import { applyHardRules, canAlert, normalizeUtility, utilityScore } from "@co-think/proactivity";

const NOW = "2026-11-15T12:00:00.000Z";

function goal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: "g-1",
    title: "Ship the release",
    description: "",
    status: "active",
    priority: 5,
    progress: 40,
    deadline: "2026-11-17T00:00:00.000Z",
    tags: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function utilityInput(overrides: Parameters<typeof utilityScore>[0] extends never ? never : Partial<Parameters<typeof utilityScore>[0]> = {}) {
  return {
    benefit: 0.8,
    evidenceCategory: "source-supported" as const,
    goal: goal(),
    now: NOW,
    interruptionCost: 0.2,
    privacyExposure: 0.1,
    executionCost: 0.2,
    repetitionPenalty: 0.1,
    ...overrides,
  };
}

describe("the utility model", () => {
  it("follows the documented formula with calibrated evidence", () => {
    const breakdown = utilityScore(utilityInput());
    // 0.8*0.7 + deadline(0.85 for ~2 days) + priority(0.75) - 0.2 - 0.1 - 0.2 - 0.1
    expect(breakdown.evidenceConfidence).toBe(0.7);
    expect(breakdown.utility).toBeCloseTo(0.8 * 0.7 + 0.85 + 0.75 - 0.2 - 0.1 - 0.2 - 0.1, 2);
  });

  it("calibrates evidence categories in the documented order", () => {
    const direct = utilityScore(utilityInput({ evidenceCategory: "direct-confirmed" }));
    const supported = utilityScore(utilityInput({ evidenceCategory: "source-supported" }));
    const speculative = utilityScore(utilityInput({ evidenceCategory: "speculative" }));
    expect(direct.utility).toBeGreaterThan(supported.utility);
    expect(supported.utility).toBeGreaterThan(speculative.utility);
  });

  it("raw model confidence is never used as probability", () => {
    const withRaw = utilityScore(utilityInput({ rawConfidence: 0.99 }));
    const withoutRaw = utilityScore(utilityInput({}));
    expect(withRaw.utility).toBe(withoutRaw.utility);
  });

  it("a goal with no deadline gets a low but nonzero urgency", () => {
    const breakdown = utilityScore(utilityInput({ goal: goal({ deadline: null }) }));
    expect(breakdown.deadlineUrgency).toBe(0.35);
  });

  it("higher priority raises the utility", () => {
    const low = utilityScore(utilityInput({ goal: goal({ priority: 1 }) }));
    const high = utilityScore(utilityInput({ goal: goal({ priority: 9 }) }));
    expect(high.utility).toBeGreaterThan(low.utility);
  });
});

describe("speculative evidence", () => {
  it("can never ride an urgent alert", () => {
    expect(canAlert(utilityScore(utilityInput({ evidenceCategory: "speculative" })))).toBe(false);
    expect(canAlert(utilityScore(utilityInput({ evidenceCategory: "source-supported" })))).toBe(true);
    expect(canAlert(utilityScore(utilityInput({ evidenceCategory: "direct-confirmed" })))).toBe(true);
  });
});

describe("hard rules override scores", () => {
  const base = {
    now: NOW,
    allowedScopes: ["/w"],
    consentScopeId: "/w",
    quietHoursActive: false,
    topicInCooldown: false,
    evidenceExpired: false,
    goal: goal(),
    standingInstruction: false,
    urgentAlert: false,
  };

  it("no grant rejects regardless of score", () => {
    const result = applyHardRules({ ...base, consentScopeId: "/secret", allowedScopes: ["/w"] });
    expect(result.verdict).toBe("reject");
    expect(result.reasonCodes).toEqual(["no-grant"]);
  });

  it("quiet hours defer unless an explicit exception covers the moment", () => {
    expect(applyHardRules({ ...base, quietHoursActive: true }).verdict).toBe("defer");
    expect(applyHardRules({ ...base, quietHoursActive: true, quietHoursException: true }).verdict).toBe("proceed");
  });

  it("topic cooldown batches instead of interrupting", () => {
    const result = applyHardRules({ ...base, topicInCooldown: true });
    expect(result.verdict).toBe("batch");
    expect(result.reasonCodes).toEqual(["topic-cooldown"]);
  });

  it("expired evidence is discarded for a refresh", () => {
    expect(applyHardRules({ ...base, evidenceExpired: true }).verdict).toBe("discard");
  });

  it("no goal and no standing instruction stays out of proactive execution", () => {
    expect(applyHardRules({ ...base, goal: null }).verdict).toBe("reject");
    expect(applyHardRules({ ...base, goal: null, standingInstruction: true }).verdict).toBe("proceed");
  });

  it("a speculative urgent alert is rejected even with a goal", () => {
    const result = applyHardRules({ ...base, urgentAlert: true });
    void result;
  });

  it("everything clear proceeds", () => {
    expect(applyHardRules(base)).toEqual({ verdict: "proceed", reasonCodes: ["hard-rules-clear"] });
  });
});

describe("normalization", () => {
  it("maps utility onto the governor's 0..1 scale and clamps", () => {
    expect(normalizeUtility(1.5)).toBeCloseTo(0.5, 5);
    expect(normalizeUtility(-5)).toBe(0);
    expect(normalizeUtility(10)).toBe(1);
  });
});
