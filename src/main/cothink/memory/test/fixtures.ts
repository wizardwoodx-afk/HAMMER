import { MemoryStore, fixedClock } from "@co-think/memory";
import type { MemoryRecord } from "@co-think/memory";

/** A fixed reference instant: 2026-11-19T12:00:00Z. */
export const NOW = Date.parse("2026-11-19T12:00:00.000Z");

/** One day in milliseconds. */
export const DAY = 86_400_000;

/** A complete memory record with sensible defaults for unit tests. */
export function recordOf(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  const base: MemoryRecord = {
    id: "mem_fact_test",
    kind: "fact",
    content: "The blue notebook contains the reading list",
    createdAt: NOW,
    updatedAt: NOW,
    source: "user-said",
    salience: 0.6,
    confidence: 0.9,
    stabilityDays: 60,
    recallCount: 0,
    links: [],
    tags: [],
    payload: {},
    fingerprint: "fp_test",
    status: "active",
    mergedFrom: [],
  };
  return { ...base, ...overrides };
}

/** A store frozen at NOW unless another clock time is given. */
export function storeOf(now = NOW): MemoryStore {
  return new MemoryStore({ clock: fixedClock(now) });
}
