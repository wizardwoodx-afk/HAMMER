import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Calendar Title Register: The calendar-event voice: dense, scannable, prefixed. */
export const calendarTitleRegister: StyleRegister = {
  id: 'calendar-title',
  name: "Calendar Title Register",
  description: "The calendar-event voice: dense, scannable, prefixed.",
  channel: 'calendar' as BehaviorChannelValue,
  target: { formality: 0.6, warmth: 0.35, brevity: 0.95, intensity: 0.3, playfulness: 0.05, precision: 0.8 },
  adherence: 0.85,
};

/** Per-axis delta of the user's current voice against this register. */
export function calendarTitleAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - calendarTitleRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function calendarTitleMatchScore(current: StyleVector): number {
  const deltas = calendarTitleAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function calendarTitleTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, calendarTitleRegister.target.formality),
    warmth: move(current.warmth, calendarTitleRegister.target.warmth),
    brevity: move(current.brevity, calendarTitleRegister.target.brevity),
    intensity: move(current.intensity, calendarTitleRegister.target.intensity),
    playfulness: move(current.playfulness, calendarTitleRegister.target.playfulness),
    precision: move(current.precision, calendarTitleRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const calendarTitleVocabularyHints: readonly string[] = ["sync:", "prep:", "deadline:", "hold:"];

/** Punctuation hints: shape rules this register follows. */
export const calendarTitlePunctuationHints: readonly string[] = ["no sentences", "prefix first", "no body"];

/** Avoid list: what this register never does. */
export const calendarTitleAvoidHints: readonly string[] = ["pleasantries", "emoji stacks", "full sentences"];

/** True when this register fits the given channel. */
export function calendarTitleFitsChannel(channel: string): boolean {
  return channel === calendarTitleRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function calendarTitleGuidance(current: StyleVector): string {
  const score = calendarTitleMatchScore(current);
  const gaps = calendarTitleAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${calendarTitleRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function calendarTitleDeviationBudget(): number {
  return Math.max(0.1, 1 - calendarTitleRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function calendarTitleAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = calendarTitleTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function calendarTitlePunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = calendarTitlePunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function calendarTitleVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = calendarTitleVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = calendarTitleAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, calendarTitleVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function calendarTitlePreview(current: StyleVector): string {
  const plan = calendarTitleAxisPlan(current, 0.5);
  if (plan.length === 0) return `${calendarTitleRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${calendarTitleRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function calendarTitleCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: calendarTitleRegister.id,
    name: calendarTitleRegister.name,
    channel: calendarTitleRegister.channel,
    adherence: calendarTitleRegister.adherence,
    target: calendarTitleRegister.target,
    vocabulary: calendarTitleVocabularyHints,
    punctuation: calendarTitlePunctuationHints,
    avoid: calendarTitleAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function calendarTitleCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(calendarTitleRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: calendarTitleRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function calendarTitleCoachingLine(current: StyleVector): string {
  const plan = calendarTitleAxisPlan(current, 0.5);
  if (plan.length === 0) return `${calendarTitleRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${calendarTitleRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function calendarTitleStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: calendarTitleRegister.adherence, deviationBudget: calendarTitleDeviationBudget(), channelLocked: calendarTitleRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const calendarTitleExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: calendarTitleTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.85,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function calendarTitleSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = calendarTitleRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (calendarTitleVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (calendarTitleAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function calendarTitleBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    calendarTitleRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function calendarTitleAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = calendarTitleAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= calendarTitleDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function calendarTitleChannelNote(): string {
  return `${calendarTitleRegister.name} binds to the '${calendarTitleRegister.channel}' channel at adherence ${calendarTitleRegister.adherence.toFixed(2)}.`;
}
