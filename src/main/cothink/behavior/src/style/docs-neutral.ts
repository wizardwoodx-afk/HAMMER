import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Docs Neutral Register: The documentation voice: even, complete, unfussy. */
export const docsNeutralRegister: StyleRegister = {
  id: 'docs-neutral',
  name: "Docs Neutral Register",
  description: "The documentation voice: even, complete, unfussy.",
  channel: 'docs' as BehaviorChannelValue,
  target: { formality: 0.7, warmth: 0.5, brevity: 0.5, intensity: 0.35, playfulness: 0.15, precision: 0.8 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function docsNeutralAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - docsNeutralRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function docsNeutralMatchScore(current: StyleVector): number {
  const deltas = docsNeutralAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function docsNeutralTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, docsNeutralRegister.target.formality),
    warmth: move(current.warmth, docsNeutralRegister.target.warmth),
    brevity: move(current.brevity, docsNeutralRegister.target.brevity),
    intensity: move(current.intensity, docsNeutralRegister.target.intensity),
    playfulness: move(current.playfulness, docsNeutralRegister.target.playfulness),
    precision: move(current.precision, docsNeutralRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const docsNeutralVocabularyHints: readonly string[] = ["overview", "summary", "see also", "as of"];

/** Punctuation hints: shape rules this register follows. */
export const docsNeutralPunctuationHints: readonly string[] = ["headings per section", "lists for sequences"];

/** Avoid list: what this register never does. */
export const docsNeutralAvoidHints: readonly string[] = ["rhetorical questions", "emoji", "jokes"];

/** True when this register fits the given channel. */
export function docsNeutralFitsChannel(channel: string): boolean {
  return channel === docsNeutralRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function docsNeutralGuidance(current: StyleVector): string {
  const score = docsNeutralMatchScore(current);
  const gaps = docsNeutralAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${docsNeutralRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function docsNeutralDeviationBudget(): number {
  return Math.max(0.1, 1 - docsNeutralRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function docsNeutralAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = docsNeutralTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function docsNeutralPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = docsNeutralPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function docsNeutralVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = docsNeutralVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = docsNeutralAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, docsNeutralVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function docsNeutralPreview(current: StyleVector): string {
  const plan = docsNeutralAxisPlan(current, 0.5);
  if (plan.length === 0) return `${docsNeutralRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${docsNeutralRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function docsNeutralCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: docsNeutralRegister.id,
    name: docsNeutralRegister.name,
    channel: docsNeutralRegister.channel,
    adherence: docsNeutralRegister.adherence,
    target: docsNeutralRegister.target,
    vocabulary: docsNeutralVocabularyHints,
    punctuation: docsNeutralPunctuationHints,
    avoid: docsNeutralAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function docsNeutralCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(docsNeutralRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: docsNeutralRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function docsNeutralCoachingLine(current: StyleVector): string {
  const plan = docsNeutralAxisPlan(current, 0.5);
  if (plan.length === 0) return `${docsNeutralRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${docsNeutralRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function docsNeutralStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: docsNeutralRegister.adherence, deviationBudget: docsNeutralDeviationBudget(), channelLocked: docsNeutralRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const docsNeutralExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: docsNeutralTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function docsNeutralSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = docsNeutralRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (docsNeutralVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (docsNeutralAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function docsNeutralBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    docsNeutralRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function docsNeutralAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = docsNeutralAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= docsNeutralDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function docsNeutralChannelNote(): string {
  return `${docsNeutralRegister.name} binds to the '${docsNeutralRegister.channel}' channel at adherence ${docsNeutralRegister.adherence.toFixed(2)}.`;
}
