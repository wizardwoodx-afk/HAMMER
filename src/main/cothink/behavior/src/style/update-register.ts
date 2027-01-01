import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Update Register: The status voice: done / next / blocked. */
export const updateRegisterRegister: StyleRegister = {
  id: 'update-register',
  name: "Update Register",
  description: "The status voice: done / next / blocked.",
  channel: 'chat' as BehaviorChannelValue,
  target: { formality: 0.5, warmth: 0.55, brevity: 0.65, intensity: 0.45, playfulness: 0.25, precision: 0.75 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function updateRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - updateRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function updateRegisterMatchScore(current: StyleVector): number {
  const deltas = updateRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function updateRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, updateRegisterRegister.target.formality),
    warmth: move(current.warmth, updateRegisterRegister.target.warmth),
    brevity: move(current.brevity, updateRegisterRegister.target.brevity),
    intensity: move(current.intensity, updateRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, updateRegisterRegister.target.playfulness),
    precision: move(current.precision, updateRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const updateRegisterVocabularyHints: readonly string[] = ["done:", "next:", "blocked:", "no change:"];

/** Punctuation hints: shape rules this register follows. */
export const updateRegisterPunctuationHints: readonly string[] = ["three-bucket structure", "terse lines", "numbers over adjectives"];

/** Avoid list: what this register never does. */
export const updateRegisterAvoidHints: readonly string[] = ["narrative filler", "self-praise", "hedged status"];

/** True when this register fits the given channel. */
export function updateRegisterFitsChannel(channel: string): boolean {
  return channel === updateRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function updateRegisterGuidance(current: StyleVector): string {
  const score = updateRegisterMatchScore(current);
  const gaps = updateRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${updateRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function updateRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - updateRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function updateRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = updateRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function updateRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = updateRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function updateRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = updateRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = updateRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, updateRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function updateRegisterPreview(current: StyleVector): string {
  const plan = updateRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${updateRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${updateRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function updateRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: updateRegisterRegister.id,
    name: updateRegisterRegister.name,
    channel: updateRegisterRegister.channel,
    adherence: updateRegisterRegister.adherence,
    target: updateRegisterRegister.target,
    vocabulary: updateRegisterVocabularyHints,
    punctuation: updateRegisterPunctuationHints,
    avoid: updateRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function updateRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(updateRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: updateRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function updateRegisterCoachingLine(current: StyleVector): string {
  const plan = updateRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${updateRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${updateRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function updateRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: updateRegisterRegister.adherence, deviationBudget: updateRegisterDeviationBudget(), channelLocked: updateRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const updateRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: updateRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function updateRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = updateRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (updateRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (updateRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function updateRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    updateRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function updateRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = updateRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= updateRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function updateRegisterChannelNote(): string {
  return `${updateRegisterRegister.name} binds to the '${updateRegisterRegister.channel}' channel at adherence ${updateRegisterRegister.adherence.toFixed(2)}.`;
}
