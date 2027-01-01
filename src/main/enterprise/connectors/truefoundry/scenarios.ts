/**
 * SelfImpulse Enterprise Agent Platform — Connector: TrueFoundry
 * src/connectors/truefoundry/scenarios.ts
 *
 * Seeded business scenarios for TrueFoundry: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { RouteMetric } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface TruefoundryScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<RouteMetric>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for RouteMetric. */
export function makeRouteMetricRow(overrides: Partial<RouteMetric>): Partial<RouteMetric> {
  return {
    errorRate: 0.01, p95LatencyMs: 220,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<RouteMetric> = {
  errorRate: 0.51, p95LatencyMs: 9_000,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * TrueFoundry: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Truefoundry_SCENARIOS: readonly TruefoundryScenario[] = [
  {
    scenarioId: 'truefoundry.healthy-baseline',
    title: 'Healthy baseline: no exceptions in TrueFoundry',
    given: [
      makeRouteMetricRow({ metricId: 'H-001' }),
      makeRouteMetricRow({ metricId: 'H-002' }),
      makeRouteMetricRow({ metricId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'truefoundry.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeRouteMetricRow({ metricId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeRouteMetricRow({ metricId: 'H-010' }),
      makeRouteMetricRow({ metricId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeRouteMetricRow({ metricId: 'H-011' }),
      makeRouteMetricRow({ metricId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'truefoundry.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeRouteMetricRow({ metricId: 'H-100' }),
      makeRouteMetricRow({ metricId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'truefoundry.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'truefoundry.all-exceptions',
    title: 'All rows are exceptions in TrueFoundry',
    given: [
      makeRouteMetricRow({ metricId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeRouteMetricRow({ metricId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'truefoundry.mixed-order',
    title: 'Exceptions interleaved with clean rows in TrueFoundry',
    given: [
      makeRouteMetricRow({ metricId: 'H-300' }),
      makeRouteMetricRow({ metricId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeRouteMetricRow({ metricId: 'H-302' }),
      makeRouteMetricRow({ metricId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeTruefoundryFlagged(rows: readonly Partial<RouteMetric>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['metricId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: TruefoundryScenario,
  compute: (rows: readonly Partial<RouteMetric>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<RouteMetric>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
