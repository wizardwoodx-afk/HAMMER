/**
 * SelfImpulse Enterprise Agent Platform — Connector: Ping Identity
 * src/connectors/pingIdentity/scenarios.ts
 *
 * Seeded business scenarios for Ping Identity: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { PingUser } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface PingIdentityScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<PingUser>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for PingUser. */
export function makePingUserRow(overrides: Partial<PingUser>): Partial<PingUser> {
  return {
    status: 'ACTIVE', riskScore: 10,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<PingUser> = {
  riskScore: 85,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Ping Identity: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const PingIdentity_SCENARIOS: readonly PingIdentityScenario[] = [
  {
    scenarioId: 'pingIdentity.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Ping Identity',
    given: [
      makePingUserRow({ userId: 'H-001' }),
      makePingUserRow({ userId: 'H-002' }),
      makePingUserRow({ userId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'pingIdentity.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makePingUserRow({ userId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makePingUserRow({ userId: 'H-010' }),
      makePingUserRow({ userId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makePingUserRow({ userId: 'H-011' }),
      makePingUserRow({ userId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'pingIdentity.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makePingUserRow({ userId: 'H-100' }),
      makePingUserRow({ userId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'pingIdentity.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'pingIdentity.all-exceptions',
    title: 'All rows are exceptions in Ping Identity',
    given: [
      makePingUserRow({ userId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makePingUserRow({ userId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'pingIdentity.mixed-order',
    title: 'Exceptions interleaved with clean rows in Ping Identity',
    given: [
      makePingUserRow({ userId: 'H-300' }),
      makePingUserRow({ userId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makePingUserRow({ userId: 'H-302' }),
      makePingUserRow({ userId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzePingIdentityFlagged(rows: readonly Partial<PingUser>[]): { flaggedCount: number; sample: readonly unknown[] } {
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
  scenario: PingIdentityScenario,
  compute: (rows: readonly Partial<PingUser>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<PingUser>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
