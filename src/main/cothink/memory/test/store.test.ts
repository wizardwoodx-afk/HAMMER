import { describe, expect, it } from "vitest";
import {
  MemoryError,
  MemoryStore,
  contentFingerprint,
  dayKeyOf,
  fixedClock,
  memoryErrorCodeOf,
} from "@co-think/memory";
import type { MemoryPersistencePort, MemorySnapshot } from "@co-think/memory";
import { DAY, NOW, storeOf } from "./fixtures.js";

function writeFact(store: MemoryStore, content: string, overrides: Partial<Parameters<MemoryStore["write"]>[0]> = {}) {
  return store.write({ kind: "fact", content, source: "user-said", at: NOW, ...overrides });
}

class MemoryPort implements MemoryPersistencePort {
  data: MemorySnapshot | null = null;
  saves: MemorySnapshot[] = [];
  failSave = false;
  failLoad = false;

  async load(): Promise<MemorySnapshot | null> {
    if (this.failLoad) throw new Error("load down");
    return this.data;
  }

  async save(snapshot: MemorySnapshot): Promise<void> {
    if (this.failSave) throw new Error("save down");
    this.data = snapshot;
    this.saves.push(snapshot);
  }
}

describe("writes", () => {
  it("creates a deterministic record graded by kind and source", () => {
    const store = storeOf();
    const content = "The blue notebook contains the reading list";
    const result = writeFact(store, content);
    expect(result.outcome).toBe("created");
    expect(result.record.id).toBe(`mem_fact_${contentFingerprint(content)}`);
    expect(result.record.salience).toBe(0.6);
    expect(result.record.confidence).toBe(0.9);
    expect(result.record.stabilityDays).toBe(60);
    expect(result.record.status).toBe("active");
    expect(result.record.fingerprint).toBe(contentFingerprint(content));
    expect(store.size).toBe(1);
  });

  it("reinforces an exact duplicate instead of storing it twice", () => {
    const store = storeOf();
    const first = writeFact(store, "The blue notebook contains the reading list");
    const second = writeFact(store, "  the blue notebook contains the reading list. ", { confidence: 0.95 });
    expect(second.outcome).toBe("reinforced");
    expect(second.record.id).toBe(first.record.id);
    expect(second.record.confidence).toBeGreaterThanOrEqual(first.record.confidence);
    expect(store.size).toBe(1);
  });

  it("keeps the same content under different kinds as separate records", () => {
    const store = storeOf();
    const fact = writeFact(store, "I like tea");
    const preference = store.write({ kind: "preference", content: "I like tea", source: "user-said", at: NOW });
    expect(preference.record.id).not.toBe(fact.record.id);
    expect(store.size).toBe(2);
  });

  it("rejects malformed writes with typed errors", () => {
    const store = storeOf();
    const cases: Array<() => unknown> = [
      () => store.write({ kind: "fact", content: "   ", source: "user-said", at: NOW }),
      () => store.write({ kind: "nope" as never, content: "x y z", source: "user-said", at: NOW }),
      () => store.write({ kind: "fact", content: "x y z", source: "pigeon" as never, at: NOW }),
      () => store.write({ kind: "fact", content: "x y z", source: "user-said", at: Number.NaN }),
      () => store.write({ kind: "fact", content: "x y z", source: "user-said", at: NOW, salience: 2 }),
      () => store.write({ kind: "fact", content: "x y z", source: "user-said", at: NOW, confidence: -1 }),
      () => store.write({ kind: "fact", content: "x y z", source: "user-said", at: NOW, stabilityDays: 0 }),
    ];
    for (const run of cases) {
      try {
        run();
        throw new Error("expected a MemoryError");
      } catch (error) {
        expect(error).toBeInstanceOf(MemoryError);
        expect(memoryErrorCodeOf(error)).toBe("memory/invalid-input");
      }
    }
  });
});

