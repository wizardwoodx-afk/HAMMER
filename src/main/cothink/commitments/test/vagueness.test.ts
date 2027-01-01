import { describe, expect, it } from "vitest";
import { assessVagueness } from "@co-think/commitments";

describe("the vagueness gate", () => {
  it("accepts concrete promises", () => {
    expect(assessVagueness("Send the revised budget to finance by Friday", true).concrete).toBe(true);
    expect(assessVagueness("Draft the launch announcement", true).concrete).toBe(true);
  });

  it("rejects hedged wording even with a deliverable", () => {
    const verdict = assessVagueness("I'll send the report sometime next week", true);
    expect(verdict.concrete).toBe(false);
    expect(verdict.reasons.join(" ")).toContain("hedged");
  });

  it("rejects statements with no deliverable", () => {
    const verdict = assessVagueness("The weather is very nice today indeed", true);
    expect(verdict.concrete).toBe(false);
    expect(verdict.reasons.join(" ")).toContain("no concrete deliverable");
  });

  it("requires a date anchor when there is no structured due time", () => {
    expect(assessVagueness("Send the revised budget to finance", false).concrete).toBe(false);
    expect(assessVagueness("Send the revised budget by Friday", false).concrete).toBe(true);
  });

  it("treats a structured due time as the anchor", () => {
    expect(assessVagueness("Send the revised budget to finance", true).concrete).toBe(true);
  });

  it("rejects text too short to be a promise", () => {
    expect(assessVagueness("Do it", true).concrete).toBe(false);
  });

  it("explains every reason it said no", () => {
    const verdict = assessVagueness("maybe", true);
    expect(verdict.concrete).toBe(false);
    expect(verdict.reasons.length).toBeGreaterThanOrEqual(2);
  });
});
