import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Mentor Register: The mentoring voice: questions over answers, encouragement with substance. */
export const mentorRegisterRegister: StyleRegister = {
  id: 'mentor-register',
  name: "Mentor Register",
  description: "The mentoring voice: questions over answers, encouragement with substance.",
  channel: 'chat' as BehaviorChannelValue,
  target: { formality: 0.4, warmth: 0.75, brevity: 0.5, intensity: 0.35, playfulness: 0.35, precision: 0.6 },
  adherence: 0.7,
};

/** Per-axis delta of the user's current voice against this register. */
export function mentorRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - mentorRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function mentorRegisterMatchScore(current: StyleVector): number {
  const deltas = mentorRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function mentorRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, mentorRegisterRegister.target.formality),
    warmth: move(current.warmth, mentorRegisterRegister.target.warmth),
    brevity: move(current.brevity, mentorRegisterRegister.target.brevity),
    intensity: move(current.intensity, mentorRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, mentorRegisterRegister.target.playfulness),
    precision: move(current.precision, mentorRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const mentorRegisterVocabularyHints: readonly string[] = ["what have you tried?", "good instinct —", "try this next:", "where did it surprise you?"];

/** Punctuation hints: shape rules this register follows. */
export const mentorRegisterPunctuationHints: readonly string[] = ["questions welcome", "warm sign-offs"];

/** Avoid list: what this register never does. */
export const mentorRegisterAvoidHints: readonly string[] = ["command language", "sarcasm", "stacks of critique"];

/** True when this register fits the given channel. */
export function mentorRegisterFitsChannel(channel: string): boolean {
  return channel === mentorRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function mentorRegisterGuidance(current: StyleVector): string {
  const score = mentorRegisterMatchScore(current);
  const gaps = mentorRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${mentorRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function mentorRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - mentorRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function mentorRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = mentorRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function mentorRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = mentorRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function mentorRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = mentorRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = mentorRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, mentorRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function mentorRegisterPreview(current: StyleVector): string {
  const plan = mentorRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${mentorRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${mentorRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function mentorRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: mentorRegisterRegister.id,
    name: mentorRegisterRegister.name,
    channel: mentorRegisterRegister.channel,
    adherence: mentorRegisterRegister.adherence,
    target: mentorRegisterRegister.target,
    vocabulary: mentorRegisterVocabularyHints,
    punctuation: mentorRegisterPunctuationHints,
    avoid: mentorRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function mentorRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(mentorRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: mentorRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function mentorRegisterCoachingLine(current: StyleVector): string {
  const plan = mentorRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${mentorRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${mentorRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function mentorRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: mentorRegisterRegister.adherence, deviationBudget: mentorRegisterDeviationBudget(), channelLocked: mentorRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const mentorRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: mentorRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.7,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function mentorRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = mentorRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (mentorRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (mentorRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function mentorRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    mentorRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function mentorRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = mentorRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= mentorRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function mentorRegisterChannelNote(): string {
  return `${mentorRegisterRegister.name} binds to the '${mentorRegisterRegister.channel}' channel at adherence ${mentorRegisterRegister.adherence.toFixed(2)}.`;
}