describe("reads", () => {
  it("retrieves by id, kind, status, and day", () => {
    const store = storeOf();
    const a = writeFact(store, "The lease requires notice", { at: NOW });
    const b = writeFact(store, "A train ticket was purchased", { at: NOW + DAY });
    const c = writeFact(store, "An archived old fact", { at: NOW, status: "archived" });

    expect(store.get(a.record.id)).toBe(a.record);
    expect(store.get("missing")).toBeNull();
    expect(store.has(b.record.id)).toBe(true);
    expect(store.all()).toHaveLength(3);
    expect(store.active().map((r) => r.id)).toEqual([a.record.id, b.record.id]);
    expect(store.byKind("fact")).toHaveLength(2);
    expect(store.byKind("fact", true)).toHaveLength(3);
    expect(store.byDay(dayKeyOf(NOW)).map((r) => r.id)).toEqual([a.record.id, c.record.id]);
    expect(dayKeyOf(NOW + DAY)).not.toBe(dayKeyOf(NOW));
  });

  it("ranks recall hits and reinforces what it serves", () => {
    const store = storeOf();
    const strong = writeFact(store, "The blue notebook holds the reading list", { salience: 0.9 });
    const weak = writeFact(store, "The blue notebook was left on a train", { salience: 0.1 });
    const hits = store.recall({ text: "blue notebook" });
    expect(hits.map((h) => h.record.id)).toEqual([strong.record.id, weak.record.id]);
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
    expect(hits[0]!.matchedOn).toEqual(["blue", "notebook"]);
    expect(store.get(strong.record.id)?.recallCount).toBe(1);
    expect(store.get(weak.record.id)?.recallCount).toBe(1);
    expect(store.get(strong.record.id)?.lastRecalledAt).toBe(NOW);
    expect(store.get(strong.record.id)!.salience).toBeGreaterThan(0.9);
  });

  it("filters recall by kind, window, salience, limit, and archive flag", () => {
    const store = storeOf();
    writeFact(store, "A fact about the registrar", { at: NOW - 400 * DAY, salience: 0.1, stabilityDays: 10 });
    const recent = store.write({ kind: "commitment", content: "Waiting on the registrar", source: "user-said", at: NOW });
    const archived = writeFact(store, "An archived registrar note", { at: NOW, status: "archived" });
    const quarantined = writeFact(store, "A quarantined registrar note", { at: NOW, status: "quarantined" });

    expect(store.recall({ text: "registrar", kinds: ["commitment"] }).map((h) => h.record.id)).toEqual([recent.record.id]);
    expect(store.recall({ text: "registrar", since: NOW - DAY })).toHaveLength(1);
    expect(store.recall({ text: "registrar", until: NOW - DAY })).toHaveLength(1);
    expect(store.recall({ text: "registrar", limit: 1 })).toHaveLength(1);
    expect(store.recall({ text: "registrar", includeArchived: true }).map((h) => h.record.id)).toContain(archived.record.id);
    expect(store.recall({ text: "registrar", includeArchived: true }).map((h) => h.record.id)).not.toContain(quarantined.record.id);
    expect(store.get(archived.record.id)?.recallCount).toBe(0);
    expect(store.recall({ text: "registrar", minSalience: 0.5 })).toHaveLength(1);
    expect(store.recall({ text: "" }).length).toBe(2);
  });

  it("excludes decayed records from a salience floor", () => {
    const store = storeOf();
    writeFact(store, "A very old memory", { at: NOW - 1000 * DAY, salience: 0.1, stabilityDays: 1 });
    expect(store.recall({ text: "memory", minSalience: 0.5 })).toHaveLength(0);
    expect(store.recall({ text: "memory" })).toHaveLength(1);
  });
});

