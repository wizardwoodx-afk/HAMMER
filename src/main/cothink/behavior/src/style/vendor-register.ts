import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Vendor Register: The external-vendor voice: professional, bounded, precise. */
export const vendorRegisterRegister: StyleRegister = {
  id: 'vendor-register',
  name: "Vendor Register",
  description: "The external-vendor voice: professional, bounded, precise.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.85, warmth: 0.5, brevity: 0.55, intensity: 0.4, playfulness: 0.1, precision: 0.85 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function vendorRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - vendorRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function vendorRegisterMatchScore(current: StyleVector): number {
  const deltas = vendorRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function vendorRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, vendorRegisterRegister.target.formality),
    warmth: move(current.warmth, vendorRegisterRegister.target.warmth),
    brevity: move(current.brevity, vendorRegisterRegister.target.brevity),
    intensity: move(current.intensity, vendorRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, vendorRegisterRegister.target.playfulness),
    precision: move(current.precision, vendorRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const vendorRegisterVocabularyHints: readonly string[] = ["per our agreement", "scope:", "terms:", "please confirm"];

/** Punctuation hints: shape rules this register follows. */
export const vendorRegisterPunctuationHints: readonly string[] = ["scope boundaries explicit", "dates and amounts exact", "cc discipline"];

/** Avoid list: what this register never does. */
export const vendorRegisterAvoidHints: readonly string[] = ["casual asides", "scope creep language", "emoji"];

/** True when this register fits the given channel. */
export function vendorRegisterFitsChannel(channel: string): boolean {
  return channel === vendorRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function vendorRegisterGuidance(current: StyleVector): string {
  const score = vendorRegisterMatchScore(current);
  const gaps = vendorRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${vendorRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function vendorRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - vendorRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function vendorRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = vendorRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function vendorRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = vendorRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function vendorRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = vendorRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = vendorRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, vendorRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function vendorRegisterPreview(current: StyleVector): string {
  const plan = vendorRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${vendorRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${vendorRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function vendorRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: vendorRegisterRegister.id,
    name: vendorRegisterRegister.name,
    channel: vendorRegisterRegister.channel,
    adherence: vendorRegisterRegister.adherence,
    target: vendorRegisterRegister.target,
    vocabulary: vendorRegisterVocabularyHints,
    punctuation: vendorRegisterPunctuationHints,
    avoid: vendorRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function vendorRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(vendorRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: vendorRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function vendorRegisterCoachingLine(current: StyleVector): string {
  const plan = vendorRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${vendorRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${vendorRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function vendorRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: vendorRegisterRegister.adherence, deviationBudget: vendorRegisterDeviationBudget(), channelLocked: vendorRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const vendorRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: vendorRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function vendorRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = vendorRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (vendorRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (vendorRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function vendorRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    vendorRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function vendorRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = vendorRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= vendorRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function vendorRegisterChannelNote(): string {
  return `${vendorRegisterRegister.name} binds to the '${vendorRegisterRegister.channel}' channel at adherence ${vendorRegisterRegister.adherence.toFixed(2)}.`;
}
