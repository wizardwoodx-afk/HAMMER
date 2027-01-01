import { describe, expect, it } from "vitest";
import { scanText } from "./sensitivity";

function detectorIds(text: string): string[] {
  return scanText(text).map((finding) => finding.detectorId);
}

describe("phone-number detector", () => {
  it("still detects real phone numbers", () => {
    expect(detectorIds("call +1 555-123-4567 tomorrow")).toContain("phone-number");
  });

  it("does not read dates and timestamps as phone numbers", () => {
    for (const text of [
      "Screenshot 2026-12-17 113623.png",
      "backup 2026-12-17 11:36:23.log",
      "run at 17/12/2026 11:36",
    ]) {
      expect(detectorIds(text)).not.toContain("phone-number");
    }
  });
});
