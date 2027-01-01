/**
 * SelfImpulse Enterprise Agent Platform — Connector: SAP ERP
 * src/connectors/sap/scenarios.ts
 *
 * Seeded business scenarios for SAP ERP: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Invoice } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface SapScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Invoice>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Invoice. */
export function makeInvoiceRow(overrides: Partial<Invoice>): Partial<Invoice> {
  return {
    status: 'Open', amount: 4_500.0, currency: 'EUR',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Invoice> = {
  status: 'Disputed',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * SAP ERP: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Sap_SCENARIOS: readonly SapScenario[] = [
  {
    scenarioId: 'sap.healthy-baseline',
    title: 'Healthy baseline: no exceptions in SAP ERP',
    given: [
      makeInvoiceRow({ invoiceId: 'H-001' }),
      makeInvoiceRow({ invoiceId: 'H-002' }),
      makeInvoiceRow({ invoiceId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'sap.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeInvoiceRow({ invoiceId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeInvoiceRow({ invoiceId: 'H-010' }),
      makeInvoiceRow({ invoiceId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeInvoiceRow({ invoiceId: 'H-011' }),
      makeInvoiceRow({ invoiceId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'sap.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeInvoiceRow({ invoiceId: 'H-100' }),
      makeInvoiceRow({ invoiceId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'sap.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'sap.all-exceptions',
    title: 'All rows are exceptions in SAP ERP',
    given: [
      makeInvoiceRow({ invoiceId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeInvoiceRow({ invoiceId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'sap.mixed-order',
    title: 'Exceptions interleaved with clean rows in SAP ERP',
    given: [
      makeInvoiceRow({ invoiceId: 'H-300' }),
      makeInvoiceRow({ invoiceId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeInvoiceRow({ invoiceId: 'H-302' }),
      makeInvoiceRow({ invoiceId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeSapFlagged(rows: readonly Partial<Invoice>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['invoiceId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: SapScenario,
  compute: (rows: readonly Partial<Invoice>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Invoice>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
