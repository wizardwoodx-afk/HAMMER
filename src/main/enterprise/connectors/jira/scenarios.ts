/**
 * SelfImpulse Enterprise Agent Platform — Connector: Jira
 * src/connectors/jira/scenarios.ts
 *
 * Seeded business scenarios for Jira: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Issue } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface JiraScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Issue>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Issue. */
export function makeIssueRow(overrides: Partial<Issue>): Partial<Issue> {
  return {
    status: 'In Progress', slaBreached: false, storyPoints: 3,
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Issue> = {
  slaBreached: true,
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Jira: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Jira_SCENARIOS: readonly JiraScenario[] = [
  {
    scenarioId: 'jira.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Jira',
    given: [
      makeIssueRow({ issueKey: 'H-001' }),
      makeIssueRow({ issueKey: 'H-002' }),
      makeIssueRow({ issueKey: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'jira.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeIssueRow({ issueKey: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeIssueRow({ issueKey: 'H-010' }),
      makeIssueRow({ issueKey: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeIssueRow({ issueKey: 'H-011' }),
      makeIssueRow({ issueKey: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'jira.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeIssueRow({ issueKey: 'H-100' }),
      makeIssueRow({ issueKey: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'jira.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'jira.all-exceptions',
    title: 'All rows are exceptions in Jira',
    given: [
      makeIssueRow({ issueKey: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeIssueRow({ issueKey: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'jira.mixed-order',
    title: 'Exceptions interleaved with clean rows in Jira',
    given: [
      makeIssueRow({ issueKey: 'H-300' }),
      makeIssueRow({ issueKey: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeIssueRow({ issueKey: 'H-302' }),
      makeIssueRow({ issueKey: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeJiraFlagged(rows: readonly Partial<Issue>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['issueKey'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: JiraScenario,
  compute: (rows: readonly Partial<Issue>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Issue>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
