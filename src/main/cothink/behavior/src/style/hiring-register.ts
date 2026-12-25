import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Hiring Register: The candidate-communication voice: warm, clear, prompt. */
export const hiringRegisterRegister: StyleRegister = {
  id: 'hiring-register',
  name: "Hiring Register",
  description: "The candidate-communication voice: warm, clear, prompt.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.75, warmth: 0.8, brevity: 0.55, intensity: 0.35, playfulness: 0.2, precision: 0.7 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function hiringRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - hiringRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function hiringRegisterMatchScore(current: StyleVector): number {
  const deltas = hiringRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function hiringRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, hiringRegisterRegister.target.formality),
    warmth: move(current.warmth, hiringRegisterRegister.target.warmth),
    brevity: move(current.brevity, hiringRegisterRegister.target.brevity),
    intensity: move(current.intensity, hiringRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, hiringRegisterRegister.target.playfulness),
    precision: move(current.precision, hiringRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const hiringRegisterVocabularyHints: readonly string[] = ["thank you for your time", "next steps:", "timeline:", "warm regards"];

/** Punctuation hints: shape rules this register follows. */
export const hiringRegisterPunctuationHints: readonly string[] = ["next steps explicit", "timeline stated", "warm open and close"];

/** Avoid list: what this register never does. */
export const hiringRegisterAvoidHints: readonly string[] = ["ghosting tone", "vague timelines", "cold formality"];

/** True when this register fits the given channel. */
export function hiringRegisterFitsChannel(channel: string): boolean {
  return channel === hiringRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function hiringRegisterGuidance(current: StyleVector): string {
  const score = hiringRegisterMatchScore(current);
  const gaps = hiringRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${hiringRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function hiringRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - hiringRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function hiringRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = hiringRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function hiringRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = hiringRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function hiringRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = hiringRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = hiringRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, hiringRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function hiringRegisterPreview(current: StyleVector): string {
  const plan = hiringRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${hiringRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${hiringRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function hiringRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: hiringRegisterRegister.id,
    name: hiringRegisterRegister.name,
    channel: hiringRegisterRegister.channel,
    adherence: hiringRegisterRegister.adherence,
    target: hiringRegisterRegister.target,
    vocabulary: hiringRegisterVocabularyHints,
    punctuation: hiringRegisterPunctuationHints,
    avoid: hiringRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function hiringRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(hiringRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: hiringRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function hiringRegisterCoachingLine(current: StyleVector): string {
  const plan = hiringRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${hiringRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${hiringRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function hiringRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: hiringRegisterRegister.adherence, deviationBudget: hiringRegisterDeviationBudget(), channelLocked: hiringRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const hiringRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: hiringRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function hiringRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = hiringRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (hiringRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (hiringRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function hiringRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    hiringRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function hiringRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = hiringRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= hiringRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function hiringRegisterChannelNote(): string {
  return `${hiringRegisterRegister.name} binds to the '${hiringRegisterRegister.channel}' channel at adherence ${hiringRegisterRegister.adherence.toFixed(2)}.`;
}
