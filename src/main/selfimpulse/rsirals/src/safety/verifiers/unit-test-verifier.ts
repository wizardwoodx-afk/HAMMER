/**
 * Unit-test execution verifier (family: unit-test). Spawns the candidate's
 * test suite inside the sandboxed ProcessRunner and scores pass-rate with
 * escape hatches for flaky/failed-to-run suites (fail-closed). Cites the
 * SWE-bench-style pass@1 evaluation protocol: score = passed / total tests.
 */
import { BaseVerifier, verifierId } from './base.js';
import type { ProcessRunner } from '../ports.js';

/** Parsed summary of a sandboxed test run. */
export interface TestRunSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  exitCode: number;
  timedOut: boolean;
  killedByPolicy: boolean;
  durationMs: number;
  /** First N failing test names extracted from output. */
  failures: string[];
}

/**
 * Extract test counts from common runner output (vitest/jest/mocha/pytest
 * summary lines + exit-code fallback). Pure function, unit-tested directly.
 */
export function parseTestOutput(stdout: string, stderr: string, exitCode: number, durationMs: number): Omit<TestRunSummary, 'exitCode' | 'timedOut' | 'killedByPolicy'> {
  const text = stdout + '\n' + stderr;
  let total = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  // vitest: "Tests  12 passed (12)" / jest: "Tests: 5 passed, 2 failed, 7 total"
  const vitest = text.match(/Tests\s+(\d+)\s+passed(?:\s+\((\d+)\))?/);
  const vitestFail = text.match(/Tests\s+(\d+)\s+failed(?:\s+\((\d+)\))?/);
  const jest = text.match(/Tests:\s+(\d+)\s+passed,\s+(\d+)\s+failed(?:,\s+(\d+)\s+skipped)?,\s+(\d+)\s+total/);
  // pytest: "3 failed, 12 passed, 1 skipped in 2.34s" (any token order).
  const pytestSummary = text.match(/((?:\s*\d+\s+(?:failed|passed|skipped|xfailed|xpassed|error)\s*,?\s*)+)(?:={2,}.*|in\s+[\d.]+s.*)?$/m);
  const generic = text.match(/(\d+)\s+passing(?:,\s*(\d+)\s+failing)?/);

  if (jest) {
    passed = Number(jest[1]);
    failed = Number(jest[2]);
    skipped = jest[3] ? Number(jest[3]) : 0;
    total = Number(jest[4]);
  } else if (vitest || vitestFail) {
    passed = vitest ? Number(vitest[1]) : 0;
    if (vitest && vitest[2]) total = Number(vitest[2]);
    failed = vitestFail ? Number(vitestFail[1]) : 0;
    if (vitestFail && vitestFail[2]) total = Number(vitestFail[2]);
    total = Math.max(total, passed + failed);
  } else if (pytestSummary) {
    // Token-order-agnostic: pick each count out of the summary segment.
    const seg = pytestSummary[1]!;
    passed = Number(seg.match(/(\d+)\s+passed/)?.[1] ?? 0);
    failed = Number(seg.match(/(\d+)\s+(?:failed|error)/)?.[1] ?? 0);
    skipped = Number(seg.match(/(\d+)\s+skipped/)?.[1] ?? 0);
    total = passed + failed + skipped;
  } else if (generic) {
    passed = Number(generic[1]);
    failed = generic[2] ? Number(generic[2]) : 0;
    total = passed + failed;
  } else if (exitCode === 0 && text.includes('ok')) {
    // unparseable but zero-exit: count as 1 opaque passing assertion
    total = 1;
    passed = 1;
  } else {
    total = 0;
  }

  const failures: string[] = [];
  const failRe = /^\s*(?:✕|×|FAIL|FAILED)\s+(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = failRe.exec(text)) !== null && failures.length < 20) {
    failures.push(m[1]!.trim().slice(0, 200));
  }
  return { total, passed, failed, skipped, durationMs, failures };
}

export interface UnitTestVerifierOptions {
  /** Test command executed inside the sandbox, e.g. 'npm test -- --run'. */
  command: string;
  timeoutMs: number;
  maxOutputBytes: number;
  cwd?: string;
  /** Pass-rate threshold (default 1.0: all tests must pass). */
  passRate?: number;
}

export class UnitTestVerifier extends BaseVerifier {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly opts: UnitTestVerifierOptions,
  ) {
    super({
      id: verifierId('unit-test', opts.command),
      family: 'unit-test',
      target: 'patch',
      threshold: opts.passRate ?? 1,
    });
  }

  protected override async score(input: {
    content: string;
    structured?: Record<string, unknown>;
    context?: Record<string, unknown>;
    signal?: AbortSignal;
  }) {
    const run = await this.runner.run(this.opts.command, {
      timeoutMs: this.opts.timeoutMs,
      maxOutputBytes: this.opts.maxOutputBytes,
      cwd: this.opts.cwd,
      signal: input.signal,
    });
    const summary: TestRunSummary = {
      ...parseTestOutput(run.stdout, run.stderr, run.exitCode, run.durationMs),
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      killedByPolicy: run.killedByPolicy,
    };
    // Fail-closed: timeout, policy kill, or zero executed tests ⇒ score 0.
    if (run.timedOut || run.killedByPolicy) {
      return {
        score: 0,
        message: `test run aborted (timedOut=${run.timedOut}, killedByPolicy=${run.killedByPolicy})`,
        evidence: { summary },
      };
    }
    if (summary.total === 0) {
      return { score: 0, message: 'no tests detected in runner output', evidence: { summary } };
    }
    const passRate = summary.passed / summary.total;
    return {
      score: passRate,
      message: passRate < 1 ? `${summary.failed} of ${summary.total} tests failed` : `${summary.total} tests passed`,
      evidence: { summary },
    };
  }
}
