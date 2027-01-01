/**
 * Unit-test verifier: executes the trajectory's code against the task's test
 * suite and scores pass rate. Safety iron rule #2 ("verifiable reward"):
 * success is claimed only when tests actually pass. SAGE (arXiv:2512.17102).
 *
 * Execution goes through a `TestRunnerPort`; the default implementation shells
 * out to the configured runner (spawn, no shell interpolation) with strict
 * timeouts and output caps. In the app the port is satisfied by the sandboxed
 * harness runner (L2 depends on the port, never on the sandbox directly), so
 * the tests run under the same confinement as every other tool execution.
 *
 * Pass counts are never read from the candidate's free text. The code under
 * test shares a process with the test runner and can print anything, including
 * a convincing "10 passed". Two honest signals remain:
 *
 * - a STRUCTURED REPORT: when the runner template contains `{report}`, the
 *   verifier substitutes a path outside the working tree, the runner writes its
 *   machine-readable summary there (vitest/jest JSON reporter), and the
 *   verifier parses that file. A configured report that is missing or
 *   malformed fails closed.
 * - the runner's EXIT CODE, when no report is configured. That is binary, not a
 *   pass-count: a fake summary line changes nothing.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VerifierError } from '../../errors.js';
import type { RolloutTrajectory, VerifierConfig, VerifierOutcome } from '../../types.js';
import { extractCode, outcome, type RolloutTrajectoryTaskRef, type Verifier } from './base.js';

export interface TestRunnerPort {
  run(cmd: string, args: readonly string[], options: { timeoutMs: number; cwd?: string; signal?: AbortSignal }): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }>;
}

/** Node child-process runner. Args are split on whitespace (no shell). */
export class NodeTestRunner implements TestRunnerPort {
  async run(
    cmd: string,
    args: readonly string[],
    options: { timeoutMs: number; cwd?: string; signal?: AbortSignal },
  ): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, [...args], {
        cwd: options.cwd,
        signal: options.signal,
        timeout: options.timeoutMs,
        killSignal: 'SIGKILL',
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      const MAX = 256 * 1024;
      child.stdout.on('data', (d: Buffer) => {
        if (stdout.length < MAX) stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d: Buffer) => {
        if (stderr.length < MAX) stderr += d.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code, signalResult) => {
        resolve({
          exitCode: code ?? -1,
          stdout,
          stderr,
          timedOut: signalResult === 'SIGKILL' || signalResult === 'SIGTERM',
        });
      });
    });
  }
}

interface UnitTestOptions {
  runner: string;
  timeoutMs: number;
  requireAllPass: boolean;
  minPassRate: number;
  /** Optional working directory handed to the (sandboxed) runner. */
  cwd?: string;
  /**
   * @deprecated Free-text summaries are no longer trusted for scoring; the
   * option is kept so existing configs still validate. Use `{report}` in the
   * runner template to get a structured result instead.
   */
  summaryRegex?: string;
}

export class UnitTestVerifier implements Verifier {
  constructor(
    readonly config: VerifierConfig,
    private readonly runner: TestRunnerPort = new NodeTestRunner(),
  ) {}

  async verify(
    trajectory: RolloutTrajectory,
    reference: RolloutTrajectoryTaskRef,
    signal?: AbortSignal,
  ): Promise<VerifierOutcome> {
    const startedAt = Date.now();
    const opts = this.config.options as unknown as UnitTestOptions;
    const tests = reference.tests;
    if (tests === undefined || tests.length === 0) {
      return outcome(this.config, 'unit-test', false, 0, 'no test suite provided', startedAt);
    }
    const code = extractCode(trajectory.finalAnswer, trajectory.turns);
    if (code === undefined) {
      return outcome(this.config, 'unit-test', false, 0, 'no code produced', startedAt);
    }

    /* The report lives outside the working tree (and outside anything the
     * substituted command names), so the runner's own summary is read from a
     * file this verifier owns rather than from interleaved stdout. */
    const wantsReport = opts.runner.includes('{report}');
    const reportDir = wantsReport ? mkdtempSync(join(tmpdir(), 'rsirals-verifier-')) : undefined;
    const reportPath = reportDir === undefined ? undefined : join(reportDir, 'report.json');

    try {
      const args = opts.runner
        .split(/\s+/)
        .map((a) =>
          a
            .replaceAll('{code}', code)
            .replaceAll('{tests}', tests)
            .replaceAll('{report}', reportPath ?? ''),
        );
      let result;
      try {
        result = await this.runner.run(args[0], args.slice(1), {
          timeoutMs: opts.timeoutMs,
          cwd: opts.cwd,
          signal,
        });
      } catch (err) {
        return outcome(
          this.config,
          'unit-test',
          false,
          0,
          `runner failed: ${err instanceof Error ? err.message : String(err)}`,
          startedAt,
        );
      }

      if (result.timedOut) {
        return outcome(this.config, 'unit-test', false, 0, `runner timed out after ${opts.timeoutMs}ms`, startedAt);
      }

      if (reportPath !== undefined) {
        let reportText: string;
        try {
          reportText = readFileSync(reportPath, 'utf8');
        } catch {
          return outcome(
            this.config,
            'unit-test',
            false,
            0,
            'structured test report missing: the runner did not write its machine-readable summary',
            startedAt,
            { exitCode: result.exitCode },
          );
        }
        const parsed = parseStructuredTestReport(reportText);
        if (parsed === undefined) {
          return outcome(
            this.config,
            'unit-test',
            false,
            0,
            'structured test report unreadable: refusing to score from free-text output',
            startedAt,
            { exitCode: result.exitCode },
          );
        }
        if (parsed.total === 0) {
          return outcome(this.config, 'unit-test', false, 0, 'structured report contains no tests', startedAt, {
            exitCode: result.exitCode,
          });
        }
        const passRate = parsed.passed / parsed.total;
        const meetsBar = opts.requireAllPass ? parsed.failed === 0 : passRate >= opts.minPassRate;
        // A report that disagrees with the process status is not trustworthy:
        // both must say the run succeeded.
        const passed = meetsBar && result.exitCode === 0;
        return outcome(
          this.config,
          'unit-test',
          passed,
          passRate,
          `${parsed.passed}/${parsed.total} tests passed (structured report)${result.exitCode !== 0 ? ` (nonzero exit ${result.exitCode})` : ''}`,
          startedAt,
          { exitCode: result.exitCode, failed: parsed.failed },
        );
      }

      /* No machine report configured: only the exit status is accepted. The
       * candidate's stdout is deliberately ignored, so printing "10 passed"
       * cannot raise the score. */
      const passed = result.exitCode === 0;
      return outcome(
        this.config,
        'unit-test',
        passed,
        passed ? 1 : 0,
        passed ? 'runner exit 0 (no structured report configured)' : `runner exit ${result.exitCode}`,
        startedAt,
        { stderrTail: result.stderr.slice(-512) },
      );
    } finally {
      if (reportDir !== undefined) rmSync(reportDir, { recursive: true, force: true });
    }
  }
}

