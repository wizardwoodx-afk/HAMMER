import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Email Warm Register: The friendly-professional email voice for known correspondents. */
export const emailWarmRegister: StyleRegister = {
  id: 'email-warm',
  name: "Email Warm Register",
  description: "The friendly-professional email voice for known correspondents.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.6, warmth: 0.8, brevity: 0.5, intensity: 0.4, playfulness: 0.3, precision: 0.6 },
  adherence: 0.75,
};

/** Per-axis delta of the user's current voice against this register. */
export function emailWarmAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - emailWarmRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function emailWarmMatchScore(current: StyleVector): number {
  const deltas = emailWarmAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function emailWarmTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, emailWarmRegister.target.formality),
    warmth: move(current.warmth, emailWarmRegister.target.warmth),
    brevity: move(current.brevity, emailWarmRegister.target.brevity),
    intensity: move(current.intensity, emailWarmRegister.target.intensity),
    playfulness: move(current.playfulness, emailWarmRegister.target.playfulness),
    precision: move(current.precision, emailWarmRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const emailWarmVocabularyHints: readonly string[] = ["thanks so much", "hope your week is going well", "happy to help with"];

/** Punctuation hints: shape rules this register follows. */
export const emailWarmPunctuationHints: readonly string[] = ["one exclamation at most", "sign-off with warmth"];

/** Avoid list: what this register never does. */
export const emailWarmAvoidHints: readonly string[] = ["all caps", "slang", "blunt openers"];

/** True when this register fits the given channel. */
export function emailWarmFitsChannel(channel: string): boolean {
  return channel === emailWarmRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function emailWarmGuidance(current: StyleVector): string {
  const score = emailWarmMatchScore(current);
  const gaps = emailWarmAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${emailWarmRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function emailWarmDeviationBudget(): number {
  return Math.max(0.1, 1 - emailWarmRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function emailWarmAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = emailWarmTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function emailWarmPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = emailWarmPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function emailWarmVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = emailWarmVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = emailWarmAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, emailWarmVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function emailWarmPreview(current: StyleVector): string {
  const plan = emailWarmAxisPlan(current, 0.5);
  if (plan.length === 0) return `${emailWarmRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${emailWarmRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function emailWarmCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: emailWarmRegister.id,
    name: emailWarmRegister.name,
    channel: emailWarmRegister.channel,
    adherence: emailWarmRegister.adherence,
    target: emailWarmRegister.target,
    vocabulary: emailWarmVocabularyHints,
    punctuation: emailWarmPunctuationHints,
    avoid: emailWarmAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function emailWarmCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(emailWarmRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: emailWarmRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function emailWarmCoachingLine(current: StyleVector): string {
  const plan = emailWarmAxisPlan(current, 0.5);
  if (plan.length === 0) return `${emailWarmRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${emailWarmRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function emailWarmStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: emailWarmRegister.adherence, deviationBudget: emailWarmDeviationBudget(), channelLocked: emailWarmRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const emailWarmExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: emailWarmTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.75,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function emailWarmSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = emailWarmRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (emailWarmVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (emailWarmAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function emailWarmBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    emailWarmRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function emailWarmAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = emailWarmAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= emailWarmDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function emailWarmChannelNote(): string {
  return `${emailWarmRegister.name} binds to the '${emailWarmRegister.channel}' channel at adherence ${emailWarmRegister.adherence.toFixed(2)}.`;
}
