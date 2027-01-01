import type { BehaviorChannelValue, StyleRegister, StyleVector } from '../types';

/** Email Formal Register: The work-email voice: structured, courteous, precise. */
export const emailFormalRegister: StyleRegister = {
  id: 'email-formal',
  name: "Email Formal Register",
  description: "The work-email voice: structured, courteous, precise.",
  channel: 'email' as BehaviorChannelValue,
  target: { formality: 0.85, warmth: 0.55, brevity: 0.45, intensity: 0.35, playfulness: 0.15, precision: 0.75 },
  adherence: 0.8,
};

/** Per-axis delta of the user's current voice against this register. */
export function emailFormalAxisDeltas(current: StyleVector): readonly { axis: keyof StyleVector; delta: number }[] {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes.map((axis) => ({ axis, delta: current[axis] - emailFormalRegister.target[axis] }));
}

/** 0..1 match score of the user's voice against this register. */
export function emailFormalMatchScore(current: StyleVector): number {
  const deltas = emailFormalAxisDeltas(current);
  const penalty = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Tune a draft vector toward this register by a bounded learning rate. */
export function emailFormalTuneToward(current: StyleVector, rate: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, rate));
  const move = (v: number, t: number) => v + (t - v) * bounded;
  return {
    formality: move(current.formality, emailFormalRegister.target.formality),
    warmth: move(current.warmth, emailFormalRegister.target.warmth),
    brevity: move(current.brevity, emailFormalRegister.target.brevity),
    intensity: move(current.intensity, emailFormalRegister.target.intensity),
    playfulness: move(current.playfulness, emailFormalRegister.target.playfulness),
    precision: move(current.precision, emailFormalRegister.target.precision),
  };
}

/** Vocabulary hints: phrases this register reaches for. */
export const emailFormalVocabularyHints: readonly string[] = ["please find attached", "following up regarding", "as discussed", "at your convenience"];

/** Punctuation hints: shape rules this register follows. */
export const emailFormalPunctuationHints: readonly string[] = ["complete sentences", "no exclamation stacking", "sign-off always"];

/** Avoid list: what this register never does. */
export const emailFormalAvoidHints: readonly string[] = ["emoji", "slang", "ellipsis trails"];

/** True when this register fits the given channel. */
export function emailFormalFitsChannel(channel: string): boolean {
  return channel === emailFormalRegister.channel;
}

/** Composite guidance for draft composers, as one prose block. */
export function emailFormalGuidance(current: StyleVector): string {
  const score = emailFormalMatchScore(current);
  const gaps = emailFormalAxisDeltas(current).filter((d) => Math.abs(d.delta) > 0.25).map((d) => d.axis);
  const gapNote = gaps.length === 0 ? 'voice already sits inside this register' : 'voice drifts on: ' + gaps.join(', ');
  return `${emailFormalRegister.name}: match ${(score * 100).toFixed(0)}% — ${gapNote}.`;
}

/** Deviation budget: how far a draft may sit from target before warning. */
export function emailFormalDeviationBudget(): number {
  return Math.max(0.1, 1 - emailFormalRegister.adherence);
}

/** Ordered correction plan: axes to move, direction, and step size. */
export function emailFormalAxisPlan(current: StyleVector, rate: number): readonly { axis: keyof StyleVector; from: number; to: number; step: number }[] {
  const bounded = Math.max(0, Math.min(1, rate));
  const tuned = emailFormalTuneToward(current, bounded);
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  return axes
    .map((axis) => ({ axis, from: current[axis], to: tuned[axis], step: Math.abs(tuned[axis] - current[axis]) }))
    .filter((p) => p.step > 0.01)
    .sort((a, b) => b.step - a.step);
}

/** Alignment of observed punctuation habits with this register's hints. */
export function emailFormalPunctuationAlignment(punctuation: { exclaimRate: number; emojiRate: number; questionRate: number }): number {
  const hints = emailFormalPunctuationHints.join(' ').toLowerCase();
  const bansEmoji = hints.includes('no emoji') || hints.includes('emoji stacks');
  const bansExclaim = hints.includes('no exclamation');
  const penalty = (bansEmoji ? punctuation.emojiRate : 0) + (bansExclaim ? Math.max(0, punctuation.exclaimRate - 0.1) : 0);
  return Math.max(0, Math.min(1, 1 - penalty * 2));
}

