/**
 * SelfImpulse Enterprise Agent Platform — Connector: Portkey
 * src/connectors/portkey/scenarios.ts
 *
 * Seeded business scenarios for Portkey: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { CacheEntry } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface PortkeyScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<CacheEntry>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for CacheEntry. */
export function makeCacheEntryRow(overrides: Partial<CacheEntry>): Partial<CacheEntry> {
  return {
    containsPii: false, hits: 10,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<CacheEntry> = {
  containsPii: true, hits: 0,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Portkey: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Portkey_SCENARIOS: readonly PortkeyScenario[] = [
  {
    scenarioId: 'portkey.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Portkey',
    given: [
      makeCacheEntryRow({ cacheId: 'H-001' }),
      makeCacheEntryRow({ cacheId: 'H-002' }),
      makeCacheEntryRow({ cacheId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'portkey.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeCacheEntryRow({ cacheId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeCacheEntryRow({ cacheId: 'H-010' }),
      makeCacheEntryRow({ cacheId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeCacheEntryRow({ cacheId: 'H-011' }),
      makeCacheEntryRow({ cacheId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'portkey.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeCacheEntryRow({ cacheId: 'H-100' }),
      makeCacheEntryRow({ cacheId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'portkey.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'portkey.all-exceptions',
    title: 'All rows are exceptions in Portkey',
    given: [
      makeCacheEntryRow({ cacheId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeCacheEntryRow({ cacheId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'portkey.mixed-order',
    title: 'Exceptions interleaved with clean rows in Portkey',
    given: [
      makeCacheEntryRow({ cacheId: 'H-300' }),
      makeCacheEntryRow({ cacheId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeCacheEntryRow({ cacheId: 'H-302' }),
      makeCacheEntryRow({ cacheId: 'X-303', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-301', 'X-303'],
  },
];

/**
 * Self-contained exception analyzer: a row is flagged when any field
 * equals the exception override value. This mirrors the register.ts
 * compute helpers' verdicts and makes scenarios verifiable without any
 * live system connection.
 */
export function analyzePortkeyFlagged(rows: readonly Partial<CacheEntry>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['cacheId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: PortkeyScenario,
  compute: (rows: readonly Partial<CacheEntry>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<CacheEntry>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
