import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Conference Bio Register: The speaker-bio voice: credible, human, one hook. */
export const conferenceBioRegister: StyleRegister = {
  id: 'conference-bio',
  name: "Conference Bio Register",
  description: "The speaker-bio voice: credible, human, one hook.",
  channel: 'docs' as BehaviorChannelValue,
  target: { formality: 0.65, warmth: 0.6, brevity: 0.6, intensity: 0.4, playfulness: 0.35, precision: 0.7 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function conferenceBioAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - conferenceBioRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function conferenceBioMatchScore(current: StyleVector): number {
  const deltas = conferenceBioAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function conferenceBioTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, conferenceBioRegister.target.formality),
    warmth: move(current.warmth, conferenceBioRegister.target.warmth),
    brevity: move(current.brevity, conferenceBioRegister.target.brevity),
    intensity: move(current.intensity, conferenceBioRegister.target.intensity),
    playfulness: move(current.playfulness, conferenceBioRegister.target.playfulness),
    precision: move(current.precision, conferenceBioRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const conferenceBioVocabularyHints: readonly string[] = ["speaks on", "built", "currently", "previously"];

/** Punctuation hints: shape rules this register follows. */
export const conferenceBioPunctuationHints: readonly string[] = ["third person allowed", "one hook line", "no paragraph stacks"];

/** Avoid list: what this register never does. */
export const conferenceBioAvoidHints: readonly string[] = ["job titles stacked", "acronym soup", "humble-brags"];

/** True when this register fits the given channel. */
export function conferenceBioFitsChannel(channel: string): boolean {
  return channel === conferenceBioRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function conferenceBioGuidance(current: StyleVector): string {
  const score = conferenceBioMatchScore(current);
  const gaps = conferenceBioAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${conferenceBioRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function conferenceBioDeviationBudget(): number {
  return Math.max(0.1, 1 - conferenceBioRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function conferenceBioAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = conferenceBioTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function conferenceBioPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = conferenceBioPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function conferenceBioVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = conferenceBioVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = conferenceBioAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, conferenceBioVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function conferenceBioPreview(current: StyleVector): string {
  const plan = conferenceBioAxisPlan(current, 0.5);
  if (plan.length === 0) return `${conferenceBioRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${conferenceBioRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function conferenceBioCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: conferenceBioRegister.id,
    name: conferenceBioRegister.name,
    channel: conferenceBioRegister.channel,
    adherence: conferenceBioRegister.adherence,
    target: conferenceBioRegister.target,
    vocabulary: conferenceBioVocabularyHints,
    punctuation: conferenceBioPunctuationHints,
    avoid: conferenceBioAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function conferenceBioCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(conferenceBioRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: conferenceBioRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function conferenceBioCoachingLine(current: StyleVector): string {
  const plan = conferenceBioAxisPlan(current, 0.5);
  if (plan.length === 0) return `${conferenceBioRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${conferenceBioRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function conferenceBioStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: conferenceBioRegister.adherence, deviationBudget: conferenceBioDeviationBudget(), channelLocked: conferenceBioRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const conferenceBioExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: conferenceBioTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function conferenceBioSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = conferenceBioRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (conferenceBioVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (conferenceBioAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function conferenceBioBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    conferenceBioRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function conferenceBioAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = conferenceBioAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= conferenceBioDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function conferenceBioChannelNote(): string {
  return `${conferenceBioRegister.name} binds to the '${conferenceBioRegister.channel}' channel at adherence ${conferenceBioRegister.adherence.toFixed(2)}.`;
}
