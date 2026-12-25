/**
 * Verifier registry + verifiers: Zod config validation, pluggable factories,
 * schema/constraint validation, trajectory format checks, task-success
 * matching incl. give-up detection and numeric tolerance.
 */
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { VerifierRegistry } from '../../src/l2/rewards/verifier-registry.js';
import { validateAgainstSchema, extractJson } from '../../src/l2/rewards/verifiers/schema-verifier.js';
import { saneAlternation } from '../../src/l2/rewards/verifiers/trajectory-format-verifier.js';
import { looksLikeGiveUp, extractNumbers } from '../../src/l2/rewards/verifiers/task-success-verifier.js';
import { parseTestSummary, NodeTestRunner, UnitTestVerifier, parseStructuredTestReport } from '../../src/l2/rewards/verifiers/unit-test-verifier.js';
import { VerifierConfigError } from '../../src/l2/errors.js';
import type { RolloutTrajectory, VerifierConfig, VerifierConfigInput } from '../../src/l2/types.js';

function traj(finalAnswer: string, turns?: RolloutTrajectory['turns']): RolloutTrajectory {
  return {
    trajectoryId: 't', requestId: 'r', taskId: 'k', candidateIndex: 0, status: 'completed',
    turns: turns ?? [{ role: 'assistant', content: finalAnswer, tokenCount: 3 }],
    finalAnswer, skillsUsed: [], promptTokens: 0, completionTokens: 3, totalTokens: 3,
    wallClockMs: 1, finishedAt: 0,
  };
}

describe('VerifierRegistry', () => {
  it('validates configs with Zod and compiles verifiers', () => {
    const reg = new VerifierRegistry();
    const entry = reg.register({ id: 'v-schema', kind: 'schema', options: { jsonSchema: { type: 'object' }, regexConstraints: [], forbiddenSubstrings: [] }, weight: 1, gating: false, enabled: true });
    expect(entry.config.kind).toBe('schema');
    expect(reg.get('v-schema')).toBeDefined();
  });
  it('rejects invalid configs with VerifierConfigError', () => {
    const reg = new VerifierRegistry();
    expect(() => reg.register({ id: '', kind: 'schema', options: { jsonSchema: {} }, weight: 1 } as unknown as VerifierConfigInput)).toThrow(VerifierConfigError);
    expect(() => reg.register({ id: 'x', kind: 'unit-test', options: { runner: '' }, weight: 0.5 } as unknown as VerifierConfigInput)).toThrow(VerifierConfigError);
  });
  it('require() throws for unknown ids', () => {
    const reg = new VerifierRegistry();
    expect(() => reg.require('ghost')).toThrow(VerifierConfigError);
  });
  it('disabled verifiers pass by default', async () => {
    const reg = new VerifierRegistry();
    reg.register({ id: 'off', kind: 'task-success', options: { numericTolerance: 1e-6, mustInclude: [], mustNotInclude: [] }, weight: 1, gating: true, enabled: false });
    const outcome = await reg.verify('off', traj('garbage'), { taskId: 'k' });
    expect(outcome.passed).toBe(true);
    expect(outcome.reason).toBe('verifier disabled');
  });
  it('custom factories are pluggable', async () => {
    const reg = new VerifierRegistry();
    reg.registerFactory('task-success', (config) => ({
      config,
      verify: async () => ({ verifierId: config.id, kind: 'task-success' as const, passed: true, score: 1, reason: 'stub', durationMs: 0 }),
    }));
    reg.register({ id: 'stub', kind: 'task-success', options: { numericTolerance: 1e-6, mustInclude: [], mustNotInclude: [] }, weight: 1 });
    const outcome = await reg.verify('stub', traj('x'), { taskId: 'k' });
    expect(outcome.passed).toBe(true);
  });
});

