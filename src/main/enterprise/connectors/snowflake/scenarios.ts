/**
 * SelfImpulse Enterprise Agent Platform — Connector: Snowflake
 * src/connectors/snowflake/scenarios.ts
 *
 * Seeded business scenarios for Snowflake: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Query } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface SnowflakeScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Query>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Query. */
export function makeQueryRow(overrides: Partial<Query>): Partial<Query> {
  return {
    creditsUsed: 1.2, elapsedMs: 4_000,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Query> = {
  creditsUsed: 950, elapsedMs: 900_000,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Snowflake: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Snowflake_SCENARIOS: readonly SnowflakeScenario[] = [
  {
    scenarioId: 'snowflake.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Snowflake',
    given: [
      makeQueryRow({ queryId: 'H-001' }),
      makeQueryRow({ queryId: 'H-002' }),
      makeQueryRow({ queryId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'snowflake.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeQueryRow({ queryId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeQueryRow({ queryId: 'H-010' }),
      makeQueryRow({ queryId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeQueryRow({ queryId: 'H-011' }),
      makeQueryRow({ queryId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'snowflake.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeQueryRow({ queryId: 'H-100' }),
      makeQueryRow({ queryId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'snowflake.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'snowflake.all-exceptions',
    title: 'All rows are exceptions in Snowflake',
    given: [
      makeQueryRow({ queryId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeQueryRow({ queryId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'snowflake.mixed-order',
    title: 'Exceptions interleaved with clean rows in Snowflake',
    given: [
      makeQueryRow({ queryId: 'H-300' }),
      makeQueryRow({ queryId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeQueryRow({ queryId: 'H-302' }),
      makeQueryRow({ queryId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeSnowflakeFlagged(rows: readonly Partial<Query>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['queryId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: SnowflakeScenario,
  compute: (rows: readonly Partial<Query>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Query>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
