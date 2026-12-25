import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildHunks, diffOps, diffStats, formatUnifiedDiff, hasChanges, splitLines } from "@co-think/tools";
import { ScopedFs } from "@co-think/tools";
import { StagedWriter } from "@co-think/tools";
import type { Capability } from "@co-think/contracts";
import { nowIso } from "@co-think/contracts";

let root: string;

function capabilityFor(rootPath: string): Capability[] {
  return [
    {
      id: "cap-1",
      grantId: "grant-1",
      runId: "run-1",
      canonicalRoot: rootPath,
      operations: ["read", "list", "search", "create", "edit"],
      issuedAt: nowIso(),
      expiresAt: null,
      contentHashBinding: null,
    },
  ];
}

beforeAll(() => {
  root = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-tools-"));
  nodeFs.writeFileSync(nodePath.join(root, "original.txt"), "line1\nline2\nline3\n");
});

afterAll(() => {
  nodeFs.rmSync(root, { recursive: true, force: true });
});

describe("diff engine", () => {
  it("detects no-change", () => {
    const lines = splitLines("a\nb\nc");
    expect(hasChanges(lines, lines)).toBe(false);
  });

  it("computes correct LCS ops for simple edits", () => {
    const ops = diffOps(splitLines("a\nb\nc"), splitLines("a\nx\nc"));
    const added = ops.filter((op) => op.kind === "insert").length;
    const removed = ops.filter((op) => op.kind === "delete").length;
    expect(added).toBe(1);
    expect(removed).toBe(1);
    const stats = diffStats(splitLines("a\nb\nc"), splitLines("a\nx\nc"));
    expect(stats.additions).toBe(1);
    expect(stats.deletions).toBe(1);
  });

  it("handles pure insertions and deletions", () => {
    expect(diffStats([], splitLines("a\nb")).additions).toBe(2);
    expect(diffStats(splitLines("a\nb"), []).deletions).toBe(2);
  });

  it("produces hunks with context", () => {
    const oldText = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const newText = oldText.replace("line 10", "line 10 edited");
    const hunks = buildHunks(diffOps(splitLines(oldText), splitLines(newText)), 3);
    expect(hunks.length).toBe(1);
    expect(hunks[0]!.lines.some((line) => line.kind === "remove")).toBe(true);
    expect(hunks[0]!.lines.some((line) => line.kind === "add")).toBe(true);
  });

  it("formats a unified diff with headers", () => {
    const diff = formatUnifiedDiff(splitLines("a\nb"), splitLines("a\nB"), { fromLabel: "a/old", toLabel: "b/new" });
    expect(diff.startsWith("--- a/old\n+++ b/new")).toBe(true);
    expect(diff).toContain("@@");
    expect(diff).toContain("-b");
    expect(diff).toContain("+B");
  });
});

describe("ScopedFs", () => {
  it("reads files inside capability scope", () => {
    const fs = new ScopedFs(capabilityFor(root));
    const read = fs.readText("read", nodePath.join(root, "original.txt"), 1000);
    expect(read.text).toContain("line2");
    expect(read.contentHash.startsWith("sha256:")).toBe(true);
  });

  it("refuses paths outside the capability root", () => {
    const fs = new ScopedFs(capabilityFor(root));
    expect(() => fs.check("read", "/etc/passwd")).toThrow();
  });

  it("refuses operations not covered by the capability", () => {
    const fs = new ScopedFs([
      { ...capabilityFor(root)[0]!, operations: ["read"] },
    ]);
    expect(() => fs.check("edit", nodePath.join(root, "original.txt"))).toThrow();
  });

  it("refuses internal app directories", () => {
    const fs = new ScopedFs(capabilityFor(root));
    expect(() => fs.check("read", nodePath.join(root, ".cowork-staging", "x"))).toThrow();
  });

  it("refuses an alias that resolves into an internal app directory", () => {
    const fs = new ScopedFs(capabilityFor(root));
    const staging = nodePath.join(root, ".cowork-staging");
    nodeFs.mkdirSync(staging, { recursive: true });
    nodeFs.writeFileSync(nodePath.join(staging, "x"), "internal");
    const alias = nodePath.join(root, "staging-alias");
    try {
      nodeFs.symlinkSync(staging, alias, "dir");
    } catch {
      nodeFs.rmSync(staging, { recursive: true, force: true });
      return; // symlink creation not permitted on this host
    }
    try {
      expect(() => fs.check("read", nodePath.join(alias, "x"))).toThrow();
    } finally {
      nodeFs.rmSync(alias, { force: true });
      nodeFs.rmSync(staging, { recursive: true, force: true });
    }
  });
});

describe("StagedWriter", () => {
  it("stages, previews a diff, commits atomically, and records the backup", () => {
    const fs = new ScopedFs(capabilityFor(root));
    const writer = new StagedWriter(fs);
    const target = nodePath.join(root, "original.txt");
    const staged = writer.stage({
      actionId: "act-a",
      targetPath: target,
      newContent: "line1\nEDITED\nline3\n",
      at: nowIso(),
    });
    expect(staged.originalHash).not.toBeNull();
    expect(staged.diffText).toContain("-line2");
    expect(staged.diffText).toContain("+EDITED");
    const commit = writer.commit("act-a", nowIso());
    expect(commit.committedHash).toBe(staged.newHash);
    expect(commit.backupPath).not.toBeNull();
    expect(nodeFs.readFileSync(target, "utf8")).toBe("line1\nEDITED\nline3\n");
    // undo restores the original
    writer.undo("act-a", nowIso());
    expect(nodeFs.readFileSync(target, "utf8")).toBe("line1\nline2\nline3\n");
  });

  it("refuses to commit when the target changed after staging (stale guard)", () => {
    const fs = new ScopedFs(capabilityFor(root));
    const writer = new StagedWriter(fs);
    const target = nodePath.join(root, "stale.txt");
    nodeFs.writeFileSync(target, "v1\n");
    writer.stage({ actionId: "act-b", targetPath: target, newContent: "v2\n", at: nowIso() });
    nodeFs.writeFileSync(target, "user-edited\n");
    expect(() => writer.commit("act-b", nowIso())).toThrow();
    writer.discard("act-b");
  });

  it("undo refuses to clobber later user edits", () => {
    const fs = new ScopedFs(capabilityFor(root));
    const writer = new StagedWriter(fs);
    const target = nodePath.join(root, "undo-guard.txt");
    nodeFs.writeFileSync(target, "original\n");
    writer.stage({ actionId: "act-c", targetPath: target, newContent: "mine\n", at: nowIso() });
    writer.commit("act-c", nowIso());
    nodeFs.writeFileSync(target, "user edit after commit\n");
    expect(() => writer.undo("act-c", nowIso())).toThrow();
  });

  it("creating a new file then undoing removes it", () => {
    const fs = new ScopedFs(capabilityFor(root));
    const writer = new StagedWriter(fs);
    const target = nodePath.join(root, "fresh.md");
    writer.stage({ actionId: "act-d", targetPath: target, newContent: "# new\n", at: nowIso() });
    writer.commit("act-d", nowIso());
    expect(nodeFs.existsSync(target)).toBe(true);
    writer.undo("act-d", nowIso());
    expect(nodeFs.existsSync(target)).toBe(false);
  });
});
