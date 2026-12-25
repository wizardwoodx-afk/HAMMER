import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Exec Brief Register: The five-line brief: headline, so-what, ask — nothing else survives. */
export const execBriefRegisterRegister: StyleRegister = {
  id: 'exec-brief-register',
  name: "Exec Brief Register",
  description: "The five-line brief: headline, so-what, ask — nothing else survives.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.8, warmth: 0.45, brevity: 0.85, intensity: 0.4, playfulness: 0.05, precision: 0.8 },
  adherence: 0.9,
};

/** Per-axis delta of the user's current voice against this register. */
export function execBriefRegisterAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - execBriefRegisterRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function execBriefRegisterMatchScore(current: StyleVector): number {
  const deltas = execBriefRegisterAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function execBriefRegisterTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, execBriefRegisterRegister.target.formality),
    warmth: move(current.warmth, execBriefRegisterRegister.target.warmth),
    brevity: move(current.brevity, execBriefRegisterRegister.target.brevity),
    intensity: move(current.intensity, execBriefRegisterRegister.target.intensity),
    playfulness: move(current.playfulness, execBriefRegisterRegister.target.playfulness),
    precision: move(current.precision, execBriefRegisterRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const execBriefRegisterVocabularyHints: readonly string[] = ["headline:", "so what:", "the ask:", "risk:"];

/** Punctuation hints: shape rules this register follows. */
export const execBriefRegisterPunctuationHints: readonly string[] = ["five lines max", "bold the headline"];

/** Avoid list: what this register never does. */
export const execBriefRegisterAvoidHints: readonly string[] = ["narrative preamble", "jargon", "hedged numbers"];

/** True when this register fits the given channel. */
export function execBriefRegisterFitsChannel(channel: string): boolean {
  return channel === execBriefRegisterRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function execBriefRegisterGuidance(current: StyleVector): string {
  const score = execBriefRegisterMatchScore(current);
  const gaps = execBriefRegisterAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${execBriefRegisterRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function execBriefRegisterDeviationBudget(): number {
  return Math.max(0.1, 1 - execBriefRegisterRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function execBriefRegisterAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = execBriefRegisterTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function execBriefRegisterPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = execBriefRegisterPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function execBriefRegisterVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = execBriefRegisterVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = execBriefRegisterAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, execBriefRegisterVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function execBriefRegisterPreview(current: StyleVector): string {
  const plan = execBriefRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${execBriefRegisterRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${execBriefRegisterRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function execBriefRegisterCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: execBriefRegisterRegister.id,
    name: execBriefRegisterRegister.name,
    channel: execBriefRegisterRegister.channel,
    adherence: execBriefRegisterRegister.adherence,
    target: execBriefRegisterRegister.target,
    vocabulary: execBriefRegisterVocabularyHints,
    punctuation: execBriefRegisterPunctuationHints,
    avoid: execBriefRegisterAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function execBriefRegisterCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(execBriefRegisterRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: execBriefRegisterRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function execBriefRegisterCoachingLine(current: StyleVector): string {
  const plan = execBriefRegisterAxisPlan(current, 0.5);
  if (plan.length === 0) return `${execBriefRegisterRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${execBriefRegisterRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function execBriefRegisterStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: execBriefRegisterRegister.adherence, deviationBudget: execBriefRegisterDeviationBudget(), channelLocked: execBriefRegisterRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const execBriefRegisterExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: execBriefRegisterTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.9,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function execBriefRegisterSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = execBriefRegisterRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (execBriefRegisterVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (execBriefRegisterAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function execBriefRegisterBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    execBriefRegisterRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function execBriefRegisterAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = execBriefRegisterAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= execBriefRegisterDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function execBriefRegisterChannelNote(): string {
  return `${execBriefRegisterRegister.name} binds to the '${execBriefRegisterRegister.channel}' channel at adherence ${execBriefRegisterRegister.adherence.toFixed(2)}.`;
}
