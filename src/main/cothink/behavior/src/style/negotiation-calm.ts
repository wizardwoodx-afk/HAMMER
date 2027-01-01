import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Negotiation Calm Register: The level-headed bargaining voice: warm enough to stay at the table, precise enough to hold a line. */
export const negotiationCalmRegister: StyleRegister = {
  id: 'negotiation-calm',
  name: "Negotiation Calm Register",
  description: "The level-headed bargaining voice: warm enough to stay at the table, precise enough to hold a line.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.8, warmth: 0.45, brevity: 0.6, intensity: 0.25, playfulness: 0.05, precision: 0.9 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function negotiationCalmAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - negotiationCalmRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function negotiationCalmMatchScore(current: StyleVector): number {
  const deltas = negotiationCalmAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function negotiationCalmTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, negotiationCalmRegister.target.formality),
    warmth: move(current.warmth, negotiationCalmRegister.target.warmth),
    brevity: move(current.brevity, negotiationCalmRegister.target.brevity),
    intensity: move(current.intensity, negotiationCalmRegister.target.intensity),
    playfulness: move(current.playfulness, negotiationCalmRegister.target.playfulness),
    precision: move(current.precision, negotiationCalmRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const negotiationCalmVocabularyHints: readonly string[] = ["our position is", "we can commit to", "to close this out", "what we need is"];

/** Punctuation hints: shape rules this register follows. */
export const negotiationCalmPunctuationHints: readonly string[] = ["numbers exact", "one ask per message", "no exclamation"];

/** Avoid list: what this register never does. */
export const negotiationCalmAvoidHints: readonly string[] = ["threats", "sarcasm", "ultimatums", "emoji"];

/** True when this register fits the given channel. */
export function negotiationCalmFitsChannel(channel: string): boolean {
  return channel === negotiationCalmRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function negotiationCalmGuidance(current: StyleVector): string {
  const score = negotiationCalmMatchScore(current);
  const gaps = negotiationCalmAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${negotiationCalmRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function negotiationCalmDeviationBudget(): number {
  return Math.max(0.1, 1 - negotiationCalmRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function negotiationCalmAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = negotiationCalmTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function negotiationCalmPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = negotiationCalmPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function negotiationCalmVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = negotiationCalmVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = negotiationCalmAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, negotiationCalmVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function negotiationCalmPreview(current: StyleVector): string {
  const plan = negotiationCalmAxisPlan(current, 0.5);
  if (plan.length === 0) return `${negotiationCalmRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${negotiationCalmRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function negotiationCalmCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: negotiationCalmRegister.id,
    name: negotiationCalmRegister.name,
    channel: negotiationCalmRegister.channel,
    adherence: negotiationCalmRegister.adherence,
    target: negotiationCalmRegister.target,
    vocabulary: negotiationCalmVocabularyHints,
    punctuation: negotiationCalmPunctuationHints,
    avoid: negotiationCalmAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function negotiationCalmCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(negotiationCalmRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: negotiationCalmRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function negotiationCalmCoachingLine(current: StyleVector): string {
  const plan = negotiationCalmAxisPlan(current, 0.5);
  if (plan.length === 0) return `${negotiationCalmRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${negotiationCalmRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function negotiationCalmStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: negotiationCalmRegister.adherence, deviationBudget: negotiationCalmDeviationBudget(), channelLocked: negotiationCalmRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const negotiationCalmExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: negotiationCalmTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function negotiationCalmSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = negotiationCalmRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (negotiationCalmVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (negotiationCalmAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function negotiationCalmBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    negotiationCalmRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function negotiationCalmAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = negotiationCalmAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= negotiationCalmDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function negotiationCalmChannelNote(): string {
  return `${negotiationCalmRegister.name} binds to the '${negotiationCalmRegister.channel}' channel at adherence ${negotiationCalmRegister.adherence.toFixed(2)}.`;
}
