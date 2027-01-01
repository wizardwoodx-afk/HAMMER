import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Research Register: The research voice: precise, hedged where uncertain, sourced. */
export const researchRegisterRegister: StyleRegister = {
  id: 'research-register',
  name: "Research Register",
  description: "The research voice: precise, hedged where uncertain, sourced.",
  channel: 'docs' as BehaviorChannelValue,
  target: { formality: 0.8, warmth: 0.4, brevity: 0.45, intensity: 0.25, playfulness: 0.05, precision: 0.95 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function researchRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - researchRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function researchRegisterMatchScore(current: StyleVector): number {
  const deltas = researchRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function researchRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, researchRegisterRegister.target.formality),
    warmth: move(current.warmth, researchRegisterRegister.target.warmth),
    brevity: move(current.brevity, researchRegisterRegister.target.brevity),
    intensity: move(current.intensity, researchRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, researchRegisterRegister.target.playfulness),
    precision: move(current.precision, researchRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const researchRegisterVocabularyHints: readonly string[] = ["method:", "finding:", "limitation:", "confidence:"];

/** Punctuation hints: shape rules this register follows. */
export const researchRegisterPunctuationHints: readonly string[] = ["hedged claims marked", "sources cited"];

/** Avoid list: what this register never does. */
export const researchRegisterAvoidHints: readonly string[] = ["overclaiming", "casual asides", "emoji"];

/** True when this register fits the given channel. */
export function researchRegisterFitsChannel(channel: string): boolean {
  return channel === researchRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function researchRegisterGuidance(current: StyleVector): string {
  const score = researchRegisterMatchScore(current);
  const gaps = researchRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${researchRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function researchRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - researchRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function researchRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = researchRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function researchRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = researchRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function researchRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = researchRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = researchRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, researchRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function researchRegisterPreview(current: StyleVector): string {
  const plan = researchRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${researchRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${researchRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function researchRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: researchRegisterRegister.id,
    name: researchRegisterRegister.name,
    channel: researchRegisterRegister.channel,
    adherence: researchRegisterRegister.adherence,
    target: researchRegisterRegister.target,
    vocabulary: researchRegisterVocabularyHints,
    punctuation: researchRegisterPunctuationHints,
    avoid: researchRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function researchRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(researchRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: researchRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function researchRegisterCoachingLine(current: StyleVector): string {
  const plan = researchRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${researchRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${researchRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function researchRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: researchRegisterRegister.adherence, deviationBudget: researchRegisterDeviationBudget(), channelLocked: researchRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const researchRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: researchRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function researchRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = researchRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (researchRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (researchRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function researchRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    researchRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function researchRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = researchRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= researchRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function researchRegisterChannelNote(): string {
  return `${researchRegisterRegister.name} binds to the '${researchRegisterRegister.channel}' channel at adherence ${researchRegisterRegister.adherence.toFixed(2)}.`;
}
