import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Pitch Register: The persuasion voice: hook, evidence, ask. */
export const pitchRegisterRegister: StyleRegister = {
  id: 'pitch-register',
  name: "Pitch Register",
  description: "The persuasion voice: hook, evidence, ask.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.7, warmth: 0.6, brevity: 0.5, intensity: 0.5, playfulness: 0.3, precision: 0.75 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function pitchRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - pitchRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function pitchRegisterMatchScore(current: StyleVector): number {
  const deltas = pitchRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function pitchRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, pitchRegisterRegister.target.formality),
    warmth: move(current.warmth, pitchRegisterRegister.target.warmth),
    brevity: move(current.brevity, pitchRegisterRegister.target.brevity),
    intensity: move(current.intensity, pitchRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, pitchRegisterRegister.target.playfulness),
    precision: move(current.precision, pitchRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const pitchRegisterVocabularyHints: readonly string[] = ["the short version:", "why now:", "the ask:", "evidence:"];

/** Punctuation hints: shape rules this register follows. */
export const pitchRegisterPunctuationHints: readonly string[] = ["hook first", "numbers in evidence", "one ask"];

/** Avoid list: what this register never does. */
export const pitchRegisterAvoidHints: readonly string[] = ["feature lists", "hedged claims", "buried asks"];

/** True when this register fits the given channel. */
export function pitchRegisterFitsChannel(channel: string): boolean {
  return channel === pitchRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function pitchRegisterGuidance(current: StyleVector): string {
  const score = pitchRegisterMatchScore(current);
  const gaps = pitchRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${pitchRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function pitchRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - pitchRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function pitchRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = pitchRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function pitchRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = pitchRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function pitchRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = pitchRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = pitchRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, pitchRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function pitchRegisterPreview(current: StyleVector): string {
  const plan = pitchRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${pitchRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${pitchRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function pitchRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: pitchRegisterRegister.id,
    name: pitchRegisterRegister.name,
    channel: pitchRegisterRegister.channel,
    adherence: pitchRegisterRegister.adherence,
    target: pitchRegisterRegister.target,
    vocabulary: pitchRegisterVocabularyHints,
    punctuation: pitchRegisterPunctuationHints,
    avoid: pitchRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function pitchRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(pitchRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: pitchRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function pitchRegisterCoachingLine(current: StyleVector): string {
  const plan = pitchRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${pitchRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${pitchRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function pitchRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: pitchRegisterRegister.adherence, deviationBudget: pitchRegisterDeviationBudget(), channelLocked: pitchRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const pitchRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: pitchRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function pitchRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = pitchRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (pitchRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (pitchRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function pitchRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    pitchRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function pitchRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = pitchRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= pitchRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function pitchRegisterChannelNote(): string {
  return `${pitchRegisterRegister.name} binds to the '${pitchRegisterRegister.channel}' channel at adherence ${pitchRegisterRegister.adherence.toFixed(2)}.`;
}
