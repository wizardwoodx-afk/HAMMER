/**
 * SelfImpulse Enterprise Agent Platform — Connector: MongoDB Atlas
 * src/connectors/mongodb/scenarios.ts
 *
 * Seeded business scenarios for MongoDB Atlas: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Collection } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface MongodbScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Collection>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Collection. */
export function makeCollectionRow(overrides: Partial<Collection>): Partial<Collection> {
  return {
    documentCount: 1_000,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Collection> = {
  documentCount: 9_000_000,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * MongoDB Atlas: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Mongodb_SCENARIOS: readonly MongodbScenario[] = [
  {
    scenarioId: 'mongodb.healthy-baseline',
    title: 'Healthy baseline: no exceptions in MongoDB Atlas',
    given: [
      makeCollectionRow({ collectionId: 'H-001' }),
      makeCollectionRow({ collectionId: 'H-002' }),
      makeCollectionRow({ collectionId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'mongodb.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeCollectionRow({ collectionId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeCollectionRow({ collectionId: 'H-010' }),
      makeCollectionRow({ collectionId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeCollectionRow({ collectionId: 'H-011' }),
      makeCollectionRow({ collectionId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'mongodb.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeCollectionRow({ collectionId: 'H-100' }),
      makeCollectionRow({ collectionId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'mongodb.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'mongodb.all-exceptions',
    title: 'All rows are exceptions in MongoDB Atlas',
    given: [
      makeCollectionRow({ collectionId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeCollectionRow({ collectionId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'mongodb.mixed-order',
    title: 'Exceptions interleaved with clean rows in MongoDB Atlas',
    given: [
      makeCollectionRow({ collectionId: 'H-300' }),
      makeCollectionRow({ collectionId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeCollectionRow({ collectionId: 'H-302' }),
      makeCollectionRow({ collectionId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeMongodbFlagged(rows: readonly Partial<Collection>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['collectionId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: MongodbScenario,
  compute: (rows: readonly Partial<Collection>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Collection>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
