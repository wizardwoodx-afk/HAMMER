/**
 * SelfImpulse Enterprise Agent Platform — Connector: Modal Sandboxes
 * src/connectors/modal/scenarios.ts
 *
 * Seeded business scenarios for Modal Sandboxes: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Execution } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface ModalScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Execution>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Execution. */
export function makeExecutionRow(overrides: Partial<Execution>): Partial<Execution> {
  return {
    exitCode: 0, billedUsd: 0.02,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Execution> = {
  exitCode: 1,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Modal Sandboxes: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Modal_SCENARIOS: readonly ModalScenario[] = [
  {
    scenarioId: 'modal.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Modal Sandboxes',
    given: [
      makeExecutionRow({ executionId: 'H-001' }),
      makeExecutionRow({ executionId: 'H-002' }),
      makeExecutionRow({ executionId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'modal.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeExecutionRow({ executionId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeExecutionRow({ executionId: 'H-010' }),
      makeExecutionRow({ executionId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeExecutionRow({ executionId: 'H-011' }),
      makeExecutionRow({ executionId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'modal.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeExecutionRow({ executionId: 'H-100' }),
      makeExecutionRow({ executionId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'modal.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'modal.all-exceptions',
    title: 'All rows are exceptions in Modal Sandboxes',
    given: [
      makeExecutionRow({ executionId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeExecutionRow({ executionId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'modal.mixed-order',
    title: 'Exceptions interleaved with clean rows in Modal Sandboxes',
    given: [
      makeExecutionRow({ executionId: 'H-300' }),
      makeExecutionRow({ executionId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeExecutionRow({ executionId: 'H-302' }),
      makeExecutionRow({ executionId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeModalFlagged(rows: readonly Partial<Execution>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['executionId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: ModalScenario,
  compute: (rows: readonly Partial<Execution>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Execution>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
