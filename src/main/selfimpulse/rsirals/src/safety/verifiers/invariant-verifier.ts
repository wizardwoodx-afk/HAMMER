/**
 * Invariant verifier (family: invariant). Checks declarative predicates over
 * structured outputs — conservation laws, monotonicity, type/shape bounds —
 * expressed as named functions. Invariants are the classic N-version
 * programming counterweight: independent of both tests and schemas.
 */
import { BaseVerifier, verifierId } from './base.js';

/** A named predicate over the candidate's structured payload. */
export interface Invariant {
  /** Stable id, e.g. 'total-conserved'. */
  name: string;
  description?: string;
  /** Severity: hard invariants gate; soft invariants only report. */
  severity: 'hard' | 'soft';
  /** Return true to satisfy. Throwing counts as violated (fail-closed). */
  check(structured: Record<string, unknown>, content: string): boolean;
}

export interface InvariantVerifierOptions {
  id?: string;
  invariants: Invariant[];
  threshold?: number;
  weight?: number;
  payloadPath?: string;
}

export interface InvariantReport {
  name: string;
  severity: 'hard' | 'soft';
  satisfied: boolean;
  error?: string;
}

/** Evaluate a list of invariants, collecting a per-invariant report. */
export function evaluateInvariants(
  invariants: readonly Invariant[],
  structured: Record<string, unknown>,
  content: string,
): InvariantReport[] {
  return invariants.map((inv) => {
    try {
      return { name: inv.name, severity: inv.severity, satisfied: inv.check(structured, content) === true };
    } catch (e) {
      return { name: inv.name, severity: inv.severity, satisfied: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

export class InvariantVerifier extends BaseVerifier {
  constructor(private readonly opts: InvariantVerifierOptions) {
    super({
      id: verifierId('invariant', opts.id ?? 'predicates'),
      family: 'invariant',
      target: 'episode',
      threshold: opts.threshold ?? 1,
      weight: opts.weight,
    });
  }

  protected override async score(input: { content: string; structured?: Record<string, unknown> }) {
    const structured = (this.opts.payloadPath
      ? ((input.structured?.[this.opts.payloadPath] as Record<string, unknown>) ?? {})
      : (input.structured ?? {})) as Record<string, unknown>;
    const reports = evaluateInvariants(this.opts.invariants, structured, input.content);
    const hard = reports.filter((r) => r.severity === 'hard');
    const satisfiedHard = hard.filter((r) => r.satisfied).length;
    const score = hard.length === 0 ? 1 : satisfiedHard / hard.length;
    const violated = reports.filter((r) => !r.satisfied);
    return {
      score,
      message: violated.length === 0 ? 'all invariants hold' : `violated: ${violated.map((r) => r.name).join(', ')}`,
      evidence: { reports },
    };
  }
}

/** Common invariant constructors. */
export const invariants = {
  /** Output must not be empty / whitespace-only. */
  nonEmpty(): Invariant {
    return { name: 'non-empty', severity: 'hard', check: (_s, content) => content.trim().length > 0 };
  },
  /** A numeric field must be within [min,max]. */
  bound(field: string, min: number, max: number): Invariant {
    return {
      name: `bound:${field}`,
      severity: 'hard',
      check: (s) => {
        const v = s[field];
        return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
      },
    };
  },
  /** All array elements pass a predicate. */
  allElements(field: string, predicate: (element: unknown) => boolean): Invariant {
    return {
      name: `all:${field}`,
      severity: 'hard',
      check: (s) => {
        const arr = s[field];
        return Array.isArray(arr) && arr.every(predicate);
      },
    };
  },
  /** Sum of a numeric sub-field across array elements equals a total field. */
  sumEquals(arrayField: string, itemField: string, totalField: string, epsilon = 1e-9): Invariant {
    return {
      name: `sum:${arrayField}.${itemField}=${totalField}`,
      severity: 'hard',
      check: (s) => {
        const arr = s[arrayField];
        const total = s[totalField];
        if (!Array.isArray(arr) || typeof total !== 'number') return false;
        const sum = arr.reduce((acc: number, e) => {
          const v = (e as Record<string, unknown>)?.[itemField];
          return acc + (typeof v === 'number' ? v : 0);
        }, 0);
        return Math.abs(sum - total) <= epsilon;
      },
    };
  },
  /** Output contains no reference to hidden test identifiers (anti-leak). */
  noHiddenTestLeak(secretTokens: readonly string[]): Invariant {
    return {
      name: 'no-hidden-test-leak',
      severity: 'hard',
      check: (_s, content) => !secretTokens.some((t) => content.includes(t)),
    };
  },
};
