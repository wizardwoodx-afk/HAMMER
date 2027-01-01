/** Unit-test execution verifier: output parsing, sandboxed runs, fail-closed paths. */
import { describe, expect, it } from 'vitest';
import { UnitTestVerifier, parseTestOutput } from '../../src/safety/verifiers/unit-test-verifier.js';
import type { ProcessRunner } from '../../src/safety/ports.js';

function fakeRunner(result: Partial<ReturnType<typeof makeResult>>): ProcessRunner {
  return { run: async () => makeResult(result) };
}
function makeResult(over: Partial<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean; killedByPolicy: boolean; durationMs: number }> = {}) {
  return { exitCode: 0, stdout: '', stderr: '', timedOut: false, killedByPolicy: false, durationMs: 100, ...over };
}

describe('parseTestOutput', () => {
  it('parses vitest summaries', () => {
    const out = parseTestOutput('Tests  8 passed (10)\nTests  2 failed (10)\n', '', 1, 500);
    expect(out.total).toBe(10);
    expect(out.passed).toBe(8);
    expect(out.failed).toBe(2);
  });

  it('parses jest summaries with skips', () => {
    const out = parseTestOutput('', 'Tests: 5 passed, 2 failed, 1 skipped, 8 total', 1, 300);
    expect(out).toMatchObject({ total: 8, passed: 5, failed: 2, skipped: 1 });
  });

  it('parses pytest summaries', () => {
    const out = parseTestOutput('3 failed, 12 passed, 1 skipped in 2.34s', '', 1, 2340);
    expect(out).toMatchObject({ total: 16, passed: 12, failed: 3, skipped: 1 });
  });

  it('parses mocha-style passing/failing', () => {
    const out = parseTestOutput('7 passing, 3 failing', '', 1, 100);
    expect(out).toMatchObject({ total: 10, passed: 7, failed: 3 });
  });

  it('treats a clean zero-exit unparseable run as one opaque pass', () => {
    const out = parseTestOutput('all ok\n', '', 0, 50);
    expect(out.total).toBe(1);
    expect(out.passed).toBe(1);
  });

  it('collects failing test names', () => {
    const out = parseTestOutput('✕ adds numbers\n✕ handles zero\n', '', 1, 10);
    expect(out.failures).toEqual(['adds numbers', 'handles zero']);
  });
});

describe('UnitTestVerifier', () => {
  it('scores pass-rate from a sandboxed run', async () => {
    const v = new UnitTestVerifier(fakeRunner({ stdout: 'Tests  9 passed (10)\nTests  1 failed (10)\n', exitCode: 1 }), {
      command: 'npm test -- --run',
      timeoutMs: 10_000,
      maxOutputBytes: 1_000_000,
    });
    const r = await v.verify({ content: '' });
    expect(r.score).toBeCloseTo(0.9);
    expect(r.passed).toBe(false);
    expect(r.family).toBe('unit-test');
  });

  it('is fail-closed on policy kill', async () => {
    const v = new UnitTestVerifier(fakeRunner({ stdout: 'Tests  5 passed (5)', killedByPolicy: true, exitCode: 137 }), { command: 't', timeoutMs: 1_000, maxOutputBytes: 1000 });
    const r = await v.verify({ content: '' });
    expect(r.score).toBe(0);
    expect(r.passed).toBe(false);
    expect(r.message).toMatch(/killedByPolicy=true/);
  });

  it('is fail-closed when no tests are detected', async () => {
    const v = new UnitTestVerifier(fakeRunner({ stdout: 'nothing here', exitCode: 1 }), { command: 't', timeoutMs: 1_000, maxOutputBytes: 1000 });
    const r = await v.verify({ content: '' });
    expect(r.score).toBe(0);
    expect(r.message).toMatch(/no tests detected/);
  });

  it('is fail-closed when the runner throws', async () => {
    const runner: ProcessRunner = { run: async () => { throw new Error('spawn ENOENT'); } };
    const v = new UnitTestVerifier(runner, { command: 't', timeoutMs: 1_000, maxOutputBytes: 1000 });
    const r = await v.verify({ content: '' });
    expect(r.passed).toBe(false);
    expect(r.message).toMatch(/fail-closed/);
  });

  it('respects a custom pass-rate threshold', async () => {
    const v = new UnitTestVerifier(fakeRunner({ stdout: 'Tests  8 passed (10)\nTests  2 failed (10)' }), { command: 't', timeoutMs: 1_000, maxOutputBytes: 1000, passRate: 0.75 });
    const r = await v.verify({ content: '' });
    expect(r.score).toBe(0.8);
    expect(r.passed).toBe(true);
  });
});
