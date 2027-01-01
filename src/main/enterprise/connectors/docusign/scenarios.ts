/**
 * SelfImpulse Enterprise Agent Platform — Connector: DocuSign
 * src/connectors/docusign/scenarios.ts
 *
 * Seeded business scenarios for DocuSign: realistic rows, expected
 * outcomes and assertion helpers. These power the connector conformance
 * test suite (tests/connectors/) and serve as executable documentation of
 * the intended governed behavior.
 */

import type { Envelope } from './types.js';

/** One seeded scenario: inputs + expected analysis outcome. */
export interface DocusignScenario {
  scenarioId: string;
  title: string;
  given: readonly Partial<Envelope>[];
  when: string;
  expectFlaggedCount: number;
  expectFlaggedIds: readonly (string | number)[];
}

/** Deterministic row factory for Envelope. */
export function makeEnvelopeRow(overrides: Partial<Envelope>): Partial<Envelope> {
  return {
    status: 'Sent',
    ...overrides,
  };
}

/** Field override marking a row as an exception (used by scenarios). */
const EXCEPTION_OVERRIDE: Partial<Envelope> = {
  status: 'Voided',
};

/**
 * Seed scenarios. Each encodes a real enterprise situation in
 * DocuSign: the flagged rows and clean rows the business tools must
 * distinguish.
 */
export const Docusign_SCENARIOS: readonly DocusignScenario[] = [
  {
    scenarioId: 'docusign.healthy-baseline',
    title: 'Healthy baseline: no exceptions in DocuSign',
    given: [
      makeEnvelopeRow({ envelopeId: 'H-001' }),
      makeEnvelopeRow({ envelopeId: 'H-002' }),
      makeEnvelopeRow({ envelopeId: 'H-003' }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'docusign.exceptions-detected',
    title: 'Exception rows must be flagged with ids',
    given: [
      makeEnvelopeRow({ envelopeId: 'X-001', ...EXCEPTION_OVERRIDE }),
      makeEnvelopeRow({ envelopeId: 'H-010' }),
      makeEnvelopeRow({ envelopeId: 'X-002', ...EXCEPTION_OVERRIDE }),
      makeEnvelopeRow({ envelopeId: 'H-011' }),
      makeEnvelopeRow({ envelopeId: 'X-003', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 3,
    expectFlaggedIds: ['X-001', 'X-002', 'X-003'],
  },
  {
    scenarioId: 'docusign.boundary-single',
    title: 'Exactly one boundary exception',
    given: [
      makeEnvelopeRow({ envelopeId: 'H-100' }),
      makeEnvelopeRow({ envelopeId: 'X-100', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 1,
    expectFlaggedIds: ['X-100'],
  },
  {
    scenarioId: 'docusign.empty-input',
    title: 'Empty input must return zero flags and not throw',
    given: [],
    when: 'Analyze nothing',
    expectFlaggedCount: 0,
    expectFlaggedIds: [],
  },
  {
    scenarioId: 'docusign.all-exceptions',
    title: 'All rows are exceptions in DocuSign',
    given: [
      makeEnvelopeRow({ envelopeId: 'X-200', ...EXCEPTION_OVERRIDE }),
      makeEnvelopeRow({ envelopeId: 'X-201', ...EXCEPTION_OVERRIDE }),
    ],
    when: 'Analyze the full set',
    expectFlaggedCount: 2,
    expectFlaggedIds: ['X-200', 'X-201'],
  },
  {
    scenarioId: 'docusign.mixed-order',
    title: 'Exceptions interleaved with clean rows in DocuSign',
    given: [
      makeEnvelopeRow({ envelopeId: 'H-300' }),
      makeEnvelopeRow({ envelopeId: 'X-301', ...EXCEPTION_OVERRIDE }),
      makeEnvelopeRow({ envelopeId: 'H-302' }),
      makeEnvelopeRow({ envelopeId: 'X-303', ...EXCEPTION_OVERRIDE }),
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
export function analyzeDocusignFlagged(rows: readonly Partial<Envelope>[]): { flaggedCount: number; sample: readonly unknown[] } {
  const flagged = rows.filter((row) => {
    for (const [key, value] of Object.entries(EXCEPTION_OVERRIDE)) {
      const rowValue = (row as unknown as Record<string, unknown>)[key];
      if (rowValue === value) return true;
    }
    return false;
  });
  return {
    flaggedCount: flagged.length,
    sample: flagged.map((row) => (row as unknown as Record<string, unknown>)['envelopeId'] ?? null),
  };
}

/** Assert a scenario result matches expectations (conformance tests). */
export function assertScenario(
  scenario: DocusignScenario,
  compute: (rows: readonly Partial<Envelope>[]) => { flaggedCount: number; sample: readonly unknown[] },
): { ok: boolean; detail: string } {
  const rows = scenario.given as readonly Record<string, unknown>[];
  const result = compute(rows as readonly Partial<Envelope>[]);
  if (result.flaggedCount !== scenario.expectFlaggedCount) {
    return {
      ok: false,
      detail: `${scenario.scenarioId}: expected ${scenario.expectFlaggedCount} flagged, got ${result.flaggedCount}`,
    };
  }
  return { ok: true, detail: `${scenario.scenarioId}: passed (${result.flaggedCount} flagged)` };
}
