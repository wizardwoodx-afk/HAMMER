import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SnapshotEntry } from "@shared/types";
import type { LiveTurn } from "../../use-live-session";
import {
  lastTurnChangedPaths,
  scopeReviewEntries,
  toReviewFile,
  wholeFileHunks,
} from "./review-pane-data";
import { ReviewPaneView, summarizeRevertOutcome } from "./review-pane";

/* The presentational ReviewPaneView pulls modules/review's DiffLines,
   whose `@/` imports the vitest alias map cannot resolve — the same
   reason the sibling inspector views carry no component tests. The
   derivations that decide scope, counts and honesty live here instead. */

const addedEntry: SnapshotEntry = {
  path: "D:\\work\\notes.md",
  state: "missing",
  stepId: "call-1",
  after: "abc",
  at: "2026-12-16T10:00:30.000Z",
};
const editedEntry: SnapshotEntry = {
  path: "D:\\work\\app.ts",
  state: "file",
  stepId: "call-2",
  before: "def",
  after: "ghi",
  at: "2026-12-16T10:00:40.000Z",
};

function turn(overrides: Partial<LiveTurn>): LiveTurn {
  return {
    id: "t",
    role: "agent",
    content: "",
    startedAt: "2026-12-16T10:00:00.000Z",
    durationMs: 0,
    ...overrides,
  } as LiveTurn;
}

describe("summarizeRevertOutcome", () => {
  it("reports only what the backend actually moved", () => {
    expect(
      summarizeRevertOutcome({ restored: ["a", "b"], removed: ["c"], left: [] }),
    ).toBe("2 restored · 1 removed");
    expect(
      summarizeRevertOutcome({
        restored: [],
        removed: [],
        left: [{ path: "d", reason: "locked" }],
      }),
    ).toBe("1 left unchanged");
    expect(summarizeRevertOutcome({ restored: [], removed: [], left: [] })).toBe(
      "Nothing changed",
    );
  });
});

describe("ReviewPaneView undo and redo controls", () => {
  it("renders both controls disabled when there is no trail", () => {
    const html = renderToStaticMarkup(
      createElement(ReviewPaneView, {
        files: [],
        scope: "last-turn",
        onScopeChange: () => undefined,
        loading: false,
        totalAdditions: 0,
        totalDeletions: 0,
        countsKnown: false,
        onUndo: () => undefined,
        onRedo: () => undefined,
        canUndo: false,
        canRedo: false,
      }),
    );
    expect(html).toContain("File change history");
    expect(html).toContain(">Undo<");
    expect(html).toContain(">Redo<");
    expect(html).toMatch(/disabled=""[^>]*>.*Undo/s);
  });
});

describe("scopeReviewEntries", () => {
  it("last-turn scope keeps only the last agent turn's steps", () => {
    const turns = [
      turn({ id: "a1", toolCalls: [] }),
      turn({
        id: "a2",
        startedAt: "2026-12-16T10:05:00.000Z",
        toolCalls: [
          {
            id: "call-2",
            tool: "edit_file",
            input: "Edit app.ts",
            output: "Updated app.ts (1 occurrence).",
            status: "done",
          },
        ] as LiveTurn["toolCalls"],
      }),
    ];
    expect(
      scopeReviewEntries([addedEntry, editedEntry], turns, "last-turn"),
    ).toEqual([editedEntry]);
    expect(
      scopeReviewEntries([addedEntry, editedEntry], turns, "session"),
    ).toHaveLength(2);
  });

  it("falls back to the window after the last user turn when no step matches", () => {
    const turns = [
      turn({ id: "u1", role: "user", startedAt: "2026-12-16T10:00:00.000Z" }),
      turn({
        id: "a1",
        startedAt: "2026-12-16T10:00:10.000Z",
        toolCalls: [
          {
            id: "other",
            tool: "edit_file",
            input: "Edit app.ts",
            output: "Updated app.ts (1 occurrence).",
            status: "done",
          },
        ] as LiveTurn["toolCalls"],
      }),
    ];
    expect(
      scopeReviewEntries([addedEntry, editedEntry], turns, "last-turn"),
    ).toEqual([addedEntry, editedEntry]);
  });

  it("is empty when there is no agent turn yet", () => {
    const turns = [turn({ id: "u1", role: "user" })];
    expect(scopeReviewEntries([addedEntry], turns, "last-turn")).toEqual([]);
  });
});

