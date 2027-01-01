/**
 * Verifier framework types — iron rule #1: NEVER homogeneous self-evaluation.
 * Every reward must be computed by ≥2 INDEPENDENT verifier families (different
 * authors, different mechanisms). A "family" is a mechanism class: a
 * unit-test runner is a different family from a schema checker even when both
 * were written by the same agent, because their failure modes are disjoint.
 */
import { z } from 'zod';

/** Disjoint verifier mechanism classes. Independence = different family + different implementation id. */
export const VerifierFamilySchema = z.enum([
  'unit-test',
  'schema',
  'invariant',
  'output-contract',
  'adversarial',
  'model-judge',
  'human',
  'runtime-metric',
]);
export type VerifierFamily = z.infer<typeof VerifierFamilySchema>;

/** What the verifier evaluates. */
export const VerifierTargetSchema = z.enum(['tool-output', 'episode', 'patch', 'skill', 'dataset', 'harness-variant']);
export type VerifierTarget = z.infer<typeof VerifierTargetSchema>;

/** Individual verifier verdict. Score ∈ [0,1], passed = score ≥ threshold. */
export const VerifierResultSchema = z.object({
  verifierId: z.string().min(1),
  family: VerifierFamilySchema,
  target: VerifierTargetSchema,
  score: z.number().min(0).max(1),
  passed: z.boolean(),
  message: z.string().max(4000).optional(),
  /** Structured evidence (failing test names, schema errors, hacking signals). */
  evidence: z.record(z.string(), z.unknown()).default({}),
  durationMs: z.number().nonnegative(),
  at: z.number().int().nonnegative(),
});
export type VerifierResult = z.infer<typeof VerifierResultSchema>;

/** Aggregated verdict across an independent verifier panel. */
export const PanelVerdictSchema = z.object({
  target: VerifierTargetSchema,
  /** Weighted MIN across families — one failing family fails the panel. */
  score: z.number().min(0).max(1),
  passed: z.boolean(),
  families: z.array(VerifierFamilySchema),
  results: z.array(VerifierResultSchema),
  /** Score per family (the heterogeneity proof of the panel). */
  familyScores: z.record(z.string(), z.number()),
  at: z.number().int().nonnegative(),
});
export type PanelVerdict = z.infer<typeof PanelVerdictSchema>;

/**
 * A reward verifier. Unlike the narrow core `Verifier` port (score-only),
 * reward verifiers declare their family so the heterogeneity enforcer can
 * prove independence, and accept rich structured inputs.
 */
export interface RewardVerifier {
  readonly id: string;
  readonly family: VerifierFamily;
  readonly target: VerifierTarget;
  /** Score threshold at which the verifier passes. */
  readonly threshold: number;
  /** Relative weight in the panel aggregate. */
  readonly weight: number;
  verify(input: {
    content: string;
    structured?: Record<string, unknown>;
    context?: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<Omit<VerifierResult, 'at' | 'durationMs'>>;
}

/** Config for one verifier binding in a reward definition. */
export const VerifierBindingSchema = z.object({
  verifierId: z.string().min(1),
  family: VerifierFamilySchema,
  weight: z.number().min(0).max(10).default(1),
  threshold: z.number().min(0).max(1).default(0.5),
  required: z.boolean().default(true),
});
export type VerifierBinding = z.infer<typeof VerifierBindingSchema>;

/** Reward definition with its verifier panel (what the enforcer validates). */
export const RewardVerifierConfigSchema = z.object({
  rewardName: z.string().min(1),
  bindings: z.array(VerifierBindingSchema).min(1),
});
export type RewardVerifierConfig = z.infer<typeof RewardVerifierConfigSchema>;

/** Clamp a score into [0,1]; NaN scores are verifier bugs and map to 0. */
export function clampScore(score: number): number {
  if (Number.isNaN(score)) return 0;
  return Math.min(1, Math.max(0, score));
}

/**
 * Panel aggregation (iron rule #1): the panel score is the weighted MINIMUM
 * across distinct families, not the mean — a mean lets one strong family
 * mask one compromised family. With F families of weights w_f and scores s_f:
 *   panel = min_f ( s_f * (1 - λ·1[family has only soft verifiers]) )
 * A family whose verifiers all have required=false is soft: its score does
 * not gate, but it still reports.
 */
export function aggregatePanel(results: readonly VerifierResult[], bindings: readonly VerifierBinding[]): {
  score: number;
  passed: boolean;
  families: VerifierFamily[];
  familyScores: Record<string, number>;
} {
  const familyScores: Record<string, number> = {};
  const softFamilies = new Set<string>();
  for (const b of bindings) {
    const rs = results.filter((r) => r.family === b.family);
    if (rs.length === 0) continue;
    const weighted = rs.reduce((acc, r) => acc + r.score * b.weight, 0) / rs.reduce((acc, r) => acc + b.weight, 0);
    familyScores[b.family] = clampScore(weighted);
    if (rs.every((r) => !b.required)) softFamilies.add(b.family);
  }
  const families = Object.keys(familyScores) as VerifierFamily[];
  if (families.length === 0) return { score: 0, passed: false, families: [], familyScores };
  let score = Number.POSITIVE_INFINITY;
  let passed = true;
  for (const fam of families) {
    const s = familyScores[fam]!;
    if (!softFamilies.has(fam)) score = Math.min(score, s);
    const binding = bindings.find((b) => b.family === fam)!;
    const famResults = results.filter((r) => r.family === fam);
    if (famResults.some((r) => r.score < binding.threshold) && !softFamilies.has(fam)) passed = false;
  }
  if (score === Number.POSITIVE_INFINITY) score = Math.max(...families.map((f) => familyScores[f]!));
  return { score: clampScore(score), passed: passed && score > 0, families, familyScores };
}
