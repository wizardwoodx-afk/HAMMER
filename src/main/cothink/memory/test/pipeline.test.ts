import { describe, expect, it } from "vitest";
import {
  FactExtractor,
  MemoryError,
  MemoryPipeline,
  MemoryStore,
  SalienceScorer,
  candidateOf,
  candidateToWrite,
  fixedClock,
  isCandidateKind,
  memoryErrorCodeOf,
  validateInput,
} from "@co-think/memory";
import type { MemoryInput, MemoryPersistencePort, MemorySnapshot } from "@co-think/memory";
import { NOW, storeOf } from "./fixtures.js";

function inputOf(text: string, overrides: Partial<MemoryInput> = {}): MemoryInput {
  return { text, at: NOW, source: "user-said", ...overrides };
}

class SavePort implements MemoryPersistencePort {
  saves: MemorySnapshot[] = [];
  fail = false;
  async load(): Promise<MemorySnapshot | null> {
    return null;
  }
  async save(snapshot: MemorySnapshot): Promise<void> {
    if (this.fail) throw new Error("disk down");
    this.saves.push(snapshot);
  }
}

describe("pipeline registry", () => {
  it("counts its processors", () => {
    const pipeline = new MemoryPipeline();
    expect(pipeline.counts).toEqual({ extract: 9, score: 3, reconcile: 3, total: 15 });
  });
});

describe("pipeline runs", () => {
  it("extracts, scores, and creates typed memories from one input", () => {
    const store = storeOf();
    const pipeline = new MemoryPipeline();
    const result = pipeline.run(
      [inputOf(
        "The lease requires 60 days notice. I like tea. I will send the form by Friday. " +
        "I met Alice yesterday. She lives in Berlin. I realized the cache was stale. " +
        "First back up the database, then run the migration.",
      )],
      store,
    );
    expect(result.inputs).toBe(1);
    expect(result.extracted).toBeGreaterThanOrEqual(8);
    expect(result.created.length).toBeGreaterThanOrEqual(8);
    const kinds = new Set(result.created.map((r) => r.kind));
    expect([...kinds].sort()).toEqual(["commitment", "episode", "fact", "insight", "person", "place", "preference", "procedure"]);
    expect(result.quarantined).toHaveLength(0);
    expect(result.persisted).toBe(false);
    expect(store.size).toBe(result.created.length);
  });

  it("merges a repeated input within one batch", () => {
    const store = storeOf();
    const pipeline = new MemoryPipeline();
    const text = "The blue notebook contains the reading list.";
    const first = pipeline.run([inputOf(text)], store);
    const createdFirst = first.created.length;
    expect(createdFirst).toBe(1);
    const second = pipeline.run([inputOf(text)], store);
    expect(second.created).toHaveLength(0);
    expect(second.merged.length).toBeGreaterThan(0);
    expect(store.size).toBe(1);
  });

  it("quarantines a numeric contradiction against an earlier candidate", () => {
    const store = storeOf();
    const pipeline = new MemoryPipeline();
    const result = pipeline.run(
      [inputOf("The meeting is at 3."), inputOf("The meeting is at 5.")],
      store,
    );
    expect(result.quarantined).toHaveLength(1);
    expect(result.quarantined[0]!.status).toBe("quarantined");
    expect(result.quarantined[0]!.content).toContain("5");
    expect(store.all().filter((r) => r.status === "active")).toHaveLength(1);
  });

  it("runs a custom processor subset", () => {
    const store = storeOf();
    const pipeline = new MemoryPipeline([new FactExtractor(), new SalienceScorer()]);
    expect(pipeline.counts).toEqual({ extract: 1, score: 1, reconcile: 0, total: 2 });
    const result = pipeline.run([inputOf("The lease requires 60 days notice.")], store);
    expect(result.created).toHaveLength(1);
    expect(result.created[0]!.kind).toBe("fact");
  });

  it("rejects malformed inputs with typed errors", () => {
    const pipeline = new MemoryPipeline();
    const store = storeOf();
    expect(() => pipeline.run([{ text: 7 as never, at: NOW, source: "user-said" }], store)).toThrowError(MemoryError);
    expect(() => pipeline.run([{ text: "x", at: Number.NaN, source: "user-said" }], store)).toThrowError(MemoryError);
    expect(() => pipeline.run([{ text: "x", at: NOW, source: "pigeon" as never }], store)).toThrowError(MemoryError);
  });
});

describe("persistence stage", () => {
  it("persists the store through its port", async () => {
    const port = new SavePort();
    const persistent = new MemoryStore({ clock: fixedClock(NOW), persistence: port });
    const pipeline = new MemoryPipeline();
    const result = await pipeline.runAndPersist([inputOf("The lease requires 60 days notice.")], persistent);
    expect(result.persisted).toBe(true);
    expect(port.saves).toHaveLength(1);
    expect(port.saves[0]!.records).toHaveLength(1);
  });

  it("surfaces a persistence failure as a typed error", async () => {
    const port = new SavePort();
    port.fail = true;
    const store = new MemoryStore({ clock: fixedClock(NOW), persistence: port });
    const pipeline = new MemoryPipeline();
    await expect(pipeline.runAndPersist([inputOf("The lease requires notice.")], store)).rejects.toMatchObject({
      code: "memory/persistence-failed",
    });
  });
});

describe("candidate helpers", () => {
  it("maps a candidate to a write and validates input shapes", () => {
    const candidate = candidateOf(inputOf("The lease requires notice"), "fact", "The lease requires notice", "test");
    expect(candidateToWrite(candidate)).toMatchObject({ kind: "fact", status: "active", content: "The lease requires notice" });
    const parked = { ...candidate, decision: "quarantine" as const };
    expect(candidateToWrite(parked).status).toBe("quarantined");
    expect(isCandidateKind(candidate)).toBe(true);
    expect(() => validateInput(inputOf("fine"))).not.toThrow();
    try {
      validateInput({ text: "x", at: NOW, source: "nope" as never });
    } catch (error) {
      expect(memoryErrorCodeOf(error)).toBe("memory/invalid-input");
    }
  });
});
