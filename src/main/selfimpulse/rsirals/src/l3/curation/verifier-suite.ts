// Composite verifier suite: runs multiple verifiers with weights/quorum and
// aggregates a pass decision + evidence (used by curation quality gates).

import type { Task, Trajectory } from '../base.js';
import type { Verifier, VerifyResult } from '../ports.js';

export interface VerifierSuiteEntry {
  readonly name: string;
  readonly verifier: Verifier;
  readonly weight: number; // default 1
  readonly required?: boolean; // must pass for overall pass
}

export interface VerifierSuiteConfig {
  readonly minWeightedScore?: number; // default 0.6
  readonly minPassingCount?: number; // default: all
  readonly stopOnFirstRequiredFailure?: boolean; // default true
}

export interface VerifierSuiteResult {
  readonly pass: boolean;
  readonly weightedScore: number;
  readonly results: ReadonlyArray<{ readonly name: string; readonly result: VerifyResult; readonly weight: number; readonly required: boolean }>;
  readonly durationMs: number;
}

export class VerifierSuite implements Verifier {
  private readonly entries: readonly VerifierSuiteEntry[];
  private readonly config: Required<VerifierSuiteConfig>;

  constructor(entries: readonly VerifierSuiteEntry[], config: VerifierSuiteConfig = {}) {
    if (entries.length === 0) throw new RangeError('verifier suite needs at least one verifier');
    this.config = {
      minWeightedScore: config.minWeightedScore ?? 0.6,
      minPassingCount: config.minPassingCount ?? entries.length,
      stopOnFirstRequiredFailure: config.stopOnFirstRequiredFailure ?? true,
    };
    this.entries = entries.map((e) => ({ ...e, weight: e.weight > 0 ? e.weight : 1, required: e.required ?? false }));
  }

  async verify(task: Task, trajectory: Trajectory): Promise<VerifyResult> {
    const results: Array<VerifierSuiteResult['results'][number]> = [];
    let weighted = 0;
    let totalWeight = 0;
    let passing = 0;
    let failed = false;

    for (const entry of this.entries) {
      let result: VerifyResult;
      try {
        result = await entry.verifier.verify(task, trajectory);
      } catch (err) {
        result = { pass: false, reason: err instanceof Error ? err.message : String(err) };
      }
      results.push({ name: entry.name, result, weight: entry.weight, required: entry.required ?? false });
      totalWeight += entry.weight;
      if (result.pass) {
        passing++;
        weighted += entry.weight * (result.score ?? 1);
      } else if ((entry.required ?? false) && this.config.stopOnFirstRequiredFailure) {
        failed = true;
        break;
      }
    }

    const score = totalWeight > 0 ? weighted / totalWeight : 0;
    const pass = !failed
      && passing >= this.config.minPassingCount
      && score >= this.config.minWeightedScore;
    return {
      pass,
      score,
      reason: pass ? undefined : `failed ${results.length - passing}/${results.length} verifiers (score ${score.toFixed(2)})`,
    } as VerifyResult;
  }
}

/** Build a suite from simple predicate verifiers (test/inline convenience). */
export function predicateVerifier(name: string, predicate: (task: Task, trajectory: Trajectory) => boolean | { pass: boolean; reason?: string; score?: number }, weight = 1, required = false): VerifierSuiteEntry {
  return {
    name,
    weight,
    required,
    verifier: {
      async verify(task, trajectory) {
        const r = predicate(task, trajectory);
        return typeof r === 'boolean' ? { pass: r } : r;
      },
    },
  };
}
