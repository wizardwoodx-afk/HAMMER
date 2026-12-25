import type { BehaviorEvent, WorkingStyleLens } from '../types';

/** Async Posture Lens: How comfortably work proceeds without live presence. */
export const asyncPostureLensId = 'async-posture';
export const asyncPostureLensName = "Async Posture Lens";
export const asyncPosturePostures: readonly string[] = ["async-native", "async-tolerant", "sync-dependent"];
export const asyncPostureEvidenceKinds: readonly string[] = ["message-sent", "reply-received", "meeting-join"];

/** Classify the posture from evidence events. */
export function asyncPostureClassify(events: readonly BehaviorEvent[], now: number): WorkingStyleLens {
  const kinds = new Set(asyncPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const sampleSize = evidence.length;
  if (sampleSize < 8) {
    return { id: asyncPostureLensId, name: "Async Posture Lens", description: "How comfortably work proceeds without live presence.", posture: "async-native", confidence: Math.min(0.3, sampleSize / 8 * 0.3), sampleSize, implication: "Async-native postures get written briefs over meetings; sync-dependent users get live check-ins proposed first." };
  }
  const score = asyncPostureEvidenceScore(evidence, now);
  const posture = asyncPosturePostureFor(score, sampleSize);
  const confidence = Math.min(1, 0.4 + sampleSize / 60);
  return { id: asyncPostureLensId, name: "Async Posture Lens", description: "How comfortably work proceeds without live presence.", posture, confidence, sampleSize, implication: asyncPostureImplication(posture) };
}

/** Evidence score 0..1: share of the dominant behavioral signature. */
export function asyncPostureEvidenceScore(evidence: readonly BehaviorEvent[], now: number): number {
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
export function asyncPosturePostureFor(score: number, sampleSize: number): string {
  const index = Math.min(asyncPosturePostures.length - 1, Math.floor(score * asyncPosturePostures.length));
  void sampleSize;
  return asyncPosturePostures[index] ?? asyncPosturePostures[0]!;
}

/** What the posture means for planning, per bucket. */
export function asyncPostureImplication(posture: string): string {
  return `${posture}: Async-native postures get written briefs over meetings; sync-dependent users get live check-ins proposed first.`;
}

/** Counterfactual: would one more week of evidence change the verdict? */
export function asyncPostureSettled(events: readonly BehaviorEvent[], now: number): boolean {
  const verdict = asyncPostureClassify(events, now);
  return verdict.confidence >= 0.75 && verdict.sampleSize >= 30;
}

/** Posture-to-planning table for dashboards. */
export function asyncPosturePostureTable(): Readonly<Record<string, string>> {
  return Object.fromEntries(asyncPosturePostures.map((p) => [p, asyncPostureImplication(p)]));
}

/** Posture trend across trailing windows: stable, moving, or split. */
export function asyncPostureTrend(events: readonly BehaviorEvent[], now: number, windowDays: number): { verdict: string; history: readonly string[] } {
  const windowMs = windowDays * 86_400_000;
  const history: string[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    history.push(asyncPostureClassify(slice, end).posture);
  }
  const unique = [...new Set(history)];
  const verdict = unique.length === 1 ? `stable: ${history[0]!}` : unique.length === 2 ? `split between ${unique.join(' and ')}` : 'moving across postures';
  return { verdict, history };
}

/** How close the current evidence is to a posture boundary. */
export function asyncPostureFlipRisk(events: readonly BehaviorEvent[], now: number): { risk: number; nearestBoundary: string | null } {
  const lens = asyncPostureClassify(events, now);
  const kinds = new Set(asyncPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const score = asyncPostureEvidenceScore(evidence, now);
  const bandSize = 1 / asyncPosturePostures.length;
  const position = score / bandSize;
  const index = asyncPosturePostures.indexOf(lens.posture);
  const distanceToLower = position - index;
  const distanceToUpper = (index + 1) - position;
  const distance = Math.min(distanceToLower, distanceToUpper);
  const risk = Math.max(0, Math.min(1, 1 - distance));
  return { risk, nearestBoundary: distance < 0.25 ? `near '${distanceToLower < distanceToUpper ? asyncPosturePostures[Math.max(0, index - 1)]! : asyncPosturePostures[Math.min(asyncPosturePostures.length - 1, index + 1)]!}'` : null };
}

/** Missing evidence kinds for this lens, for gap reports. */
export function asyncPostureEvidenceGaps(events: readonly BehaviorEvent[], now: number): readonly string[] {
  const windowStart = now - 21 * 86_400_000;
  return asyncPostureEvidenceKinds.filter((kind) => !events.some((e) => e.kind === kind && e.at >= windowStart));
}

/** Evidence reliability: sample count and spread quality in one score. */
export function asyncPostureReliability(events: readonly BehaviorEvent[], now: number): number {
  const lens = asyncPostureClassify(events, now);
  const volume = Math.min(1, lens.sampleSize / 40);
  return Math.max(0, Math.min(1, volume * 0.6 + lens.confidence * 0.4));
}

/** Contrast this lens's evidence score against another lens's score. */
export function asyncPostureCompare(otherLensId: string, otherScore: number, events: readonly BehaviorEvent[], now: number): { delta: number; verdict: string } {
  const kinds = new Set(asyncPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const mine = asyncPostureEvidenceScore(evidence, now);
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `asyncPostureLensId and ${otherLensId} read the evidence equally`
    : `asyncPostureLensId reads ${delta > 0 ? 'stronger' : 'weaker'} than ${otherLensId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}

/** Evidence volume per kind: the lens's raw material, counted. */
export function asyncPostureEvidenceVolume(events: readonly BehaviorEvent[], now: number): Readonly<Record<string, number>> {
  const windowStart = now - 21 * 86_400_000;
  const out: Record<string, number> = {};
  for (const kind of asyncPostureEvidenceKinds) {
    out[kind] = events.filter((e) => e.kind === kind && e.at >= windowStart).length;
  }
  return out;
}

/** Posture history over trailing windows, oldest first. */
export function asyncPosturePostureHistory(events: readonly BehaviorEvent[], now: number, windowDays: number): readonly { end: number; posture: string; confidence: number }[] {
  const windowMs = windowDays * 86_400_000;
  const out: { end: number; posture: string; confidence: number }[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    const verdict = asyncPostureClassify(slice, end);
    out.push({ end, posture: verdict.posture, confidence: verdict.confidence });
  }
  return out;
}

/** Share of the lens's evidence drawn from the most recent third of the window. */
export function asyncPostureFreshEvidenceShare(events: readonly BehaviorEvent[], now: number): number {
  const kinds = new Set(asyncPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  if (evidence.length === 0) return 0;
  const fresh = evidence.filter((e) => e.at >= now - 7 * 86_400_000).length;
  return fresh / evidence.length;
}

/** Example row for docs and dashboards. */
export const asyncPostureExample = {
  postures: asyncPosturePostures,
  evidence: asyncPostureEvidenceKinds,
  planning: "Async-native postures get written briefs over meetings; sync-dependent users get live check-ins proposed first.",
};
