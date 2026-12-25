/**
 * SelfImpulse Enterprise Agent Platform — Connector: Aembit
 * src/connectors/aembit/scenarios.ts
 *
 * Seeded business scenarios for Aembit: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Workload } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface AembitScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Workload>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Workload. */
export function makeWorkloadRow(overrides: Partial<Workload>): Partial<Workload> {
  return {
    attestation: 'attested',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Workload> = {
  attestation: 'unattested',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Aembit: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Aembit_SCENARIOS: readonly AembitScenario[] = [
  {
    scenarioId: 'aembit.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Aembit',
    given: [
      makeWorkloadRow({ workloadId: 'H-001' }),
      makeWorkloadRow({ workloadId: 'H-002' }),
      makeWorkloadRow({ workloadId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'aembit.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeWorkloadRow({ workloadId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeWorkloadRow({ workloadId: 'H-010' }),
      makeWorkloadRow({ workloadId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeWorkloadRow({ workloadId: 'H-011' }),
      makeWorkloadRow({ workloadId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'aembit.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeWorkloadRow({ workloadId: 'H-100' }),
      makeWorkloadRow({ workloadId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'aembit.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'aembit.all-exceptions',
    title: 'All rows are exceptions in Aembit',
    given: [
      makeWorkloadRow({ workloadId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeWorkloadRow({ workloadId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'aembit.mixed-order',
    title: 'Exceptions interleaved with clean rows in Aembit',
    given: [
      makeWorkloadRow({ workloadId: 'H-300' }),
      makeWorkloadRow({ workloadId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeWorkloadRow({ workloadId: 'H-302' }),
      makeWorkloadRow({ workloadId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeAembitFlagged(rows: readonly Partial<Workload>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['workloadId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: AembitScenario,
  compute: (rows: readonly Partial<Workload>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Workload>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
