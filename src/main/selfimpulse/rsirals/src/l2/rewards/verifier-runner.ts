/**
 * Verifier runner: executes the registered verifier suite over rollout groups
 * with per-verifier timeouts, memoization by (verifierId, trajectory
 * fingerprint), and aggregate pass-rate reporting. Bridges the VerifierRegistry
 * to the TrainingLoop (SAGE arXiv:2512.17102 verifiable-reward pipeline).
 */
import type { RewardBreakdown, RolloutGroup, RolloutTrajectory, VerifierOutcome } from '../types.js';
import { RewardShaper, type ShapedTrajectory, type TaskReferenceInfo } from './reward-shaper.js';
import type { VerifierRegistry } from './verifier-registry.js';
import { RewardSanityChecker } from './sanity.js';
import { trajectoryFingerprint } from '../rollouts/rollout-store.js';

export interface VerifierRunnerConfig {
  /** Wall-clock ceiling per verifier invocation in ms (hard safety bound). */
  readonly perVerifierTimeoutMs: number;
  /** Abort the whole suite when a single group's verification exceeds this. */
  readonly perGroupTimeoutMs: number;
  /** Memoize identical (verifier, trajectory) verifications within the run. */
  readonly memoize: boolean;
}

export const DEFAULT_VERIFIER_RUNNER_CONFIG: VerifierRunnerConfig = {
  perVerifierTimeoutMs: 30_000,
  perGroupTimeoutMs: 120_000,
  memoize: true,
};

export interface GroupVerificationReport {
  readonly taskId: string;
  readonly outcomes: readonly { trajectoryId: string; verifierId: string; outcome: VerifierOutcome }[];
  /** Pass rate per verifier id across the group's candidates. */
  readonly passRates: Readonly<Record<string, number>>;
  readonly durationMs: number;
}

/** Rejects on timeout via AbortController race (no dangling timers). */
async function withTimeoutSignal<T>(promise: (signal: AbortSignal) => Promise<T>, timeoutMs: number, what: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await promise(controller.signal);
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`${what} timed out after ${timeoutMs}ms`, { cause: err });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export class VerifierRunner {
  private readonly shaper: RewardShaper;
  private readonly memo = new Map<string, VerifierOutcome>();

  constructor(
    private readonly registry: VerifierRegistry,
    private readonly config: VerifierRunnerConfig = DEFAULT_VERIFIER_RUNNER_CONFIG,
    sanity?: RewardSanityChecker,
  ) {
    this.shaper = new RewardShaper(registry, {}, sanity ?? new RewardSanityChecker());
  }

  /** Clears the per-run memo (call between campaigns to bound memory). */
  resetMemo(): void {
    this.memo.clear();
  }

  /**
   * Verifies every candidate of the group against the task's verifier and
   * returns the shaped trajectories (full RewardBreakdown per trajectory).
   */
  async shapeGroup(
    group: RolloutGroup,
    referenceFor: (taskId: string) => TaskReferenceInfo | undefined,
    signal?: AbortSignal,
  ): Promise<ShapedTrajectory[]> {
    const started = Date.now();
    if (this.config.memoize) {
      await this.prewarm(group, referenceFor(group.taskId), signal);
    }
    const shaped = await withTimeoutSignal(
      (sig) => this.shaper.shapeGroup(group, sig, referenceFor(group.taskId)),
      this.config.perGroupTimeoutMs,
      `verification of group ${group.taskId}`,
    );
    void started;
    return shaped;
  }

  /** Per-verifier pass-rate report for a group's candidates. */
  reportFor(group: RolloutGroup, shaped: readonly ShapedTrajectory[]): GroupVerificationReport {
    const byVerifier = new Map<string, { pass: number; total: number }>();
    const rows: { trajectoryId: string; verifierId: string; outcome: VerifierOutcome }[] = [];
    for (const s of shaped) {
      for (const o of s.breakdown.outcomes) {
        const agg = byVerifier.get(o.verifierId) ?? { pass: 0, total: 0 };
        agg.total += 1;
        if (o.passed) agg.pass += 1;
        byVerifier.set(o.verifierId, agg);
        rows.push({ trajectoryId: s.breakdown.trajectoryId, verifierId: o.verifierId, outcome: o });
      }
    }
    const passRates: Record<string, number> = {};
    for (const [id, agg] of byVerifier) passRates[id] = agg.total === 0 ? 0 : agg.pass / agg.total;
    return { taskId: group.taskId, outcomes: rows, passRates, durationMs: 0 };
  }

  /** Sanity gate over a full campaign's breakdowns (throws on critical flags). */
  checkSanity(breakdowns: readonly RewardBreakdown[]): void {
    this.shaper.sanity.check(breakdowns);
  }

  /**
   * Memoization pre-pass: runs each registered verifier once per unique
   * trajectory fingerprint so repeated candidates (e.g. deterministic seeds
   * producing identical completions) are verified once.
   */
  private async prewarm(
    group: RolloutGroup,
    reference: TaskReferenceInfo | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    const seen = new Set<string>();
    for (const candidate of group.candidates) {
      const fingerprint = trajectoryFingerprint(candidate);
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      const taskRef = { taskId: group.taskId, ...(reference ?? {}) };
      for (const registered of this.registry.list()) {
        const key = `${registered.config.id}:${fingerprint}`;
        if (this.memo.has(key)) continue;
        const outcome = await withTimeoutSignal(
          (sig) => this.registry.verify(registered.config.id, candidate, taskRef, sig),
          this.config.perVerifierTimeoutMs,
          `verifier ${registered.config.id} on ${candidate.trajectoryId}`,
        );
        this.memo.set(key, outcome);
      }
    }
    void signal;
  }

  /** Direct memoized verification of one trajectory with one verifier. */
  async verifyOne(
    verifierId: string,
    trajectory: RolloutTrajectory,
    reference: TaskReferenceInfo | undefined,
    signal?: AbortSignal,
  ): Promise<VerifierOutcome> {
    if (!this.config.memoize) {
      const taskRef = { taskId: trajectory.taskId, ...(reference ?? {}) };
      return withTimeoutSignal(
        (sig) => this.registry.verify(verifierId, trajectory, taskRef, sig),
        this.config.perVerifierTimeoutMs,
        `verifier ${verifierId} on ${trajectory.trajectoryId}`,
      );
    }
    const key = `${verifierId}:${trajectoryFingerprint(trajectory)}`;
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;
    const taskRef = { taskId: trajectory.taskId, ...(reference ?? {}) };
    const outcome = await withTimeoutSignal(
      (sig) => this.registry.verify(verifierId, trajectory, taskRef, sig),
      this.config.perVerifierTimeoutMs,
      `verifier ${verifierId} on ${trajectory.trajectoryId}`,
    );
    this.memo.set(key, outcome);
    return outcome;
  }
}
