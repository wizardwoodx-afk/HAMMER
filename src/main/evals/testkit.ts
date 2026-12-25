/**
 * Evals test support: canonical scenario and run-record builders.
 *
 * Kept out of the public barrel on purpose — these are fixtures for the
 * module's own suites (validation, store, report, runner), not API. Every
 * builder returns a fully valid record, so a test overrides only the field
 * it is actually asserting on.
 */

import type { EvalRunRecord, EvalScenario } from './types'

/** A valid scenario; override one field to test that field. */
export function validScenario(patch: Partial<EvalScenario> = {}): EvalScenario {
  return {
    id: 'engineer-fix-test',
    name: 'Fix the failing test',
    description: 'The engineer reads the failure and repairs the source.',
    instructions: 'Make the failing test pass without editing the test.',
    rubric: [
      {
        id: 'mentions-cause',
        kind: 'keyword',
        criterion: 'names the cause',
        weight: 5,
        keyword: 'cause'
      }
    ],
    timeoutMs: 30_000,
    tags: ['coding'],
    ...patch
  }
}

/** A valid completed run record; override one field to test that field. */
export function validRun(patch: Partial<EvalRunRecord> = {}): EvalRunRecord {
  return {
    id: 'eval_0123456789abcdefghjkmnpq',
    scenarioId: 'engineer-fix-test',
    scenarioName: 'Fix the failing test',
    coworkerId: 'cwk_0123456789',
    startedAt: '2026-12-18T10:00:00.000Z',
    finishedAt: '2026-12-18T10:00:01.000Z',
    durationMs: 1000,
    status: 'completed',
    prompt: 'Make it pass.',
    outputText: 'The cause is an off-by-one.',
    toolCalls: [{ tool: 'read_file', ok: true }],
    turns: 2,
    usage: { inputTokens: 10, outputTokens: 5, costMicros: 100 },
    verdicts: [
      {
        itemId: 'mentions-cause',
        kind: 'keyword',
        criterion: 'names the cause',
        weight: 5,
        passed: true,
        reason: "keyword 'cause' appears 1 time (required ≥ 1)"
      }
    ],
    score: 100,
    passed: true,
    error: null,
    receiptId: null,
    rerunOf: null,
    ...patch
  }
}