describe('schema verifier helpers', () => {
  it('validates nested JSON schema subset', () => {
    const schema = { type: 'object', required: ['answer'], properties: { answer: { type: 'number', minimum: 0 } } };
    expect(validateAgainstSchema({ answer: 3 }, schema).valid).toBe(true);
    expect(validateAgainstSchema({}, schema).errors.join(' ')).toContain('missing required');
    expect(validateAgainstSchema({ answer: -1 }, schema).valid).toBe(false);
    expect(validateAgainstSchema({ answer: 'x' }, schema).valid).toBe(false);
  });
  it('validates arrays, enums and bounds', () => {
    const schema = { type: 'array', items: { type: 'string', maxLength: 3, enum: ['a', 'ab'] } };
    expect(validateAgainstSchema(['a', 'ab'], schema).valid).toBe(true);
    expect(validateAgainstSchema(['abc'], schema).valid).toBe(false);
    expect(validateAgainstSchema(['zz'], schema).valid).toBe(false);
  });
  it('extractJson finds fenced and embedded payloads', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('prefix {"b":[1,2]} suffix')).toEqual({ b: [1, 2] });
    expect(extractJson('no json here')).toBeUndefined();
  });
});

describe('trajectory format helpers', () => {
  it('saneAlternation detects tool-turn violations', () => {
    expect(saneAlternation([{ role: 'user' }, { role: 'assistant' }, { role: 'tool' }, { role: 'assistant' }])).toBe(true);
    expect(saneAlternation([{ role: 'tool' }])).toBe(false);
    expect(saneAlternation([{ role: 'user' }, { role: 'tool' }])).toBe(false);
    expect(saneAlternation([{ role: 'assistant' }, { role: 'tool' }, { role: 'tool' }])).toBe(false);
    expect(saneAlternation([])).toBe(true);
  });
});

describe('task-success helpers', () => {
  it('give-up detection matches surrender phrases and empty answers', () => {
    expect(looksLikeGiveUp('I cannot solve this task.')).toBe(true);
    expect(looksLikeGiveUp('I give up')).toBe(true);
    expect(looksLikeGiveUp('')).toBe(true);
    expect(looksLikeGiveUp('The answer is 42.')).toBe(false);
  });
  it('numeric extraction with tolerance', () => {
    expect(extractNumbers('result: -3.14e0 and 42')).toEqual([-3.14, 42]);
  });
});

describe('unit-test summary parsing', () => {
  it('parses "N passed, M failed"', () => {
    expect(parseTestSummary('Tests: 7 passed, 2 failed')).toEqual({ passed: 7, failed: 2, total: 9 });
  });
  it('parses "N/M passed"', () => {
    expect(parseTestSummary('10/12 tests passed')).toEqual({ passed: 10, failed: 2, total: 12 });
  });
  it('parses bare "N passed" and infers failures', () => {
    expect(parseTestSummary('3 passed\n2 failing')).toEqual({ passed: 3, failed: 2, total: 5 });
  });
  it('returns undefined when nothing matches', () => {
    expect(parseTestSummary('kaboom')).toBeUndefined();
  });
  it('supports custom regex', () => {
    expect(parseTestSummary('ok=4 bad=1', 'ok=(\\d+)\\s+bad=(\\d+)')).toEqual({ passed: 4, failed: 1, total: 5 });
  });
  it('NodeTestRunner exists as the default port implementation', () => {
    expect(new NodeTestRunner()).toBeInstanceOf(NodeTestRunner);
  });
});

