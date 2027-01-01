import type { BehaviorEvent, WorkingStyleLens } from '../types';

/** Commitment Load Lens: How much promised work is riding on the calendar right now. */
export const commitmentLoadLensId = 'commitment-load';
export const commitmentLoadLensName = "Commitment Load Lens";
export const commitmentLoadPostures: readonly string[] = ["overloaded", "balanced", "undercommitted"];
export const commitmentLoadEvidenceKinds: readonly string[] = ["calendar-move", "meeting-join", "task-switch"];

/** Classify the posture from evidence events. */
export function commitmentLoadClassify(events: readonly BehaviorEvent[], now: number): WorkingStyleLens {
  const kinds = new Set(commitmentLoadEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const sampleSize = evidence.length;
  if (sampleSize < 8) {
    return { id: commitmentLoadLensId, name: "Commitment Load Lens", description: "How much promised work is riding on the calendar right now.", posture: "overloaded", confidence: Math.min(0.3, sampleSize / 8 * 0.3), sampleSize, implication: "Overloaded postures get declines drafted for them before they ask; undercommitted postures get stretch suggestions." };
  }
  const score = commitmentLoadEvidenceScore(evidence, now);
  const posture = commitmentLoadPostureFor(score, sampleSize);
  const confidence = Math.min(1, 0.4 + sampleSize / 60);
  return { id: commitmentLoadLensId, name: "Commitment Load Lens", description: "How much promised work is riding on the calendar right now.", posture, confidence, sampleSize, implication: commitmentLoadImplication(posture) };
}

/** Evidence score 0..1: share of the dominant behavioral signature. */
export function commitmentLoadEvidenceScore(evidence: readonly BehaviorEvent[], now: number): number {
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
export function commitmentLoadPostureFor(score: number, sampleSize: number): string {
  const index = Math.min(commitmentLoadPostures.length - 1, Math.floor(score * commitmentLoadPostures.length));
  void sampleSize;
  return commitmentLoadPostures[index] ?? commitmentLoadPostures[0]!;
}

/** What the posture means for planning, per bucket. */
export function commitmentLoadImplication(posture: string): string {
  return `${posture}: Overloaded postures get declines drafted for them before they ask; undercommitted postures get stretch suggestions.`;
}

/** Counterfactual: would one more week of evidence change the verdict? */
export function commitmentLoadSettled(events: readonly BehaviorEvent[], now: number): boolean {
  const verdict = commitmentLoadClassify(events, now);
  return verdict.confidence >= 0.75 && verdict.sampleSize >= 30;
}

/** Posture-to-planning table for dashboards. */
export function commitmentLoadPostureTable(): Readonly<Record<string, string>> {
  return Object.fromEntries(commitmentLoadPostures.map((p) => [p, commitmentLoadImplication(p)]));
}

/** Posture trend across trailing windows: stable, moving, or split. */
export function commitmentLoadTrend(events: readonly BehaviorEvent[], now: number, windowDays: number): { verdict: string; history: readonly string[] } {
  const windowMs = windowDays * 86_400_000;
  const history: string[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    history.push(commitmentLoadClassify(slice, end).posture);
  }
  const unique = [...new Set(history)];
  const verdict = unique.length === 1 ? `stable: ${history[0]!}` : unique.length === 2 ? `split between ${unique.join(' and ')}` : 'moving across postures';
  return { verdict, history };
}

/** How close the current evidence is to a posture boundary. */
export function commitmentLoadFlipRisk(events: readonly BehaviorEvent[], now: number): { risk: number; nearestBoundary: string | null } {
  const lens = commitmentLoadClassify(events, now);
  const kinds = new Set(commitmentLoadEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const score = commitmentLoadEvidenceScore(evidence, now);
  const bandSize = 1 / commitmentLoadPostures.length;
  const position = score / bandSize;
  const index = commitmentLoadPostures.indexOf(lens.posture);
  const distanceToLower = position - index;
  const distanceToUpper = (index + 1) - position;
  const distance = Math.min(distanceToLower, distanceToUpper);
  const risk = Math.max(0, Math.min(1, 1 - distance));
  return { risk, nearestBoundary: distance < 0.25 ? `near '${distanceToLower < distanceToUpper ? commitmentLoadPostures[Math.max(0, index - 1)]! : commitmentLoadPostures[Math.min(commitmentLoadPostures.length - 1, index + 1)]!}'` : null };
}

/** Missing evidence kinds for this lens, for gap reports. */
export function commitmentLoadEvidenceGaps(events: readonly BehaviorEvent[], now: number): readonly string[] {
  const windowStart = now - 21 * 86_400_000;
  return commitmentLoadEvidenceKinds.filter((kind) => !events.some((e) => e.kind === kind && e.at >= windowStart));
}

/** Evidence reliability: sample count and spread quality in one score. */
export function commitmentLoadReliability(events: readonly BehaviorEvent[], now: number): number {
  const lens = commitmentLoadClassify(events, now);
  const volume = Math.min(1, lens.sampleSize / 40);
  return Math.max(0, Math.min(1, volume * 0.6 + lens.confidence * 0.4));
}

/** Contrast this lens's evidence score against another lens's score. */
export function commitmentLoadCompare(otherLensId: string, otherScore: number, events: readonly BehaviorEvent[], now: number): { delta: number; verdict: string } {
  const kinds = new Set(commitmentLoadEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const mine = commitmentLoadEvidenceScore(evidence, now);
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `commitmentLoadLensId and ${otherLensId} read the evidence equally`
    : `commitmentLoadLensId reads ${delta > 0 ? 'stronger' : 'weaker'} than ${otherLensId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}

/** Evidence volume per kind: the lens's raw material, counted. */
export function commitmentLoadEvidenceVolume(events: readonly BehaviorEvent[], now: number): Readonly<Record<string, number>> {
  const windowStart = now - 21 * 86_400_000;
  const out: Record<string, number> = {};
  for (const kind of commitmentLoadEvidenceKinds) {
    out[kind] = events.filter((e) => e.kind === kind && e.at >= windowStart).length;
  }
  return out;
}

/** Posture history over trailing windows, oldest first. */
export function commitmentLoadPostureHistory(events: readonly BehaviorEvent[], now: number, windowDays: number): readonly { end: number; posture: string; confidence: number }[] {
  const windowMs = windowDays * 86_400_000;
  const out: { end: number; posture: string; confidence: number }[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    const verdict = commitmentLoadClassify(slice, end);
    out.push({ end, posture: verdict.posture, confidence: verdict.confidence });
  }
  return out;
}

/** Share of the lens's evidence drawn from the most recent third of the window. */
export function commitmentLoadFreshEvidenceShare(events: readonly BehaviorEvent[], now: number): number {
  const kinds = new Set(commitmentLoadEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  if (evidence.length === 0) return 0;
  const fresh = evidence.filter((e) => e.at >= now - 7 * 86_400_000).length;
  return fresh / evidence.length;
}

/** Example row for docs and dashboards. */
export const commitmentLoadExample = {
  postures: commitmentLoadPostures,
  evidence: commitmentLoadEvidenceKinds,
  planning: "Overloaded postures get declines drafted for them before they ask; undercommitted postures get stretch suggestions.",
};
