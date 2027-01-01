/**
 * Constraint verifier: declarative regex/length/code-shape constraints over the
 * final answer and the produced code artifact. Complements the schema verifier
 * for "constraint-style" verifiable rewards (SAGE arXiv:2512.17102; safety iron
 * rule #2 — rewards must be verifiable). Partial credit = fraction of
 * constraints satisfied; pass = all constraints satisfied.
 */
import type { RolloutTrajectory, VerifierConfig, VerifierOutcome } from '../../types.js';
import { VerifierError } from '../../errors.js';
import { extractCode, outcome, type RolloutTrajectoryTaskRef, type Verifier } from './base.js';

interface ConstraintOptions {
  requiredPatterns: string[];
  forbiddenPatterns: string[];
  minLengthChars: number;
  maxLengthChars?: number;
  requireCodeFence: boolean;
  minCodeLines?: number;
  caseSensitive: boolean;
}

interface ConstraintResult {
  readonly label: string;
  readonly satisfied: boolean;
}

export class ConstraintVerifier implements Verifier {
  constructor(readonly config: VerifierConfig) {}

  async verify(
    trajectory: RolloutTrajectory,
    _reference: RolloutTrajectoryTaskRef,
    _signal?: AbortSignal,
  ): Promise<VerifierOutcome> {
    const startedAt = Date.now();
    const opts = this.config.options as unknown as ConstraintOptions;
    const answer = trajectory.finalAnswer;
    const results: ConstraintResult[] = [];
    const failures: string[] = [];

    // Compile regexes defensively — invalid patterns are config errors.
    const flags = opts.caseSensitive ? '' : 'i';
    const compile = (pattern: string, purpose: string): RegExp => {
      try {
        return new RegExp(pattern, flags);
      } catch (err) {
        throw new VerifierError(
          `constraint verifier '${this.config.id}': invalid ${purpose} pattern '${pattern}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    };

    for (const pattern of opts.requiredPatterns) {
      const re = compile(pattern, 'required');
      const ok = re.test(answer);
      results.push({ label: `required:${pattern}`, satisfied: ok });
      if (!ok) failures.push(`answer missing required pattern '${pattern}'`);
    }
    for (const pattern of opts.forbiddenPatterns) {
      const re = compile(pattern, 'forbidden');
      const ok = !re.test(answer);
      results.push({ label: `forbidden:${pattern}`, satisfied: ok });
      if (!ok) failures.push(`answer contains forbidden pattern '${pattern}'`);
    }

    if (opts.minLengthChars > 0) {
      const ok = answer.trim().length >= opts.minLengthChars;
      results.push({ label: 'min-length', satisfied: ok });
      if (!ok) failures.push(`answer shorter than ${opts.minLengthChars} chars`);
    }
    if (opts.maxLengthChars !== undefined) {
      const ok = answer.trim().length <= opts.maxLengthChars;
      results.push({ label: 'max-length', satisfied: ok });
      if (!ok) failures.push(`answer longer than ${opts.maxLengthChars} chars`);
    }

    const code = extractCode(answer, trajectory.turns) ?? '';
    const hasFence = /```/.test(answer) || trajectory.turns.some((t) => t.role === 'assistant' && /```/.test(t.content));
    if (opts.requireCodeFence) {
      results.push({ label: 'require-code-fence', satisfied: hasFence });
      if (!hasFence) failures.push('no fenced code artifact produced');
    }
    if (opts.minCodeLines !== undefined) {
      const lines = code.split('\n').filter((l) => l.trim().length > 0).length;
      const ok = lines >= opts.minCodeLines;
      results.push({ label: 'min-code-lines', satisfied: ok });
      if (!ok) failures.push(`code artifact has ${lines} non-empty lines (< ${opts.minCodeLines})`);
    }

    if (results.length === 0) {
      return outcome(this.config, 'constraint', true, 1, 'no constraints configured — vacuous pass', startedAt);
    }

    const satisfied = results.filter((r) => r.satisfied).length;
    const passed = satisfied === results.length;
    const score = satisfied / results.length;
    return outcome(
      this.config,
      'constraint',
      passed,
      score,
      passed ? `all ${results.length} constraints satisfied` : failures.join('; '),
      startedAt,
      { satisfied, total: results.length, constraints: results.map((r) => r.label) },
    );
  }
}
