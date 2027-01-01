import type { BehaviorEvent, WorkingStyleLens } from '../types';

/** Notification Posture Lens: How the user treats incoming pings. */
export const notificationPostureLensId = 'notification-posture';
export const notificationPostureLensName = "Notification Posture Lens";
export const notificationPosturePostures: readonly string[] = ["batch-reader", "instant-responder", "dark-mode"];
export const notificationPostureEvidenceKinds: readonly string[] = ["notification-response", "ping-response"];

/** Classify the posture from evidence events. */
export function notificationPostureClassify(events: readonly BehaviorEvent[], now: number): WorkingStyleLens {
  const kinds = new Set(notificationPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const sampleSize = evidence.length;
  if (sampleSize < 8) {
    return { id: notificationPostureLensId, name: "Notification Posture Lens", description: "How the user treats incoming pings.", posture: "batch-reader", confidence: Math.min(0.3, sampleSize / 8 * 0.3), sampleSize, implication: "Dark-mode users never get real-time interruptions; batch-readers get scheduled digests." };
  }
  const score = notificationPostureEvidenceScore(evidence, now);
  const posture = notificationPosturePostureFor(score, sampleSize);
  const confidence = Math.min(1, 0.4 + sampleSize / 60);
  return { id: notificationPostureLensId, name: "Notification Posture Lens", description: "How the user treats incoming pings.", posture, confidence, sampleSize, implication: notificationPostureImplication(posture) };
}

/** Evidence score 0..1: share of the dominant behavioral signature. */
export function notificationPostureEvidenceScore(evidence: readonly BehaviorEvent[], now: number): number {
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
export function notificationPosturePostureFor(score: number, sampleSize: number): string {
  const index = Math.min(notificationPosturePostures.length - 1, Math.floor(score * notificationPosturePostures.length));
  void sampleSize;
  return notificationPosturePostures[index] ?? notificationPosturePostures[0]!;
}

/** What the posture means for planning, per bucket. */
export function notificationPostureImplication(posture: string): string {
  return `${posture}: Dark-mode users never get real-time interruptions; batch-readers get scheduled digests.`;
}

/** Counterfactual: would one more week of evidence change the verdict? */
export function notificationPostureSettled(events: readonly BehaviorEvent[], now: number): boolean {
  const verdict = notificationPostureClassify(events, now);
  return verdict.confidence >= 0.75 && verdict.sampleSize >= 30;
}

/** Posture-to-planning table for dashboards. */
export function notificationPosturePostureTable(): Readonly<Record<string, string>> {
  return Object.fromEntries(notificationPosturePostures.map((p) => [p, notificationPostureImplication(p)]));
}

/** Posture trend across trailing windows: stable, moving, or split. */
export function notificationPostureTrend(events: readonly BehaviorEvent[], now: number, windowDays: number): { verdict: string; history: readonly string[] } {
  const windowMs = windowDays * 86_400_000;
  const history: string[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    history.push(notificationPostureClassify(slice, end).posture);
  }
  const unique = [...new Set(history)];
  const verdict = unique.length === 1 ? `stable: ${history[0]!}` : unique.length === 2 ? `split between ${unique.join(' and ')}` : 'moving across postures';
  return { verdict, history };
}

/** How close the current evidence is to a posture boundary. */
export function notificationPostureFlipRisk(events: readonly BehaviorEvent[], now: number): { risk: number; nearestBoundary: string | null } {
  const lens = notificationPostureClassify(events, now);
  const kinds = new Set(notificationPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const score = notificationPostureEvidenceScore(evidence, now);
  const bandSize = 1 / notificationPosturePostures.length;
  const position = score / bandSize;
  const index = notificationPosturePostures.indexOf(lens.posture);
  const distanceToLower = position - index;
  const distanceToUpper = (index + 1) - position;
  const distance = Math.min(distanceToLower, distanceToUpper);
  const risk = Math.max(0, Math.min(1, 1 - distance));
  return { risk, nearestBoundary: distance < 0.25 ? `near '${distanceToLower < distanceToUpper ? notificationPosturePostures[Math.max(0, index - 1)]! : notificationPosturePostures[Math.min(notificationPosturePostures.length - 1, index + 1)]!}'` : null };
}

/** Missing evidence kinds for this lens, for gap reports. */
export function notificationPostureEvidenceGaps(events: readonly BehaviorEvent[], now: number): readonly string[] {
  const windowStart = now - 21 * 86_400_000;
  return notificationPostureEvidenceKinds.filter((kind) => !events.some((e) => e.kind === kind && e.at >= windowStart));
}

/** Evidence reliability: sample count and spread quality in one score. */
export function notificationPostureReliability(events: readonly BehaviorEvent[], now: number): number {
  const lens = notificationPostureClassify(events, now);
  const volume = Math.min(1, lens.sampleSize / 40);
  return Math.max(0, Math.min(1, volume * 0.6 + lens.confidence * 0.4));
}

/** Contrast this lens's evidence score against another lens's score. */
export function notificationPostureCompare(otherLensId: string, otherScore: number, events: readonly BehaviorEvent[], now: number): { delta: number; verdict: string } {
  const kinds = new Set(notificationPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const mine = notificationPostureEvidenceScore(evidence, now);
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `notificationPostureLensId and ${otherLensId} read the evidence equally`
    : `notificationPostureLensId reads ${delta > 0 ? 'stronger' : 'weaker'} than ${otherLensId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}

/** Evidence volume per kind: the lens's raw material, counted. */
export function notificationPostureEvidenceVolume(events: readonly BehaviorEvent[], now: number): Readonly<Record<string, number>> {
  const windowStart = now - 21 * 86_400_000;
  const out: Record<string, number> = {};
  for (const kind of notificationPostureEvidenceKinds) {
    out[kind] = events.filter((e) => e.kind === kind && e.at >= windowStart).length;
  }
  return out;
}

/** Posture history over trailing windows, oldest first. */
export function notificationPosturePostureHistory(events: readonly BehaviorEvent[], now: number, windowDays: number): readonly { end: number; posture: string; confidence: number }[] {
  const windowMs = windowDays * 86_400_000;
  const out: { end: number; posture: string; confidence: number }[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    const verdict = notificationPostureClassify(slice, end);
    out.push({ end, posture: verdict.posture, confidence: verdict.confidence });
  }
  return out;
}

/** Share of the lens's evidence drawn from the most recent third of the window. */
export function notificationPostureFreshEvidenceShare(events: readonly BehaviorEvent[], now: number): number {
  const kinds = new Set(notificationPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  if (evidence.length === 0) return 0;
  const fresh = evidence.filter((e) => e.at >= now - 7 * 86_400_000).length;
  return fresh / evidence.length;
}

/** Example row for docs and dashboards. */
export const notificationPostureExample = {
  postures: notificationPosturePostures,
  evidence: notificationPostureEvidenceKinds,
  planning: "Dark-mode users never get real-time interruptions; batch-readers get scheduled digests.",
};
