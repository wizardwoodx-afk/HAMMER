import { describe, expect, it } from "vitest";
import { editStatsFromCall, lineDiffStat, parsePatchOutput } from "./edit-stats";

describe("edit stats", () => {
  it("counts line additions and removals from a snippet diff", () => {
    expect(lineDiffStat("a\nb\nc", "a\nB\nc")).toEqual({ added: 1, removed: 1 });
    expect(lineDiffStat("", "x\ny\n")).toEqual({ added: 2, removed: 0 });
    expect(lineDiffStat("x\ny", "")).toEqual({ added: 0, removed: 2 });
    expect(lineDiffStat("same", "same")).toEqual({ added: 0, removed: 0 });
  });

  it("reads the apply_changes outcome report, but not a dry run or a rejection", () => {
    const output = [
      "Applied 2 edits across 2 files.",
      "  src/a.ts  +12 −3",
      "  src/b.ts  +1 −0",
      "Total  +13 −3",
    ].join("\n");
    expect(parsePatchOutput(output)).toEqual([
      { path: "src/a.ts", added: 12, removed: 3 },
      { path: "src/b.ts", added: 1, removed: 0 },
    ]);
    expect(
      parsePatchOutput("Dry run: 2 edits across 1 file would apply cleanly. Nothing was written."),
    ).toBeUndefined();
    expect(parsePatchOutput("Batch rejected: 1 of 2 edits failed. Nothing on disk was changed.")).toBeUndefined();
  });

  it("derives write_file stats from the content argument", () => {
    expect(
      editStatsFromCall("write_file", { path: "src/new.ts", content: "one\ntwo\n" }, "Wrote 8 bytes to src/new.ts"),
    ).toEqual([{ path: "src/new.ts", added: 2, removed: 0 }]);
    expect(editStatsFromCall("write_file", "{}", "Wrote 2 bytes to a.ts")).toBeUndefined();
  });

  it("derives edit_file stats from the diff and the reported occurrence count", () => {
    expect(
      editStatsFromCall(
        "edit_file",
        { path: "src/a.ts", old_text: "x", new_text: "y" },
        "Updated src/a.ts (1 occurrence).",
      ),
    ).toEqual([{ path: "src/a.ts", added: 1, removed: 1 }]);
    expect(
      editStatsFromCall(
        "edit_file",
        { path: "src/a.ts", old_text: "x", new_text: "y", replace_all: true },
        "Updated src/a.ts (4 occurrences).",
      ),
    ).toEqual([{ path: "src/a.ts", added: 4, removed: 4 }]);
    expect(
      editStatsFromCall("edit_file", { path: "a.ts", old_text: "x", new_text: "y" }, "Old text was not found in the file."),
    ).toBeUndefined();
  });

  it("parses apply_changes output and never invents stats for other tools", () => {
    expect(
      editStatsFromCall(
        "apply_changes",
        { edits: [] },
        "Applied 1 edit across 1 file.\n  src/a.ts  +2 −1\nTotal  +2 −1",
      ),
    ).toEqual([{ path: "src/a.ts", added: 2, removed: 1 }]);
    expect(editStatsFromCall("read_file", { path: "a.ts" }, "content")).toBeUndefined();
  });
});
