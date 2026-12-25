/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Fabric
 * src/connectors/msFabric/scenarios.ts
 *
 * Seeded business scenarios for Microsoft Fabric: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Workspace } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface MsFabricScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Workspace>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Workspace. */
export function makeWorkspaceRow(overrides: Partial<Workspace>): Partial<Workspace> {
  return {
    sensitivityLabel: 'Confidential',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Workspace> = {
  sensitivityLabel: '',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Microsoft Fabric: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const MsFabric_SCENARIOS: readonly MsFabricScenario[] = [
  {
    scenarioId: 'msFabric.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Microsoft Fabric',
    given: [
      makeWorkspaceRow({ workspaceId: 'H-001' }),
      makeWorkspaceRow({ workspaceId: 'H-002' }),
      makeWorkspaceRow({ workspaceId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'msFabric.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeWorkspaceRow({ workspaceId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeWorkspaceRow({ workspaceId: 'H-010' }),
      makeWorkspaceRow({ workspaceId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeWorkspaceRow({ workspaceId: 'H-011' }),
      makeWorkspaceRow({ workspaceId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'msFabric.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeWorkspaceRow({ workspaceId: 'H-100' }),
      makeWorkspaceRow({ workspaceId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'msFabric.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'msFabric.all-exceptions',
    title: 'All rows are exceptions in Microsoft Fabric',
    given: [
      makeWorkspaceRow({ workspaceId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeWorkspaceRow({ workspaceId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'msFabric.mixed-order',
    title: 'Exceptions interleaved with clean rows in Microsoft Fabric',
    given: [
      makeWorkspaceRow({ workspaceId: 'H-300' }),
      makeWorkspaceRow({ workspaceId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeWorkspaceRow({ workspaceId: 'H-302' }),
      makeWorkspaceRow({ workspaceId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeMsFabricFlagged(rows: readonly Partial<Workspace>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['workspaceId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: MsFabricScenario,
  compute: (rows: readonly Partial<Workspace>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Workspace>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
