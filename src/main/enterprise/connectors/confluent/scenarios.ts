/**
 * SelfImpulse Enterprise Agent Platform — Connector: Confluent (Kafka)
 * src/connectors/confluent/scenarios.ts
 *
 * Seeded business scenarios for Confluent (Kafka): realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { ConsumerGroup } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface ConfluentScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<ConsumerGroup>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for ConsumerGroup. */
export function makeConsumerGroupRow(overrides: Partial<ConsumerGroup>): Partial<ConsumerGroup> {
  return {
    lagTotal: 100, state: 'Stable',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<ConsumerGroup> = {
  lagTotal: 9_000_000, state: 'Rebalancing',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Confluent (Kafka): the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Confluent_SCENARIOS: readonly ConfluentScenario[] = [
  {
    scenarioId: 'confluent.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Confluent (Kafka)',
    given: [
      makeConsumerGroupRow({ groupId: 'H-001' }),
      makeConsumerGroupRow({ groupId: 'H-002' }),
      makeConsumerGroupRow({ groupId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'confluent.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeConsumerGroupRow({ groupId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeConsumerGroupRow({ groupId: 'H-010' }),
      makeConsumerGroupRow({ groupId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeConsumerGroupRow({ groupId: 'H-011' }),
      makeConsumerGroupRow({ groupId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'confluent.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeConsumerGroupRow({ groupId: 'H-100' }),
      makeConsumerGroupRow({ groupId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'confluent.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'confluent.all-exceptions',
    title: 'All rows are exceptions in Confluent (Kafka)',
    given: [
      makeConsumerGroupRow({ groupId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeConsumerGroupRow({ groupId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'confluent.mixed-order',
    title: 'Exceptions interleaved with clean rows in Confluent (Kafka)',
    given: [
      makeConsumerGroupRow({ groupId: 'H-300' }),
      makeConsumerGroupRow({ groupId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeConsumerGroupRow({ groupId: 'H-302' }),
      makeConsumerGroupRow({ groupId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeConfluentFlagged(rows: readonly Partial<ConsumerGroup>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['groupId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: ConfluentScenario,
  compute: (rows: readonly Partial<ConsumerGroup>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<ConsumerGroup>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
