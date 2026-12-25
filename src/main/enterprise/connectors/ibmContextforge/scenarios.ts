/**
 * SelfImpulse Enterprise Agent Platform — Connector: IBM ContextForge
 * src/connectors/ibmContextforge/scenarios.ts
 *
 * Seeded business scenarios for IBM ContextForge: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { ContextSource } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface IbmContextforgeScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<ContextSource>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for ContextSource. */
export function makeContextSourceRow(overrides: Partial<ContextSource>): Partial<ContextSource> {
  return {
    rowLevelSecurity: true,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<ContextSource> = {
  rowLevelSecurity: false,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * IBM ContextForge: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const IbmContextforge_SCENARIOS: readonly IbmContextforgeScenario[] = [
  {
    scenarioId: 'ibmContextforge.healthy-baseline',
    title: 'Healthy baseline: no exceptions in IBM ContextForge',
    given: [
      makeContextSourceRow({ sourceId: 'H-001' }),
      makeContextSourceRow({ sourceId: 'H-002' }),
      makeContextSourceRow({ sourceId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'ibmContextforge.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeContextSourceRow({ sourceId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeContextSourceRow({ sourceId: 'H-010' }),
      makeContextSourceRow({ sourceId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeContextSourceRow({ sourceId: 'H-011' }),
      makeContextSourceRow({ sourceId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'ibmContextforge.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeContextSourceRow({ sourceId: 'H-100' }),
      makeContextSourceRow({ sourceId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'ibmContextforge.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'ibmContextforge.all-exceptions',
    title: 'All rows are exceptions in IBM ContextForge',
    given: [
      makeContextSourceRow({ sourceId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeContextSourceRow({ sourceId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'ibmContextforge.mixed-order',
    title: 'Exceptions interleaved with clean rows in IBM ContextForge',
    given: [
      makeContextSourceRow({ sourceId: 'H-300' }),
      makeContextSourceRow({ sourceId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeContextSourceRow({ sourceId: 'H-302' }),
      makeContextSourceRow({ sourceId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeIbmContextforgeFlagged(rows: readonly Partial<ContextSource>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['sourceId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: IbmContextforgeScenario,
  compute: (rows: readonly Partial<ContextSource>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<ContextSource>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
