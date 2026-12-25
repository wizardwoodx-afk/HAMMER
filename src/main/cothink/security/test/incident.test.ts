import { describe, expect, it } from "vitest";
import {
  INCIDENT_STAGE_ORDER,
  IncidentDesk,
  IncidentNotFoundError,
  IncidentStateError,
  nextIncidentStage,
  notificationPlan,
  severityFromEvidence,
  severityFromTriage,
  type IncidentRecord,
} from "@co-think/security";

function open(desk: IncidentDesk, id = "inc-1", correlationKey = "phish-1"): IncidentRecord {
  return desk.open({
    id,
    correlationKey,
    at: 1_000,
    summary: "phishing link clicked",
    evidence: [{ id: "ev-1", kind: "screening", summary: "link-bait block", weight: 0.6 }],
  });
}

function driveToPostmortem(desk: IncidentDesk, id: string): IncidentRecord {
  open(desk, id);
  desk.triage(id, { exploitable: true, blastRadius: "account", dataSensitivity: "personal", confidence: 0.5 }, 2_000);
  desk.contain(id, "disabled the session", 3_000);
  desk.eradicate(id, "revoked the token", 4_000);
  desk.recover(id, "service restored", 5_000);
  return desk.postmortem(id, { rootCause: "credential pasted into chat", lessons: ["sweep before send"] }, 6_000);
}

