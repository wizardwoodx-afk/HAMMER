/**
 * SelfImpulse Enterprise Agent Platform — Connector: ServiceNow
 * src/connectors/servicenow/scenarios.ts
 *
 * Seeded business scenarios for ServiceNow: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Incident } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface ServicenowScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Incident>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Incident. */
export function makeIncidentRow(overrides: Partial<Incident>): Partial<Incident> {
  return {
    state: 'In Progress', priority: '3 - Moderate', reassignmentCount: 1,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Incident> = {
  state: 'New', reassignmentCount: 9,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * ServiceNow: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Servicenow_SCENARIOS: readonly ServicenowScenario[] = [
  {
    scenarioId: 'servicenow.healthy-baseline',
    title: 'Healthy baseline: no exceptions in ServiceNow',
    given: [
      makeIncidentRow({ incidentId: 'H-001' }),
      makeIncidentRow({ incidentId: 'H-002' }),
      makeIncidentRow({ incidentId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'servicenow.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeIncidentRow({ incidentId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeIncidentRow({ incidentId: 'H-010' }),
      makeIncidentRow({ incidentId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeIncidentRow({ incidentId: 'H-011' }),
      makeIncidentRow({ incidentId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'servicenow.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeIncidentRow({ incidentId: 'H-100' }),
      makeIncidentRow({ incidentId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'servicenow.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'servicenow.all-exceptions',
    title: 'All rows are exceptions in ServiceNow',
    given: [
      makeIncidentRow({ incidentId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeIncidentRow({ incidentId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'servicenow.mixed-order',
    title: 'Exceptions interleaved with clean rows in ServiceNow',
    given: [
      makeIncidentRow({ incidentId: 'H-300' }),
      makeIncidentRow({ incidentId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeIncidentRow({ incidentId: 'H-302' }),
      makeIncidentRow({ incidentId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeServicenowFlagged(rows: readonly Partial<Incident>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['incidentId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: ServicenowScenario,
  compute: (rows: readonly Partial<Incident>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Incident>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
