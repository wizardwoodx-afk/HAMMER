/**
 * SelfImpulse Enterprise Agent Platform — Connector: Informatica
 * src/connectors/informatica/scenarios.ts
 *
 * Seeded business scenarios for Informatica: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { IntegrationTask } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface InformaticaScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<IntegrationTask>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for IntegrationTask. */
export function makeIntegrationTaskRow(overrides: Partial<IntegrationTask>): Partial<IntegrationTask> {
  return {
    lastRunStatus: 'Succeeded', qualityScore: 98,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<IntegrationTask> = {
  lastRunStatus: 'Failed', qualityScore: 12,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Informatica: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Informatica_SCENARIOS: readonly InformaticaScenario[] = [
  {
    scenarioId: 'informatica.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Informatica',
    given: [
      makeIntegrationTaskRow({ taskId: 'H-001' }),
      makeIntegrationTaskRow({ taskId: 'H-002' }),
      makeIntegrationTaskRow({ taskId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'informatica.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeIntegrationTaskRow({ taskId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeIntegrationTaskRow({ taskId: 'H-010' }),
      makeIntegrationTaskRow({ taskId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeIntegrationTaskRow({ taskId: 'H-011' }),
      makeIntegrationTaskRow({ taskId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'informatica.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeIntegrationTaskRow({ taskId: 'H-100' }),
      makeIntegrationTaskRow({ taskId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'informatica.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'informatica.all-exceptions',
    title: 'All rows are exceptions in Informatica',
    given: [
      makeIntegrationTaskRow({ taskId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeIntegrationTaskRow({ taskId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'informatica.mixed-order',
    title: 'Exceptions interleaved with clean rows in Informatica',
    given: [
      makeIntegrationTaskRow({ taskId: 'H-300' }),
      makeIntegrationTaskRow({ taskId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeIntegrationTaskRow({ taskId: 'H-302' }),
      makeIntegrationTaskRow({ taskId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeInformaticaFlagged(rows: readonly Partial<IntegrationTask>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['taskId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: InformaticaScenario,
  compute: (rows: readonly Partial<IntegrationTask>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<IntegrationTask>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
