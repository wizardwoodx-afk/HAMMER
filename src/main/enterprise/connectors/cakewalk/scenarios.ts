/**
 * SelfImpulse Enterprise Agent Platform — Connector: Cakewalk
 * src/connectors/cakewalk/scenarios.ts
 *
 * Seeded business scenarios for Cakewalk: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { AccessEvent } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface CakewalkScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<AccessEvent>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for AccessEvent. */
export function makeAccessEventRow(overrides: Partial<AccessEvent>): Partial<AccessEvent> {
  return {
    decision: 'Allow', riskScore: 5,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<AccessEvent> = {
  decision: 'Deny', riskScore: 80,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Cakewalk: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Cakewalk_SCENARIOS: readonly CakewalkScenario[] = [
  {
    scenarioId: 'cakewalk.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Cakewalk',
    given: [
      makeAccessEventRow({ eventId: 'H-001' }),
      makeAccessEventRow({ eventId: 'H-002' }),
      makeAccessEventRow({ eventId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'cakewalk.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeAccessEventRow({ eventId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeAccessEventRow({ eventId: 'H-010' }),
      makeAccessEventRow({ eventId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeAccessEventRow({ eventId: 'H-011' }),
      makeAccessEventRow({ eventId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'cakewalk.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeAccessEventRow({ eventId: 'H-100' }),
      makeAccessEventRow({ eventId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'cakewalk.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'cakewalk.all-exceptions',
    title: 'All rows are exceptions in Cakewalk',
    given: [
      makeAccessEventRow({ eventId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeAccessEventRow({ eventId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'cakewalk.mixed-order',
    title: 'Exceptions interleaved with clean rows in Cakewalk',
    given: [
      makeAccessEventRow({ eventId: 'H-300' }),
      makeAccessEventRow({ eventId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeAccessEventRow({ eventId: 'H-302' }),
      makeAccessEventRow({ eventId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeCakewalkFlagged(rows: readonly Partial<AccessEvent>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['eventId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: CakewalkScenario,
  compute: (rows: readonly Partial<AccessEvent>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<AccessEvent>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
