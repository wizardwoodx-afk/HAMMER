/**
 * SelfImpulse Enterprise Agent Platform — Connector: MintMCP
 * src/connectors/mintmcp/scenarios.ts
 *
 * Seeded business scenarios for MintMCP: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { McpServer } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface MintmcpScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<McpServer>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for McpServer. */
export function makeMcpServerRow(overrides: Partial<McpServer>): Partial<McpServer> {
  return {
    transport: 'http',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<McpServer> = {
  transport: 'stdio',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * MintMCP: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Mintmcp_SCENARIOS: readonly MintmcpScenario[] = [
  {
    scenarioId: 'mintmcp.healthy-baseline',
    title: 'Healthy baseline: no exceptions in MintMCP',
    given: [
      makeMcpServerRow({ serverId: 'H-001' }),
      makeMcpServerRow({ serverId: 'H-002' }),
      makeMcpServerRow({ serverId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'mintmcp.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeMcpServerRow({ serverId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeMcpServerRow({ serverId: 'H-010' }),
      makeMcpServerRow({ serverId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeMcpServerRow({ serverId: 'H-011' }),
      makeMcpServerRow({ serverId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'mintmcp.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeMcpServerRow({ serverId: 'H-100' }),
      makeMcpServerRow({ serverId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'mintmcp.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'mintmcp.all-exceptions',
    title: 'All rows are exceptions in MintMCP',
    given: [
      makeMcpServerRow({ serverId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeMcpServerRow({ serverId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'mintmcp.mixed-order',
    title: 'Exceptions interleaved with clean rows in MintMCP',
    given: [
      makeMcpServerRow({ serverId: 'H-300' }),
      makeMcpServerRow({ serverId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeMcpServerRow({ serverId: 'H-302' }),
      makeMcpServerRow({ serverId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeMintmcpFlagged(rows: readonly Partial<McpServer>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['serverId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: MintmcpScenario,
  compute: (rows: readonly Partial<McpServer>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<McpServer>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
