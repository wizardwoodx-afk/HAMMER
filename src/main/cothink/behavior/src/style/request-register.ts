import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Request Register: The ask voice: specific, easy to grant, deadline stated. */
export const requestRegisterRegister: StyleRegister = {
  id: 'request-register',
  name: "Request Register",
  description: "The ask voice: specific, easy to grant, deadline stated.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.7, warmth: 0.6, brevity: 0.55, intensity: 0.4, playfulness: 0.2, precision: 0.8 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function requestRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - requestRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function requestRegisterMatchScore(current: StyleVector): number {
  const deltas = requestRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function requestRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, requestRegisterRegister.target.formality),
    warmth: move(current.warmth, requestRegisterRegister.target.warmth),
    brevity: move(current.brevity, requestRegisterRegister.target.brevity),
    intensity: move(current.intensity, requestRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, requestRegisterRegister.target.playfulness),
    precision: move(current.precision, requestRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const requestRegisterVocabularyHints: readonly string[] = ["could you", "when you have a moment", "one ask:"];

/** Punctuation hints: shape rules this register follows. */
export const requestRegisterPunctuationHints: readonly string[] = ["the ask in line one", "deadline stated", "one request per thread"];

/** Avoid list: what this register never does. */
export const requestRegisterAvoidHints: readonly string[] = ["buried asks", "multiple asks stacked", "vague timing"];

/** True when this register fits the given channel. */
export function requestRegisterFitsChannel(channel: string): boolean {
  return channel === requestRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function requestRegisterGuidance(current: StyleVector): string {
  const score = requestRegisterMatchScore(current);
  const gaps = requestRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${requestRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function requestRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - requestRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function requestRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = requestRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function requestRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = requestRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function requestRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = requestRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = requestRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, requestRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function requestRegisterPreview(current: StyleVector): string {
  const plan = requestRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${requestRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${requestRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function requestRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: requestRegisterRegister.id,
    name: requestRegisterRegister.name,
    channel: requestRegisterRegister.channel,
    adherence: requestRegisterRegister.adherence,
    target: requestRegisterRegister.target,
    vocabulary: requestRegisterVocabularyHints,
    punctuation: requestRegisterPunctuationHints,
    avoid: requestRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function requestRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(requestRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: requestRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function requestRegisterCoachingLine(current: StyleVector): string {
  const plan = requestRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${requestRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${requestRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function requestRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: requestRegisterRegister.adherence, deviationBudget: requestRegisterDeviationBudget(), channelLocked: requestRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const requestRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: requestRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function requestRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = requestRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (requestRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (requestRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function requestRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    requestRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function requestRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = requestRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= requestRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function requestRegisterChannelNote(): string {
  return `${requestRegisterRegister.name} binds to the '${requestRegisterRegister.channel}' channel at adherence ${requestRegisterRegister.adherence.toFixed(2)}.`;
}
