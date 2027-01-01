import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Apology Register: The owning-it voice for repairs: direct, warm, no excuses-first. */
export const apologyRegisterRegister: StyleRegister = {
  id: 'apology-register',
  name: "Apology Register",
  description: "The owning-it voice for repairs: direct, warm, no excuses-first.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.75, warmth: 0.85, brevity: 0.5, intensity: 0.3, playfulness: 0.15, precision: 0.7 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function apologyRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - apologyRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function apologyRegisterMatchScore(current: StyleVector): number {
  const deltas = apologyRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function apologyRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, apologyRegisterRegister.target.formality),
    warmth: move(current.warmth, apologyRegisterRegister.target.warmth),
    brevity: move(current.brevity, apologyRegisterRegister.target.brevity),
    intensity: move(current.intensity, apologyRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, apologyRegisterRegister.target.playfulness),
    precision: move(current.precision, apologyRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const apologyRegisterVocabularyHints: readonly string[] = ["i owe you an apology", "that was my miss", "here is what i will do"];

/** Punctuation hints: shape rules this register follows. */
export const apologyRegisterPunctuationHints: readonly string[] = ["own it in line one", "one fix statement", "no over-promising"];

/** Avoid list: what this register never does. */
export const apologyRegisterAvoidHints: readonly string[] = ["deflections", "buts before the apology", "emoji"];

/** True when this register fits the given channel. */
export function apologyRegisterFitsChannel(channel: string): boolean {
  return channel === apologyRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function apologyRegisterGuidance(current: StyleVector): string {
  const score = apologyRegisterMatchScore(current);
  const gaps = apologyRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${apologyRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function apologyRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - apologyRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function apologyRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = apologyRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function apologyRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = apologyRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function apologyRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = apologyRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = apologyRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, apologyRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function apologyRegisterPreview(current: StyleVector): string {
  const plan = apologyRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${apologyRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${apologyRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function apologyRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: apologyRegisterRegister.id,
    name: apologyRegisterRegister.name,
    channel: apologyRegisterRegister.channel,
    adherence: apologyRegisterRegister.adherence,
    target: apologyRegisterRegister.target,
    vocabulary: apologyRegisterVocabularyHints,
    punctuation: apologyRegisterPunctuationHints,
    avoid: apologyRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function apologyRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(apologyRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: apologyRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function apologyRegisterCoachingLine(current: StyleVector): string {
  const plan = apologyRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${apologyRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${apologyRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function apologyRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: apologyRegisterRegister.adherence, deviationBudget: apologyRegisterDeviationBudget(), channelLocked: apologyRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const apologyRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: apologyRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function apologyRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = apologyRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (apologyRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (apologyRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function apologyRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    apologyRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function apologyRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = apologyRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= apologyRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function apologyRegisterChannelNote(): string {
  return `${apologyRegisterRegister.name} binds to the '${apologyRegisterRegister.channel}' channel at adherence ${apologyRegisterRegister.adherence.toFixed(2)}.`;
}
