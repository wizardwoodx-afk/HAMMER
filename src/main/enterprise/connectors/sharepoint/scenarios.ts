/**
 * SelfImpulse Enterprise Agent Platform — Connector: SharePoint
 * src/connectors/sharepoint/scenarios.ts
 *
 * Seeded business scenarios for SharePoint: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { ListItem } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface SharepointScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<ListItem>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for ListItem. */
export function makeListItemRow(overrides: Partial<ListItem>): Partial<ListItem> {
  return {
    status: 'Active',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<ListItem> = {
  status: 'Overdue',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * SharePoint: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Sharepoint_SCENARIOS: readonly SharepointScenario[] = [
  {
    scenarioId: 'sharepoint.healthy-baseline',
    title: 'Healthy baseline: no exceptions in SharePoint',
    given: [
      makeListItemRow({ itemId: 'H-001' }),
      makeListItemRow({ itemId: 'H-002' }),
      makeListItemRow({ itemId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'sharepoint.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeListItemRow({ itemId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeListItemRow({ itemId: 'H-010' }),
      makeListItemRow({ itemId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeListItemRow({ itemId: 'H-011' }),
      makeListItemRow({ itemId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'sharepoint.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeListItemRow({ itemId: 'H-100' }),
      makeListItemRow({ itemId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'sharepoint.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'sharepoint.all-exceptions',
    title: 'All rows are exceptions in SharePoint',
    given: [
      makeListItemRow({ itemId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeListItemRow({ itemId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'sharepoint.mixed-order',
    title: 'Exceptions interleaved with clean rows in SharePoint',
    given: [
      makeListItemRow({ itemId: 'H-300' }),
      makeListItemRow({ itemId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeListItemRow({ itemId: 'H-302' }),
      makeListItemRow({ itemId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeSharepointFlagged(rows: readonly Partial<ListItem>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['itemId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: SharepointScenario,
  compute: (rows: readonly Partial<ListItem>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<ListItem>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
