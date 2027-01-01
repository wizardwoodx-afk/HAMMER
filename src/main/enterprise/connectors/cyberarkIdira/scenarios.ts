/**
 * SelfImpulse Enterprise Agent Platform — Connector: CyberArk (Idira)
 * src/connectors/cyberarkIdira/scenarios.ts
 *
 * Seeded business scenarios for CyberArk (Idira): realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { MachineAccount } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface CyberarkIdiraScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<MachineAccount>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for MachineAccount. */
export function makeMachineAccountRow(overrides: Partial<MachineAccount>): Partial<MachineAccount> {
  return {
    standingPrivilege: false, jitEnabled: true,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<MachineAccount> = {
  standingPrivilege: true, jitEnabled: false,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * CyberArk (Idira): the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const CyberarkIdira_SCENARIOS: readonly CyberarkIdiraScenario[] = [
  {
    scenarioId: 'cyberarkIdira.healthy-baseline',
    title: 'Healthy baseline: no exceptions in CyberArk (Idira)',
    given: [
      makeMachineAccountRow({ accountId: 'H-001' }),
      makeMachineAccountRow({ accountId: 'H-002' }),
      makeMachineAccountRow({ accountId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'cyberarkIdira.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeMachineAccountRow({ accountId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeMachineAccountRow({ accountId: 'H-010' }),
      makeMachineAccountRow({ accountId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeMachineAccountRow({ accountId: 'H-011' }),
      makeMachineAccountRow({ accountId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'cyberarkIdira.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeMachineAccountRow({ accountId: 'H-100' }),
      makeMachineAccountRow({ accountId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'cyberarkIdira.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'cyberarkIdira.all-exceptions',
    title: 'All rows are exceptions in CyberArk (Idira)',
    given: [
      makeMachineAccountRow({ accountId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeMachineAccountRow({ accountId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'cyberarkIdira.mixed-order',
    title: 'Exceptions interleaved with clean rows in CyberArk (Idira)',
    given: [
      makeMachineAccountRow({ accountId: 'H-300' }),
      makeMachineAccountRow({ accountId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeMachineAccountRow({ accountId: 'H-302' }),
      makeMachineAccountRow({ accountId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeCyberarkIdiraFlagged(rows: readonly Partial<MachineAccount>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['accountId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: CyberarkIdiraScenario,
  compute: (rows: readonly Partial<MachineAccount>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<MachineAccount>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
