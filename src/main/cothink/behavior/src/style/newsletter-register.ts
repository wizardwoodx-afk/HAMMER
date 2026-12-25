import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Newsletter Register: The newsletter voice: warm authority, one idea per section, skimmable. */
export const newsletterRegisterRegister: StyleRegister = {
  id: 'newsletter-register',
  name: "Newsletter Register",
  description: "The newsletter voice: warm authority, one idea per section, skimmable.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.6, warmth: 0.65, brevity: 0.5, intensity: 0.3, playfulness: 0.35, precision: 0.6 },
  adherence: 0.75,
};

/** Per-axis delta of the user's current voice against this register. */
export function newsletterRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - newsletterRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function newsletterRegisterMatchScore(current: StyleVector): number {
  const deltas = newsletterRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function newsletterRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, newsletterRegisterRegister.target.formality),
    warmth: move(current.warmth, newsletterRegisterRegister.target.warmth),
    brevity: move(current.brevity, newsletterRegisterRegister.target.brevity),
    intensity: move(current.intensity, newsletterRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, newsletterRegisterRegister.target.playfulness),
    precision: move(current.precision, newsletterRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const newsletterRegisterVocabularyHints: readonly string[] = ["this week:", "worth your time:", "one more thing:"];

/** Punctuation hints: shape rules this register follows. */
export const newsletterRegisterPunctuationHints: readonly string[] = ["section per idea", "short paragraphs", "one link per idea"];

/** Avoid list: what this register never does. */
export const newsletterRegisterAvoidHints: readonly string[] = ["walls of text", "stacked asks", "corporate voice"];

/** True when this register fits the given channel. */
export function newsletterRegisterFitsChannel(channel: string): boolean {
  return channel === newsletterRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function newsletterRegisterGuidance(current: StyleVector): string {
  const score = newsletterRegisterMatchScore(current);
  const gaps = newsletterRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${newsletterRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function newsletterRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - newsletterRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function newsletterRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = newsletterRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function newsletterRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = newsletterRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function newsletterRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = newsletterRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = newsletterRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, newsletterRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function newsletterRegisterPreview(current: StyleVector): string {
  const plan = newsletterRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${newsletterRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${newsletterRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function newsletterRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: newsletterRegisterRegister.id,
    name: newsletterRegisterRegister.name,
    channel: newsletterRegisterRegister.channel,
    adherence: newsletterRegisterRegister.adherence,
    target: newsletterRegisterRegister.target,
    vocabulary: newsletterRegisterVocabularyHints,
    punctuation: newsletterRegisterPunctuationHints,
    avoid: newsletterRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function newsletterRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(newsletterRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: newsletterRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function newsletterRegisterCoachingLine(current: StyleVector): string {
  const plan = newsletterRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${newsletterRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${newsletterRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function newsletterRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: newsletterRegisterRegister.adherence, deviationBudget: newsletterRegisterDeviationBudget(), channelLocked: newsletterRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const newsletterRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: newsletterRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.75,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function newsletterRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = newsletterRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (newsletterRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (newsletterRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function newsletterRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    newsletterRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function newsletterRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = newsletterRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= newsletterRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function newsletterRegisterChannelNote(): string {
  return `${newsletterRegisterRegister.name} binds to the '${newsletterRegisterRegister.channel}' channel at adherence ${newsletterRegisterRegister.adherence.toFixed(2)}.`;
}
