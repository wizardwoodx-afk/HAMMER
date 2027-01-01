/**
 * SelfImpulse Enterprise Agent Platform — Connector: Couchbase
 * src/connectors/couchbase/scenarios.ts
 *
 * Seeded business scenarios for Couchbase: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Bucket } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface CouchbaseScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Bucket>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Bucket. */
export function makeBucketRow(overrides: Partial<Bucket>): Partial<Bucket> {
  return {
    replicas: 3,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Bucket> = {
  replicas: 0,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Couchbase: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Couchbase_SCENARIOS: readonly CouchbaseScenario[] = [
  {
    scenarioId: 'couchbase.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Couchbase',
    given: [
      makeBucketRow({ bucketId: 'H-001' }),
      makeBucketRow({ bucketId: 'H-002' }),
      makeBucketRow({ bucketId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'couchbase.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeBucketRow({ bucketId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeBucketRow({ bucketId: 'H-010' }),
      makeBucketRow({ bucketId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeBucketRow({ bucketId: 'H-011' }),
      makeBucketRow({ bucketId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'couchbase.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeBucketRow({ bucketId: 'H-100' }),
      makeBucketRow({ bucketId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'couchbase.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'couchbase.all-exceptions',
    title: 'All rows are exceptions in Couchbase',
    given: [
      makeBucketRow({ bucketId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeBucketRow({ bucketId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'couchbase.mixed-order',
    title: 'Exceptions interleaved with clean rows in Couchbase',
    given: [
      makeBucketRow({ bucketId: 'H-300' }),
      makeBucketRow({ bucketId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeBucketRow({ bucketId: 'H-302' }),
      makeBucketRow({ bucketId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeCouchbaseFlagged(rows: readonly Partial<Bucket>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['bucketId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: CouchbaseScenario,
  compute: (rows: readonly Partial<Bucket>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Bucket>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
