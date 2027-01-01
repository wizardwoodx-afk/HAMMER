import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Podcast Pitch Register: The guest-pitch voice: hook, credibility, one concrete episode idea. */
export const podcastPitchRegisterRegister: StyleRegister = {
  id: 'podcast-pitch-register',
  name: "Podcast Pitch Register",
  description: "The guest-pitch voice: hook, credibility, one concrete episode idea.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.7, warmth: 0.6, brevity: 0.5, intensity: 0.35, playfulness: 0.3, precision: 0.75 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function podcastPitchRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - podcastPitchRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function podcastPitchRegisterMatchScore(current: StyleVector): number {
  const deltas = podcastPitchRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function podcastPitchRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, podcastPitchRegisterRegister.target.formality),
    warmth: move(current.warmth, podcastPitchRegisterRegister.target.warmth),
    brevity: move(current.brevity, podcastPitchRegisterRegister.target.brevity),
    intensity: move(current.intensity, podcastPitchRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, podcastPitchRegisterRegister.target.playfulness),
    precision: move(current.precision, podcastPitchRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const podcastPitchRegisterVocabularyHints: readonly string[] = ["why me:", "episode idea:", "listener take-away:", "recent episode:"];

/** Punctuation hints: shape rules this register follows. */
export const podcastPitchRegisterPunctuationHints: readonly string[] = ["hook in line one", "one episode idea only", "credibility without resume"];

/** Avoid list: what this register never does. */
export const podcastPitchRegisterAvoidHints: readonly string[] = ["feature lists", "flattery stacking", "buried asks"];

/** True when this register fits the given channel. */
export function podcastPitchRegisterFitsChannel(channel: string): boolean {
  return channel === podcastPitchRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function podcastPitchRegisterGuidance(current: StyleVector): string {
  const score = podcastPitchRegisterMatchScore(current);
  const gaps = podcastPitchRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${podcastPitchRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function podcastPitchRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - podcastPitchRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function podcastPitchRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = podcastPitchRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function podcastPitchRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = podcastPitchRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function podcastPitchRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = podcastPitchRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = podcastPitchRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, podcastPitchRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function podcastPitchRegisterPreview(current: StyleVector): string {
  const plan = podcastPitchRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${podcastPitchRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${podcastPitchRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function podcastPitchRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: podcastPitchRegisterRegister.id,
    name: podcastPitchRegisterRegister.name,
    channel: podcastPitchRegisterRegister.channel,
    adherence: podcastPitchRegisterRegister.adherence,
    target: podcastPitchRegisterRegister.target,
    vocabulary: podcastPitchRegisterVocabularyHints,
    punctuation: podcastPitchRegisterPunctuationHints,
    avoid: podcastPitchRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function podcastPitchRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(podcastPitchRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: podcastPitchRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function podcastPitchRegisterCoachingLine(current: StyleVector): string {
  const plan = podcastPitchRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${podcastPitchRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${podcastPitchRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function podcastPitchRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: podcastPitchRegisterRegister.adherence, deviationBudget: podcastPitchRegisterDeviationBudget(), channelLocked: podcastPitchRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const podcastPitchRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: podcastPitchRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function podcastPitchRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = podcastPitchRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (podcastPitchRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (podcastPitchRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function podcastPitchRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    podcastPitchRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function podcastPitchRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = podcastPitchRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= podcastPitchRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function podcastPitchRegisterChannelNote(): string {
  return `${podcastPitchRegisterRegister.name} binds to the '${podcastPitchRegisterRegister.channel}' channel at adherence ${podcastPitchRegisterRegister.adherence.toFixed(2)}.`;
}
