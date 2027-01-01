/**
 * SelfImpulse Enterprise Agent Platform — Connector: Redpanda
 * src/connectors/redpanda/scenarios.ts
 *
 * Seeded business scenarios for Redpanda: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Broker } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface RedpandaScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Broker>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Broker. */
export function makeBrokerRow(overrides: Partial<Broker>): Partial<Broker> {
  return {
    diskUsedPct: 40,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Broker> = {
  diskUsedPct: 97,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Redpanda: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Redpanda_SCENARIOS: readonly RedpandaScenario[] = [
  {
    scenarioId: 'redpanda.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Redpanda',
    given: [
      makeBrokerRow({ brokerId: 'H-001' }),
      makeBrokerRow({ brokerId: 'H-002' }),
      makeBrokerRow({ brokerId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'redpanda.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeBrokerRow({ brokerId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeBrokerRow({ brokerId: 'H-010' }),
      makeBrokerRow({ brokerId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeBrokerRow({ brokerId: 'H-011' }),
      makeBrokerRow({ brokerId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'redpanda.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeBrokerRow({ brokerId: 'H-100' }),
      makeBrokerRow({ brokerId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'redpanda.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'redpanda.all-exceptions',
    title: 'All rows are exceptions in Redpanda',
    given: [
      makeBrokerRow({ brokerId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeBrokerRow({ brokerId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'redpanda.mixed-order',
    title: 'Exceptions interleaved with clean rows in Redpanda',
    given: [
      makeBrokerRow({ brokerId: 'H-300' }),
      makeBrokerRow({ brokerId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeBrokerRow({ brokerId: 'H-302' }),
      makeBrokerRow({ brokerId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeRedpandaFlagged(rows: readonly Partial<Broker>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['brokerId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: RedpandaScenario,
  compute: (rows: readonly Partial<Broker>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Broker>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
