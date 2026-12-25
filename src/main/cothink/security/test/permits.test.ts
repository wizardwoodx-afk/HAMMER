import { describe, expect, it } from "vitest";
import {
  PERMIT_POLICIES,
  PermitDesk,
  PermitError,
  approvalTtlSeconds,
  assessRequest,
  knownActionClasses,
  normalizeSignal,
  permitDiagnostics,
  policyFor,
  suggestGrant,
  tryAssessRequest,
  type PermitActionClass,
  type PermitRequest,
} from "@co-think/security";

function request(overrides: Partial<PermitRequest> = {}): PermitRequest {
  return {
    id: "req-1",
    at: 1_000,
    actionClass: "purchase",
    summary: "buy a monitor",
    autonomy: "standard",
    signals: {},
    ...overrides,
  };
}

describe("permit ladder", () => {
  it("governs eighteen action classes with ordered policies", () => {
    expect(PERMIT_POLICIES).toHaveLength(18);
    expect(knownActionClasses()).toHaveLength(18);
    const diagnostics = permitDiagnostics();
    expect(diagnostics).toHaveLength(18);
    expect(diagnostics.every((entry) => entry.ready)).toBe(true);
    expect(policyFor("deploy")?.actionClass).toBe("deploy");
    expect(policyFor("nope")).toBeNull();
  });

  it("passes a quiet request and suggests a short approval horizon", () => {
    const assessment = assessRequest(request({ signals: { amount: 0, "recurring flag": false, "new vendor": false } }));
    expect(assessment.band).toBe("low");
    expect(assessment.requirement).toBe("pass");
    expect(assessment.score).toBeCloseTo(0.1, 2);
    const suggestion = suggestGrant(assessment, "workspace");
    expect(suggestion).not.toBeNull();
    expect(suggestion?.requiresApproval).toBe(false);
    expect(suggestion?.ttlDays).toBe(30);
    expect(approvalTtlSeconds(assessment)).toBe(3600);
  });

  it("treats unknown factor values as mild risk, never zero", () => {
    const assessment = assessRequest(request());
    expect(assessment.score).toBeGreaterThan(0.1);
    expect(assessment.factors.every((factor) => factor.contribution !== 0)).toBe(true);
    expect(assessment.requirement).toBe("second-approval");
  });

  it("denies a fully loaded purchase and mints nothing", () => {
    const assessment = assessRequest(
      request({ signals: { amount: 1, "recurring flag": true, "new vendor": true } }),
    );
    expect(assessment.score).toBe(1);
    expect(assessment.band).toBe("severe");
    expect(assessment.requirement).toBe("deny");
    expect(suggestGrant(assessment, "workspace")).toBeNull();
    expect(approvalTtlSeconds(assessment)).toBe(0);
  });

  it("asks for an explicit confirmation in the middle band", () => {
    const assessment = assessRequest(request({ signals: { amount: 0.4, "recurring flag": false, "new vendor": false } }));
    expect(assessment.band).toBe("moderate");
    expect(assessment.requirement).toBe("explicit-confirm");
    expect(suggestGrant(assessment, "workspace")?.requiresApproval).toBe(true);
  });

  it("lets a negative factor lower the score", () => {
    const risky = assessRequest(request({ actionClass: "deploy", signals: { "environment tier": 0.5, "migration attached": 0.5, "rollback readiness": 0 } }));
    const rehearsed = assessRequest(request({ actionClass: "deploy", signals: { "environment tier": 0.5, "migration attached": 0.5, "rollback readiness": 1 } }));
    expect(rehearsed.score).toBeLessThan(risky.score);
  });

  it("discounts risk at lower autonomy, never below zero", () => {
    const manual = assessRequest(request({ autonomy: "manual", signals: { amount: 0 } }));
    const standard = assessRequest(request({ autonomy: "standard", signals: { amount: 0 } }));
    expect(manual.score).toBeLessThan(standard.score);
    expect(manual.score).toBeGreaterThanOrEqual(0);
  });

  it("normalizes signals defensively", () => {
    expect(normalizeSignal(2)).toBe(1);
    expect(normalizeSignal(-1)).toBe(0);
    expect(normalizeSignal(Number.NaN)).toBe(0.5);
    expect(normalizeSignal(true)).toBe(1);
    expect(normalizeSignal(false)).toBe(0);
    expect(normalizeSignal("external")).toBe(0.5);
    expect(normalizeSignal(undefined)).toBe(0.3);
  });

  it("throws a typed error for an unknown action class", () => {
    expect(() => assessRequest(request({ actionClass: "nope" as PermitActionClass }))).toThrow(PermitError);
    expect(tryAssessRequest(request({ actionClass: "nope" as PermitActionClass }))).toBeNull();
    expect(() => assessRequest(request({ id: " " }))).toThrow(PermitError);
  });

  it("refuses an unknown autonomy level instead of scoring it NaN as a pass", () => {
    expect(() => assessRequest(request({ autonomy: "yolo" as never }))).toThrow(PermitError);
  });

  it("records assessments in the desk", () => {
    const desk = new PermitDesk();
    desk.assess(request({ id: "a" }));
    desk.assess(request({ id: "b", signals: { amount: 1, "recurring flag": true, "new vendor": true } }));
    const stats = desk.stats();
    expect(stats.assessments).toBe(2);
    expect(stats.denied).toBe(1);
    expect(stats.denyRate).toBe(0.5);
    expect(desk.history().map((entry) => entry.requestId)).toEqual(["a", "b"]);
    expect(desk.get("a")?.requestId).toBe("a");
    desk.reset();
    expect(desk.stats().assessments).toBe(0);
  });
});
