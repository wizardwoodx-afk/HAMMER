import { describe, expect, it } from "vitest";
import type { HandoffCapsule } from "@co-think/contracts";
import { formatCapsuleAsText, previewAll, previewCapsule } from "@co-think/selfimpulse";

function capsule(overrides: Partial<HandoffCapsule> = {}): HandoffCapsule {
  return {
    id: "handoff-1",
    createdAt: "2026-11-15T12:00:00.000Z",
    sourceApp: "co-think",
    runId: "run-1",
    title: "Budget review",
    summary: "The budget run produced a verified draft and needs finance sign-off.",
    surface: "activity",
    selfimpulseMode: "cowork",
    positions: ["receipts"],
    artifactIds: ["art-1", "art-2"],
    openQuestions: ["Who signs off on the EUR totals?"],
    goalId: null,
    expiresAt: null,
    ...overrides
  };
}

describe("capsule preview", () => {
  it("describes the destination without opening it", () => {
    const preview = previewCapsule(capsule());
    expect(preview.deepLink.route).toBe("cothink");
    expect(preview.deepLink.cothinkTab).toBe("activity");
    expect(preview.surface).toBe("activity");
    expect(preview.mode).toBe("cowork");
    expect(preview.artifactCount).toBe(2);
  });

  it("puts open questions in the headline and the text", () => {
    const preview = previewCapsule(capsule({ openQuestions: ["One?", "Two?"] }));
    expect(preview.headline).toContain("2 open questions");
    expect(preview.asText).toContain("Open questions:");
    expect(preview.asText).toContain("- One?");
  });

  it("renders a plain-text form with title, destination and footer", () => {
    const text = formatCapsuleAsText(capsule());
    expect(text).toContain("Budget review");
    expect(text).toContain("Open in: Home · Activity");
    expect(text).toContain("Capsule handoff-1");
  });

  it("previews a list in order", () => {
    const previews = previewAll([capsule({ id: "a" }), capsule({ id: "b", title: "Second" })]);
    expect(previews.map((preview) => preview.capsuleId)).toEqual(["a", "b"]);
  });

  it("trims blank lines from the summary", () => {
    const preview = previewCapsule(capsule({ summary: "First line.\n\n  \nSecond line." }));
    expect(preview.summaryLines).toEqual(["First line.", "Second line."]);
  });
});