describe("incident desk", () => {
  it("opens in the detected stage with severity from evidence", () => {
    const desk = new IncidentDesk();
    const record = open(desk);
    expect(record.stage).toBe("detected");
    expect(record.severity).toBe("elevated");
    expect(record.timeline).toHaveLength(1);
    expect(severityFromEvidence([{ weight: 2.6 }])).toBe("critical");
  });

  it("computes severity from triage facts", () => {
    expect(severityFromTriage({ exploitable: false, blastRadius: "single", dataSensitivity: "none", confidence: 0 })).toBe("low");
    expect(severityFromTriage({ exploitable: true, blastRadius: "organization", dataSensitivity: "secret", confidence: 1 })).toBe("critical");
    expect(severityFromTriage({ exploitable: true, blastRadius: "single", dataSensitivity: "personal", confidence: 0.5 })).toBe("high");
  });

  it("refuses stages out of order", () => {
    const desk = new IncidentDesk();
    open(desk);
    expect(() => desk.contain("inc-1", "x", 2)).toThrow(IncidentStateError);
    desk.triage("inc-1", { exploitable: true, blastRadius: "single", dataSensitivity: "none", confidence: 0.3 }, 3);
    expect(() => desk.triage("inc-1", { exploitable: true, blastRadius: "single", dataSensitivity: "none", confidence: 0.3 }, 4)).toThrow(
      IncidentStateError,
    );
  });

  it("walks the full lifecycle to closure", () => {
    const desk = new IncidentDesk();
    open(desk);
    const triaged = desk.triage("inc-1", { exploitable: true, blastRadius: "account", dataSensitivity: "secret", confidence: 0.8 }, 2_000);
    expect(triaged.severity).toBe("critical");
    expect(desk.contain("inc-1", "disabled the session", 3_000).stage).toBe("contained");
    expect(desk.eradicate("inc-1", "revoked token", 4_000).stage).toBe("eradicated");
    expect(desk.recover("inc-1", "service restored", 5_000).stage).toBe("recovered");
    desk.postmortem("inc-1", { rootCause: "credential pasted into chat", lessons: ["sweep before send"] }, 6_000);
    desk.addAction("inc-1", { id: "a1", summary: "rotate key", owner: "ops", dueAt: null }, 7_000);
    expect(() => desk.close("inc-1", "done", 8_000)).toThrow(IncidentStateError);
    desk.completeAction("inc-1", "a1", 8_500);
    const closed = desk.close("inc-1", "closed", 9_000);
    expect(closed.stage).toBe("closed");
    expect(closed.closedAt).toBe(9_000);
    expect(desk.stats().closed).toBe(1);
    expect(desk.stats().meanClosureMs).toBe(8_000);
  });

  it("allows a forced closure with a recorded reason", () => {
    const desk = new IncidentDesk();
    driveToPostmortem(desk, "inc-2");
    desk.addAction("inc-2", { id: "a2", summary: "training", owner: "people", dueAt: null }, 7_000);
    const closed = desk.close("inc-2", "closing anyway", 8_000, "training tracked separately");
    expect(closed.stage).toBe("closed");
    expect(closed.timeline.at(-1)?.note).toContain("Forced");
  });

  it("only escalates upward and revises with a reason", () => {
    const desk = new IncidentDesk();
    open(desk);
    expect(desk.escalate("inc-1", "high", "second report", 2_000).severity).toBe("high");
    expect(() => desk.escalate("inc-1", "elevated", "wishful", 3_000)).toThrow(IncidentStateError);
    expect(desk.reviseSeverity("inc-1", "low", "false alarm", 4_000).severity).toBe("low");
    expect(() => desk.reviseSeverity("inc-1", "high", " ", 5_000)).toThrow(IncidentStateError);
  });

  it("attaches evidence once and lets it raise severity", () => {
    const desk = new IncidentDesk();
    open(desk);
    const raised = desk.addEvidence("inc-1", { id: "ev-2", kind: "vault", summary: "key in text", weight: 2 }, 2_000);
    expect(raised.severity).toBe("critical");
    expect(() => desk.addEvidence("inc-1", { id: "ev-2", kind: "vault", summary: "again", weight: 1 }, 3_000)).toThrow(
      IncidentStateError,
    );
  });

  it("answers recurrence from the correlation key", () => {
    const desk = new IncidentDesk();
    open(desk, "inc-a");
    expect(desk.isRecurrence("inc-a")).toBe(false);
    open(desk, "inc-b");
    expect(desk.isRecurrence("inc-b")).toBe(true);
    expect(desk.recurrenceOf("inc-b").map((entry) => entry.id)).toEqual(["inc-a"]);
  });

  it("derives notification plans from severity", () => {
    expect(notificationPlan({ severity: "critical", stage: "detected" })).toEqual(["log", "inbox", "push", "page"]);
    expect(notificationPlan({ severity: "high", stage: "contained" })).toEqual(["log", "inbox", "push"]);
    expect(notificationPlan({ severity: "elevated", stage: "triaged" })).toEqual(["log", "inbox"]);
    expect(notificationPlan({ severity: "low", stage: "detected" })).toEqual(["log"]);
    expect(notificationPlan({ severity: "critical", stage: "closed" })).toEqual(["log"]);
  });

  it("reports the next stage in the fixed order", () => {
    expect(INCIDENT_STAGE_ORDER).toHaveLength(7);
    expect(nextIncidentStage("detected")).toBe("triaged");
    expect(nextIncidentStage("postmortem")).toBe("closed");
    expect(nextIncidentStage("closed")).toBeNull();
  });

  it("records drills once and rejects duplicates", () => {
    const desk = new IncidentDesk();
    desk.recordDrill({ id: "d1", at: 1, scenario: "phishing wave", findings: ["slow triage"] });
    expect(desk.drillsLog()).toHaveLength(1);
    expect(() => desk.recordDrill({ id: "d1", at: 2, scenario: "again", findings: [] })).toThrow(IncidentStateError);
  });

  it("raises typed not-found errors", () => {
    const desk = new IncidentDesk();
    expect(() => desk.get("nope")).toThrow(IncidentNotFoundError);
    expect(desk.has("nope")).toBe(false);
  });

  it("rejects malformed openings", () => {
    const desk = new IncidentDesk();
    expect(() => desk.open({ id: " ", correlationKey: "k", at: 1, summary: "x" })).toThrow(IncidentStateError);
    expect(() => desk.open({ id: "i", correlationKey: "k", at: 1, summary: " " })).toThrow(IncidentStateError);
    expect(() => desk.open({ id: "i", correlationKey: "k", at: 0, summary: "x" })).toThrow(IncidentStateError);
    open(desk, "i");
    expect(() => open(desk, "i")).toThrow(IncidentStateError);
  });
});
