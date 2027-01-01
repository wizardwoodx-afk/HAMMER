import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Retro Register: The retrospective voice: observations without blame. */
export const retroRegisterRegister: StyleRegister = {
  id: 'retro-register',
  name: "Retro Register",
  description: "The retrospective voice: observations without blame.",
  channel: 'docs' as BehaviorChannelValue,
  target: { formality: 0.5, warmth: 0.65, brevity: 0.55, intensity: 0.3, playfulness: 0.25, precision: 0.65 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function retroRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - retroRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function retroRegisterMatchScore(current: StyleVector): number {
  const deltas = retroRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function retroRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, retroRegisterRegister.target.formality),
    warmth: move(current.warmth, retroRegisterRegister.target.warmth),
    brevity: move(current.brevity, retroRegisterRegister.target.brevity),
    intensity: move(current.intensity, retroRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, retroRegisterRegister.target.playfulness),
    precision: move(current.precision, retroRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const retroRegisterVocabularyHints: readonly string[] = ["worked:", "did not:", "try:", "keep:"];

/** Punctuation hints: shape rules this register follows. */
export const retroRegisterPunctuationHints: readonly string[] = ["three buckets", "no names in failures", "one experiment out"];

/** Avoid list: what this register never does. */
export const retroRegisterAvoidHints: readonly string[] = ["blame language", "vague lessons", "action-less notes"];

/** True when this register fits the given channel. */
export function retroRegisterFitsChannel(channel: string): boolean {
  return channel === retroRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function retroRegisterGuidance(current: StyleVector): string {
  const score = retroRegisterMatchScore(current);
  const gaps = retroRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${retroRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function retroRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - retroRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function retroRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = retroRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function retroRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = retroRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function retroRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = retroRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = retroRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, retroRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function retroRegisterPreview(current: StyleVector): string {
  const plan = retroRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${retroRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${retroRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function retroRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: retroRegisterRegister.id,
    name: retroRegisterRegister.name,
    channel: retroRegisterRegister.channel,
    adherence: retroRegisterRegister.adherence,
    target: retroRegisterRegister.target,
    vocabulary: retroRegisterVocabularyHints,
    punctuation: retroRegisterPunctuationHints,
    avoid: retroRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function retroRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(retroRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: retroRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function retroRegisterCoachingLine(current: StyleVector): string {
  const plan = retroRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${retroRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${retroRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function retroRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: retroRegisterRegister.adherence, deviationBudget: retroRegisterDeviationBudget(), channelLocked: retroRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const retroRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: retroRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function retroRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = retroRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (retroRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (retroRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function retroRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    retroRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function retroRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = retroRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= retroRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function retroRegisterChannelNote(): string {
  return `${retroRegisterRegister.name} binds to the '${retroRegisterRegister.channel}' channel at adherence ${retroRegisterRegister.adherence.toFixed(2)}.`;
}
