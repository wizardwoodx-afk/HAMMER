/**
 * SelfImpulse Enterprise Agent Platform — Connector: One Identity
 * src/connectors/oneIdentity/scenarios.ts
 *
 * Seeded business scenarios for One Identity: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { AccessRequest } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface OneIdentityScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<AccessRequest>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for AccessRequest. */
export function makeAccessRequestRow(overrides: Partial<AccessRequest>): Partial<AccessRequest> {
  return {
    status: 'Approved',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<AccessRequest> = {
  status: 'Pending',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * One Identity: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const OneIdentity_SCENARIOS: readonly OneIdentityScenario[] = [
  {
    scenarioId: 'oneIdentity.healthy-baseline',
    title: 'Healthy baseline: no exceptions in One Identity',
    given: [
      makeAccessRequestRow({ requestId: 'H-001' }),
      makeAccessRequestRow({ requestId: 'H-002' }),
      makeAccessRequestRow({ requestId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'oneIdentity.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeAccessRequestRow({ requestId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeAccessRequestRow({ requestId: 'H-010' }),
      makeAccessRequestRow({ requestId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeAccessRequestRow({ requestId: 'H-011' }),
      makeAccessRequestRow({ requestId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'oneIdentity.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeAccessRequestRow({ requestId: 'H-100' }),
      makeAccessRequestRow({ requestId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'oneIdentity.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'oneIdentity.all-exceptions',
    title: 'All rows are exceptions in One Identity',
    given: [
      makeAccessRequestRow({ requestId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeAccessRequestRow({ requestId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'oneIdentity.mixed-order',
    title: 'Exceptions interleaved with clean rows in One Identity',
    given: [
      makeAccessRequestRow({ requestId: 'H-300' }),
      makeAccessRequestRow({ requestId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeAccessRequestRow({ requestId: 'H-302' }),
      makeAccessRequestRow({ requestId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeOneIdentityFlagged(rows: readonly Partial<AccessRequest>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['requestId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: OneIdentityScenario,
  compute: (rows: readonly Partial<AccessRequest>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<AccessRequest>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