describe("reinforce, link, archive", () => {
  it("reinforces explicitly and rejects unknown ids", () => {
    const store = storeOf();
    const written = writeFact(store, "The blue notebook contains the reading list");
    const updated = store.reinforce(written.record.id, NOW + DAY);
    expect(updated.recallCount).toBe(1);
    expect(updated.lastRecalledAt).toBe(NOW + DAY);
    try {
      store.reinforce("missing");
      throw new Error("expected a MemoryError");
    } catch (error) {
      expect(memoryErrorCodeOf(error)).toBe("memory/not-found");
    }
  });

  it("links records bidirectionally and refuses bad pairs", () => {
    const store = storeOf();
    const a = writeFact(store, "The blue notebook contains the reading list");
    const b = writeFact(store, "The reading list is on the shelf");
    expect(store.link(a.record.id, b.record.id)).toBe(true);
    expect(store.get(a.record.id)?.links).toContain(b.record.id);
    expect(store.get(b.record.id)?.links).toContain(a.record.id);
    expect(store.link(a.record.id, a.record.id)).toBe(false);
    expect(store.link(a.record.id, "missing")).toBe(false);
  });

  it("archives records with a timestamp", () => {
    const store = storeOf();
    const written = writeFact(store, "The lease requires notice");
    const archived = store.archive(written.record.id);
    expect(archived.status).toBe("archived");
    expect(archived.archivedAt).toBe(NOW);
    expect(store.byKind("fact")).toHaveLength(0);
    expect(store.byKind("fact", true)).toHaveLength(1);
    expect(() => store.archive("missing")).toThrowError(MemoryError);
  });
});

describe("absorb and consolidate", () => {
  it("absorbs a write into an existing record", () => {
    const store = storeOf();
    const written = writeFact(store, "The blue notebook contains the reading list", { tags: ["one"], links: ["x"] });
    const outcome = store.absorb(written.record.id, {
      kind: "fact",
      content: "The blue notebook contains the reading list and a receipt",
      source: "document",
      at: NOW + DAY,
      tags: ["two"],
      links: ["y", written.record.id],
      payload: { note: "merged" },
    });
    expect(outcome.kept).toBe(written.record.id);
    expect(outcome.similarity).toBeGreaterThan(0.5);
    const record = store.get(written.record.id)!;
    expect(record.tags).toEqual(["one", "two"]);
    expect(record.links).toEqual(["x", "y"]);
    expect(record.payload.note).toBe("merged");
    expect(record.updatedAt).toBe(NOW + DAY);
    expect(() => store.absorb("missing", { kind: "fact", content: "x y z", source: "user-said", at: NOW })).toThrowError(MemoryError);
  });

  it("consolidates near-duplicates and expires the decayed", () => {
    const store = storeOf();
    writeFact(store, "The weekly review of the whole project moves to Sunday evenings");
    writeFact(store, "The weekly review of the whole project moves to Sunday evenings today");
    writeFact(store, "A very old memory", { at: NOW - 1000 * DAY, salience: 0.05, stabilityDays: 1 });
    const report = store.consolidate();
    expect(report.merged).toHaveLength(1);
    expect(report.expired).toHaveLength(1);
    expect(store.size).toBe(2);
    expect(store.all().some((r) => r.status === "archived")).toBe(true);
    expect(store.diagnostics().consolidations).toBeGreaterThan(0);
    expect(store.diagnostics().expirations).toBe(1);
  });

  it("merges an explicit subset and validates its ids", () => {
    const store = storeOf();
    const a = writeFact(store, "The weekly review of the whole project moves to Sunday evenings");
    const b = writeFact(store, "The weekly review of the whole project moves to Sunday evenings today");
    const outcomes = store.merge([a.record.id, b.record.id]);
    expect(outcomes).toHaveLength(1);
    expect(store.size).toBe(1);
    expect(() => store.merge([a.record.id])).toThrowError(MemoryError);
    expect(() => store.merge([a.record.id, "missing"])).toThrowError(MemoryError);
  });
});