describe("lastTurnChangedPaths", () => {
  it("reads finished mutating calls only, deduped in order", () => {
    const turns = [
      turn({
        toolCalls: [
          {
            id: "1",
            tool: "write_file",
            input: "Write notes.md",
            output: "Wrote 12 bytes to notes.md",
            status: "done",
          },
          {
            id: "2",
            tool: "read_file",
            input: "Read notes.md",
            output: "File: notes.md",
            status: "done",
          },
          {
            id: "3",
            tool: "write_file",
            input: "Write notes.md",
            output: "Wrote 12 bytes to notes.md",
            status: "error",
          },
          {
            id: "4",
            tool: "write_file",
            input: "Write notes.md",
            output: "Wrote 12 bytes to notes.md",
            status: "done",
          },
        ] as LiveTurn["toolCalls"],
      }),
    ];
    expect(lastTurnChangedPaths(turns)).toEqual(["notes.md"]);
  });
});

describe("toReviewFile", () => {
  it("renders a hash-matched new file as all additions with real counts", () => {
    const file = toReviewFile(
      addedEntry,
      { encoding: "utf8", content: "one\ntwo\n" },
      true,
    );
    expect(file.status).toBe("added");
    expect(file.additions).toBe(2);
    expect(file.deletions).toBe(0);
    expect(file.hunks).toEqual(wholeFileHunks(["one", "two"], "add"));
    expect(file.hunks[0]?.header).toBe("@@ -0,0 +1,2 @@");
    expect(file.note).toBeUndefined();
  });

  it("refuses a new file whose current bytes no longer match the capture", () => {
    const file = toReviewFile(
      addedEntry,
      { encoding: "utf8", content: "changed again\n" },
      false,
    );
    expect(file.hunks).toHaveLength(0);
    expect(file.additions).toBeNull();
    expect(file.note).toContain("changed again after the captured step");
  });

  it("never fabricates removed lines for a modified file", () => {
    const file = toReviewFile(
      editedEntry,
      { encoding: "utf8", content: "alpha\nbeta\n" },
      null,
    );
    expect(file.additions).toBeNull();
    expect(file.deletions).toBeNull();
    expect(file.hunks[0]?.lines.every((l) => l.type === "ctx")).toBe(true);
    expect(file.note).toContain("no diff is claimed");
  });

  it("says so when the content cannot be read or is binary", () => {
    const missing = toReviewFile(addedEntry, undefined, null);
    expect(missing.hunks).toHaveLength(0);
    expect(missing.note).toContain("could not be read");

    const binary = toReviewFile(
      addedEntry,
      { encoding: "base64", content: "AAE=" },
      null,
    );
    expect(binary.hunks).toHaveLength(0);
    expect(binary.note).toContain("Binary");
  });

  it("labels moves with their destination", () => {
    const moved: SnapshotEntry = {
      path: "D:\\work\\old.md",
      state: "moved",
      movedTo: "D:\\work\\docs\\new.md",
      at: "2026-12-16T10:00:00.000Z",
    };
    const file = toReviewFile(moved, undefined, null);
    expect(file.status).toBe("renamed");
    expect(file.note).toContain("Moved to");
    expect(file.note).toContain("new.md");
  });
});

/* The pane's error row: a failed snapshot-trail read is said out loud with a
   retry, never rendered as "No file changes". */

function renderView(overrides: Partial<Parameters<typeof ReviewPaneView>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(ReviewPaneView, {
      files: [],
      scope: "last-turn",
      onScopeChange: () => undefined,
      loading: false,
      totalAdditions: 0,
      totalDeletions: 0,
      countsKnown: false,
      ...overrides,
    }),
  );
}

describe("ReviewPaneView error row", () => {
  it("shows the trail error and a retry instead of the empty state", () => {
    const html = renderView({ error: "snapshot trail offline", onRetry: () => undefined });
    expect(html).toContain("Could not read the file changes: snapshot trail offline");
    expect(html).toContain("Retry");
    expect(html).not.toContain("No file changes this turn");
  });

  it("keeps the ordinary empty state when nothing failed", () => {
    const html = renderView();
    expect(html).toContain("No file changes this turn");
    expect(html).not.toContain("Could not read the file changes");
  });
});

describe("ReviewPaneView loading", () => {
  it("paints no skeleton while the trail loads (the status is delayed)", () => {
    const html = renderView({ loading: true, files: [] });
    expect(html).not.toContain("si-motion-skeleton");
    expect(html).not.toContain("Loading file changes");
  });

  it("keeps the file rows when content is still loading behind them", () => {
    const file = toReviewFile(addedEntry, { encoding: "utf8", content: "hello" }, null);
    const html = renderView({ loading: true, files: [file] });
    expect(html).toContain("notes.md");
  });
});
