import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Chat Casual Register: The internal-chat voice: short, human, zero ceremony. */
export const chatCasualRegister: StyleRegister = {
  id: 'chat-casual',
  name: "Chat Casual Register",
  description: "The internal-chat voice: short, human, zero ceremony.",
  channel: 'chat' as BehaviorChannelValue,
  target: { formality: 0.2, warmth: 0.6, brevity: 0.75, intensity: 0.45, playfulness: 0.4, precision: 0.5 },
  adherence: 0.7,
};

/** Per-axis delta of the user's current voice against this register. */
export function chatCasualAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - chatCasualRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function chatCasualMatchScore(current: StyleVector): number {
  const deltas = chatCasualAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function chatCasualTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, chatCasualRegister.target.formality),
    warmth: move(current.warmth, chatCasualRegister.target.warmth),
    brevity: move(current.brevity, chatCasualRegister.target.brevity),
    intensity: move(current.intensity, chatCasualRegister.target.intensity),
    playfulness: move(current.playfulness, chatCasualRegister.target.playfulness),
    precision: move(current.precision, chatCasualRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const chatCasualVocabularyHints: readonly string[] = ["quick q", "fyi", "looks good", "on it"];

/** Punctuation hints: shape rules this register follows. */
export const chatCasualPunctuationHints: readonly string[] = ["lowercase starts allowed", "emoji fine", "short lines"];

/** Avoid list: what this register never does. */
export const chatCasualAvoidHints: readonly string[] = ["sign-offs", "letter structure", "legalese"];

/** True when this register fits the given channel. */
export function chatCasualFitsChannel(channel: string): boolean {
  return channel === chatCasualRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function chatCasualGuidance(current: StyleVector): string {
  const score = chatCasualMatchScore(current);
  const gaps = chatCasualAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${chatCasualRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function chatCasualDeviationBudget(): number {
  return Math.max(0.1, 1 - chatCasualRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function chatCasualAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = chatCasualTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function chatCasualPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = chatCasualPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function chatCasualVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = chatCasualVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = chatCasualAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, chatCasualVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function chatCasualPreview(current: StyleVector): string {
  const plan = chatCasualAxisPlan(current, 0.5);
  if (plan.length === 0) return `${chatCasualRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${chatCasualRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function chatCasualCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: chatCasualRegister.id,
    name: chatCasualRegister.name,
    channel: chatCasualRegister.channel,
    adherence: chatCasualRegister.adherence,
    target: chatCasualRegister.target,
    vocabulary: chatCasualVocabularyHints,
    punctuation: chatCasualPunctuationHints,
    avoid: chatCasualAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function chatCasualCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(chatCasualRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: chatCasualRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function chatCasualCoachingLine(current: StyleVector): string {
  const plan = chatCasualAxisPlan(current, 0.5);
  if (plan.length === 0) return `${chatCasualRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${chatCasualRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function chatCasualStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: chatCasualRegister.adherence, deviationBudget: chatCasualDeviationBudget(), channelLocked: chatCasualRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const chatCasualExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: chatCasualTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.7,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function chatCasualSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = chatCasualRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (chatCasualVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (chatCasualAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function chatCasualBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    chatCasualRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function chatCasualAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = chatCasualAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= chatCasualDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function chatCasualChannelNote(): string {
  return `${chatCasualRegister.name} binds to the '${chatCasualRegister.channel}' channel at adherence ${chatCasualRegister.adherence.toFixed(2)}.`;
}
