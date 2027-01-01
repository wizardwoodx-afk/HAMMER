import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Paper Submission Register: The formal-submission voice: precise, hedged correctly. */
export const paperSubmissionRegister: StyleRegister = {
  id: 'paper-submission',
  name: "Paper Submission Register",
  description: "The formal-submission voice: precise, hedged correctly.",
  channel: 'docs' as BehaviorChannelValue,
  target: { formality: 0.9, warmth: 0.4, brevity: 0.45, intensity: 0.3, playfulness: 0.1, precision: 0.9 },
  adherence: 0.9,
};

/** Per-axis delta of the user's current voice against this register. */
export function paperSubmissionAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - paperSubmissionRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function paperSubmissionMatchScore(current: StyleVector): number {
  const deltas = paperSubmissionAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function paperSubmissionTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, paperSubmissionRegister.target.formality),
    warmth: move(current.warmth, paperSubmissionRegister.target.warmth),
    brevity: move(current.brevity, paperSubmissionRegister.target.brevity),
    intensity: move(current.intensity, paperSubmissionRegister.target.intensity),
    playfulness: move(current.playfulness, paperSubmissionRegister.target.playfulness),
    precision: move(current.precision, paperSubmissionRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const paperSubmissionVocabularyHints: readonly string[] = ["we show", "we evaluate", "limitations", "future work"];

/** Punctuation hints: shape rules this register follows. */
export const paperSubmissionPunctuationHints: readonly string[] = ["hedged claims", "passive where standard", "no exclamation"];

/** Avoid list: what this register never does. */
export const paperSubmissionAvoidHints: readonly string[] = ["colloquialisms", "marketing claims", "emoji"];

/** True when this register fits the given channel. */
export function paperSubmissionFitsChannel(channel: string): boolean {
  return channel === paperSubmissionRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function paperSubmissionGuidance(current: StyleVector): string {
  const score = paperSubmissionMatchScore(current);
  const gaps = paperSubmissionAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${paperSubmissionRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function paperSubmissionDeviationBudget(): number {
  return Math.max(0.1, 1 - paperSubmissionRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function paperSubmissionAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = paperSubmissionTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function paperSubmissionPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = paperSubmissionPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function paperSubmissionVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = paperSubmissionVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = paperSubmissionAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, paperSubmissionVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function paperSubmissionPreview(current: StyleVector): string {
  const plan = paperSubmissionAxisPlan(current, 0.5);
  if (plan.length === 0) return `${paperSubmissionRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${paperSubmissionRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function paperSubmissionCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: paperSubmissionRegister.id,
    name: paperSubmissionRegister.name,
    channel: paperSubmissionRegister.channel,
    adherence: paperSubmissionRegister.adherence,
    target: paperSubmissionRegister.target,
    vocabulary: paperSubmissionVocabularyHints,
    punctuation: paperSubmissionPunctuationHints,
    avoid: paperSubmissionAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function paperSubmissionCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(paperSubmissionRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: paperSubmissionRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function paperSubmissionCoachingLine(current: StyleVector): string {
  const plan = paperSubmissionAxisPlan(current, 0.5);
  if (plan.length === 0) return `${paperSubmissionRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${paperSubmissionRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function paperSubmissionStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: paperSubmissionRegister.adherence, deviationBudget: paperSubmissionDeviationBudget(), channelLocked: paperSubmissionRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const paperSubmissionExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: paperSubmissionTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.9,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function paperSubmissionSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = paperSubmissionRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (paperSubmissionVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (paperSubmissionAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function paperSubmissionBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    paperSubmissionRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function paperSubmissionAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = paperSubmissionAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= paperSubmissionDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function paperSubmissionChannelNote(): string {
  return `${paperSubmissionRegister.name} binds to the '${paperSubmissionRegister.channel}' channel at adherence ${paperSubmissionRegister.adherence.toFixed(2)}.`;
}