/** Share of register hint phrases present in a draft. */
export function emailFormalVocabularyAlignment(text: string): number {
  const lower = text.toLowerCase();
  const hits = emailFormalVocabularyHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const avoidHits = emailFormalAvoidHints.filter((hint) => lower.includes(hint.toLowerCase())).length;
  const raw = hits / Math.max(1, emailFormalVocabularyHints.length) - avoidHits * 0.15;
  return Math.max(0, Math.min(1, raw));
}

/** Human preview of what tuning toward this register would change. */
export function emailFormalPreview(current: StyleVector): string {
  const plan = emailFormalAxisPlan(current, 0.5);
  if (plan.length === 0) return `${emailFormalRegister.name}: voice already matches; no changes queued.`;
  const moves = plan.map((p) => `${p.axis} ${p.from.toFixed(2)}->${p.to.toFixed(2)}`).join(', ');
  return `${emailFormalRegister.name}: ${moves}.`;
}

/** Full register card for config surfaces. */
export function emailFormalCard(): Readonly<Record<string, string | number | readonly string[] | StyleVector>> {
  return {
    id: emailFormalRegister.id,
    name: emailFormalRegister.name,
    channel: emailFormalRegister.channel,
    adherence: emailFormalRegister.adherence,
    target: emailFormalRegister.target,
    vocabulary: emailFormalVocabularyHints,
    punctuation: emailFormalPunctuationHints,
    avoid: emailFormalAvoidHints,
  };
}

/** Compare this register's target with another register's target. */
export function emailFormalCompare(other: StyleRegister): { distance: number; sharedChannel: boolean } {
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const distance = axes.reduce((sum, axis) => sum + Math.abs(emailFormalRegister.target[axis] - other.target[axis]), 0) / axes.length;
  return { distance, sharedChannel: emailFormalRegister.channel === other.channel };
}

/** Coaching line: the single highest-impact axis move for this register. */
export function emailFormalCoachingLine(current: StyleVector): string {
  const plan = emailFormalAxisPlan(current, 0.5);
  if (plan.length === 0) return `${emailFormalRegister.name}: nothing to coach.`;
  const top = plan[0]!;
  return `${emailFormalRegister.name}: move ${top.axis} first (${top.from.toFixed(2)} -> ${top.to.toFixed(2)}).`;
}

/** Strictness row: adherence, deviation budget, and channel lock together. */
export function emailFormalStrictness(): { adherence: number; deviationBudget: number; channelLocked: string } {
  return { adherence: emailFormalRegister.adherence, deviationBudget: emailFormalDeviationBudget(), channelLocked: emailFormalRegister.channel };
}

/** Worked example: what tuning looks like from a neutral voice. */
export const emailFormalExample = {
  neutral: { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 } as StyleVector,
  halfTuned: emailFormalTuneToward({ formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 }, 0.5),
  adherence: 0.8,
};

/** Register self-check: target axes inside 0..1 and hints non-empty. */
export function emailFormalSanityCheck(): { verdict: 'sound' | 'suspect'; issues: readonly string[] } {
  const issues: string[] = [];
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  for (const axis of axes) {
    const v = emailFormalRegister.target[axis];
    if (v < 0 || v > 1) issues.push(`target ${axis} outside 0..1 (${v})`);
  }
  if (emailFormalVocabularyHints.length === 0) issues.push('vocabulary hints empty: the register has no positive voice');
  if (emailFormalAvoidHints.length === 0) issues.push('avoid list empty: the register has no guardrails');
  return { verdict: issues.length === 0 ? 'sound' : 'suspect', issues };
}

/** Blend this register's target with another at a bounded weight. */
export function emailFormalBlendTargets(other: StyleRegister, weight: number): StyleVector {
  const bounded = Math.max(0, Math.min(1, weight));
  const axes: (keyof StyleVector)[] = ['formality', 'warmth', 'brevity', 'intensity', 'playfulness', 'precision'];
  const blend = (axis: keyof StyleVector): number =>
    emailFormalRegister.target[axis] * (1 - bounded) + other.target[axis] * bounded;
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
export function emailFormalAdherenceVerdict(current: StyleVector): { withinBudget: boolean; worstAxis: keyof StyleVector; worstDelta: number } {
  const deltas = emailFormalAxisDeltas(current);
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const totalDrift = deltas.reduce((sum, d) => sum + Math.abs(d.delta), 0) / deltas.length;
  return { withinBudget: totalDrift <= emailFormalDeviationBudget(), worstAxis: worst.axis, worstDelta: worst.delta };
}

/** One-line channel note for routing and config surfaces. */
export function emailFormalChannelNote(): string {
  return `${emailFormalRegister.name} binds to the '${emailFormalRegister.channel}' channel at adherence ${emailFormalRegister.adherence.toFixed(2)}.`;
}
