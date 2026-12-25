import { describe, expect, it } from "vitest";
import {
  DEFAULT_MEMORY_OPTIONS,
  MEMORY_KINDS,
  MEMORY_KIND_TRAITS,
  MEMORY_SOURCES,
  MemoryKind,
  MemorySource,
  defaultConfidence,
  defaultSalience,
  defaultStabilityDays,
  isMemoryKind,
  isMemorySource,
  resolveMemoryOptions,
  traitsOf,
} from "@co-think/memory";

describe("memory vocabulary", () => {
  it("registers eight record kinds with traits", () => {
    expect(MEMORY_KINDS).toHaveLength(8);
    expect(new Set(MEMORY_KINDS).size).toBe(8);
    for (const kind of MEMORY_KINDS) {
      const traits = traitsOf(kind);
      expect(traits.kind).toBe(kind);
      expect(traits.baseSalience).toBeGreaterThan(0);
      expect(traits.baseStabilityDays).toBeGreaterThan(0);
      expect(traits.halfLifeDays).toBeGreaterThan(0);
      expect(MEMORY_KIND_TRAITS[kind]).toBe(traits);
    }
    expect(isMemoryKind(MemoryKind.Commitment)).toBe(true);
    expect(isMemoryKind("not-a-kind")).toBe(false);
    expect(isMemoryKind(7)).toBe(false);
  });

  it("registers six sources with confidence defaults", () => {
    expect(MEMORY_SOURCES).toHaveLength(6);
    for (const source of MEMORY_SOURCES) {
      const value = defaultConfidence(source);
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThanOrEqual(1);
      expect(isMemorySource(source)).toBe(true);
    }
    expect(defaultConfidence(MemorySource.UserSaid)).toBeGreaterThan(defaultConfidence(MemorySource.Inference));
    expect(isMemorySource("carrier-pigeon")).toBe(false);
  });

  it("gives each kind a salience and stability start", () => {
    expect(defaultSalience(MemoryKind.Commitment)).toBe(0.9);
    expect(defaultSalience(MemoryKind.Episode)).toBe(0.4);
    expect(defaultStabilityDays(MemoryKind.Preference)).toBeGreaterThan(defaultStabilityDays(MemoryKind.Commitment));
  });

  it("resolves options over the defaults without mutating them", () => {
    const resolved = resolveMemoryOptions({ consolidationSimilarity: 0.5 });
    expect(resolved.consolidationSimilarity).toBe(0.5);
    expect(resolved.maxRecallHits).toBe(DEFAULT_MEMORY_OPTIONS.maxRecallHits);
    expect(DEFAULT_MEMORY_OPTIONS.consolidationSimilarity).not.toBe(0.5);
    expect(resolveMemoryOptions(undefined)).toEqual(DEFAULT_MEMORY_OPTIONS);
  });
});
