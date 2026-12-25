import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Conference Bio Register: The speaker-bio voice: who, what they build, why they care — three beats. */
export const conferenceBioRegisterRegister: StyleRegister = {
  id: 'conference-bio-register',
  name: "Conference Bio Register",
  description: "The speaker-bio voice: who, what they build, why they care — three beats.",
  channel: 'docs' as BehaviorChannelValue,
  target: { formality: 0.75, warmth: 0.55, brevity: 0.5, intensity: 0.25, playfulness: 0.3, precision: 0.7 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function conferenceBioRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - conferenceBioRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function conferenceBioRegisterMatchScore(current: StyleVector): number {
  const deltas = conferenceBioRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function conferenceBioRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, conferenceBioRegisterRegister.target.formality),
    warmth: move(current.warmth, conferenceBioRegisterRegister.target.warmth),
    brevity: move(current.brevity, conferenceBioRegisterRegister.target.brevity),
    intensity: move(current.intensity, conferenceBioRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, conferenceBioRegisterRegister.target.playfulness),
    precision: move(current.precision, conferenceBioRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const conferenceBioRegisterVocabularyHints: readonly string[] = ["speaks about:", "builds:", "believes:"];

/** Punctuation hints: shape rules this register follows. */
export const conferenceBioRegisterPunctuationHints: readonly string[] = ["third person allowed", "three beats max", "no acronym soup"];

/** Avoid list: what this register never does. */
export const conferenceBioRegisterAvoidHints: readonly string[] = ["full resumes", "inside jokes", "hedged claims"];

/** True when this register fits the given channel. */
export function conferenceBioRegisterFitsChannel(channel: string): boolean {
  return channel === conferenceBioRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function conferenceBioRegisterGuidance(current: StyleVector): string {
  const score = conferenceBioRegisterMatchScore(current);
  const gaps = conferenceBioRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${conferenceBioRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function conferenceBioRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - conferenceBioRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function conferenceBioRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = conferenceBioRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function conferenceBioRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = conferenceBioRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function conferenceBioRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = conferenceBioRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = conferenceBioRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, conferenceBioRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function conferenceBioRegisterPreview(current: StyleVector): string {
  const plan = conferenceBioRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${conferenceBioRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${conferenceBioRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function conferenceBioRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: conferenceBioRegisterRegister.id,
    name: conferenceBioRegisterRegister.name,
    channel: conferenceBioRegisterRegister.channel,
    adherence: conferenceBioRegisterRegister.adherence,
    target: conferenceBioRegisterRegister.target,
    vocabulary: conferenceBioRegisterVocabularyHints,
    punctuation: conferenceBioRegisterPunctuationHints,
    avoid: conferenceBioRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function conferenceBioRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(conferenceBioRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: conferenceBioRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function conferenceBioRegisterCoachingLine(current: StyleVector): string {
  const plan = conferenceBioRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${conferenceBioRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${conferenceBioRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function conferenceBioRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: conferenceBioRegisterRegister.adherence, deviationBudget: conferenceBioRegisterDeviationBudget(), channelLocked: conferenceBioRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const conferenceBioRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: conferenceBioRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function conferenceBioRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = conferenceBioRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (conferenceBioRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (conferenceBioRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function conferenceBioRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    conferenceBioRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function conferenceBioRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = conferenceBioRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= conferenceBioRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function conferenceBioRegisterChannelNote(): string {
  return `${conferenceBioRegisterRegister.name} binds to the '${conferenceBioRegisterRegister.channel}' channel at adherence ${conferenceBioRegisterRegister.adherence.toFixed(2)}.`;
}
