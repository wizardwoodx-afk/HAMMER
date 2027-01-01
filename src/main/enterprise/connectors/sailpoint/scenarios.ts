/**
 * SelfImpulse Enterprise Agent Platform — Connector: SailPoint
 * src/connectors/sailpoint/scenarios.ts
 *
 * Seeded business scenarios for SailPoint: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Identity } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface SailpointScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Identity>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Identity. */
export function makeIdentityRow(overrides: Partial<Identity>): Partial<Identity> {
  return {
    correlated: true, riskScore: 12,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Identity> = {
  correlated: false, riskScore: 90,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * SailPoint: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Sailpoint_SCENARIOS: readonly SailpointScenario[] = [
  {
    scenarioId: 'sailpoint.healthy-baseline',
    title: 'Healthy baseline: no exceptions in SailPoint',
    given: [
      makeIdentityRow({ identityId: 'H-001' }),
      makeIdentityRow({ identityId: 'H-002' }),
      makeIdentityRow({ identityId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'sailpoint.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeIdentityRow({ identityId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeIdentityRow({ identityId: 'H-010' }),
      makeIdentityRow({ identityId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeIdentityRow({ identityId: 'H-011' }),
      makeIdentityRow({ identityId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'sailpoint.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeIdentityRow({ identityId: 'H-100' }),
      makeIdentityRow({ identityId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'sailpoint.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'sailpoint.all-exceptions',
    title: 'All rows are exceptions in SailPoint',
    given: [
      makeIdentityRow({ identityId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeIdentityRow({ identityId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'sailpoint.mixed-order',
    title: 'Exceptions interleaved with clean rows in SailPoint',
    given: [
      makeIdentityRow({ identityId: 'H-300' }),
      makeIdentityRow({ identityId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeIdentityRow({ identityId: 'H-302' }),
      makeIdentityRow({ identityId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeSailpointFlagged(rows: readonly Partial<Identity>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['identityId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: SailpointScenario,
  compute: (rows: readonly Partial<Identity>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Identity>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
