import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Customer Register: The external-customer voice: patient, clear, jargon-free. */
export const customerRegisterRegister: StyleRegister = {
  id: 'customer-register',
  name: "Customer Register",
  description: "The external-customer voice: patient, clear, jargon-free.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.7, warmth: 0.8, brevity: 0.5, intensity: 0.3, playfulness: 0.2, precision: 0.7 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function customerRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - customerRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function customerRegisterMatchScore(current: StyleVector): number {
  const deltas = customerRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function customerRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, customerRegisterRegister.target.formality),
    warmth: move(current.warmth, customerRegisterRegister.target.warmth),
    brevity: move(current.brevity, customerRegisterRegister.target.brevity),
    intensity: move(current.intensity, customerRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, customerRegisterRegister.target.playfulness),
    precision: move(current.precision, customerRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const customerRegisterVocabularyHints: readonly string[] = ["thanks for reaching out", "happy to help", "let me check on that", "to confirm:"];

/** Punctuation hints: shape rules this register follows. */
export const customerRegisterPunctuationHints: readonly string[] = ["short paragraphs", "one topic per message"];

/** Avoid list: what this register never does. */
export const customerRegisterAvoidHints: readonly string[] = ["internal jargon", "blame", "slang", "silence"];

/** True when this register fits the given channel. */
export function customerRegisterFitsChannel(channel: string): boolean {
  return channel === customerRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function customerRegisterGuidance(current: StyleVector): string {
  const score = customerRegisterMatchScore(current);
  const gaps = customerRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${customerRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function customerRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - customerRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function customerRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = customerRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function customerRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = customerRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function customerRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = customerRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = customerRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, customerRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function customerRegisterPreview(current: StyleVector): string {
  const plan = customerRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${customerRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${customerRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function customerRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: customerRegisterRegister.id,
    name: customerRegisterRegister.name,
    channel: customerRegisterRegister.channel,
    adherence: customerRegisterRegister.adherence,
    target: customerRegisterRegister.target,
    vocabulary: customerRegisterVocabularyHints,
    punctuation: customerRegisterPunctuationHints,
    avoid: customerRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function customerRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(customerRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: customerRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function customerRegisterCoachingLine(current: StyleVector): string {
  const plan = customerRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${customerRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${customerRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function customerRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: customerRegisterRegister.adherence, deviationBudget: customerRegisterDeviationBudget(), channelLocked: customerRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const customerRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: customerRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function customerRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = customerRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (customerRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (customerRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function customerRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    customerRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function customerRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = customerRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= customerRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function customerRegisterChannelNote(): string {
  return `${customerRegisterRegister.name} binds to the '${customerRegisterRegister.channel}' channel at adherence ${customerRegisterRegister.adherence.toFixed(2)}.`;
}
