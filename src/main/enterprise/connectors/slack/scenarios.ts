/**
 * SelfImpulse Enterprise Agent Platform — Connector: Slack
 * src/connectors/slack/scenarios.ts
 *
 * Seeded business scenarios for Slack: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Message } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface SlackScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Message>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Message. */
export function makeMessageRow(overrides: Partial<Message>): Partial<Message> {
  return {
    text: '[approved] payment run completed',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Message> = {
  text: 'urgent unpaid invoice discrepancy',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * Slack: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Slack_SCENARIOS: readonly SlackScenario[] = [
  {
    scenarioId: 'slack.healthy-baseline',
    title: 'Healthy baseline: no exceptions in Slack',
    given: [
      makeMessageRow({ messageId: 'H-001' }),
      makeMessageRow({ messageId: 'H-002' }),
      makeMessageRow({ messageId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'slack.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeMessageRow({ messageId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeMessageRow({ messageId: 'H-010' }),
      makeMessageRow({ messageId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeMessageRow({ messageId: 'H-011' }),
      makeMessageRow({ messageId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'slack.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeMessageRow({ messageId: 'H-100' }),
      makeMessageRow({ messageId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'slack.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'slack.all-exceptions',
    title: 'All rows are exceptions in Slack',
    given: [
      makeMessageRow({ messageId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeMessageRow({ messageId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'slack.mixed-order',
    title: 'Exceptions interleaved with clean rows in Slack',
    given: [
      makeMessageRow({ messageId: 'H-300' }),
      makeMessageRow({ messageId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeMessageRow({ messageId: 'H-302' }),
      makeMessageRow({ messageId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeSlackFlagged(rows: readonly Partial<Message>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['messageId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: SlackScenario,
  compute: (rows: readonly Partial<Message>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Message>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
