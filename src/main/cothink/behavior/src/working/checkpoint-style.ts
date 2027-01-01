import type { BehaviorEvent, WorkingStyleLens } from '../types';

/** Checkpoint Style Lens: How the user likes progress checks to arrive. */
export const checkpointStyleLensId = 'checkpoint-style';
export const checkpointStyleLensName = "Checkpoint Style Lens";
export const checkpointStylePostures: readonly string[] = ["self-checkpoint", "scheduled-checkpoint", "event-checkpoint"];
export const checkpointStyleEvidenceKinds: readonly string[] = ["notification-response", "calendar-drift", "quick-capture"];

/** Classify the posture from evidence events. */
export function checkpointStyleClassify(events: readonly BehaviorEvent[], now: number): WorkingStyleLens {
  const kinds = new Set(checkpointStyleEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const sampleSize = evidence.length;
  if (sampleSize < 8) {
    return { id: checkpointStyleLensId, name: "Checkpoint Style Lens", description: "How the user likes progress checks to arrive.", posture: "self-checkpoint", confidence: Math.min(0.3, sampleSize / 8 * 0.3), sampleSize, implication: "Event-checkpoint users hate fixed reviews; scheduled users hate surprise check-ins." };
  }
  const score = checkpointStyleEvidenceScore(evidence, now);
  const posture = checkpointStylePostureFor(score, sampleSize);
  const confidence = Math.min(1, 0.4 + sampleSize / 60);
  return { id: checkpointStyleLensId, name: "Checkpoint Style Lens", description: "How the user likes progress checks to arrive.", posture, confidence, sampleSize, implication: checkpointStyleImplication(posture) };
}

/** Evidence score 0..1: share of the dominant behavioral signature. */
export function checkpointStyleEvidenceScore(evidence: readonly BehaviorEvent[], now: number): number {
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
export function checkpointStylePostureFor(score: number, sampleSize: number): string {
  const index = Math.min(checkpointStylePostures.length - 1, Math.floor(score * checkpointStylePostures.length));
  void sampleSize;
  return checkpointStylePostures[index] ?? checkpointStylePostures[0]!;
}

/** What the posture means for planning, per bucket. */
export function checkpointStyleImplication(posture: string): string {
  return `${posture}: Event-checkpoint users hate fixed reviews; scheduled users hate surprise check-ins.`;
}

/** Counterfactual: would one more week of evidence change the verdict? */
export function checkpointStyleSettled(events: readonly BehaviorEvent[], now: number): boolean {
  const verdict = checkpointStyleClassify(events, now);
  return verdict.confidence >= 0.75 && verdict.sampleSize >= 30;
}

/** Posture-to-planning table for dashboards. */
export function checkpointStylePostureTable(): Readonly<Record<string, string>> {
  return Object.fromEntries(checkpointStylePostures.map((p) => [p, checkpointStyleImplication(p)]));
}

/** Posture trend across trailing windows: stable, moving, or split. */
export function checkpointStyleTrend(events: readonly BehaviorEvent[], now: number, windowDays: number): { verdict: string; history: readonly string[] } {
  const windowMs = windowDays * 86_400_000;
  const history: string[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    history.push(checkpointStyleClassify(slice, end).posture);
  }
  const unique = [...new Set(history)];
  const verdict = unique.length === 1 ? `stable: ${history[0]!}` : unique.length === 2 ? `split between ${unique.join(' and ')}` : 'moving across postures';
  return { verdict, history };
}

/** How close the current evidence is to a posture boundary. */
export function checkpointStyleFlipRisk(events: readonly BehaviorEvent[], now: number): { risk: number; nearestBoundary: string | null } {
  const lens = checkpointStyleClassify(events, now);
  const kinds = new Set(checkpointStyleEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const score = checkpointStyleEvidenceScore(evidence, now);
  const bandSize = 1 / checkpointStylePostures.length;
  const position = score / bandSize;
  const index = checkpointStylePostures.indexOf(lens.posture);
  const distanceToLower = position - index;
  const distanceToUpper = (index + 1) - position;
  const distance = Math.min(distanceToLower, distanceToUpper);
  const risk = Math.max(0, Math.min(1, 1 - distance));
  return { risk, nearestBoundary: distance < 0.25 ? `near '${distanceToLower < distanceToUpper ? checkpointStylePostures[Math.max(0, index - 1)]! : checkpointStylePostures[Math.min(checkpointStylePostures.length - 1, index + 1)]!}'` : null };
}

/** Missing evidence kinds for this lens, for gap reports. */
export function checkpointStyleEvidenceGaps(events: readonly BehaviorEvent[], now: number): readonly string[] {
  const windowStart = now - 21 * 86_400_000;
  return checkpointStyleEvidenceKinds.filter((kind) => !events.some((e) => e.kind === kind && e.at >= windowStart));
}

/** Evidence reliability: sample count and spread quality in one score. */
export function checkpointStyleReliability(events: readonly BehaviorEvent[], now: number): number {
  const lens = checkpointStyleClassify(events, now);
  const volume = Math.min(1, lens.sampleSize / 40);
  return Math.max(0, Math.min(1, volume * 0.6 + lens.confidence * 0.4));
}

/** Contrast this lens's evidence score against another lens's score. */
export function checkpointStyleCompare(otherLensId: string, otherScore: number, events: readonly BehaviorEvent[], now: number): { delta: number; verdict: string } {
  const kinds = new Set(checkpointStyleEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const mine = checkpointStyleEvidenceScore(evidence, now);
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `checkpointStyleLensId and ${otherLensId} read the evidence equally`
    : `checkpointStyleLensId reads ${delta > 0 ? 'stronger' : 'weaker'} than ${otherLensId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}

/** Evidence volume per kind: the lens's raw material, counted. */
export function checkpointStyleEvidenceVolume(events: readonly BehaviorEvent[], now: number): Readonly<Record<string, number>> {
  const windowStart = now - 21 * 86_400_000;
  const out: Record<string, number> = {};
  for (const kind of checkpointStyleEvidenceKinds) {
    out[kind] = events.filter((e) => e.kind === kind && e.at >= windowStart).length;
  }
  return out;
}

/** Posture history over trailing windows, oldest first. */
export function checkpointStylePostureHistory(events: readonly BehaviorEvent[], now: number, windowDays: number): readonly { end: number; posture: string; confidence: number }[] {
  const windowMs = windowDays * 86_400_000;
  const out: { end: number; posture: string; confidence: number }[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    const verdict = checkpointStyleClassify(slice, end);
    out.push({ end, posture: verdict.posture, confidence: verdict.confidence });
  }
  return out;
}

/** Share of the lens's evidence drawn from the most recent third of the window. */
export function checkpointStyleFreshEvidenceShare(events: readonly BehaviorEvent[], now: number): number {
  const kinds = new Set(checkpointStyleEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  if (evidence.length === 0) return 0;
  const fresh = evidence.filter((e) => e.at >= now - 7 * 86_400_000).length;
  return fresh / evidence.length;
}

/** Example row for docs and dashboards. */
export const checkpointStyleExample = {
  postures: checkpointStylePostures,
  evidence: checkpointStyleEvidenceKinds,
  planning: "Event-checkpoint users hate fixed reviews; scheduled users hate surprise check-ins.",
};
