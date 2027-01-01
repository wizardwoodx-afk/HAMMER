import { describe, expect, it } from "vitest";
import {
  MemoryKeyValueStore,
  FileKeyValueStore,
  encodeJournalLine,
  encodeTombstoneLine,
  parseJournalLine,
  captureSnapshot,
  validateSnapshot,
  restoreSnapshot,
  saveSnapshot,
  loadSnapshot,
  stableHash,
  type FileSystemPort,
  type SnapshotContributor,
  type StoredRecord,
} from "../src/kv/index.js";

class MemoryFs implements FileSystemPort {
  private readonly files = new Map<string, string>();

  async readFile(path: string): Promise<string | null> {
    return this.files.get(path) ?? null;
  }

  async writeFile(path: string, text: string): Promise<void> {
    this.files.set(path, text);
  }

  async appendLine(path: string, line: string): Promise<void> {
    const current = this.files.get(path) ?? "";
    this.files.set(path, current.length === 0 ? line : `${current}\n${line}`);
  }

  async removeFile(path: string): Promise<void> {
    this.files.delete(path);
  }

  async listFiles(directory: string): Promise<readonly string[]> {
    const prefix = `${directory.replace(/\/+$/, "")}/`;
    return [...this.files.keys()]
      .filter((path) => path.startsWith(prefix))
      .map((path) => path.slice(prefix.length))
      .filter((name) => !name.includes("/"));
  }

  raw(path: string): string | null {
    return this.files.get(path) ?? null;
  }
}

function contributor(name: string, state: unknown): SnapshotContributor {
  return { name, snapshot: () => state, restore: () => undefined };
}

describe("namespaced key/value store", () => {
  it("isolates namespaces and orders a namespace list by sequence", async () => {
    const store = new MemoryKeyValueStore({ now: () => 10 });
    await store.put("alpha", "b", 2);
    await store.put("alpha", "a", 1);
    await store.put("beta", "z", 3);

    expect((await store.list("alpha")).map((record) => record.key)).toEqual(["b", "a"]);
    expect((await store.list("alpha")).map((record) => record.seq)).toEqual([1, 2]);
    expect((await store.list("beta")).map((record) => record.key)).toEqual(["z"]);
    expect(await store.namespaceCount()).toBe(2);
    expect(store.liveCount()).toBe(3);
  });

  it("rejects a stale expected version and accepts the current one", async () => {
    const store = new MemoryKeyValueStore();
    const first = await store.put("ns", "key", "v1");
    expect(first.ok && first.value.version).toBe(1);

    const stale = await store.put("ns", "key", "v2", 5);
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe("CONFLICT");

    const current = await store.put("ns", "key", "v2", 1);
    expect(current.ok && current.value.version).toBe(2);
  });

  it("tombstones deletes and hides removed records from reads and lists", async () => {
    const store = new MemoryKeyValueStore();
    await store.put("ns", "key", "value");
    expect(await store.delete("ns", "key")).toBe(true);
    expect(await store.delete("ns", "key")).toBe(false);
    expect(await store.get("ns", "key")).toBeNull();
    expect(await store.list("ns")).toEqual([]);

    const again = await store.put("ns", "key", "new-value");
    expect(again.ok && again.value.version).toBe(3);
    expect((await store.get("ns", "key"))?.value).toBe("new-value");
  });

  it("rejects invalid namespaces and keys", async () => {
    const store = new MemoryKeyValueStore();
    const badNamespace = await store.put("bad namespace", "key", 1);
    const badKey = await store.put("ns", "path/key", 1);
    expect(!badNamespace.ok && badNamespace.error.code).toBe("INVALID_INPUT");
    expect(!badKey.ok && badKey.error.code).toBe("INVALID_INPUT");
  });
});

