/**
 * Verifier panel runner: executes a configured panel of independent
 * verifiers with timeouts, calibrates scores, aggregates via weighted-min,
 * and enforces heterogeneity before first use. The single entrypoint the
 * reward pipeline uses so iron rule #1 cannot be bypassed.
 */
import { verifyWithTimeout } from './base.js';
import { HeterogeneityEnforcer } from './heterogeneity.js';
import { CalibrationRegistry } from './calibration.js';
import { aggregatePanel, PanelVerdictSchema, type RewardVerifier, type RewardVerifierConfig, type VerifierBinding, type VerifierResult } from './types.js';

export interface PanelRunnerOptions {
  /** Per-verifier hard timeout in ms. */
  timeoutMs: number;
  /** Heterogeneity options forwarded to the enforcer. */
  heterogeneity?: { minFamilies?: number; maxFamilyWeightShare?: number };
  /** Shared calibration registry (optional). */
  calibration?: CalibrationRegistry;
}

export class VerifierPanelRunner {
  private readonly verifiers = new Map<string, RewardVerifier>();
  private readonly enforcer: HeterogeneityEnforcer;

  constructor(private readonly opts: PanelRunnerOptions) {
    this.enforcer = new HeterogeneityEnforcer(opts.heterogeneity ?? {});
  }

  /** Register a verifier instance (id-keyed). */
  register(verifier: RewardVerifier): void {
    this.verifiers.set(verifier.id, verifier);
  }

  /**
   * Run the panel for a reward config against one candidate. Throws when the
   * config violates heterogeneity or references unregistered verifiers —
   * the reward pipeline must treat that as a build-time error, not a soft warn.
   */
  async run(
    config: RewardVerifierConfig,
    input: { content: string; structured?: Record<string, unknown>; context?: Record<string, unknown>; signal?: AbortSignal },
  ): Promise<{ verdict: ReturnType<typeof PanelVerdictSchema.parse>; results: VerifierResult[] }> {
    const bindings: VerifierBinding[] = config.bindings;
    const instances: RewardVerifier[] = [];
    for (const b of bindings) {
      const v = this.verifiers.get(b.verifierId);
      if (!v) throw new Error(`verifier '${b.verifierId}' is not registered (reward '${config.rewardName}')`);
      instances.push(v);
    }
    this.enforcer.assertVerifiers(config, instances);

    const settled = await Promise.all(
      instances.map((v) => verifyWithTimeout(v, input, this.opts.timeoutMs)),
    );
    const now = Date.now();
    const results: VerifierResult[] = settled.map((r) => ({ ...r, at: now }));

    // Calibrate scores when a fit exists for the verifier.
    const cal = this.opts.calibration;
    const calibrated = cal
      ? results.map((r) => ({ ...r, score: cal.calibrate(r.verifierId, r.score) }))
      : results;

    const agg = aggregatePanel(calibrated, bindings);
    const verdict = PanelVerdictSchema.parse({
      target: instances[0]!.target,
      score: agg.score,
      passed: agg.passed,
      families: agg.families,
      results: calibrated,
      familyScores: agg.familyScores,
      at: now,
    });
    return { verdict, results };
  }
}
