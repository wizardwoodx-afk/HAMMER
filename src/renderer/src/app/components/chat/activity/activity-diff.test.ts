import { describe, expect, it } from "vitest";
import {
  countUnifiedDiff,
  diffCountsFor,
  parseEditSummary,
  sumEditStats,
} from "./activity-diff";

const GIT_DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1234567..89abcde 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,4 @@",
  " const keep = 1;",
  "-const old = 2;",
  "+const next = 2;",
  "+const extra = 3;",
  " const tail = 4;",
].join("\n");

describe("activity diff counts", () => {
  it("counts hunk lines and never the +++/--- headers", () => {
    expect(countUnifiedDiff(GIT_DIFF)).toEqual({ added: 2, removed: 1 });
    expect(
      countUnifiedDiff("@@ -1 +1 @@\n-only old\n+only new\n"),
    ).toEqual({ added: 1, removed: 1 });
    expect(
      countUnifiedDiff(
        [
          "@@ -1 +1 @@",
          "-one",
          "+one!",
          "--- a/second.ts",
          "+++ b/second.ts",
          "@@ -1 +1 @@",
          "-two",
          "+two!",
        ].join("\n"),
      ),
    ).toEqual({ added: 2, removed: 2 });
  });

  it("ignores prose that only looks like a diff", () => {
    expect(countUnifiedDiff("all good +1 -0")).toBeUndefined();
    expect(countUnifiedDiff("")).toBeUndefined();
    expect(countUnifiedDiff("--- a\n+++ b\n")).toBeUndefined();
  });

  it("reads the patch tool's own summary line", () => {
    expect(
      parseEditSummary(
        "Successfully applied patch to a.ts (+12/-3 lines). Syntax validation passed.",
      ),
    ).toEqual({ added: 12, removed: 3 });
    expect(parseEditSummary("No changes were needed.")).toBeUndefined();
  });

  it("sums per-file stats and prefers them over the output", () => {
    expect(
      sumEditStats([
        { added: 2, removed: 1 },
        { added: 1, removed: 0 },
      ]),
    ).toEqual({ added: 3, removed: 1 });
    expect(sumEditStats([])).toBeUndefined();
    expect(sumEditStats([{ added: 0, removed: 0 }])).toBeUndefined();
    expect(
      diffCountsFor({ edits: [{ added: 4, removed: 2 }], output: GIT_DIFF }),
    ).toEqual({ added: 4, removed: 2 });
    expect(diffCountsFor({ output: GIT_DIFF })).toEqual({ added: 2, removed: 1 });
    expect(diffCountsFor({})).toBeUndefined();
  });
});
