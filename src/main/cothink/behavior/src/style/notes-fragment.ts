import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Notes Fragment Register: The personal-notes voice: fragments, arrows, no grammar police. */
export const notesFragmentRegister: StyleRegister = {
  id: 'notes-fragment',
  name: "Notes Fragment Register",
  description: "The personal-notes voice: fragments, arrows, no grammar police.",
  channel: 'notes' as BehaviorChannelValue,
  target: { formality: 0.15, warmth: 0.45, brevity: 0.9, intensity: 0.3, playfulness: 0.2, precision: 0.4 },
  adherence: 0.6,
};

/** Per-axis delta of the user's current voice against this register. */
export function notesFragmentAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - notesFragmentRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function notesFragmentMatchScore(current: StyleVector): number {
  const deltas = notesFragmentAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function notesFragmentTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, notesFragmentRegister.target.formality),
    warmth: move(current.warmth, notesFragmentRegister.target.warmth),
    brevity: move(current.brevity, notesFragmentRegister.target.brevity),
    intensity: move(current.intensity, notesFragmentRegister.target.intensity),
    playfulness: move(current.playfulness, notesFragmentRegister.target.playfulness),
    precision: move(current.precision, notesFragmentRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const notesFragmentVocabularyHints: readonly string[] = ["->", "todo", "q:", "check"];

/** Punctuation hints: shape rules this register follows. */
export const notesFragmentPunctuationHints: readonly string[] = ["fragments fine", "arrows for flow", "no closing"];

/** Avoid list: what this register never does. */
export const notesFragmentAvoidHints: readonly string[] = ["complete paragraphs", "sign-offs", "formal openers"];

/** True when this register fits the given channel. */
export function notesFragmentFitsChannel(channel: string): boolean {
  return channel === notesFragmentRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function notesFragmentGuidance(current: StyleVector): string {
  const score = notesFragmentMatchScore(current);
  const gaps = notesFragmentAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${notesFragmentRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function notesFragmentDeviationBudget(): number {
  return Math.max(0.1, 1 - notesFragmentRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function notesFragmentAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = notesFragmentTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function notesFragmentPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = notesFragmentPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function notesFragmentVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = notesFragmentVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = notesFragmentAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, notesFragmentVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function notesFragmentPreview(current: StyleVector): string {
  const plan = notesFragmentAxisPlan(current, 0.5);
  if (plan.length === 0) return `${notesFragmentRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${notesFragmentRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function notesFragmentCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: notesFragmentRegister.id,
    name: notesFragmentRegister.name,
    channel: notesFragmentRegister.channel,
    adherence: notesFragmentRegister.adherence,
    target: notesFragmentRegister.target,
    vocabulary: notesFragmentVocabularyHints,
    punctuation: notesFragmentPunctuationHints,
    avoid: notesFragmentAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function notesFragmentCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(notesFragmentRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: notesFragmentRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function notesFragmentCoachingLine(current: StyleVector): string {
  const plan = notesFragmentAxisPlan(current, 0.5);
  if (plan.length === 0) return `${notesFragmentRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${notesFragmentRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function notesFragmentStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: notesFragmentRegister.adherence, deviationBudget: notesFragmentDeviationBudget(), channelLocked: notesFragmentRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const notesFragmentExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: notesFragmentTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.6,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function notesFragmentSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = notesFragmentRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (notesFragmentVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (notesFragmentAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function notesFragmentBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    notesFragmentRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function notesFragmentAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = notesFragmentAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= notesFragmentDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function notesFragmentChannelNote(): string {
  return `${notesFragmentRegister.name} binds to the '${notesFragmentRegister.channel}' channel at adherence ${notesFragmentRegister.adherence.toFixed(2)}.`;
}
