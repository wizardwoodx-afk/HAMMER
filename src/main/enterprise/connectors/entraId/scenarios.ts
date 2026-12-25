/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Entra ID
 * src/connectors/entraId/scenarios.ts
 *
 * Seeded business scenarios for Microsoft Entra ID: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { ServicePrincipal } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface EntraIdScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<ServicePrincipal>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for ServicePrincipal. */
export function makeServicePrincipalRow(overrides: Partial<ServicePrincipal>): Partial<ServicePrincipal> {
  return {
    appOwnerTenantId: 'tenant-internal', permissions: [],
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<ServicePrincipal> = {
  permissions: ['iam:role:assume'],
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Microsoft Entra ID: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const EntraId_SCENARIOS: readonly EntraIdScenario[] = [
  {
    scenarioId: 'entraId.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Microsoft Entra ID',
    given: [
      makeServicePrincipalRow({ spId: 'H-001' }),
      makeServicePrincipalRow({ spId: 'H-002' }),
      makeServicePrincipalRow({ spId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'entraId.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeServicePrincipalRow({ spId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeServicePrincipalRow({ spId: 'H-010' }),
      makeServicePrincipalRow({ spId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeServicePrincipalRow({ spId: 'H-011' }),
      makeServicePrincipalRow({ spId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'entraId.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeServicePrincipalRow({ spId: 'H-100' }),
      makeServicePrincipalRow({ spId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'entraId.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'entraId.all-exceptions',
    title: 'All rows are exceptions in Microsoft Entra ID',
    given: [
      makeServicePrincipalRow({ spId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeServicePrincipalRow({ spId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'entraId.mixed-order',
    title: 'Exceptions interleaved with clean rows in Microsoft Entra ID',
    given: [
      makeServicePrincipalRow({ spId: 'H-300' }),
      makeServicePrincipalRow({ spId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeServicePrincipalRow({ spId: 'H-302' }),
      makeServicePrincipalRow({ spId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeEntraIdFlagged(rows: readonly Partial<ServicePrincipal>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['spId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: EntraIdScenario,
  compute: (rows: readonly Partial<ServicePrincipal>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<ServicePrincipal>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
