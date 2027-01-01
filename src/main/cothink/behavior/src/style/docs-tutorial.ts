import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Docs Tutorial Register: The teaching voice for how-to documents: ordered, concrete, encouraging. */
export const docsTutorialRegister: StyleRegister = {
  id: 'docs-tutorial',
  name: "Docs Tutorial Register",
  description: "The teaching voice for how-to documents: ordered, concrete, encouraging.",
  channel: 'docs' as BehaviorChannelValue,
  target: { formality: 0.55, warmth: 0.6, brevity: 0.45, intensity: 0.3, playfulness: 0.25, precision: 0.8 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function docsTutorialAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - docsTutorialRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function docsTutorialMatchScore(current: StyleVector): number {
  const deltas = docsTutorialAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function docsTutorialTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, docsTutorialRegister.target.formality),
    warmth: move(current.warmth, docsTutorialRegister.target.warmth),
    brevity: move(current.brevity, docsTutorialRegister.target.brevity),
    intensity: move(current.intensity, docsTutorialRegister.target.intensity),
    playfulness: move(current.playfulness, docsTutorialRegister.target.playfulness),
    precision: move(current.precision, docsTutorialRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const docsTutorialVocabularyHints: readonly string[] = ["first", "then", "next", "you should see", "if that worked"];

/** Punctuation hints: shape rules this register follows. */
export const docsTutorialPunctuationHints: readonly string[] = ["numbered steps", "one action per step", "expected outcome stated"];

/** Avoid list: what this register never does. */
export const docsTutorialAvoidHints: readonly string[] = ["nested digressions", "undefined jargon", "rhetorical questions"];

/** True when this register fits the given channel. */
export function docsTutorialFitsChannel(channel: string): boolean {
  return channel === docsTutorialRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function docsTutorialGuidance(current: StyleVector): string {
  const score = docsTutorialMatchScore(current);
  const gaps = docsTutorialAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${docsTutorialRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function docsTutorialDeviationBudget(): number {
  return Math.max(0.1, 1 - docsTutorialRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function docsTutorialAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = docsTutorialTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function docsTutorialPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = docsTutorialPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function docsTutorialVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = docsTutorialVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = docsTutorialAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, docsTutorialVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function docsTutorialPreview(current: StyleVector): string {
  const plan = docsTutorialAxisPlan(current, 0.5);
  if (plan.length === 0) return `${docsTutorialRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${docsTutorialRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function docsTutorialCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: docsTutorialRegister.id,
    name: docsTutorialRegister.name,
    channel: docsTutorialRegister.channel,
    adherence: docsTutorialRegister.adherence,
    target: docsTutorialRegister.target,
    vocabulary: docsTutorialVocabularyHints,
    punctuation: docsTutorialPunctuationHints,
    avoid: docsTutorialAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function docsTutorialCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(docsTutorialRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: docsTutorialRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function docsTutorialCoachingLine(current: StyleVector): string {
  const plan = docsTutorialAxisPlan(current, 0.5);
  if (plan.length === 0) return `${docsTutorialRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${docsTutorialRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function docsTutorialStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: docsTutorialRegister.adherence, deviationBudget: docsTutorialDeviationBudget(), channelLocked: docsTutorialRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const docsTutorialExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: docsTutorialTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function docsTutorialSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = docsTutorialRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (docsTutorialVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (docsTutorialAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function docsTutorialBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    docsTutorialRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function docsTutorialAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = docsTutorialAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= docsTutorialDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function docsTutorialChannelNote(): string {
  return `${docsTutorialRegister.name} binds to the '${docsTutorialRegister.channel}' channel at adherence ${docsTutorialRegister.adherence.toFixed(2)}.`;
}
