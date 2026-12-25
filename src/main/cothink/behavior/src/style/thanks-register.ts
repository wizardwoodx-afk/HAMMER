import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Thanks Register: The gratitude voice: specific thanks, short, genuine. */
export const thanksRegisterRegister: StyleRegister = {
  id: 'thanks-register',
  name: "Thanks Register",
  description: "The gratitude voice: specific thanks, short, genuine.",
  channel: 'chat' as BehaviorChannelValue,
  target: { formality: 0.35, warmth: 0.85, brevity: 0.7, intensity: 0.45, playfulness: 0.4, precision: 0.5 },
  adherence: 0.7,
};

/** Per-axis delta of the user's current voice against this register. */
export function thanksRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - thanksRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function thanksRegisterMatchScore(current: StyleVector): number {
  const deltas = thanksRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function thanksRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, thanksRegisterRegister.target.formality),
    warmth: move(current.warmth, thanksRegisterRegister.target.warmth),
    brevity: move(current.brevity, thanksRegisterRegister.target.brevity),
    intensity: move(current.intensity, thanksRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, thanksRegisterRegister.target.playfulness),
    precision: move(current.precision, thanksRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const thanksRegisterVocabularyHints: readonly string[] = ["thank you for", "really appreciate", "this helped a lot"];

/** Punctuation hints: shape rules this register follows. */
export const thanksRegisterPunctuationHints: readonly string[] = ["name the specific help", "short body", "no asks attached"];

/** Avoid list: what this register never does. */
export const thanksRegisterAvoidHints: readonly string[] = ["generic thanks", "stacked requests", "formal closings"];

/** True when this register fits the given channel. */
export function thanksRegisterFitsChannel(channel: string): boolean {
  return channel === thanksRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function thanksRegisterGuidance(current: StyleVector): string {
  const score = thanksRegisterMatchScore(current);
  const gaps = thanksRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${thanksRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function thanksRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - thanksRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function thanksRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = thanksRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function thanksRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = thanksRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function thanksRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = thanksRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = thanksRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, thanksRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function thanksRegisterPreview(current: StyleVector): string {
  const plan = thanksRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${thanksRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${thanksRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function thanksRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: thanksRegisterRegister.id,
    name: thanksRegisterRegister.name,
    channel: thanksRegisterRegister.channel,
    adherence: thanksRegisterRegister.adherence,
    target: thanksRegisterRegister.target,
    vocabulary: thanksRegisterVocabularyHints,
    punctuation: thanksRegisterPunctuationHints,
    avoid: thanksRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function thanksRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(thanksRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: thanksRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function thanksRegisterCoachingLine(current: StyleVector): string {
  const plan = thanksRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${thanksRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${thanksRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function thanksRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: thanksRegisterRegister.adherence, deviationBudget: thanksRegisterDeviationBudget(), channelLocked: thanksRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const thanksRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: thanksRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.7,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function thanksRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = thanksRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (thanksRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (thanksRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function thanksRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    thanksRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function thanksRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = thanksRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= thanksRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function thanksRegisterChannelNote(): string {
  return `${thanksRegisterRegister.name} binds to the '${thanksRegisterRegister.channel}' channel at adherence ${thanksRegisterRegister.adherence.toFixed(2)}.`;
}
