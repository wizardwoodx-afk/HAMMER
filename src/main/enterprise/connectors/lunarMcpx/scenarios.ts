/**
 * SelfImpulse Enterprise Agent Platform — Connector: Lunar.dev MCPX
 * src/connectors/lunarMcpx/scenarios.ts
 *
 * Seeded business scenarios for Lunar.dev MCPX: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { AbuseSignal } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface LunarMcpxScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<AbuseSignal>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for AbuseSignal. */
export function makeAbuseSignalRow(overrides: Partial<AbuseSignal>): Partial<AbuseSignal> {
  return {
    occurrences: 2,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<AbuseSignal> = {
  occurrences: 999,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Lunar.dev MCPX: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const LunarMcpx_SCENARIOS: readonly LunarMcpxScenario[] = [
  {
    scenarioId: 'lunarMcpx.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Lunar.dev MCPX',
    given: [
      makeAbuseSignalRow({ signalId: 'H-001' }),
      makeAbuseSignalRow({ signalId: 'H-002' }),
      makeAbuseSignalRow({ signalId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'lunarMcpx.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeAbuseSignalRow({ signalId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeAbuseSignalRow({ signalId: 'H-010' }),
      makeAbuseSignalRow({ signalId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeAbuseSignalRow({ signalId: 'H-011' }),
      makeAbuseSignalRow({ signalId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'lunarMcpx.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeAbuseSignalRow({ signalId: 'H-100' }),
      makeAbuseSignalRow({ signalId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'lunarMcpx.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'lunarMcpx.all-exceptions',
    title: 'All rows are exceptions in Lunar.dev MCPX',
    given: [
      makeAbuseSignalRow({ signalId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeAbuseSignalRow({ signalId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'lunarMcpx.mixed-order',
    title: 'Exceptions interleaved with clean rows in Lunar.dev MCPX',
    given: [
      makeAbuseSignalRow({ signalId: 'H-300' }),
      makeAbuseSignalRow({ signalId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeAbuseSignalRow({ signalId: 'H-302' }),
      makeAbuseSignalRow({ signalId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeLunarMcpxFlagged(rows: readonly Partial<AbuseSignal>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['signalId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: LunarMcpxScenario,
  compute: (rows: readonly Partial<AbuseSignal>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<AbuseSignal>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
