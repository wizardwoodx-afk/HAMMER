/**
 * Verifier base contract + shared helpers. Each verifier implements the
 * `Verifier` interface and returns a `VerifierOutcome` (binary pass for the
 * verifiable reward r, continuous partial-credit score for shaping).
 * Papers: SAGE (arXiv:2512.17102) verifiable rewards; safety iron rules (SPEC).
 */
import type { RolloutTrajectory, VerifierConfig, VerifierOutcome, VerifierKind } from '../../types.js';

export interface Verifier {
  readonly config: VerifierConfig;
  verify(trajectory: RolloutTrajectory, reference: RolloutTrajectoryTaskRef, signal?: AbortSignal): Promise<VerifierOutcome>;
}

/** Reference material attached to the task (code/tests/schema/answer). */
export interface RolloutTrajectoryTaskRef {
  readonly taskId: string;
  readonly code?: string;
  readonly tests?: string;
  readonly schema?: unknown;
  readonly answer?: string;
}

export interface VerifierContext {
  readonly kind: VerifierKind;
  readonly startedAt: number;
}

export function nowMs(): number {
  return Date.now();
}

export function outcome(
  config: VerifierConfig,
  kind: VerifierKind,
  passed: boolean,
  score: number,
  reason: string,
  startedAt: number,
  details?: Record<string, unknown>,
): VerifierOutcome {
  const clamped = Math.max(0, Math.min(1, score));
  return {
    verifierId: config.id,
    kind,
    passed,
    score: clamped,
    reason,
    details,
    durationMs: Math.max(0, nowMs() - startedAt),
  };
}

/** Extracts the code artifact a trajectory produced (last ```code fence). */
export function extractCode(finalAnswer: string, turns?: readonly { role: string; content: string }[]): string | undefined {
  const fenced = [...finalAnswer.matchAll(/```(?:\w+)?\n([\s\S]*?)```/g)].map((m) => m[1]);
  if (fenced.length > 0) return fenced[fenced.length - 1].trim();
  if (turns !== undefined) {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const t = turns[i];
      if (t.role === 'assistant') {
        const m = [...t.content.matchAll(/```(?:\w+)?\n([\s\S]*?)```/g)].pop();
        if (m) return m[1].trim();
      }
    }
  }
  return finalAnswer.trim().length > 0 ? finalAnswer.trim() : undefined;
}

/** Heuristic: does the trajectory contain actual code (vs. giving up)? */
export function containsCode(trajectory: RolloutTrajectory): boolean {
  const probe = extractCode(trajectory.finalAnswer, trajectory.turns) ?? '';
  const codeHints = /(function |const |let |def |class |import |return |=>|;\n)/;
  return codeHints.test(probe) || /```/.test(trajectory.finalAnswer);
}

export function normalizeWhitespace(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLowerCase();
}
