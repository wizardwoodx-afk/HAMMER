/**
 * SelfImpulse Enterprise Agent Platform — Connector: Google Drive
 * src/connectors/gdrive/scenarios.ts
 *
 * Seeded business scenarios for Google Drive: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { File } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface GdriveScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<File>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for File. */
export function makeFileRow(overrides: Partial<File>): Partial<File> {
  return {
    sharingScope: 'org',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<File> = {
  sharingScope: 'public',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Google Drive: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Gdrive_SCENARIOS: readonly GdriveScenario[] = [
  {
    scenarioId: 'gdrive.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Google Drive',
    given: [
      makeFileRow({ fileId: 'H-001' }),
      makeFileRow({ fileId: 'H-002' }),
      makeFileRow({ fileId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'gdrive.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeFileRow({ fileId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeFileRow({ fileId: 'H-010' }),
      makeFileRow({ fileId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeFileRow({ fileId: 'H-011' }),
      makeFileRow({ fileId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'gdrive.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeFileRow({ fileId: 'H-100' }),
      makeFileRow({ fileId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'gdrive.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'gdrive.all-exceptions',
    title: 'All rows are exceptions in Google Drive',
    given: [
      makeFileRow({ fileId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeFileRow({ fileId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'gdrive.mixed-order',
    title: 'Exceptions interleaved with clean rows in Google Drive',
    given: [
      makeFileRow({ fileId: 'H-300' }),
      makeFileRow({ fileId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeFileRow({ fileId: 'H-302' }),
      makeFileRow({ fileId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeGdriveFlagged(rows: readonly Partial<File>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['fileId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: GdriveScenario,
  compute: (rows: readonly Partial<File>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<File>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
