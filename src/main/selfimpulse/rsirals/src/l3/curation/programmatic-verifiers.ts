// Programmatic verifiers (EDGE-style cheap checks used before LLM judgment):
// exact/contains match against task.expected, JSON-schema-ish output shape,
// step-count sanity, and trajectory-format checks. All implement the Verifier
// port so they compose with VerifierSuite.

import type { Task, Trajectory } from '../base.js';
import type { Verifier, VerifyResult } from '../ports.js';
import { estimateTokens } from '../base.js';

/** Final text of a trajectory: last step's observation or action. */
export function finalOutput(t: Trajectory): string {
  const last = t.steps.at(-1);
  if (!last) return '';
  return last.observation ?? last.action;
}

/** Exact-match verifier (whitespace-normalized). */
export class ExactMatchVerifier implements Verifier {
  constructor(private readonly normalizeWhitespace = true) {}

  async verify(task: Task, trajectory: Trajectory): Promise<VerifyResult> {
    if (!task.expected) return { pass: false, reason: 'no-expected', score: 0 };
    const norm = (s: string) => (this.normalizeWhitespace ? s.replace(/\s+/g, ' ').trim() : s);
    const pass = norm(finalOutput(trajectory)) === norm(task.expected);
    return { pass, reason: pass ? 'exact-match' : 'mismatch', score: pass ? 1 : 0 };
  }
}

/** Substring/contains verifier with case option. */
export class ContainsVerifier implements Verifier {
  constructor(private readonly caseSensitive = false) {}

  async verify(task: Task, trajectory: Trajectory): Promise<VerifyResult> {
    if (!task.expected) return { pass: false, reason: 'no-expected', score: 0 };
    const out = finalOutput(trajectory);
    const exp = task.expected;
    const pass = this.caseSensitive ? out.includes(exp) : out.toLowerCase().includes(exp.toLowerCase());
    return { pass, reason: pass ? 'contains' : 'missing-substring', score: pass ? 1 : 0 };
  }
}

/**
 * Output-shape verifier: expects the final output to parse as JSON and
 * (optionally) contain required keys with primitive value types.
 */
export class JsonShapeVerifier implements Verifier {
  constructor(private readonly requiredKeys?: readonly string[]) {}

  async verify(_task: Task, trajectory: Trajectory): Promise<VerifyResult> {
    const out = finalOutput(trajectory).trim();
    // tolerate fenced JSON: ```json ... ```
    const unfenced = out.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    let parsed: unknown;
    try {
      parsed = JSON.parse(unfenced);
    } catch {
      return { pass: false, reason: 'not-json', score: 0 };
    }
    if (parsed === null || typeof parsed !== 'object') {
      return { pass: false, reason: 'not-object', score: 0 };
    }
    const obj = parsed as Record<string, unknown>;
    const missing = (this.requiredKeys ?? []).filter((k) => !(k in obj));
    if (missing.length > 0) {
      return { pass: false, reason: `missing-keys:${missing.join(',')}`, score: 0.3 };
    }
    return { pass: true, reason: 'json-shape-ok', score: 1 };
  }
}

/** Trajectory format verifier: min steps, thoughts present, token sanity. */
export class TrajectoryFormatVerifier implements Verifier {
  constructor(private readonly options: { minSteps?: number; requireThought?: boolean; maxTokensPerStep?: number } = {}) {}

  async verify(_task: Task, trajectory: Trajectory): Promise<VerifyResult> {
    const minSteps = this.options.minSteps ?? 1;
    const reasons: string[] = [];
    if (trajectory.steps.length < minSteps) reasons.push(`too-few-steps:${trajectory.steps.length}`);
    if (this.options.requireThought && trajectory.steps.some((s) => !s.thought || s.thought.trim().length === 0)) {
      reasons.push('missing-thought');
    }
    const cap = this.options.maxTokensPerStep ?? 8000;
    for (const s of trajectory.steps) {
      const t = s.tokensIn + s.tokensOut;
      if (t > cap) {
        reasons.push(`step-token-explosion:${s.index}`);
        break;
      }
      if (estimateTokens(s.action) === 0 && s.observation === undefined) reasons.push(`empty-step:${s.index}`);
    }
    const pass = reasons.length === 0;
    return { pass, reason: pass ? 'format-ok' : reasons.join(';'), score: pass ? 1 : 0 };
  }
}

/** Composite convenience: build the standard programmatic verifier set. */
export function programmaticVerifierSet(options: {
  minSteps?: number;
  requireThought?: boolean;
  requiredJsonKeys?: readonly string[];
} = {}): readonly { readonly name: string; readonly verifier: Verifier }[] {
  return [
    { name: 'format', verifier: new TrajectoryFormatVerifier({ minSteps: options.minSteps, requireThought: options.requireThought }) },
    { name: 'json-shape', verifier: new JsonShapeVerifier(options.requiredJsonKeys) },
    { name: 'contains', verifier: new ContainsVerifier() },
  ];
}
