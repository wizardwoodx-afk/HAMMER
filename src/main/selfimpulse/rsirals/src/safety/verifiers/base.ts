/**
 * Abstract verifier base + harness helpers. Verifiers are pure scoring
 * functions with timeouts: any verifier that hangs, throws, or returns an
 * out-of-range score produces a FAIL result (fail-closed), never a pass.
 */
import { clampScore, type RewardVerifier, type VerifierFamily, type VerifierResult, type VerifierTarget } from './types.js';

/** Options every verifier implementation accepts. */
export interface VerifierBaseOptions {
  id: string;
  family: VerifierFamily;
  target: VerifierTarget;
  threshold: number;
  weight?: number;
}

/** Shared scaffolding: timing, fail-closed error mapping, score clamping. */
export abstract class BaseVerifier implements RewardVerifier {
  readonly id: string;
  readonly family: VerifierFamily;
  readonly target: VerifierTarget;
  readonly threshold: number;
  readonly weight: number;

  protected constructor(opts: VerifierBaseOptions) {
    this.id = opts.id;
    this.family = opts.family;
    this.target = opts.target;
    this.threshold = opts.threshold;
    this.weight = opts.weight ?? 1;
  }

  /** Subclass scoring logic. Throwing = verifier bug = fail-closed. */
  protected abstract score(input: {
    content: string;
    structured?: Record<string, unknown>;
    context?: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<{ score: number; message?: string; evidence: Record<string, unknown> }>;

  async verify(input: {
    content: string;
    structured?: Record<string, unknown>;
    context?: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<Omit<VerifierResult, 'at'>> {
    try {
      const raw = await this.score(input);
      const score = clampScore(raw.score);
      return {
        verifierId: this.id,
        family: this.family,
        target: this.target,
        score,
        passed: score >= this.threshold,
        message: raw.message,
        evidence: raw.evidence,
        durationMs: 0,
      };
    } catch (e) {
      return {
        verifierId: this.id,
        family: this.family,
        target: this.target,
        score: 0,
        passed: false,
        message: `verifier failed (fail-closed): ${e instanceof Error ? e.message : String(e)}`,
        evidence: { error: e instanceof Error ? e.name : 'unknown' },
        durationMs: 0,
      };
    }
  }
}

/** Run a verifier with a hard timeout; a hung verifier FAILS (fail-closed). */
export async function verifyWithTimeout(
  verifier: RewardVerifier,
  input: Parameters<RewardVerifier['verify']>[0],
  timeoutMs: number,
): Promise<Omit<VerifierResult, 'at'>> {
  const started = Date.now();
  const controller = new AbortController();
  // The timeout promise is settled DIRECTLY by the timer — never via an
  // interval poll that another handler could clear first (a hung verifier
  // must deterministically lose the race, not win it by GC accident).
  let fireTimeout: ((reason?: unknown) => void) | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    fireTimeout = (reason) => reject(reason instanceof Error ? reason : new Error(String(reason)));
  });
  const timer = setTimeout(() => {
    controller.abort(new Error(`verifier ${verifier.id} timed out after ${timeoutMs}ms`));
    fireTimeout?.(new Error(`verifier ${verifier.id} timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  try {
    const result = await Promise.race([verifier.verify({ ...input, signal: controller.signal }), timeoutPromise]);
    return { ...result, durationMs: Date.now() - started };
  } catch (e) {
    return {
      verifierId: verifier.id,
      family: verifier.family,
      target: verifier.target,
      score: 0,
      passed: false,
      message: `verifier error: ${e instanceof Error ? e.message : String(e)}`,
      evidence: { timedOut: controller.signal.aborted },
      durationMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Build a deterministic verifier id: `${family}:${name}`. */
export function verifierId(family: VerifierFamily, name: string): string {
  return `${family}:${name}`;
}
