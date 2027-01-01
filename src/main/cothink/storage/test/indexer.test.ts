import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { nowIso } from "@co-think/contracts";
import { openDatabase, runMigrations, WorkspaceIndexer, type SqliteDatabase, type WorkspaceHit } from "@co-think/storage";

let root: string;
let outside: string;
let db: SqliteDatabase;
let indexer: WorkspaceIndexer;

beforeEach(() => {
  root = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-index-"));
  outside = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-index-outside-"));
  db = openDatabase({ path: ":memory:", synchronous: "OFF" });
  runMigrations(db, nowIso());
  indexer = new WorkspaceIndexer(db);
});

afterEach(() => {
  db.close();
  nodeFs.rmSync(root, { recursive: true, force: true });
  nodeFs.rmSync(outside, { recursive: true, force: true });
});

function search(text: string): readonly WorkspaceHit[] {
  return indexer.search({ text, allowedRoots: [root], maxHits: 10, maxExcerptChars: 120 });
}

describe("workspace index excerpts", () => {
  it("returns an excerpt for a file that stayed inside its root", () => {
    nodeFs.writeFileSync(nodePath.join(root, "notes.txt"), "alpha needle omega");
    indexer.reindexRoots([root], new AbortController().signal);

    const hits = search("needle");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.excerpt).toContain("needle");
    expect(indexer.excerptRefusals()).toHaveLength(0);
  });

  it("refuses to read an indexed path swapped for an escaping symlink", () => {
    const inside = nodePath.join(root, "secret.txt");
    nodeFs.writeFileSync(inside, "inside needle");
    indexer.reindexRoots([root], new AbortController().signal);
    // Sanity: the entry is indexed and its excerpt is readable before the swap.
    expect(search("needle")).toHaveLength(1);

    const outsideFile = nodePath.join(outside, "outside.txt");
    nodeFs.writeFileSync(outsideFile, "outside needle");
    nodeFs.rmSync(inside);
    try {
      nodeFs.symlinkSync(outsideFile, inside);
    } catch {
      // The host cannot create symlinks (e.g. Windows without developer
      // mode): the swap cannot be simulated, so the containment case is skipped.
      return;
    }

    // The FTS row still matches, but the query-time containment check must
    // refuse to read the file now that it resolves outside the indexed root.
    expect(search("needle")).toHaveLength(0);
    const refusals = indexer.excerptRefusals();
    expect(refusals).toHaveLength(1);
    expect(refusals[0]!.path).toBe(inside);
    expect(refusals[0]!.root).toBe(root);
    expect(refusals[0]!.reason).toContain("inside the indexed root");
  });

  it("refuses when an indexed directory is swapped for an escaping junction", () => {
    const sub = nodePath.join(root, "sub");
    nodeFs.mkdirSync(sub);
    nodeFs.writeFileSync(nodePath.join(sub, "secret.txt"), "inside needle");
    indexer.reindexRoots([root], new AbortController().signal);
    expect(search("needle")).toHaveLength(1);

    nodeFs.writeFileSync(nodePath.join(outside, "secret.txt"), "outside needle");
    nodeFs.rmSync(sub, { recursive: true, force: true });
    try {
      // A Windows junction needs no elevation; POSIX uses a directory symlink.
      nodeFs.symlinkSync(outside, sub, process.platform === "win32" ? "junction" : "dir");
    } catch {
      return;
    }

    expect(search("needle")).toHaveLength(0);
    const refusals = indexer.excerptRefusals();
    expect(refusals.length).toBeGreaterThanOrEqual(1);
    expect(refusals[refusals.length - 1]!.path).toBe(nodePath.join(sub, "secret.txt"));
  });
});
