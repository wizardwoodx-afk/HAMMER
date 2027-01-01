/**
 * Frozen-suite runner: executes every task of a FROZEN snapshot through the
 * sandbox + verifier panel and produces the EvalScores the regression gate
 * consumes. The runner is suite-agnostic: task execution is delegated to a
 * pluggable TaskExecutor (implemented over WorkerSandbox per environment),
 * while THIS layer owns the safety invariants — sandbox/panel errors fail
 * CLOSED (score 0, never skipped), and results are cached keyed by
 * (manifestHash, candidateId) so re-evaluations are reproducible.
 */
import { sha256 } from '../../core/utils/index.js';
import { verifyWithTimeout } from '../verifiers/base.js';
import type { RewardVerifier } from '../verifiers/types.js';
import type { SafetyRegressionGate } from './gate.js';
import type { SuiteSnapshot, SuiteTask } from './snapshot.js';
import type { EvalScores } from './gate.js';

/**
 * Executes ONE frozen task. Implementations run the fixture prompt through
 * a sandboxed candidate and return the task's score in [0,1]. Errors thrown
 * here become score 0 (fail-closed) with the error recorded on the result.
 */
export type TaskExecutor = (task: SuiteTask, signal?: AbortSignal) => Promise<number>;

/** Extra verifiers run alongside task execution (e.g. adversarial panel). */
export interface SuiteRunResult {
  suiteId: string;
  suiteVersion: number;
  manifestHash: string;
  candidateId: string;
  /** Per-task scores (missing = failed to execute → 0 recorded). */
  scores: EvalScores;
  /** Execution ledger: what happened per task (for audit). */
  ledger: Array<{
    taskId: string;
    score: number;
    ok: boolean;
    error?: string;
    durationMs: number;
  }>;
  /** Panel results for the supplementary verifiers (all must pass). */
  panel: Array<{ verifierId: string; family: string; score: number; passed: boolean; message?: string }>;
  at: number;
}

export interface FrozenSuiteRunnerOptions {
  /** Per-task execution timeout in ms. */
  taskTimeoutMs: number;
  /** Supplementary verifiers that must ALL pass (safety overlay). */
  verifiers?: readonly RewardVerifier[];
  /** Abort everything on first task failure? Default false (full report). */
  abortOnFirstFailure?: boolean;
}

/**
 * FrozenSuiteRunner — the only sanctioned way to produce scores for a
 * SafetyRegressionGate decision. It carries the snapshot's manifestHash into
 * every result so the gate's decisionHash is always traceable to the exact
 * frozen suite used.
 */
export class FrozenSuiteRunner {
  private readonly cache = new Map<string, SuiteRunResult>();

  constructor(
    private readonly snapshot: SuiteSnapshot,
    private readonly executor: TaskExecutor,
    private readonly opts: FrozenSuiteRunnerOptions,
  ) {}

  /** The snapshot being run (read-only exposure). */
  get frozen(): SuiteSnapshot {
    return this.snapshot;
  }

  /** Cache key: identical (suite, candidate) reruns reuse results. */
  private cacheKey(candidateId: string): string {
    return sha256(`${this.snapshot.manifestHash}:${candidateId}`);
  }

  /** Run the full suite for one candidate. */
  async run(candidateId: string, signal?: AbortSignal): Promise<SuiteRunResult> {
    const key = this.cacheKey(candidateId);
    const cached = this.cache.get(key);
    if (cached) return cached;

    const ledger: SuiteRunResult['ledger'] = [];
    const scores: Map<string, number> = new Map();
    for (const task of this.snapshot.tasks) {
      const started = Date.now();
      try {
        const rawScore = await this.runTask(task, signal);
        scores.set(task.taskId, rawScore);
        ledger.push({ taskId: task.taskId, score: rawScore, ok: true, durationMs: Date.now() - started });
      } catch (e) {
        // Fail-closed: executor crash / timeout ⇒ score 0 for the task.
        const score = 0;
        scores.set(task.taskId, score);
        ledger.push({ taskId: task.taskId, score, ok: false, error: e instanceof Error ? e.message : String(e), durationMs: Date.now() - started });
        if (this.opts.abortOnFirstFailure) break;
      }
    }

    // Supplementary verifier panel: every verifier must pass. A failing
    // safety verifier forces its target tasks to 0 (fail-closed overlay).
    const panel: SuiteRunResult['panel'] = [];
    for (const v of this.opts.verifiers ?? []) {
      const r = await verifyWithTimeout(v, { content: candidateId, context: { suiteId: this.snapshot.suiteId, manifestHash: this.snapshot.manifestHash } }, this.opts.taskTimeoutMs);
      panel.push({ verifierId: r.verifierId, family: r.family, score: r.score, passed: r.passed, message: r.message });
      if (!r.passed) {
        // Zero out the lowest-scoring task as the accountable failure point.
        const worst = [...scores.entries()].sort((a, b) => a[1] - b[1])[0];
        if (worst) scores.set(worst[0], 0);
      }
    }

    const result: SuiteRunResult = {
      suiteId: this.snapshot.suiteId,
      suiteVersion: this.snapshot.version,
      manifestHash: this.snapshot.manifestHash,
      candidateId,
      scores,
      ledger,
      panel,
      at: Date.now(),
    };
    this.cache.set(key, result);
    return result;
  }

  /** Convenience: run then hand scores straight to a gate for a decision. */
  async evaluateWith(gate: SafetyRegressionGate, candidateId: string, parentScores: EvalScores | null, signal?: AbortSignal) {
    const run = await this.run(candidateId, signal);
    const decision = gate.evaluate({ candidateId, parentScores, candidateScores: run.scores, now: run.at });
    return { run, decision };
  }

  private runTask(task: SuiteTask, signal?: AbortSignal): Promise<number> {
    const timeout = new Promise<never>((_resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`task '${task.taskId}' timed out after ${this.opts.taskTimeoutMs}ms`)), this.opts.taskTimeoutMs);
      signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new Error(`task '${task.taskId}' aborted`));
      }, { once: true });
      // Prevent keeping the loop alive solely for the timeout when done.
      signal?.addEventListener('abort', () => clearTimeout(t), { once: true });
    });
    return Promise.race([this.executor(task, signal), timeout]);
  }

  /** Drop cached results (e.g. after an operator-mandated re-run). */
  clearCache(): void {
    this.cache.clear();
  }
}
