import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Intro Register: The introduction voice: who, why, what next — in that order. */
export const introRegisterRegister: StyleRegister = {
  id: 'intro-register',
  name: "Intro Register",
  description: "The introduction voice: who, why, what next — in that order.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.8, warmth: 0.65, brevity: 0.5, intensity: 0.4, playfulness: 0.3, precision: 0.7 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function introRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - introRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function introRegisterMatchScore(current: StyleVector): number {
  const deltas = introRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function introRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, introRegisterRegister.target.formality),
    warmth: move(current.warmth, introRegisterRegister.target.warmth),
    brevity: move(current.brevity, introRegisterRegister.target.brevity),
    intensity: move(current.intensity, introRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, introRegisterRegister.target.playfulness),
    precision: move(current.precision, introRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const introRegisterVocabularyHints: readonly string[] = ["i'd like to introduce", "connecting you two", "context:"];

/** Punctuation hints: shape rules this register follows. */
export const introRegisterPunctuationHints: readonly string[] = ["who first", "why second", "the handoff ask last"];

/** Avoid list: what this register never does. */
export const introRegisterAvoidHints: readonly string[] = ["long bios", "wall-of-text", "buried purpose"];

/** True when this register fits the given channel. */
export function introRegisterFitsChannel(channel: string): boolean {
  return channel === introRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function introRegisterGuidance(current: StyleVector): string {
  const score = introRegisterMatchScore(current);
  const gaps = introRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${introRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function introRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - introRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function introRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = introRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function introRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = introRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function introRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = introRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = introRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, introRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function introRegisterPreview(current: StyleVector): string {
  const plan = introRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${introRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${introRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function introRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: introRegisterRegister.id,
    name: introRegisterRegister.name,
    channel: introRegisterRegister.channel,
    adherence: introRegisterRegister.adherence,
    target: introRegisterRegister.target,
    vocabulary: introRegisterVocabularyHints,
    punctuation: introRegisterPunctuationHints,
    avoid: introRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function introRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(introRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: introRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function introRegisterCoachingLine(current: StyleVector): string {
  const plan = introRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${introRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${introRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function introRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: introRegisterRegister.adherence, deviationBudget: introRegisterDeviationBudget(), channelLocked: introRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const introRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: introRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function introRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = introRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (introRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (introRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function introRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    introRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function introRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = introRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= introRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function introRegisterChannelNote(): string {
  return `${introRegisterRegister.name} binds to the '${introRegisterRegister.channel}' channel at adherence ${introRegisterRegister.adherence.toFixed(2)}.`;
}
