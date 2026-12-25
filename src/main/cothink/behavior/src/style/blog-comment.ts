import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Blog Comment Register: The public-comment voice: additive, kind, brief. */
export const blogCommentRegister: StyleRegister = {
  id: 'blog-comment',
  name: "Blog Comment Register",
  description: "The public-comment voice: additive, kind, brief.",
  channel: 'social' as BehaviorChannelValue,
  target: { formality: 0.3, warmth: 0.7, brevity: 0.75, intensity: 0.35, playfulness: 0.4, precision: 0.5 },
  adherence: 0.7,
};

/** Per-axis delta of the user's current voice against this register. */
export function blogCommentAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - blogCommentRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function blogCommentMatchScore(current: StyleVector): number {
  const deltas = blogCommentAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function blogCommentTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, blogCommentRegister.target.formality),
    warmth: move(current.warmth, blogCommentRegister.target.warmth),
    brevity: move(current.brevity, blogCommentRegister.target.brevity),
    intensity: move(current.intensity, blogCommentRegister.target.intensity),
    playfulness: move(current.playfulness, blogCommentRegister.target.playfulness),
    precision: move(current.precision, blogCommentRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const blogCommentVocabularyHints: readonly string[] = ["great point on", "one addition:", "curious about"];

/** Punctuation hints: shape rules this register follows. */
export const blogCommentPunctuationHints: readonly string[] = ["additive openings", "no gotchas", "questions over corrections"];

/** Avoid list: what this register never does. */
export const blogCommentAvoidHints: readonly string[] = ["drive-by snark", "self-promotion", "wall-of-text"];

/** True when this register fits the given channel. */
export function blogCommentFitsChannel(channel: string): boolean {
  return channel === blogCommentRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function blogCommentGuidance(current: StyleVector): string {
  const score = blogCommentMatchScore(current);
  const gaps = blogCommentAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${blogCommentRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function blogCommentDeviationBudget(): number {
  return Math.max(0.1, 1 - blogCommentRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function blogCommentAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = blogCommentTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function blogCommentPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = blogCommentPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function blogCommentVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = blogCommentVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = blogCommentAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, blogCommentVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function blogCommentPreview(current: StyleVector): string {
  const plan = blogCommentAxisPlan(current, 0.5);
  if (plan.length === 0) return `${blogCommentRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${blogCommentRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function blogCommentCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: blogCommentRegister.id,
    name: blogCommentRegister.name,
    channel: blogCommentRegister.channel,
    adherence: blogCommentRegister.adherence,
    target: blogCommentRegister.target,
    vocabulary: blogCommentVocabularyHints,
    punctuation: blogCommentPunctuationHints,
    avoid: blogCommentAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function blogCommentCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(blogCommentRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: blogCommentRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function blogCommentCoachingLine(current: StyleVector): string {
  const plan = blogCommentAxisPlan(current, 0.5);
  if (plan.length === 0) return `${blogCommentRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${blogCommentRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function blogCommentStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: blogCommentRegister.adherence, deviationBudget: blogCommentDeviationBudget(), channelLocked: blogCommentRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const blogCommentExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: blogCommentTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.7,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function blogCommentSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = blogCommentRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (blogCommentVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (blogCommentAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function blogCommentBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    blogCommentRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function blogCommentAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = blogCommentAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= blogCommentDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function blogCommentChannelNote(): string {
  return `${blogCommentRegister.name} binds to the '${blogCommentRegister.channel}' channel at adherence ${blogCommentRegister.adherence.toFixed(2)}.`;
}