describe("purge", () => {
  it("removes records with a reason and keeps an audit log", () => {
    const store = storeOf();
    const a = writeFact(store, "The lease requires notice");
    const b = writeFact(store, "A train ticket was purchased");
    const removed = store.purge([a.record.id, "missing"], "user asked to forget");
    expect(removed).toEqual([a.record.id]);
    expect(store.size).toBe(1);
    expect(store.purgeLog()).toEqual([{ id: a.record.id, at: NOW, reason: "user asked to forget" }]);
    expect(store.purgeLog()[0]!.id).not.toBe(b.record.id);
    try {
      store.purge([b.record.id], "   ");
      throw new Error("expected a MemoryError");
    } catch (error) {
      expect(memoryErrorCodeOf(error)).toBe("memory/invalid-input");
    }
  });

  it("purges a whole day by its key", () => {
    const store = storeOf();
    writeFact(store, "The lease requires notice", { at: NOW });
    writeFact(store, "A train ticket was purchased", { at: NOW + DAY });
    const removed = store.purgeByDay(dayKeyOf(NOW), "day delete");
    expect(removed).toHaveLength(1);
    expect(store.size).toBe(1);
  });
});

describe("snapshots and persistence", () => {
  it("round-trips whole state", () => {
    const store = storeOf();
    writeFact(store, "The lease requires notice");
    writeFact(store, "A train ticket was purchased");
    const snapshot = store.snapshot();
    expect(snapshot.version).toBe(1);
    writeFact(store, "A later observation");
    expect(store.size).toBe(3);
    store.restore(snapshot);
    expect(store.size).toBe(2);
  });

  it("rejects unsupported and malformed snapshots", () => {
    const store = storeOf();
    writeFact(store, "The lease requires notice");
    const snapshot = store.snapshot();
    expect(() => store.restore({ ...snapshot, version: 99 })).toThrowError(MemoryError);
    expect(() => store.restore({ ...snapshot, records: [snapshot.records[0]!, snapshot.records[0]!] })).toThrowError(MemoryError);
    expect(() => store.restore({ ...snapshot, records: [{ ...snapshot.records[0]!, content: "" }] })).toThrowError(MemoryError);
  });

  it("persists through the port and fails typed without one", async () => {
    const store = storeOf();
    writeFact(store, "The lease requires notice");
    await expect(store.persist()).rejects.toMatchObject({ code: "memory/persistence-unavailable" });

    const port = new MemoryPort();
    const persistent = new MemoryStore({ clock: fixedClock(NOW), persistence: port });
    writeFact(persistent, "The lease requires notice");
    const saved = await persistent.persist();
    expect(port.saves).toHaveLength(1);
    expect(saved.records).toHaveLength(1);

    port.failSave = true;
    await expect(persistent.persist()).rejects.toMatchObject({ code: "memory/persistence-failed" });
  });

  it("opens from a port and reports load failures", async () => {
    const port = new MemoryPort();
    const source = new MemoryStore({ clock: fixedClock(NOW), persistence: port });
    writeFact(source, "The lease requires notice");
    await source.persist();

    const reopened = await MemoryStore.open(port, { clock: fixedClock(NOW + DAY) });
    expect(reopened.size).toBe(1);
    expect(reopened.now).toBe(NOW + DAY);

    port.failLoad = true;
    await expect(MemoryStore.open(port)).rejects.toMatchObject({ code: "memory/persistence-failed" });
  });
});

describe("diagnostics", () => {
  it("counts statuses, kinds, operations, and mean salience", () => {
    const store = storeOf();
    writeFact(store, "The lease requires notice");
    writeFact(store, "A train ticket was purchased", { status: "quarantined" });
    writeFact(store, "An old archived fact", { status: "archived" });
    store.recall({ text: "lease" });
    const diag = store.diagnostics();
    expect(diag.total).toBe(3);
    expect(diag.active).toBe(1);
    expect(diag.quarantined).toBe(1);
    expect(diag.archived).toBe(1);
    expect(diag.byKind["fact"]).toBe(3);
    expect(diag.writes).toBe(3);
    expect(diag.recalls).toBe(1);
    expect(diag.meanEffectiveSalience).toBeGreaterThan(0);
    const empty = new MemoryStore({ clock: fixedClock(NOW) });
    expect(empty.diagnostics().meanEffectiveSalience).toBe(0);
  });
});
