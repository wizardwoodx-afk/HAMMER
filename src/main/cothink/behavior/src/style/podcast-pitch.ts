import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Podcast Pitch Register: The guest-pitch voice: why me, why now, what angle. */
export const podcastPitchRegister: StyleRegister = {
  id: 'podcast-pitch',
  name: "Podcast Pitch Register",
  description: "The guest-pitch voice: why me, why now, what angle.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.65, warmth: 0.65, brevity: 0.55, intensity: 0.45, playfulness: 0.35, precision: 0.75 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function podcastPitchAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - podcastPitchRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function podcastPitchMatchScore(current: StyleVector): number {
  const deltas = podcastPitchAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function podcastPitchTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, podcastPitchRegister.target.formality),
    warmth: move(current.warmth, podcastPitchRegister.target.warmth),
    brevity: move(current.brevity, podcastPitchRegister.target.brevity),
    intensity: move(current.intensity, podcastPitchRegister.target.intensity),
    playfulness: move(current.playfulness, podcastPitchRegister.target.playfulness),
    precision: move(current.precision, podcastPitchRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const podcastPitchVocabularyHints: readonly string[] = ["why me:", "the angle:", "recent episodes:", "one-liner:"];

/** Punctuation hints: shape rules this register follows. */
export const podcastPitchPunctuationHints: readonly string[] = ["angle first", "numbers in proof", "one clear ask"];

/** Avoid list: what this register never does. */
export const podcastPitchAvoidHints: readonly string[] = ["resume dumps", "vague fits", "triple asks"];

/** True when this register fits the given channel. */
export function podcastPitchFitsChannel(channel: string): boolean {
  return channel === podcastPitchRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function podcastPitchGuidance(current: StyleVector): string {
  const score = podcastPitchMatchScore(current);
  const gaps = podcastPitchAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${podcastPitchRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function podcastPitchDeviationBudget(): number {
  return Math.max(0.1, 1 - podcastPitchRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function podcastPitchAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = podcastPitchTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function podcastPitchPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = podcastPitchPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function podcastPitchVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = podcastPitchVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = podcastPitchAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, podcastPitchVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function podcastPitchPreview(current: StyleVector): string {
  const plan = podcastPitchAxisPlan(current, 0.5);
  if (plan.length === 0) return `${podcastPitchRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${podcastPitchRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function podcastPitchCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: podcastPitchRegister.id,
    name: podcastPitchRegister.name,
    channel: podcastPitchRegister.channel,
    adherence: podcastPitchRegister.adherence,
    target: podcastPitchRegister.target,
    vocabulary: podcastPitchVocabularyHints,
    punctuation: podcastPitchPunctuationHints,
    avoid: podcastPitchAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function podcastPitchCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(podcastPitchRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: podcastPitchRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function podcastPitchCoachingLine(current: StyleVector): string {
  const plan = podcastPitchAxisPlan(current, 0.5);
  if (plan.length === 0) return `${podcastPitchRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${podcastPitchRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function podcastPitchStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: podcastPitchRegister.adherence, deviationBudget: podcastPitchDeviationBudget(), channelLocked: podcastPitchRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const podcastPitchExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: podcastPitchTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function podcastPitchSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = podcastPitchRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (podcastPitchVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (podcastPitchAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function podcastPitchBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    podcastPitchRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function podcastPitchAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = podcastPitchAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= podcastPitchDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function podcastPitchChannelNote(): string {
  return `${podcastPitchRegister.name} binds to the '${podcastPitchRegister.channel}' channel at adherence ${podcastPitchRegister.adherence.toFixed(2)}.`;
}
