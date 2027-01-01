import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Mentee Register: The learning voice: curious asks, work shown before help requested. */
export const menteeRegisterRegister: StyleRegister = {
  id: 'mentee-register',
  name: "Mentee Register",
  description: "The learning voice: curious asks, work shown before help requested.",
  channel: 'chat' as BehaviorChannelValue,
  target: { formality: 0.45, warmth: 0.65, brevity: 0.5, intensity: 0.4, playfulness: 0.3, precision: 0.7 },
  adherence: 0.7,
};

/** Per-axis delta of the user's current voice against this register. */
export function menteeRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - menteeRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function menteeRegisterMatchScore(current: StyleVector): number {
  const deltas = menteeRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function menteeRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, menteeRegisterRegister.target.formality),
    warmth: move(current.warmth, menteeRegisterRegister.target.warmth),
    brevity: move(current.brevity, menteeRegisterRegister.target.brevity),
    intensity: move(current.intensity, menteeRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, menteeRegisterRegister.target.playfulness),
    precision: move(current.precision, menteeRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const menteeRegisterVocabularyHints: readonly string[] = ["here is what i tried", "where i am stuck:", "could you check my thinking"];

/** Punctuation hints: shape rules this register follows. */
export const menteeRegisterPunctuationHints: readonly string[] = ["specific asks", "attempt shown first"];

/** Avoid list: what this register never does. */
export const menteeRegisterAvoidHints: readonly string[] = ["vague asks", "apology stacking", "one-word replies"];

/** True when this register fits the given channel. */
export function menteeRegisterFitsChannel(channel: string): boolean {
  return channel === menteeRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function menteeRegisterGuidance(current: StyleVector): string {
  const score = menteeRegisterMatchScore(current);
  const gaps = menteeRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${menteeRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function menteeRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - menteeRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function menteeRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = menteeRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function menteeRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = menteeRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function menteeRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = menteeRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = menteeRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, menteeRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function menteeRegisterPreview(current: StyleVector): string {
  const plan = menteeRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${menteeRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${menteeRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function menteeRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: menteeRegisterRegister.id,
    name: menteeRegisterRegister.name,
    channel: menteeRegisterRegister.channel,
    adherence: menteeRegisterRegister.adherence,
    target: menteeRegisterRegister.target,
    vocabulary: menteeRegisterVocabularyHints,
    punctuation: menteeRegisterPunctuationHints,
    avoid: menteeRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function menteeRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(menteeRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: menteeRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function menteeRegisterCoachingLine(current: StyleVector): string {
  const plan = menteeRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${menteeRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${menteeRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function menteeRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: menteeRegisterRegister.adherence, deviationBudget: menteeRegisterDeviationBudget(), channelLocked: menteeRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const menteeRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: menteeRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.7,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function menteeRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = menteeRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (menteeRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (menteeRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function menteeRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    menteeRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function menteeRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = menteeRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= menteeRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function menteeRegisterChannelNote(): string {
  return `${menteeRegisterRegister.name} binds to the '${menteeRegisterRegister.channel}' channel at adherence ${menteeRegisterRegister.adherence.toFixed(2)}.`;
}
