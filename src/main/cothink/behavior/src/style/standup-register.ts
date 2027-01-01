import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Standup Register: The daily-standup voice: yesterday, today, blockers. */
export const standupRegisterRegister: StyleRegister = {
  id: 'standup-register',
  name: "Standup Register",
  description: "The daily-standup voice: yesterday, today, blockers.",
  channel: 'chat' as BehaviorChannelValue,
  target: { formality: 0.45, warmth: 0.5, brevity: 0.8, intensity: 0.4, playfulness: 0.25, precision: 0.7 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function standupRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - standupRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function standupRegisterMatchScore(current: StyleVector): number {
  const deltas = standupRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function standupRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, standupRegisterRegister.target.formality),
    warmth: move(current.warmth, standupRegisterRegister.target.warmth),
    brevity: move(current.brevity, standupRegisterRegister.target.brevity),
    intensity: move(current.intensity, standupRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, standupRegisterRegister.target.playfulness),
    precision: move(current.precision, standupRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const standupRegisterVocabularyHints: readonly string[] = ["yesterday:", "today:", "blockers:", "no blockers"];

/** Punctuation hints: shape rules this register follows. */
export const standupRegisterPunctuationHints: readonly string[] = ["three-line structure", "no narrative", "blockers explicit"];

/** Avoid list: what this register never does. */
export const standupRegisterAvoidHints: readonly string[] = ["long updates", "meeting invites", "hedged status"];

/** True when this register fits the given channel. */
export function standupRegisterFitsChannel(channel: string): boolean {
  return channel === standupRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function standupRegisterGuidance(current: StyleVector): string {
  const score = standupRegisterMatchScore(current);
  const gaps = standupRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${standupRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function standupRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - standupRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function standupRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = standupRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function standupRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = standupRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function standupRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = standupRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = standupRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, standupRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function standupRegisterPreview(current: StyleVector): string {
  const plan = standupRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${standupRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${standupRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function standupRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: standupRegisterRegister.id,
    name: standupRegisterRegister.name,
    channel: standupRegisterRegister.channel,
    adherence: standupRegisterRegister.adherence,
    target: standupRegisterRegister.target,
    vocabulary: standupRegisterVocabularyHints,
    punctuation: standupRegisterPunctuationHints,
    avoid: standupRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function standupRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(standupRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: standupRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function standupRegisterCoachingLine(current: StyleVector): string {
  const plan = standupRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${standupRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${standupRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function standupRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: standupRegisterRegister.adherence, deviationBudget: standupRegisterDeviationBudget(), channelLocked: standupRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const standupRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: standupRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function standupRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = standupRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (standupRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (standupRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function standupRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    standupRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function standupRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = standupRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= standupRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function standupRegisterChannelNote(): string {
  return `${standupRegisterRegister.name} binds to the '${standupRegisterRegister.channel}' channel at adherence ${standupRegisterRegister.adherence.toFixed(2)}.`;
}
