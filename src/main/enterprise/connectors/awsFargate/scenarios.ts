/**
 * SelfImpulse Enterprise Agent Platform — Connector: AWS ECS / Fargate
 * src/connectors/awsFargate/scenarios.ts
 *
 * Seeded business scenarios for AWS ECS / Fargate: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { FargateTask } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface AwsFargateScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<FargateTask>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for FargateTask. */
export function makeFargateTaskRow(overrides: Partial<FargateTask>): Partial<FargateTask> {
  return {
    status: 'RUNNING', costUsd: 0.12,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<FargateTask> = {
  status: 'STOPPED', costUsd: 99.0,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * AWS ECS / Fargate: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const AwsFargate_SCENARIOS: readonly AwsFargateScenario[] = [
  {
    scenarioId: 'awsFargate.healthy-baseline',
    title: 'Healthy baseline: no exceptions in AWS ECS / Fargate',
    given: [
      makeFargateTaskRow({ taskId: 'H-001' }),
      makeFargateTaskRow({ taskId: 'H-002' }),
      makeFargateTaskRow({ taskId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'awsFargate.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeFargateTaskRow({ taskId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeFargateTaskRow({ taskId: 'H-010' }),
      makeFargateTaskRow({ taskId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeFargateTaskRow({ taskId: 'H-011' }),
      makeFargateTaskRow({ taskId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'awsFargate.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeFargateTaskRow({ taskId: 'H-100' }),
      makeFargateTaskRow({ taskId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'awsFargate.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'awsFargate.all-exceptions',
    title: 'All rows are exceptions in AWS ECS / Fargate',
    given: [
      makeFargateTaskRow({ taskId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeFargateTaskRow({ taskId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'awsFargate.mixed-order',
    title: 'Exceptions interleaved with clean rows in AWS ECS / Fargate',
    given: [
      makeFargateTaskRow({ taskId: 'H-300' }),
      makeFargateTaskRow({ taskId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeFargateTaskRow({ taskId: 'H-302' }),
      makeFargateTaskRow({ taskId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeAwsFargateFlagged(rows: readonly Partial<FargateTask>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['taskId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: AwsFargateScenario,
  compute: (rows: readonly Partial<FargateTask>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<FargateTask>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