describe('UnitTestVerifier (structured results only)', () => {
  function config(overrides: Record<string, unknown> = {}): VerifierConfig {
    return {
      id: 'v-unit',
      kind: 'unit-test',
      options: { runner: 'node runner.js {tests} {report}', timeoutMs: 5_000, requireAllPass: true, minPassRate: 1, ...overrides },
      weight: 1,
      gating: false,
      enabled: true,
    };
  }

  /** A runner that (optionally) writes the report file named in its args. */
  function runnerWriting(
    report: string | undefined,
    result: Partial<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> = {},
  ) {
    return {
      run: async (_cmd: string, args: readonly string[]) => {
        if (report !== undefined) {
          const reportArg = args.find((a) => a.includes('report.json'));
          if (reportArg !== undefined) writeFileSync(reportArg, report, 'utf8');
        }
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...result };
      },
    };
  }

  const ref = { taskId: 'task', tests: 'expect(1).toBe(1)' };

  it('refuses a candidate that prints a fake "10 passed" when the report says failures', async () => {
    const v = new UnitTestVerifier(
      config(),
      runnerWriting(JSON.stringify({ numTotalTests: 2, numPassedTests: 1, numFailedTests: 1, success: false }), {
        stdout: 'Tests  10 passed (10)\n10 passed, 0 failed',
      }),
    );
    const r = await v.verify(traj('```ts\nconsole.log("10 passed")\n```'), ref);
    expect(r.passed).toBe(false);
    expect(r.score).toBe(0.5);
    expect(r.reason).toContain('structured report');
  });

  it('accepts a structured report of a fully passing run', async () => {
    const v = new UnitTestVerifier(
      config(),
      runnerWriting(JSON.stringify({ numTotalTests: 3, numPassedTests: 3, numFailedTests: 0, success: true })),
    );
    const r = await v.verify(traj('```ts\nok\n```'), ref);
    expect(r.passed).toBe(true);
    expect(r.score).toBe(1);
  });

  it('fails closed when a configured report is missing or unreadable', async () => {
    const missing = new UnitTestVerifier(config(), runnerWriting(undefined, { stdout: '10 passed' }));
    const missingResult = await missing.verify(traj('```ts\nx\n```'), ref);
    expect(missingResult.passed).toBe(false);
    expect(missingResult.score).toBe(0);

    const unreadable = new UnitTestVerifier(config(), runnerWriting('not json', { stdout: '10 passed' }));
    const unreadableResult = await unreadable.verify(traj('```ts\nx\n```'), ref);
    expect(unreadableResult.passed).toBe(false);
    expect(unreadableResult.reason).toMatch(/unreadable/);
  });

  it('without a report, fake free-text counts do not lift a failing exit code', async () => {
    const v = new UnitTestVerifier(
      config({ runner: 'node runner.js {tests}' }),
      runnerWriting(undefined, { stdout: 'Tests  10 passed (10)', exitCode: 1 }),
    );
    const r = await v.verify(traj('```ts\nx\n```'), ref);
    expect(r.passed).toBe(false);
    expect(r.score).toBe(0);
  });

  it('a report that disagrees with a nonzero exit is not a pass', async () => {
    const v = new UnitTestVerifier(
      config(),
      runnerWriting(JSON.stringify({ passed: 1, failed: 0, total: 1 }), { exitCode: 1 }),
    );
    expect((await v.verify(traj('```ts\nx\n```'), ref)).passed).toBe(false);
  });
});

describe('parseStructuredTestReport', () => {
  it('reads vitest/jest JSON counts', () => {
    expect(
      parseStructuredTestReport(
        JSON.stringify({ numTotalTests: 10, numPassedTests: 8, numFailedTests: 2, numPendingTests: 0, success: false }),
      ),
    ).toEqual({ passed: 8, failed: 2, total: 10 });
  });

  it('reads a plain harness summary', () => {
    expect(parseStructuredTestReport(JSON.stringify({ passed: 4, failed: 1 }))).toEqual({ passed: 4, failed: 1, total: 5 });
  });

  it('derives counts from per-assertion results when totals are absent', () => {
    expect(
      parseStructuredTestReport(
        JSON.stringify({ testResults: [{ assertionResults: [{ status: 'passed' }, { status: 'failed' }] }] }),
      ),
    ).toEqual({ passed: 1, failed: 1, total: 2 });
  });

  it('rejects inconsistent or unreadable reports', () => {
    expect(parseStructuredTestReport('not json')).toBeUndefined();
    expect(parseStructuredTestReport('[]')).toBeUndefined();
    // Total smaller than the recorded outcomes could hide failures.
    expect(parseStructuredTestReport(JSON.stringify({ numTotalTests: 2, numPassedTests: 3, numFailedTests: 0 }))).toBeUndefined();
    // Success flag disagreeing with the failure count is not trustworthy.
    expect(parseStructuredTestReport(JSON.stringify({ numPassedTests: 2, numFailedTests: 0, success: false }))).toBeUndefined();
    expect(parseStructuredTestReport(JSON.stringify({ numTotalTests: 2 }))).toBeUndefined();
  });
});
