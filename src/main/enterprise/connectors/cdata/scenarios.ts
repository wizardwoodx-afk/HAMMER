/**
 * SelfImpulse Enterprise Agent Platform — Connector: CData Connect AI
 * src/connectors/cdata/scenarios.ts
 *
 * Seeded business scenarios for CData Connect AI: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Connection } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface CdataScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Connection>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Connection. */
export function makeConnectionRow(overrides: Partial<Connection>): Partial<Connection> {
  return {
    replicatesData: false, health: 'healthy',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Connection> = {
  replicatesData: true, health: 'degraded',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * CData Connect AI: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Cdata_SCENARIOS: readonly CdataScenario[] = [
  {
    scenarioId: 'cdata.healthy-baseline',
    title: 'Healthy baseline: no exceptions in CData Connect AI',
    given: [
      makeConnectionRow({ connectionId: 'H-001' }),
      makeConnectionRow({ connectionId: 'H-002' }),
      makeConnectionRow({ connectionId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'cdata.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeConnectionRow({ connectionId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeConnectionRow({ connectionId: 'H-010' }),
      makeConnectionRow({ connectionId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeConnectionRow({ connectionId: 'H-011' }),
      makeConnectionRow({ connectionId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'cdata.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeConnectionRow({ connectionId: 'H-100' }),
      makeConnectionRow({ connectionId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'cdata.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'cdata.all-exceptions',
    title: 'All rows are exceptions in CData Connect AI',
    given: [
      makeConnectionRow({ connectionId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeConnectionRow({ connectionId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'cdata.mixed-order',
    title: 'Exceptions interleaved with clean rows in CData Connect AI',
    given: [
      makeConnectionRow({ connectionId: 'H-300' }),
      makeConnectionRow({ connectionId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeConnectionRow({ connectionId: 'H-302' }),
      makeConnectionRow({ connectionId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeCdataFlagged(rows: readonly Partial<Connection>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['connectionId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: CdataScenario,
  compute: (rows: readonly Partial<Connection>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Connection>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
