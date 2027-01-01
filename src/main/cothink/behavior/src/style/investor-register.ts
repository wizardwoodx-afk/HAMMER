import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Investor Register: The investor-update voice: metric-led, confident, forward-looking. */
export const investorRegisterRegister: StyleRegister = {
  id: 'investor-register',
  name: "Investor Register",
  description: "The investor-update voice: metric-led, confident, forward-looking.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.85, warmth: 0.5, brevity: 0.55, intensity: 0.4, playfulness: 0.05, precision: 0.85 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function investorRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - investorRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function investorRegisterMatchScore(current: StyleVector): number {
  const deltas = investorRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function investorRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, investorRegisterRegister.target.formality),
    warmth: move(current.warmth, investorRegisterRegister.target.warmth),
    brevity: move(current.brevity, investorRegisterRegister.target.brevity),
    intensity: move(current.intensity, investorRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, investorRegisterRegister.target.playfulness),
    precision: move(current.precision, investorRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const investorRegisterVocabularyHints: readonly string[] = ["traction:", "runway:", "the number that matters:", "next milestone:"];

/** Punctuation hints: shape rules this register follows. */
export const investorRegisterPunctuationHints: readonly string[] = ["numbers over adjectives", "no exclamation", "no emoji"];

/** Avoid list: what this register never does. */
export const investorRegisterAvoidHints: readonly string[] = ["hype", "vague claims", "hedged numbers", "emoji"];

/** True when this register fits the given channel. */
export function investorRegisterFitsChannel(channel: string): boolean {
  return channel === investorRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function investorRegisterGuidance(current: StyleVector): string {
  const score = investorRegisterMatchScore(current);
  const gaps = investorRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${investorRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function investorRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - investorRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function investorRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = investorRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function investorRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = investorRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function investorRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = investorRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = investorRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, investorRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function investorRegisterPreview(current: StyleVector): string {
  const plan = investorRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${investorRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${investorRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function investorRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: investorRegisterRegister.id,
    name: investorRegisterRegister.name,
    channel: investorRegisterRegister.channel,
    adherence: investorRegisterRegister.adherence,
    target: investorRegisterRegister.target,
    vocabulary: investorRegisterVocabularyHints,
    punctuation: investorRegisterPunctuationHints,
    avoid: investorRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function investorRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(investorRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: investorRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function investorRegisterCoachingLine(current: StyleVector): string {
  const plan = investorRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${investorRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${investorRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function investorRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: investorRegisterRegister.adherence, deviationBudget: investorRegisterDeviationBudget(), channelLocked: investorRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const investorRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: investorRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function investorRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = investorRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (investorRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (investorRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function investorRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    investorRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function investorRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = investorRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= investorRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function investorRegisterChannelNote(): string {
  return `${investorRegisterRegister.name} binds to the '${investorRegisterRegister.channel}' channel at adherence ${investorRegisterRegister.adherence.toFixed(2)}.`;
}
