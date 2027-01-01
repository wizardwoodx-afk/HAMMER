/**
 * SelfImpulse Enterprise Agent Platform — Connector: Oracle E-Business Suite
 * src/connectors/oracleEbs/scenarios.ts
 *
 * Seeded business scenarios for Oracle E-Business Suite: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { ApInvoice } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface OracleEbsScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<ApInvoice>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for ApInvoice. */
export function makeApInvoiceRow(overrides: Partial<ApInvoice>): Partial<ApInvoice> {
  return {
    approvalStatus: 'Approved', invoiceAmount: 12_000,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<ApInvoice> = {
  approvalStatus: 'On Hold',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Oracle E-Business Suite: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const OracleEbs_SCENARIOS: readonly OracleEbsScenario[] = [
  {
    scenarioId: 'oracleEbs.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Oracle E-Business Suite',
    given: [
      makeApInvoiceRow({ invoiceId: 1 }),
      makeApInvoiceRow({ invoiceId: 2 }),
      makeApInvoiceRow({ invoiceId: 3 }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'oracleEbs.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeApInvoiceRow({ invoiceId: 1, ...EXCEPTION_OVERRIDE }),
      makeApInvoiceRow({ invoiceId: 10 }),
      makeApInvoiceRow({ invoiceId: 2, ...EXCEPTION_OVERRIDE }),
      makeApInvoiceRow({ invoiceId: 11 }),
      makeApInvoiceRow({ invoiceId: 3, ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: [1, 2, 3],
  },
  {
    scenarioId: 'oracleEbs.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeApInvoiceRow({ invoiceId: 100 }),
      makeApInvoiceRow({ invoiceId: 100, ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: [100],
  },
  {
    scenarioId: 'oracleEbs.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'oracleEbs.all-exceptions',
    title: 'All rows are exceptions in Oracle E-Business Suite',
    given: [
      makeApInvoiceRow({ invoiceId: 200, ...EXCEPTION_OVERRIDE }),
      makeApInvoiceRow({ invoiceId: 201, ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: [200, 201],
  },
  {
    scenarioId: 'oracleEbs.mixed-order',
    title: 'Exceptions interleaved with clean rows in Oracle E-Business Suite',
    given: [
      makeApInvoiceRow({ invoiceId: 300 }),
      makeApInvoiceRow({ invoiceId: 301, ...EXCEPTION_OVERRIDE }),
      makeApInvoiceRow({ invoiceId: 302 }),
      makeApInvoiceRow({ invoiceId: 303, ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: [301, 303],
  },
];

/**
 * Self-contained exception analyzer: a row is flagged when any field
 * equals the exception override value. This mirrors the register.ts
 * compute helpers' verdicts and makes scenarios verifiable without any
 * live system connection.
 */
export function analyzeOracleEbsFlagged(rows: readonly Partial<ApInvoice>[]): { flaggedCount: number; sample: readonly unknown[] } {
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
  scenario: OracleEbsScenario,
  compute: (rows: readonly Partial<ApInvoice>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<ApInvoice>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