export interface TestSummary {
  passed: number;
  failed: number;
  total: number;
}

/**
 * Parse a machine-readable test summary (vitest/jest JSON reporter shape or a
 * plain `{passed, failed, total}` object). Returns undefined for anything
 * inconsistent or unreadable: a report that cannot be trusted is no report.
 *
 * This is the ONLY structured source accepted by the verifier; it is read
 * from a file the runner wrote, never from the candidate's stdout.
 */
export function parseStructuredTestReport(text: string): TestSummary | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
  const record = data as Record<string, unknown>;
  const num = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;

  let passed = num(record.numPassedTests) ?? num(record.passed);
  let failed = num(record.numFailedTests) ?? num(record.failed);
  const skipped = num(record.numPendingTests) ?? num(record.skipped);
  let total = num(record.numTotalTests) ?? num(record.total);

  // Fall back to the per-assertion results when the top-level counts are absent.
  if ((passed === undefined || failed === undefined) && Array.isArray(record.testResults)) {
    const statuses: string[] = [];
    for (const suite of record.testResults) {
      if (typeof suite !== 'object' || suite === null) continue;
      const assertions = (suite as Record<string, unknown>).assertionResults;
      if (!Array.isArray(assertions)) continue;
      for (const assertion of assertions) {
        if (typeof assertion !== 'object' || assertion === null) continue;
        const status = (assertion as Record<string, unknown>).status;
        if (typeof status === 'string') statuses.push(status);
      }
    }
    if (statuses.length > 0) {
      passed = statuses.filter((s) => s === 'passed').length;
      failed = statuses.filter((s) => s === 'failed').length;
      total = statuses.length;
    }
  }

  if (passed === undefined || failed === undefined) return undefined;
  const resolvedTotal = total ?? passed + failed + (skipped ?? 0);
  // The counts must agree: a total smaller than the recorded outcomes is a
  // malformed report and could hide failures.
  if (resolvedTotal < passed + failed) return undefined;
  const success = record.success;
  if (typeof success === 'boolean' && success !== (failed === 0)) return undefined;
  return { passed, failed, total: resolvedTotal };
}

/** Parses "N passed", "N/M passed", "N failing", jest/vitest style summaries. */
export function parseTestSummary(stdout: string, customRegex?: string): TestSummary | undefined {
  const patterns: RegExp[] = [];
  if (customRegex !== undefined) {
    try {
      patterns.push(new RegExp(customRegex));
    } catch (err) {
      throw new VerifierError(`invalid summaryRegex: ${String(err)}`);
    }
  }
  patterns.push(
    /(\d+)\s+passed(?:,\s*(\d+)\s+(?:failed|failing))?/i,
    /(\d+)\/(\d+)\s+(?:tests?\s+)?passed/i,
    /Tests:\s*(\d+)\s+passed,\s*(\d+)\s+(?:failed|total)/i,
  );
  for (const p of patterns) {
    const m = stdout.match(p);
    if (!m) continue;
    if (m.length >= 3 && m[2] !== undefined) {
      // "X passed, Y failed" or "X/Y passed"
      if (/\/\s*\d+/.test(m[0])) {
        const passed = Number(m[1]);
        const total = Number(m[2]);
        return { passed, failed: total - passed, total };
      }
      const passed = Number(m[1]);
      const failed = Number(m[2]);
      return { passed, failed, total: passed + failed };
    }
    const passed = Number(m[1]);
    const failedMatch = stdout.match(/(\d+)\s+(?:failed|failing)/i);
    const failed = failedMatch ? Number(failedMatch[1]) : 0;
    return { passed, failed, total: passed + failed };
  }
  return undefined;
}
