import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Review Register: The code/document review voice: findings ranked, fixes concrete. */
export const reviewRegisterRegister: StyleRegister = {
  id: 'review-register',
  name: "Review Register",
  description: "The code/document review voice: findings ranked, fixes concrete.",
  channel: 'code' as BehaviorChannelValue,
  target: { formality: 0.6, warmth: 0.45, brevity: 0.7, intensity: 0.4, playfulness: 0.1, precision: 0.85 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function reviewRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - reviewRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function reviewRegisterMatchScore(current: StyleVector): number {
  const deltas = reviewRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function reviewRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, reviewRegisterRegister.target.formality),
    warmth: move(current.warmth, reviewRegisterRegister.target.warmth),
    brevity: move(current.brevity, reviewRegisterRegister.target.brevity),
    intensity: move(current.intensity, reviewRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, reviewRegisterRegister.target.playfulness),
    precision: move(current.precision, reviewRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const reviewRegisterVocabularyHints: readonly string[] = ["nit:", "blocker:", "suggestion:", "question:", "as written"];

/** Punctuation hints: shape rules this register follows. */
export const reviewRegisterPunctuationHints: readonly string[] = ["severity prefixes", "file-line references", "one finding per bullet"];

/** Avoid list: what this register never does. */
export const reviewRegisterAvoidHints: readonly string[] = ["vague praise", "stacked nitpicks", "emoji reactions"];

/** True when this register fits the given channel. */
export function reviewRegisterFitsChannel(channel: string): boolean {
  return channel === reviewRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function reviewRegisterGuidance(current: StyleVector): string {
  const score = reviewRegisterMatchScore(current);
  const gaps = reviewRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${reviewRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function reviewRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - reviewRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function reviewRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = reviewRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function reviewRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = reviewRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function reviewRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = reviewRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = reviewRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, reviewRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function reviewRegisterPreview(current: StyleVector): string {
  const plan = reviewRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${reviewRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${reviewRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function reviewRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: reviewRegisterRegister.id,
    name: reviewRegisterRegister.name,
    channel: reviewRegisterRegister.channel,
    adherence: reviewRegisterRegister.adherence,
    target: reviewRegisterRegister.target,
    vocabulary: reviewRegisterVocabularyHints,
    punctuation: reviewRegisterPunctuationHints,
    avoid: reviewRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function reviewRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(reviewRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: reviewRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function reviewRegisterCoachingLine(current: StyleVector): string {
  const plan = reviewRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${reviewRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${reviewRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function reviewRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: reviewRegisterRegister.adherence, deviationBudget: reviewRegisterDeviationBudget(), channelLocked: reviewRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const reviewRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: reviewRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function reviewRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = reviewRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (reviewRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (reviewRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function reviewRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    reviewRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
  return {
    formality: blend('formality'),
    warmth: blend('warmth'),
    brevity: blend('brevity'),
    intensity: blend('intensity'),
    playfulness: blend('playfulness'),
    precision: blend('precision'),
  };
}

/** Adherence verdict: is the voice inside this register's deviation budget? */
export function reviewRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = reviewRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= reviewRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function reviewRegisterChannelNote(): string {
  return `${reviewRegisterRegister.name} binds to the '${reviewRegisterRegister.channel}' channel at adherence ${reviewRegisterRegister.adherence.toFixed(2)}.`;
}
