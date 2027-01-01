/**
 * SelfImpulse Enterprise Agent Platform — Connector: Okta
 * src/connectors/okta/scenarios.ts
 *
 * Seeded business scenarios for Okta: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { OktaUser } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface OktaScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<OktaUser>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for OktaUser. */
export function makeOktaUserRow(overrides: Partial<OktaUser>): Partial<OktaUser> {
  return {
    status: 'ACTIVE', mfaEnrolled: true,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<OktaUser> = {
  mfaEnrolled: false,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Okta: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Okta_SCENARIOS: readonly OktaScenario[] = [
  {
    scenarioId: 'okta.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Okta',
    given: [
      makeOktaUserRow({ userId: 'H-001' }),
      makeOktaUserRow({ userId: 'H-002' }),
      makeOktaUserRow({ userId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'okta.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeOktaUserRow({ userId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeOktaUserRow({ userId: 'H-010' }),
      makeOktaUserRow({ userId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeOktaUserRow({ userId: 'H-011' }),
      makeOktaUserRow({ userId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'okta.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeOktaUserRow({ userId: 'H-100' }),
      makeOktaUserRow({ userId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'okta.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'okta.all-exceptions',
    title: 'All rows are exceptions in Okta',
    given: [
      makeOktaUserRow({ userId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeOktaUserRow({ userId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'okta.mixed-order',
    title: 'Exceptions interleaved with clean rows in Okta',
    given: [
      makeOktaUserRow({ userId: 'H-300' }),
      makeOktaUserRow({ userId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeOktaUserRow({ userId: 'H-302' }),
      makeOktaUserRow({ userId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeOktaFlagged(rows: readonly Partial<OktaUser>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['userId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: OktaScenario,
  compute: (rows: readonly Partial<OktaUser>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<OktaUser>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
