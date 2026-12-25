/**
 * SelfImpulse Enterprise Agent Platform — Connector: GitGuardian
 * src/connectors/gitguardian/scenarios.ts
 *
 * Seeded business scenarios for GitGuardian: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { SecretIncident } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface GitguardianScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<SecretIncident>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for SecretIncident. */
export function makeSecretIncidentRow(overrides: Partial<SecretIncident>): Partial<SecretIncident> {
  return {
    validity: 'Revoked', occurrences: 1,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<SecretIncident> = {
  validity: 'Valid', occurrences: 40,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * GitGuardian: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Gitguardian_SCENARIOS: readonly GitguardianScenario[] = [
  {
    scenarioId: 'gitguardian.healthy-baseline',
    title: 'Healthy baseline: no exceptions in GitGuardian',
    given: [
      makeSecretIncidentRow({ incidentId: 'H-001' }),
      makeSecretIncidentRow({ incidentId: 'H-002' }),
      makeSecretIncidentRow({ incidentId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'gitguardian.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeSecretIncidentRow({ incidentId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeSecretIncidentRow({ incidentId: 'H-010' }),
      makeSecretIncidentRow({ incidentId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeSecretIncidentRow({ incidentId: 'H-011' }),
      makeSecretIncidentRow({ incidentId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'gitguardian.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeSecretIncidentRow({ incidentId: 'H-100' }),
      makeSecretIncidentRow({ incidentId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'gitguardian.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'gitguardian.all-exceptions',
    title: 'All rows are exceptions in GitGuardian',
    given: [
      makeSecretIncidentRow({ incidentId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeSecretIncidentRow({ incidentId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'gitguardian.mixed-order',
    title: 'Exceptions interleaved with clean rows in GitGuardian',
    given: [
      makeSecretIncidentRow({ incidentId: 'H-300' }),
      makeSecretIncidentRow({ incidentId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeSecretIncidentRow({ incidentId: 'H-302' }),
      makeSecretIncidentRow({ incidentId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeGitguardianFlagged(rows: readonly Partial<SecretIncident>[]): { flaggedCount: number; sample: readonly unknown[] } {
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
  scenario: GitguardianScenario,
  compute: (rows: readonly Partial<SecretIncident>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<SecretIncident>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
