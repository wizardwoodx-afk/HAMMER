/**
 * SelfImpulse Enterprise Agent Platform — Connector: QuickBooks Online
 * src/connectors/quickbooks/scenarios.ts
 *
 * Seeded business scenarios for QuickBooks Online: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { RefundReceipt } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface QuickbooksScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<RefundReceipt>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for RefundReceipt. */
export function makeRefundReceiptRow(overrides: Partial<RefundReceipt>): Partial<RefundReceipt> {
  return {
    policyCheck: 'entitled', amount: 45.0,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<RefundReceipt> = {
  policyCheck: 'denied',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * QuickBooks Online: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Quickbooks_SCENARIOS: readonly QuickbooksScenario[] = [
  {
    scenarioId: 'quickbooks.healthy-baseline',
    title: 'Healthy baseline: no exceptions in QuickBooks Online',
    given: [
      makeRefundReceiptRow({ refundId: 'H-001' }),
      makeRefundReceiptRow({ refundId: 'H-002' }),
      makeRefundReceiptRow({ refundId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'quickbooks.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeRefundReceiptRow({ refundId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeRefundReceiptRow({ refundId: 'H-010' }),
      makeRefundReceiptRow({ refundId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeRefundReceiptRow({ refundId: 'H-011' }),
      makeRefundReceiptRow({ refundId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'quickbooks.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeRefundReceiptRow({ refundId: 'H-100' }),
      makeRefundReceiptRow({ refundId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'quickbooks.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'quickbooks.all-exceptions',
    title: 'All rows are exceptions in QuickBooks Online',
    given: [
      makeRefundReceiptRow({ refundId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeRefundReceiptRow({ refundId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'quickbooks.mixed-order',
    title: 'Exceptions interleaved with clean rows in QuickBooks Online',
    given: [
      makeRefundReceiptRow({ refundId: 'H-300' }),
      makeRefundReceiptRow({ refundId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeRefundReceiptRow({ refundId: 'H-302' }),
      makeRefundReceiptRow({ refundId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeQuickbooksFlagged(rows: readonly Partial<RefundReceipt>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['refundId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: QuickbooksScenario,
  compute: (rows: readonly Partial<RefundReceipt>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<RefundReceipt>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
