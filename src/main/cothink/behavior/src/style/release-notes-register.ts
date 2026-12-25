import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Release Notes Register: The release-notes voice: changed, fixed, known-issues — scannable and honest. */
export const releaseNotesRegisterRegister: StyleRegister = {
  id: 'release-notes-register',
  name: "Release Notes Register",
  description: "The release-notes voice: changed, fixed, known-issues — scannable and honest.",
  channel: 'docs' as BehaviorChannelValue,
  target: { formality: 0.7, warmth: 0.45, brevity: 0.7, intensity: 0.3, playfulness: 0.15, precision: 0.85 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function releaseNotesRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - releaseNotesRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function releaseNotesRegisterMatchScore(current: StyleVector): number {
  const deltas = releaseNotesRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function releaseNotesRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, releaseNotesRegisterRegister.target.formality),
    warmth: move(current.warmth, releaseNotesRegisterRegister.target.warmth),
    brevity: move(current.brevity, releaseNotesRegisterRegister.target.brevity),
    intensity: move(current.intensity, releaseNotesRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, releaseNotesRegisterRegister.target.playfulness),
    precision: move(current.precision, releaseNotesRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const releaseNotesRegisterVocabularyHints: readonly string[] = ["changed:", "fixed:", "added:", "known issues:", "upgrade notes:"];

/** Punctuation hints: shape rules this register follows. */
export const releaseNotesRegisterPunctuationHints: readonly string[] = ["bullet per change", "versions stated", "no marketing voice"];

/** Avoid list: what this register never does. */
export const releaseNotesRegisterAvoidHints: readonly string[] = ["hype adjectives", "vague deltas", "emoji stacks"];

/** True when this register fits the given channel. */
export function releaseNotesRegisterFitsChannel(channel: string): boolean {
  return channel === releaseNotesRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function releaseNotesRegisterGuidance(current: StyleVector): string {
  const score = releaseNotesRegisterMatchScore(current);
  const gaps = releaseNotesRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${releaseNotesRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function releaseNotesRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - releaseNotesRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function releaseNotesRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = releaseNotesRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function releaseNotesRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = releaseNotesRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function releaseNotesRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = releaseNotesRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = releaseNotesRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, releaseNotesRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function releaseNotesRegisterPreview(current: StyleVector): string {
  const plan = releaseNotesRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${releaseNotesRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${releaseNotesRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function releaseNotesRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: releaseNotesRegisterRegister.id,
    name: releaseNotesRegisterRegister.name,
    channel: releaseNotesRegisterRegister.channel,
    adherence: releaseNotesRegisterRegister.adherence,
    target: releaseNotesRegisterRegister.target,
    vocabulary: releaseNotesRegisterVocabularyHints,
    punctuation: releaseNotesRegisterPunctuationHints,
    avoid: releaseNotesRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function releaseNotesRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(releaseNotesRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: releaseNotesRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function releaseNotesRegisterCoachingLine(current: StyleVector): string {
  const plan = releaseNotesRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${releaseNotesRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${releaseNotesRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function releaseNotesRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: releaseNotesRegisterRegister.adherence, deviationBudget: releaseNotesRegisterDeviationBudget(), channelLocked: releaseNotesRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const releaseNotesRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: releaseNotesRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function releaseNotesRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = releaseNotesRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (releaseNotesRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (releaseNotesRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function releaseNotesRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    releaseNotesRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function releaseNotesRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = releaseNotesRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= releaseNotesRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function releaseNotesRegisterChannelNote(): string {
  return `${releaseNotesRegisterRegister.name} binds to the '${releaseNotesRegisterRegister.channel}' channel at adherence ${releaseNotesRegisterRegister.adherence.toFixed(2)}.`;
}
