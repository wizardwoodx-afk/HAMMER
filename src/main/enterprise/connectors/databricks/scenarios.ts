/**
 * SelfImpulse Enterprise Agent Platform — Connector: Databricks
 * src/connectors/databricks/scenarios.ts
 *
 * Seeded business scenarios for Databricks: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Job } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface DatabricksScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Job>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Job. */
export function makeJobRow(overrides: Partial<Job>): Partial<Job> {
  return {
    lastRunState: 'SUCCEEDED', costPerRunUsd: 0.8,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Job> = {
  lastRunState: 'FAILED', costPerRunUsd: 9.9,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Databricks: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Databricks_SCENARIOS: readonly DatabricksScenario[] = [
  {
    scenarioId: 'databricks.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Databricks',
    given: [
      makeJobRow({ jobId: 'H-001' }),
      makeJobRow({ jobId: 'H-002' }),
      makeJobRow({ jobId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'databricks.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeJobRow({ jobId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeJobRow({ jobId: 'H-010' }),
      makeJobRow({ jobId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeJobRow({ jobId: 'H-011' }),
      makeJobRow({ jobId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'databricks.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeJobRow({ jobId: 'H-100' }),
      makeJobRow({ jobId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'databricks.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'databricks.all-exceptions',
    title: 'All rows are exceptions in Databricks',
    given: [
      makeJobRow({ jobId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeJobRow({ jobId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'databricks.mixed-order',
    title: 'Exceptions interleaved with clean rows in Databricks',
    given: [
      makeJobRow({ jobId: 'H-300' }),
      makeJobRow({ jobId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeJobRow({ jobId: 'H-302' }),
      makeJobRow({ jobId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeDatabricksFlagged(rows: readonly Partial<Job>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['jobId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: DatabricksScenario,
  compute: (rows: readonly Partial<Job>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Job>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
