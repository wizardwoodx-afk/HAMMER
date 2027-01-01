/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Outlook
 * src/connectors/outlook/scenarios.ts
 *
 * Seeded business scenarios for Microsoft Outlook: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Mail } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface OutlookScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Mail>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Mail. */
export function makeMailRow(overrides: Partial<Mail>): Partial<Mail> {
  return {
    importance: 'Normal',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Mail> = {
  importance: 'High',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Microsoft Outlook: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Outlook_SCENARIOS: readonly OutlookScenario[] = [
  {
    scenarioId: 'outlook.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Microsoft Outlook',
    given: [
      makeMailRow({ mailId: 'H-001' }),
      makeMailRow({ mailId: 'H-002' }),
      makeMailRow({ mailId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'outlook.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeMailRow({ mailId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeMailRow({ mailId: 'H-010' }),
      makeMailRow({ mailId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeMailRow({ mailId: 'H-011' }),
      makeMailRow({ mailId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'outlook.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeMailRow({ mailId: 'H-100' }),
      makeMailRow({ mailId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'outlook.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'outlook.all-exceptions',
    title: 'All rows are exceptions in Microsoft Outlook',
    given: [
      makeMailRow({ mailId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeMailRow({ mailId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'outlook.mixed-order',
    title: 'Exceptions interleaved with clean rows in Microsoft Outlook',
    given: [
      makeMailRow({ mailId: 'H-300' }),
      makeMailRow({ mailId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeMailRow({ mailId: 'H-302' }),
      makeMailRow({ mailId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeOutlookFlagged(rows: readonly Partial<Mail>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['mailId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: OutlookScenario,
  compute: (rows: readonly Partial<Mail>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Mail>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
