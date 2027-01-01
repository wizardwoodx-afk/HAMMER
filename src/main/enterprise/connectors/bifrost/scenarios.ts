/**
 * SelfImpulse Enterprise Agent Platform — Connector: Bifrost
 * src/connectors/bifrost/scenarios.ts
 *
 * Seeded business scenarios for Bifrost: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { BifrostRoute } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface BifrostScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<BifrostRoute>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for BifrostRoute. */
export function makeBifrostRouteRow(overrides: Partial<BifrostRoute>): Partial<BifrostRoute> {
  return {
    passthroughIdentity: true, auditStream: 'siem-primary', rateLimit: 600,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<BifrostRoute> = {
  auditStream: '',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Bifrost: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Bifrost_SCENARIOS: readonly BifrostScenario[] = [
  {
    scenarioId: 'bifrost.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Bifrost',
    given: [
      makeBifrostRouteRow({ routeId: 'H-001' }),
      makeBifrostRouteRow({ routeId: 'H-002' }),
      makeBifrostRouteRow({ routeId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'bifrost.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeBifrostRouteRow({ routeId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeBifrostRouteRow({ routeId: 'H-010' }),
      makeBifrostRouteRow({ routeId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeBifrostRouteRow({ routeId: 'H-011' }),
      makeBifrostRouteRow({ routeId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'bifrost.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeBifrostRouteRow({ routeId: 'H-100' }),
      makeBifrostRouteRow({ routeId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'bifrost.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'bifrost.all-exceptions',
    title: 'All rows are exceptions in Bifrost',
    given: [
      makeBifrostRouteRow({ routeId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeBifrostRouteRow({ routeId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'bifrost.mixed-order',
    title: 'Exceptions interleaved with clean rows in Bifrost',
    given: [
      makeBifrostRouteRow({ routeId: 'H-300' }),
      makeBifrostRouteRow({ routeId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeBifrostRouteRow({ routeId: 'H-302' }),
      makeBifrostRouteRow({ routeId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeBifrostFlagged(rows: readonly Partial<BifrostRoute>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['routeId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: BifrostScenario,
  compute: (rows: readonly Partial<BifrostRoute>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<BifrostRoute>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
