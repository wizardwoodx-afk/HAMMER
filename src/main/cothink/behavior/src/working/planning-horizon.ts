import type { BehaviorEvent, WorkingStyleLens } from '../types';

/** Planning Horizon Lens: How far ahead the user naturally plans. */
export const planningHorizonLensId = 'planning-horizon';
export const planningHorizonLensName = "Planning Horizon Lens";
export const planningHorizonPostures: readonly string[] = ["long-horizon", "week-scoper", "day-reactive"];
export const planningHorizonEvidenceKinds: readonly string[] = ["calendar-move", "quick-capture", "session-rhythm"];

/** Classify the posture from evidence events. */
export function planningHorizonClassify(events: readonly BehaviorEvent[], now: number): WorkingStyleLens {
  const kinds = new Set(planningHorizonEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const sampleSize = evidence.length;
  if (sampleSize < 8) {
    return { id: planningHorizonLensId, name: "Planning Horizon Lens", description: "How far ahead the user naturally plans.", posture: "long-horizon", confidence: Math.min(0.3, sampleSize / 8 * 0.3), sampleSize, implication: "Day-reactive users get tomorrow-shaped runways; long-horizon users get quarter ladders." };
  }
  const score = planningHorizonEvidenceScore(evidence, now);
  const posture = planningHorizonPostureFor(score, sampleSize);
  const confidence = Math.min(1, 0.4 + sampleSize / 60);
  return { id: planningHorizonLensId, name: "Planning Horizon Lens", description: "How far ahead the user naturally plans.", posture, confidence, sampleSize, implication: planningHorizonImplication(posture) };
}

/** Evidence score 0..1: share of the dominant behavioral signature. */
export function planningHorizonEvidenceScore(evidence: readonly BehaviorEvent[], now: number): number {
  if (evidence.length === 0) return 0;
  const durations = evidence.map((e) => e.durationMs ?? 0);
  const totalDuration = durations.reduce((s, v) => s + v, 0);
  const avgDuration = totalDuration / evidence.length;
  const spread = Math.sqrt(durations.reduce((s, v) => s + (v - avgDuration) * (v - avgDuration), 0) / evidence.length);
  const consistency = avgDuration === 0 ? 0.5 : Math.max(0, Math.min(1, 1 - spread / Math.max(1, avgDuration)));
  const recency = evidence.filter((e) => e.at >= now - 7 * 86_400_000).length / evidence.length;
  return Math.max(0, Math.min(1, consistency * 0.6 + recency * 0.4));
}

/** Map the evidence score to a posture bucket. */
export function planningHorizonPostureFor(score: number, sampleSize: number): string {
  const index = Math.min(planningHorizonPostures.length - 1, Math.floor(score * planningHorizonPostures.length));
  void sampleSize;
  return planningHorizonPostures[index] ?? planningHorizonPostures[0]!;
}

/** What the posture means for planning, per bucket. */
export function planningHorizonImplication(posture: string): string {
  return `${posture}: Day-reactive users get tomorrow-shaped runways; long-horizon users get quarter ladders.`;
}

/** Counterfactual: would one more week of evidence change the verdict? */
export function planningHorizonSettled(events: readonly BehaviorEvent[], now: number): boolean {
  const verdict = planningHorizonClassify(events, now);
  return verdict.confidence >= 0.75 && verdict.sampleSize >= 30;
}

/** Posture-to-planning table for dashboards. */
export function planningHorizonPostureTable(): Readonly<Record<string, string>> {
  return Object.fromEntries(planningHorizonPostures.map((p) => [p, planningHorizonImplication(p)]));
}

/** Posture trend across trailing windows: stable, moving, or split. */
export function planningHorizonTrend(events: readonly BehaviorEvent[], now: number, windowDays: number): { verdict: string; history: readonly string[] } {
  const windowMs = windowDays * 86_400_000;
  const history: string[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    history.push(planningHorizonClassify(slice, end).posture);
  }
  const unique = [...new Set(history)];
  const verdict = unique.length === 1 ? `stable: ${history[0]!}` : unique.length === 2 ? `split between ${unique.join(' and ')}` : 'moving across postures';
  return { verdict, history };
}

/** How close the current evidence is to a posture boundary. */
export function planningHorizonFlipRisk(events: readonly BehaviorEvent[], now: number): { risk: number; nearestBoundary: string | null } {
  const lens = planningHorizonClassify(events, now);
  const kinds = new Set(planningHorizonEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const score = planningHorizonEvidenceScore(evidence, now);
  const bandSize = 1 / planningHorizonPostures.length;
  const position = score / bandSize;
  const index = planningHorizonPostures.indexOf(lens.posture);
  const distanceToLower = position - index;
  const distanceToUpper = (index + 1) - position;
  const distance = Math.min(distanceToLower, distanceToUpper);
  const risk = Math.max(0, Math.min(1, 1 - distance));
  return { risk, nearestBoundary: distance < 0.25 ? `near '${distanceToLower < distanceToUpper ? planningHorizonPostures[Math.max(0, index - 1)]! : planningHorizonPostures[Math.min(planningHorizonPostures.length - 1, index + 1)]!}'` : null };
}

/** Missing evidence kinds for this lens, for gap reports. */
export function planningHorizonEvidenceGaps(events: readonly BehaviorEvent[], now: number): readonly string[] {
  const windowStart = now - 21 * 86_400_000;
  return planningHorizonEvidenceKinds.filter((kind) => !events.some((e) => e.kind === kind && e.at >= windowStart));
}

/** Evidence reliability: sample count and spread quality in one score. */
export function planningHorizonReliability(events: readonly BehaviorEvent[], now: number): number {
  const lens = planningHorizonClassify(events, now);
  const volume = Math.min(1, lens.sampleSize / 40);
  return Math.max(0, Math.min(1, volume * 0.6 + lens.confidence * 0.4));
}

/** Contrast this lens's evidence score against another lens's score. */
export function planningHorizonCompare(otherLensId: string, otherScore: number, events: readonly BehaviorEvent[], now: number): { delta: number; verdict: string } {
  const kinds = new Set(planningHorizonEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const mine = planningHorizonEvidenceScore(evidence, now);
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `planningHorizonLensId and ${otherLensId} read the evidence equally`
    : `planningHorizonLensId reads ${delta > 0 ? 'stronger' : 'weaker'} than ${otherLensId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}

/** Evidence volume per kind: the lens's raw material, counted. */
export function planningHorizonEvidenceVolume(events: readonly BehaviorEvent[], now: number): Readonly<Record<string, number>> {
  const windowStart = now - 21 * 86_400_000;
  const out: Record<string, number> = {};
  for (const kind of planningHorizonEvidenceKinds) {
    out[kind] = events.filter((e) => e.kind === kind && e.at >= windowStart).length;
  }
  return out;
}

/** Posture history over trailing windows, oldest first. */
export function planningHorizonPostureHistory(events: readonly BehaviorEvent[], now: number, windowDays: number): readonly { end: number; posture: string; confidence: number }[] {
  const windowMs = windowDays * 86_400_000;
  const out: { end: number; posture: string; confidence: number }[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    const verdict = planningHorizonClassify(slice, end);
    out.push({ end, posture: verdict.posture, confidence: verdict.confidence });
  }
  return out;
}

/** Share of the lens's evidence drawn from the most recent third of the window. */
export function planningHorizonFreshEvidenceShare(events: readonly BehaviorEvent[], now: number): number {
  const kinds = new Set(planningHorizonEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  if (evidence.length === 0) return 0;
  const fresh = evidence.filter((e) => e.at >= now - 7 * 86_400_000).length;
  return fresh / evidence.length;
}

/** Example row for docs and dashboards. */
export const planningHorizonExample = {
  postures: planningHorizonPostures,
  evidence: planningHorizonEvidenceKinds,
  planning: "Day-reactive users get tomorrow-shaped runways; long-horizon users get quarter ladders.",
};
