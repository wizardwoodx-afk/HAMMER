import { describe, expect, it } from "vitest";
import {
  bestSuggestion,
  scoreCandidates,
  suggestPosition,
  suggestPositions,
  type SuggestionInput
} from "@co-think/selfimpulse";

const CASES: readonly SuggestionInput[] = [
  { requestedSurface: "controls", runBlocked: true },
  { runBlocked: true, openQuestions: ["one"], artifactCount: 2 },
  { awaitingPlanApproval: true, openQuestions: ["one"] },
  { openQuestions: ["Who signs off?"] },
  { artifactCount: 3 },
  { runCompleted: true },
  {}
];

describe("scored suggestions", () => {
  it("lists every surface as a candidate, highest score first", () => {
    const candidates = scoreCandidates({ runBlocked: true, artifactCount: 2 });
    expect(candidates).toHaveLength(5);
    expect(candidates[0]!.surface).toBe("activity");
    for (let i = 1; i < candidates.length; i += 1) {
      expect(candidates[i - 1]!.score).toBeGreaterThanOrEqual(candidates[i]!.score);
    }
  });

  it("never disagrees with the first-match suggestPosition", () => {
    for (const input of CASES) {
      const authoritative = suggestPosition(input);
      const ranked = suggestPositions(input);
      expect(ranked[0]!.surface).toBe(authoritative.surface);
      expect(ranked[0]!.overridden).toBe(authoritative.overridden);
    }
  });

  it("produces a confidence between 0 and 1", () => {
    const ranked = suggestPositions({ awaitingPlanApproval: true });
    for (const row of ranked) {
      expect(row.confidence).toBeGreaterThanOrEqual(0);
      expect(row.confidence).toBeLessThanOrEqual(1);
    }
  });

  it("an explicit request is the top candidate and marked overridden", () => {
    const top = bestSuggestion({ runBlocked: true, requestedSurface: "controls" });
    expect(top?.surface).toBe("controls");
    expect(top?.overridden).toBe(true);
  });

  it("carries the candidate list on each row for the reviewer", () => {
    const ranked = suggestPositions({ artifactCount: 1 });
    expect(ranked[0]!.candidates).toHaveLength(5);
  });

  it("returns null from bestSuggestion only when the list is empty", () => {
    expect(bestSuggestion({})).not.toBeNull();
  });
});