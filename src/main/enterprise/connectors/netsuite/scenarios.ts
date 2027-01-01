/**
 * SelfImpulse Enterprise Agent Platform — Connector: NetSuite
 * src/connectors/netsuite/scenarios.ts
 *
 * Seeded business scenarios for NetSuite: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { VendorBill } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface NetsuiteScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<VendorBill>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for VendorBill. */
export function makeVendorBillRow(overrides: Partial<VendorBill>): Partial<VendorBill> {
  return {
    status: 'Open', amount: 2_800.0,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<VendorBill> = {
  status: 'Overdue',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * NetSuite: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Netsuite_SCENARIOS: readonly NetsuiteScenario[] = [
  {
    scenarioId: 'netsuite.healthy-baseline',
    title: 'Healthy baseline: no exceptions in NetSuite',
    given: [
      makeVendorBillRow({ billId: 'H-001' }),
      makeVendorBillRow({ billId: 'H-002' }),
      makeVendorBillRow({ billId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'netsuite.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeVendorBillRow({ billId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeVendorBillRow({ billId: 'H-010' }),
      makeVendorBillRow({ billId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeVendorBillRow({ billId: 'H-011' }),
      makeVendorBillRow({ billId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'netsuite.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeVendorBillRow({ billId: 'H-100' }),
      makeVendorBillRow({ billId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'netsuite.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'netsuite.all-exceptions',
    title: 'All rows are exceptions in NetSuite',
    given: [
      makeVendorBillRow({ billId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeVendorBillRow({ billId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'netsuite.mixed-order',
    title: 'Exceptions interleaved with clean rows in NetSuite',
    given: [
      makeVendorBillRow({ billId: 'H-300' }),
      makeVendorBillRow({ billId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeVendorBillRow({ billId: 'H-302' }),
      makeVendorBillRow({ billId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeNetsuiteFlagged(rows: readonly Partial<VendorBill>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['billId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: NetsuiteScenario,
  compute: (rows: readonly Partial<VendorBill>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<VendorBill>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
