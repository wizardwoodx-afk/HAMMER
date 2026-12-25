/**
 * Confidence and freshness math for the surface layer.
 *
 * Every formula here is pure and deterministic: source priors, corroboration
 * boosts with diminishing returns, contradiction penalties, half-life decay,
 * odds-form evidence updates, opinion pooling, and the composite evidence
 * application that the store's grading path uses. No wall clock is read; ages
 * are always passed in.
 */

import { SurfaceSource } from "./types.js";
import type { SurfaceSourceValue } from "./types.js";

// ---------------------------------------------------------------------------
// Numeric primitives
// ---------------------------------------------------------------------------

/** Smallest epsilon the math treats as nonzero. */
export const CONFIDENCE_EPS = 1e-6;

/** Clamp into [0, 1]; non-finite input reads as 0. */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Round to a fixed number of decimals for stable comparisons. */
export function roundTo(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Betting odds p / (1 - p); a near-certain probability saturates. */
export function oddsOf(p: number): number {
  const q = 1 - clamp01(p);
  return q <= CONFIDENCE_EPS ? 1 / CONFIDENCE_EPS : clamp01(p) / q;
}

/** Convert betting odds back to a probability. */
export function probabilityOf(odds: number): number {
  if (!Number.isFinite(odds) || odds < 0) return 0;
  return odds / (1 + odds);
}

/** Logit: log(p / (1 - p)), bounded away from the poles. */
export function logit(p: number): number {
  const x = Math.min(1 - CONFIDENCE_EPS, Math.max(CONFIDENCE_EPS, p));
  return Math.log(x / (1 - x));
}

/** Logistic sigmoid, the inverse of the logit. */
export function sigmoid(x: number): number {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

/** Linear blend with weight w on `a` (w in [0, 1]). */
export function blend(a: number, b: number, w: number): number {
  const t = clamp01(w);
  return clamp01(a * t + b * (1 - t));
}

// ---------------------------------------------------------------------------
// Source priors
// ---------------------------------------------------------------------------

/**
 * Baseline confidence per source class, shared by every kind unless the
 * kind schema overrides it. User assertions carry the most weight; calendar
 * inference the least (a meeting happening says little about what was
 * decided there).
 */
export const SOURCE_PRIORS: Readonly<Record<SurfaceSourceValue, number>> = {
  [SurfaceSource.UserSaid]: 0.9,
  [SurfaceSource.Document]: 0.8,
  [SurfaceSource.Calendar]: 0.35,
  [SurfaceSource.Message]: 0.75,
  [SurfaceSource.Capture]: 0.6,
  [SurfaceSource.Inference]: 0.4,
};

/** Prior for a source, falling back to a neutral 0.5. */
export function priorFor(source: SurfaceSourceValue): number {
  return SOURCE_PRIORS[source] ?? 0.5;
}

/**
 * Prior for a source on a specific kind: the kind's own prior blended 70/30
 * with the shared source prior, so unusual kind/source combinations stay
 * close to the kind's calibration without ignoring the source.
 */
export function priorForKind(source: SurfaceSourceValue, kindPrior: number | undefined): number {
  const shared = priorFor(source);
  if (kindPrior === undefined || !Number.isFinite(kindPrior)) return shared;
  return roundTo(blend(kindPrior, shared, 0.7), 4);
}

// ---------------------------------------------------------------------------
// Corroboration
// ---------------------------------------------------------------------------

/**
 * Noisy-OR fuse of independent evidence probabilities: 1 - product(1 - p),
 * capped so a pile of weak signals can never manufacture certainty.
 */
export function noisyOrFuse(probabilities: readonly number[], cap = 0.995): number {
  let miss = 1;
  for (const p of probabilities) miss *= 1 - clamp01(p);
  return Math.min(cap, clamp01(1 - miss));
}

/**
 * Corroboration boost with diminishing returns:
 *
 *   boosted = c + (1 - c) * (1 - e^(-n / tau))
 *
 * The first corroboration is worth a lot, the fifth very little. `tau`
 * controls how fast the returns diminish.
 */
export function corroborationBoost(current: number, count: number, tau = 2.2): number {
  if (count <= 0) return clamp01(current);
  const gain = 1 - Math.exp(-count / tau);
  return roundTo(clamp01(current + (1 - current) * gain), 4);
}

/** Corroboration boost over precomputed 0..1 weights instead of a raw count. */
export function weightedCorroborationBoost(current: number, weights: readonly number[]): number {
  let effective = 0;
  for (const w of weights) effective += clamp01(w);
  return corroborationBoost(current, effective);
}

/**
 * Turn corroboration ages (in days) into exponential half-life weights, then
 * apply the weighted boost: three stale nods count like one fresh one.
 */
export function agedCorroborationBoost(
  current: number,
  agesDays: readonly number[],
  halfLifeDays: number,
): number {
  const weights = agesDays.map((age) => Math.pow(0.5, Math.max(0, age) / Math.max(0.5, halfLifeDays)));
  return weightedCorroborationBoost(current, weights);
}

// ---------------------------------------------------------------------------
// Contradiction
// ---------------------------------------------------------------------------

/** How hard a contradiction hits, per severity class. */
export const CONTRADICTION_PENALTIES: Readonly<Record<string, number>> = {
  low: 0.04,
  medium: 0.1,
  high: 0.2,
  critical: 0.35,
};

/**
 * Multiplicative contradiction penalty. Repeated contradictions keep biting
 * but with damping, so a record that lost an argument once is not punished
 * forever:
 *
 *   penalized = c * product(1 - penalty_i * damping^repeats_i)
 */
export function contradictionPenalty(current: number, severities: readonly string[], damping = 0.7): number {
  let factor = 1;
  const seen = new Map<string, number>();
  for (const severity of severities) {
    const base = CONTRADICTION_PENALTIES[severity] ?? CONTRADICTION_PENALTIES["medium"]!;
    const repeats = seen.get(severity) ?? 0;
    seen.set(severity, repeats + 1);
    factor *= 1 - base * Math.pow(damping, repeats);
  }
  return roundTo(clamp01(current * factor), 4);
}

// ---------------------------------------------------------------------------
// Half-life decay
// ---------------------------------------------------------------------------

/**
 * Exponential decay by half-life, with a floor so a well-corroborated record
 * never decays to literal zero: memories fade, they do not vanish.
 *
 *   decayed = floor + (value - floor) * 0.5^(ageDays / halfLifeDays)
 */
export function decayByHalfLife(
  value: number,
  ageDays: number,
  halfLifeDays: number,
  floor = 0.1,
): number {
  if (halfLifeDays <= 0) return clamp01(value);
  const decayed = Math.pow(0.5, Math.max(0, ageDays) / halfLifeDays);
  const f = clamp01(floor);
  return roundTo(f + (clamp01(value) - f) * decayed, 4);
}

/**
 * Inverse of the decay: days until `value` reaches `target`. Infinity when
 * the target sits at or below the floor, since it will never be reached.
 */
export function daysUntilDecay(value: number, target: number, halfLifeDays: number, floor = 0.1): number {
  const v = clamp01(value);
  const t = clamp01(target);
  if (t <= floor) return Number.POSITIVE_INFINITY;
  const ratio = (t - floor) / Math.max(CONFIDENCE_EPS, v - floor);
  if (ratio >= 1) return 0;
  if (ratio <= 0) return Number.POSITIVE_INFINITY;
  return -Math.log2(ratio) * halfLifeDays;
}

/** Half-lives blend in log space: a merge of 14d and 180d lands between, weighted toward the slower side. */
export function blendHalfLives(aDays: number, bDays: number, weightOnA = 0.5): number {
  const wa = clamp01(weightOnA);
  const a = Math.max(0.5, aDays);
  const b = Math.max(0.5, bDays);
  return roundTo(Math.exp(Math.log(a) * wa + Math.log(b) * (1 - wa)), 1);
}

// ---------------------------------------------------------------------------
// Composite evidence application
// ---------------------------------------------------------------------------

/** One step in a record's confidence biography. */
export interface ConfidenceUpdate {
  readonly type: "prior" | "corroboration" | "contradiction" | "decay" | "manual";
  readonly at: number;
  /** Signed effect on the 0..1 score (reported, not applied blindly). */
  readonly delta: number;
  readonly note: string;
}

/** Inputs for the composite confidence application. */
export interface ConfidenceInputs {
  readonly source: SurfaceSourceValue;
  readonly kindPrior?: number;
  readonly corroborationCount: number;
  readonly contradictionSeverities: readonly string[];
  readonly ageDays: number;
  readonly halfLifeDays: number;
}

/** The result of the composite application. */
export interface ConfidenceApplied {
  readonly value: number;
  readonly updates: readonly ConfidenceUpdate[];
  readonly basis: string;
}

/**
 * Apply the full evidence stack to a prior in a fixed order:
 * prior -> corroboration -> contradiction -> decay. The order is deliberate:
 * corroboration lifts the raw prior, contradictions cut the lifted value
 * down, and decay applies to whatever survives.
 */
export function applyEvidence(inputs: ConfidenceInputs): ConfidenceApplied {
  const updates: ConfidenceUpdate[] = [];
  const prior = priorForKind(inputs.source, inputs.kindPrior);
  updates.push({
    type: "prior",
    at: 0,
    delta: roundTo(prior, 4),
    note: `source prior ${prior.toFixed(2)} for ${inputs.source}`,
  });

  const corroborated = corroborationBoost(prior, inputs.corroborationCount);
  updates.push({
    type: "corroboration",
    at: 0,
    delta: roundTo(corroborated - prior, 4),
    note: `${inputs.corroborationCount} corroboration(s) lifted +${(corroborated - prior).toFixed(2)}`,
  });

  const penalized = contradictionPenalty(corroborated, inputs.contradictionSeverities);
  updates.push({
    type: "contradiction",
    at: 0,
    delta: roundTo(penalized - corroborated, 4),
    note: `${inputs.contradictionSeverities.length} contradiction(s) cut ${(corroborated - penalized).toFixed(2)}`,
  });

  const decayed = decayByHalfLife(penalized, inputs.ageDays, inputs.halfLifeDays);
  updates.push({
    type: "decay",
    at: 0,
    delta: roundTo(decayed - penalized, 4),
    note: `half-life ${inputs.halfLifeDays}d decayed ${(penalized - decayed).toFixed(2)} after ${Math.round(inputs.ageDays)}d`,
  });

  const basis =
    `prior ${prior.toFixed(2)} +${inputs.corroborationCount}x corroboration ` +
    `- ${inputs.contradictionSeverities.length}x contradiction, decayed by ${inputs.halfLifeDays}d half-life`;

  return { value: decayed, updates, basis };
}

/** Fixed ordering of update types when histories merge. */
const UPDATE_TYPE_ORDER: Readonly<Record<string, number>> = {
  prior: 0,
  corroboration: 1,
  contradiction: 2,
  decay: 3,
  manual: 4,
};

/** Interleave two update ledgers deterministically: time, then type, then note. */
export function mergeUpdateHistories(
  a: readonly ConfidenceUpdate[],
  b: readonly ConfidenceUpdate[],
): readonly ConfidenceUpdate[] {
  return [...a, ...b].sort((x, y) => {
    if (x.at !== y.at) return x.at - y.at;
    const tx = UPDATE_TYPE_ORDER[x.type] ?? 9;
    const ty = UPDATE_TYPE_ORDER[y.type] ?? 9;
    if (tx !== ty) return tx - ty;
    return x.note < y.note ? -1 : x.note > y.note ? 1 : 0;
  });
}

// ---------------------------------------------------------------------------
// Odds-form Bayes
// ---------------------------------------------------------------------------

/** Likelihood ratio P(e | true) / P(e | false); above 1 supports, below 1 undercuts. */
export function likelihoodRatio(pGivenTrue: number, pGivenFalse: number): number {
  const f = clamp01(pGivenFalse);
  if (f <= CONFIDENCE_EPS) return pGivenTrue >= 1 ? 1 / CONFIDENCE_EPS : Number.POSITIVE_INFINITY;
  return clamp01(pGivenTrue) / f;
}

/** One Bayes step in odds form: odds(post) = odds(prior) * LR. */
export function oddsFormUpdate(prior: number, lr: number): number {
  const safeLr = Math.max(CONFIDENCE_EPS, Math.min(1 / CONFIDENCE_EPS, lr));
  return roundTo(probabilityOf(oddsOf(prior) * safeLr), 4);
}

/** Chain several likelihood ratios against a prior, in order. */
export function bayesChain(prior: number, ratios: readonly number[]): number {
  let value = clamp01(prior);
  for (const lr of ratios) value = oddsFormUpdate(value, lr);
  return roundTo(value, 4);
}

// ---------------------------------------------------------------------------
// Opinion pooling
// ---------------------------------------------------------------------------

/** Weights for pooling; missing weights default to 1. */
export interface PoolingInputs {
  readonly probabilities: readonly number[];
  readonly weights?: readonly number[];
}

/** Weighted arithmetic mean of opinions; robust to one wildly wrong witness. */
export function linearPooling({ probabilities, weights }: PoolingInputs): number {
  if (probabilities.length === 0) return 0.5;
  let sum = 0;
  let weightSum = 0;
  for (let i = 0; i < probabilities.length; i++) {
    const w = weights !== undefined && weights[i] !== undefined ? Math.max(0, weights[i]!) : 1;
    sum += clamp01(probabilities[i]!) * w;
    weightSum += w;
  }
  return weightSum <= 0 ? 0.5 : roundTo(clamp01(sum / weightSum), 4);
}

/**
 * Weighted mean in log-odds space. Rewards genuine independence and punishes
 * a lone dissenter, which is the behavior contradiction handling wants. A
 * damping exponent below 1 softens the extremity; 0.5 is the standard advice.
 */
export function logitPooling({ probabilities, weights }: PoolingInputs, damping = 0.5): number {
  if (probabilities.length === 0) return 0.5;
  let acc = 0;
  let weightSum = 0;
  for (let i = 0; i < probabilities.length; i++) {
    const w = weights !== undefined && weights[i] !== undefined ? Math.max(0, weights[i]!) : 1;
    acc += w * logit(probabilities[i]!);
    weightSum += w;
  }
  if (weightSum <= 0) return 0.5;
  return roundTo(clamp01(sigmoid(acc / weightSum / Math.max(0.05, damping))), 4);
}

/**
 * Conflict mass among witnesses: how much they disagree across opposite
 * sides of 0.5. High conflict says they are not describing the same fact.
 */
export function witnessConflict(probabilities: readonly number[]): number {
  if (probabilities.length < 2) return 0;
  const high = probabilities.filter((p) => p >= 0.5);
  const low = probabilities.filter((p) => p < 0.5);
  if (high.length === 0 || low.length === 0) return 0;
  let conflict = 0;
  for (const h of high) for (const l of low) conflict += Math.min(h - 0.5, 0.5 - l) * 2;
  return roundTo(Math.min(1, conflict / (high.length * low.length)), 4);
}

/** Effective sample size of a weighted set: (sum w)^2 / sum w^2. */
export function effectiveSampleSize(weights: readonly number[]): number {
  let sum = 0;
  let squares = 0;
  for (const w of weights) {
    const v = Math.max(0, w);
    sum += v;
    squares += v * v;
  }
  return sum <= 0 ? 0 : roundTo((sum * sum) / squares, 4);
}

// ---------------------------------------------------------------------------
// Grade helpers
// ---------------------------------------------------------------------------

/** Local grade-letter vocabulary (mirrors types.ts without importing it). */
export type GradeLetter = "A" | "B" | "C" | "D" | "E";

/** Midpoint of a grade's confidence band: the value a regrade aims for. */
export function gradeMidpoint(grade: GradeLetter): number {
  const bands: Readonly<Record<GradeLetter, readonly [number, number]>> = {
    A: [0.9, 1.0],
    B: [0.75, 0.9],
    C: [0.55, 0.75],
    D: [0.35, 0.55],
    E: [0.0, 0.35],
  };
  const [lo, hi] = bands[grade];
  return roundTo((lo + hi) / 2, 3);
}

/** The next grade up and the confidence distance to it, or null at the top. */
export function distanceToNextGrade(value: number): { readonly to: GradeLetter; readonly distance: number } | null {
  const v = clamp01(value);
  const boundaries: readonly { readonly at: number; readonly to: GradeLetter }[] = [
    { at: 0.35, to: "D" },
    { at: 0.55, to: "C" },
    { at: 0.75, to: "B" },
    { at: 0.9, to: "A" },
  ];
  for (const b of boundaries) {
    if (v < b.at) return { to: b.to, distance: roundTo(b.at - v, 4) };
  }
  return null;
}