describe("journal encoding", () => {
  it("round-trips puts, tombstones, blank lines and corrupt lines", () => {
    const record: StoredRecord = { key: "k", namespace: "ns", value: { a: 1 }, version: 2, writtenAt: 5, seq: 7 };
    const parsedPut = parseJournalLine(encodeJournalLine(record));
    expect(parsedPut.ok && parsedPut.value.kind === "put").toBe(true);
    if (parsedPut.ok && parsedPut.value.kind === "put") expect(parsedPut.value.record).toEqual(record);

    const parsedDelete = parseJournalLine(encodeTombstoneLine("ns", "k", 9));
    expect(parsedDelete.ok && parsedDelete.value.kind === "del").toBe(true);

    const blank = parseJournalLine("   ");
    expect(blank.ok && blank.value.kind === "skip").toBe(true);

    const corrupt = parseJournalLine("not json");
    expect(!corrupt.ok && corrupt.error.code).toBe("CORRUPT");
  });
});

describe("file-backed key/value store", () => {
  it("replays a journal into a fresh store instance", async () => {
    const fs = new MemoryFs();
    const first = new FileKeyValueStore({ fs, root: "/state", now: () => 100 });
    const saved = await first.put("pursuit", "campaign-1", { goal: "ship" });
    expect(saved.ok && saved.value.version).toBe(1);

    const second = new FileKeyValueStore({ fs, root: "/state", now: () => 200 });
    expect((await second.get("pursuit", "campaign-1"))?.value).toEqual({ goal: "ship" });
    expect((await second.list("pursuit")).map((record) => record.key)).toEqual(["campaign-1"]);
  });

  it("keeps version conflicts and tombstones across reloads", async () => {
    const fs = new MemoryFs();
    const store = new FileKeyValueStore({ fs, root: "/state" });
    await store.put("ns", "key", "v1");

    const conflict = await store.put("ns", "key", "v2", 9);
    expect(!conflict.ok && conflict.error.code).toBe("CONFLICT");

    expect(await store.delete("ns", "key")).toBe(true);
    const reloaded = new FileKeyValueStore({ fs, root: "/state" });
    expect(await reloaded.get("ns", "key")).toBeNull();
    expect(await reloaded.list("ns")).toEqual([]);

    const recreated = await reloaded.put("ns", "key", "v2");
    expect(recreated.ok && recreated.value.version).toBe(3);
  });

  it("buffers puts and tombstones until flush", async () => {
    const fs = new MemoryFs();
    const store = new FileKeyValueStore({ fs, root: "/state", buffered: true, now: () => 42 });
    await store.put("ns", "a", 1);
    await store.put("ns", "b", 2);
    expect(await store.delete("ns", "b")).toBe(true);
    expect(fs.raw("/state/ns.journal")).toBeNull();

    await store.flush();
    expect((fs.raw("/state/ns.journal") ?? "").split("\n")).toHaveLength(3);

    const reloaded = new FileKeyValueStore({ fs, root: "/state" });
    expect((await reloaded.get("ns", "a"))?.value).toBe(1);
    expect(await reloaded.get("ns", "b")).toBeNull();
  });

  it("compacts to a snapshot and still reloads, drops and counts namespaces", async () => {
    const fs = new MemoryFs();
    const store = new FileKeyValueStore({ fs, root: "/state", compactAfterLines: 2, now: () => 7 });
    await store.put("ns", "a", 1);
    await store.put("ns", "b", 2);
    expect(fs.raw("/state/ns.snapshot.json")).not.toBeNull();
    expect(fs.raw("/state/ns.journal")).toBeNull();

    const reloaded = new FileKeyValueStore({ fs, root: "/state" });
    expect((await reloaded.list("ns")).map((record) => record.key)).toEqual(["a", "b"]);
    expect(await store.namespaceCount()).toBe(1);
    expect(await store.dropNamespace("ns")).toBe(2);
    expect(await store.namespaceCount()).toBe(0);
  });

  it("continues the sequence after a snapshot-only reload", async () => {
    const fs = new MemoryFs();
    const store = new FileKeyValueStore({ fs, root: "/state", compactAfterLines: 2 });
    await store.put("ns", "a", 1);
    await store.put("ns", "b", 2); // compacts; the journal is removed

    const reloaded = new FileKeyValueStore({ fs, root: "/state" });
    await reloaded.put("ns", "c", 3);
    expect((await reloaded.list("ns")).map((record) => [record.key, record.seq])).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
  });
});

