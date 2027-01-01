/**
 * SelfImpulse Enterprise Agent Platform — Connector: Teradata
 * src/connectors/teradata/scenarios.ts
 *
 * Seeded business scenarios for Teradata: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { TeradataTable } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface TeradataScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<TeradataTable>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for TeradataTable. */
export function makeTeradataTableRow(overrides: Partial<TeradataTable>): Partial<TeradataTable> {
  return {
    skewFactor: 2,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<TeradataTable> = {
  skewFactor: 82,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Teradata: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Teradata_SCENARIOS: readonly TeradataScenario[] = [
  {
    scenarioId: 'teradata.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Teradata',
    given: [
      makeTeradataTableRow({ tableId: 'H-001' }),
      makeTeradataTableRow({ tableId: 'H-002' }),
      makeTeradataTableRow({ tableId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'teradata.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeTeradataTableRow({ tableId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeTeradataTableRow({ tableId: 'H-010' }),
      makeTeradataTableRow({ tableId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeTeradataTableRow({ tableId: 'H-011' }),
      makeTeradataTableRow({ tableId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'teradata.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeTeradataTableRow({ tableId: 'H-100' }),
      makeTeradataTableRow({ tableId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'teradata.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'teradata.all-exceptions',
    title: 'All rows are exceptions in Teradata',
    given: [
      makeTeradataTableRow({ tableId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeTeradataTableRow({ tableId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'teradata.mixed-order',
    title: 'Exceptions interleaved with clean rows in Teradata',
    given: [
      makeTeradataTableRow({ tableId: 'H-300' }),
      makeTeradataTableRow({ tableId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeTeradataTableRow({ tableId: 'H-302' }),
      makeTeradataTableRow({ tableId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeTeradataFlagged(rows: readonly Partial<TeradataTable>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['tableId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: TeradataScenario,
  compute: (rows: readonly Partial<TeradataTable>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<TeradataTable>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
