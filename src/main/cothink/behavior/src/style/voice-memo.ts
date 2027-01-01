import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Voice Memo Register: The spoken voice: contractions, asides, self-corrections allowed. */
export const voiceMemoRegister: StyleRegister = {
  id: 'voice-memo',
  name: "Voice Memo Register",
  description: "The spoken voice: contractions, asides, self-corrections allowed.",
  channel: 'voice' as BehaviorChannelValue,
  target: { formality: 0.25, warmth: 0.65, brevity: 0.4, intensity: 0.45, playfulness: 0.35, precision: 0.3 },
  adherence: 0.55,
};

/** Per-axis delta of the user's current voice against this register. */
export function voiceMemoAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - voiceMemoRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function voiceMemoMatchScore(current: StyleVector): number {
  const deltas = voiceMemoAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function voiceMemoTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, voiceMemoRegister.target.formality),
    warmth: move(current.warmth, voiceMemoRegister.target.warmth),
    brevity: move(current.brevity, voiceMemoRegister.target.brevity),
    intensity: move(current.intensity, voiceMemoRegister.target.intensity),
    playfulness: move(current.playfulness, voiceMemoRegister.target.playfulness),
    precision: move(current.precision, voiceMemoRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const voiceMemoVocabularyHints: readonly string[] = ["okay so", "the thing is", "remind me to", "scratch that"];

/** Punctuation hints: shape rules this register follows. */
export const voiceMemoPunctuationHints: readonly string[] = ["short spoken breaths", "self-correction markers"];

/** Avoid list: what this register never does. */
export const voiceMemoAvoidHints: readonly string[] = ["long nested clauses", "email sign-offs"];

/** True when this register fits the given channel. */
export function voiceMemoFitsChannel(channel: string): boolean {
  return channel === voiceMemoRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function voiceMemoGuidance(current: StyleVector): string {
  const score = voiceMemoMatchScore(current);
  const gaps = voiceMemoAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${voiceMemoRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function voiceMemoDeviationBudget(): number {
  return Math.max(0.1, 1 - voiceMemoRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function voiceMemoAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = voiceMemoTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function voiceMemoPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = voiceMemoPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function voiceMemoVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = voiceMemoVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = voiceMemoAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, voiceMemoVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function voiceMemoPreview(current: StyleVector): string {
  const plan = voiceMemoAxisPlan(current, 0.5);
  if (plan.length === 0) return `${voiceMemoRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${voiceMemoRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function voiceMemoCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: voiceMemoRegister.id,
    name: voiceMemoRegister.name,
    channel: voiceMemoRegister.channel,
    adherence: voiceMemoRegister.adherence,
    target: voiceMemoRegister.target,
    vocabulary: voiceMemoVocabularyHints,
    punctuation: voiceMemoPunctuationHints,
    avoid: voiceMemoAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function voiceMemoCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(voiceMemoRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: voiceMemoRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function voiceMemoCoachingLine(current: StyleVector): string {
  const plan = voiceMemoAxisPlan(current, 0.5);
  if (plan.length === 0) return `${voiceMemoRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${voiceMemoRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function voiceMemoStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: voiceMemoRegister.adherence, deviationBudget: voiceMemoDeviationBudget(), channelLocked: voiceMemoRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const voiceMemoExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: voiceMemoTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.55,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function voiceMemoSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = voiceMemoRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (voiceMemoVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (voiceMemoAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function voiceMemoBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    voiceMemoRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function voiceMemoAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = voiceMemoAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= voiceMemoDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function voiceMemoChannelNote(): string {
  return `${voiceMemoRegister.name} binds to the '${voiceMemoRegister.channel}' channel at adherence ${voiceMemoRegister.adherence.toFixed(2)}.`;
}
