/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Dynamics 365 Finance
 * src/connectors/dynamics365/scenarios.ts
 *
 * Seeded business scenarios for Microsoft Dynamics 365 Finance: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { VendorPayment } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface Dynamics365Scenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<VendorPayment>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for VendorPayment. */
export function makeVendorPaymentRow(overrides: Partial<VendorPayment>): Partial<VendorPayment> {
  return {
    status: 'Settled', amount: 3_200.5,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<VendorPayment> = {
  status: 'Returned',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Microsoft Dynamics 365 Finance: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Dynamics365_SCENARIOS: readonly Dynamics365Scenario[] = [
  {
    scenarioId: 'dynamics365.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Microsoft Dynamics 365 Finance',
    given: [
      makeVendorPaymentRow({ paymentId: 'H-001' }),
      makeVendorPaymentRow({ paymentId: 'H-002' }),
      makeVendorPaymentRow({ paymentId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'dynamics365.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeVendorPaymentRow({ paymentId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeVendorPaymentRow({ paymentId: 'H-010' }),
      makeVendorPaymentRow({ paymentId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeVendorPaymentRow({ paymentId: 'H-011' }),
      makeVendorPaymentRow({ paymentId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'dynamics365.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeVendorPaymentRow({ paymentId: 'H-100' }),
      makeVendorPaymentRow({ paymentId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'dynamics365.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'dynamics365.all-exceptions',
    title: 'All rows are exceptions in Microsoft Dynamics 365 Finance',
    given: [
      makeVendorPaymentRow({ paymentId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeVendorPaymentRow({ paymentId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'dynamics365.mixed-order',
    title: 'Exceptions interleaved with clean rows in Microsoft Dynamics 365 Finance',
    given: [
      makeVendorPaymentRow({ paymentId: 'H-300' }),
      makeVendorPaymentRow({ paymentId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeVendorPaymentRow({ paymentId: 'H-302' }),
      makeVendorPaymentRow({ paymentId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeDynamics365Flagged(rows: readonly Partial<VendorPayment>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['paymentId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: Dynamics365Scenario,
  compute: (rows: readonly Partial<VendorPayment>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<VendorPayment>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