describe("engine snapshots", () => {
  it("computes a deterministic checksum and detects tampering", () => {
    const contributors = [contributor("alpha", { n: 1 }), contributor("beta", [1, 2, 3])];
    const snapshot = captureSnapshot(contributors, "0.3.0", 100);
    const expected = stableHash(JSON.stringify({ alpha: { n: 1 }, beta: [1, 2, 3] })).toString(16).padStart(8, "0");

    expect(snapshot.checksum).toBe(expected);
    expect(captureSnapshot(contributors, "0.3.0", 999).checksum).toBe(snapshot.checksum);
    expect(validateSnapshot(snapshot).ok).toBe(true);

    const tampered = { ...snapshot, contributors: { ...snapshot.contributors, alpha: { n: 2 } } };
    const checked = validateSnapshot(tampered);
    expect(!checked.ok && checked.error.code).toBe("CONFLICT");
  });

  it("restores contributors independently and reports every skip", () => {
    const restored: string[] = [];
    const alpha: SnapshotContributor = {
      name: "alpha",
      snapshot: () => ({ n: 1 }),
      restore: (state) => {
        restored.push(`alpha:${JSON.stringify(state)}`);
      },
    };
    const beta: SnapshotContributor = {
      name: "beta",
      snapshot: () => ({ n: 2 }),
      restore: () => {
        throw new Error("cannot restore beta");
      },
    };
    const gamma: SnapshotContributor = {
      name: "gamma",
      snapshot: () => ({ n: 3 }),
      restore: () => {
        restored.push("gamma");
      },
    };
    const report = restoreSnapshot(captureSnapshot([alpha, beta], "0.3.0", 1), [alpha, beta, gamma]);
    expect(report.restored).toEqual(["alpha"]);
    expect(report.skipped.map((entry) => entry.name)).toEqual(["beta", "gamma"]);
    expect(report.skipped[0].reason).toContain("cannot restore beta");
    expect(report.skipped[1].reason).toContain("no section");
    expect(restored).toEqual(['alpha:{"n":1}']);

    const broken: SnapshotContributor = {
      name: "broken",
      snapshot: () => {
        throw new Error("capture failed");
      },
      restore: () => undefined,
    };
    const withBroken = captureSnapshot([broken, alpha], "0.3.0", 2);
    const brokenReport = restoreSnapshot(withBroken, [broken, alpha]);
    expect(brokenReport.restored).toEqual(["alpha"]);
    expect(brokenReport.skipped[0].reason).toContain("source section was corrupt");
  });

  it("saves and loads validated envelopes through a key/value store", async () => {
    const store = new MemoryKeyValueStore();
    const snapshot = captureSnapshot([contributor("alpha", { n: 1 })], "0.3.0", 1);

    const saved = await saveSnapshot(store, "system", "snapshot", snapshot);
    expect(saved.ok).toBe(true);
    const loaded = await loadSnapshot(store, "system", "snapshot");
    expect(loaded.ok && loaded.value?.checksum).toBe(snapshot.checksum);
    expect(loaded.ok && loaded.value?.createdAt).toBe(1);

    const missing = await loadSnapshot(store, "system", "absent");
    expect(missing.ok && missing.value === null).toBe(true);

    await store.put("system", "tampered", { ...snapshot, checksum: "deadbeef" });
    const bad = await loadSnapshot(store, "system", "tampered");
    expect(!bad.ok && bad.error.code).toBe("CONFLICT");
  });
});
