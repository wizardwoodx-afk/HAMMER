import type { BehaviorEvent, WorkingStyleLens } from '../types';

/** Delegation Posture Lens: How readily work leaves this user's hands. */
export const delegationPostureLensId = 'delegation-posture';
export const delegationPostureLensName = "Delegation Posture Lens";
export const delegationPosturePostures: readonly string[] = ["delegator", "soloist", "situational"];
export const delegationPostureEvidenceKinds: readonly string[] = ["link-share", "message-sent", "call-log"];

/** Classify the posture from evidence events. */
export function delegationPostureClassify(events: readonly BehaviorEvent[], now: number): WorkingStyleLens {
  const kinds = new Set(delegationPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const sampleSize = evidence.length;
  if (sampleSize < 8) {
    return { id: delegationPostureLensId, name: "Delegation Posture Lens", description: "How readily work leaves this user's hands.", posture: "delegator", confidence: Math.min(0.3, sampleSize / 8 * 0.3), sampleSize, implication: "Soloists get do-it-with-you drafts; delegators get done-for-you proposals." };
  }
  const score = delegationPostureEvidenceScore(evidence, now);
  const posture = delegationPosturePostureFor(score, sampleSize);
  const confidence = Math.min(1, 0.4 + sampleSize / 60);
  return { id: delegationPostureLensId, name: "Delegation Posture Lens", description: "How readily work leaves this user's hands.", posture, confidence, sampleSize, implication: delegationPostureImplication(posture) };
}

/** Evidence score 0..1: share of the dominant behavioral signature. */
export function delegationPostureEvidenceScore(evidence: readonly BehaviorEvent[], now: number): number {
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
export function delegationPosturePostureFor(score: number, sampleSize: number): string {
  const index = Math.min(delegationPosturePostures.length - 1, Math.floor(score * delegationPosturePostures.length));
  void sampleSize;
  return delegationPosturePostures[index] ?? delegationPosturePostures[0]!;
}

/** What the posture means for planning, per bucket. */
export function delegationPostureImplication(posture: string): string {
  return `${posture}: Soloists get do-it-with-you drafts; delegators get done-for-you proposals.`;
}

/** Counterfactual: would one more week of evidence change the verdict? */
export function delegationPostureSettled(events: readonly BehaviorEvent[], now: number): boolean {
  const verdict = delegationPostureClassify(events, now);
  return verdict.confidence >= 0.75 && verdict.sampleSize >= 30;
}

/** Posture-to-planning table for dashboards. */
export function delegationPosturePostureTable(): Readonly<Record<string, string>> {
  return Object.fromEntries(delegationPosturePostures.map((p) => [p, delegationPostureImplication(p)]));
}

/** Posture trend across trailing windows: stable, moving, or split. */
export function delegationPostureTrend(events: readonly BehaviorEvent[], now: number, windowDays: number): { verdict: string; history: readonly string[] } {
  const windowMs = windowDays * 86_400_000;
  const history: string[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    history.push(delegationPostureClassify(slice, end).posture);
  }
  const unique = [...new Set(history)];
  const verdict = unique.length === 1 ? `stable: ${history[0]!}` : unique.length === 2 ? `split between ${unique.join(' and ')}` : 'moving across postures';
  return { verdict, history };
}

/** How close the current evidence is to a posture boundary. */
export function delegationPostureFlipRisk(events: readonly BehaviorEvent[], now: number): { risk: number; nearestBoundary: string | null } {
  const lens = delegationPostureClassify(events, now);
  const kinds = new Set(delegationPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const score = delegationPostureEvidenceScore(evidence, now);
  const bandSize = 1 / delegationPosturePostures.length;
  const position = score / bandSize;
  const index = delegationPosturePostures.indexOf(lens.posture);
  const distanceToLower = position - index;
  const distanceToUpper = (index + 1) - position;
  const distance = Math.min(distanceToLower, distanceToUpper);
  const risk = Math.max(0, Math.min(1, 1 - distance));
  return { risk, nearestBoundary: distance < 0.25 ? `near '${distanceToLower < distanceToUpper ? delegationPosturePostures[Math.max(0, index - 1)]! : delegationPosturePostures[Math.min(delegationPosturePostures.length - 1, index + 1)]!}'` : null };
}

/** Missing evidence kinds for this lens, for gap reports. */
export function delegationPostureEvidenceGaps(events: readonly BehaviorEvent[], now: number): readonly string[] {
  const windowStart = now - 21 * 86_400_000;
  return delegationPostureEvidenceKinds.filter((kind) => !events.some((e) => e.kind === kind && e.at >= windowStart));
}

/** Evidence reliability: sample count and spread quality in one score. */
export function delegationPostureReliability(events: readonly BehaviorEvent[], now: number): number {
  const lens = delegationPostureClassify(events, now);
  const volume = Math.min(1, lens.sampleSize / 40);
  return Math.max(0, Math.min(1, volume * 0.6 + lens.confidence * 0.4));
}

/** Contrast this lens's evidence score against another lens's score. */
export function delegationPostureCompare(otherLensId: string, otherScore: number, events: readonly BehaviorEvent[], now: number): { delta: number; verdict: string } {
  const kinds = new Set(delegationPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const mine = delegationPostureEvidenceScore(evidence, now);
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `delegationPostureLensId and ${otherLensId} read the evidence equally`
    : `delegationPostureLensId reads ${delta > 0 ? 'stronger' : 'weaker'} than ${otherLensId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}

/** Evidence volume per kind: the lens's raw material, counted. */
export function delegationPostureEvidenceVolume(events: readonly BehaviorEvent[], now: number): Readonly<Record<string, number>> {
  const windowStart = now - 21 * 86_400_000;
  const out: Record<string, number> = {};
  for (const kind of delegationPostureEvidenceKinds) {
    out[kind] = events.filter((e) => e.kind === kind && e.at >= windowStart).length;
  }
  return out;
}

/** Posture history over trailing windows, oldest first. */
export function delegationPosturePostureHistory(events: readonly BehaviorEvent[], now: number, windowDays: number): readonly { end: number; posture: string; confidence: number }[] {
  const windowMs = windowDays * 86_400_000;
  const out: { end: number; posture: string; confidence: number }[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    const verdict = delegationPostureClassify(slice, end);
    out.push({ end, posture: verdict.posture, confidence: verdict.confidence });
  }
  return out;
}

/** Share of the lens's evidence drawn from the most recent third of the window. */
export function delegationPostureFreshEvidenceShare(events: readonly BehaviorEvent[], now: number): number {
  const kinds = new Set(delegationPostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  if (evidence.length === 0) return 0;
  const fresh = evidence.filter((e) => e.at >= now - 7 * 86_400_000).length;
  return fresh / evidence.length;
}

/** Example row for docs and dashboards. */
export const delegationPostureExample = {
  postures: delegationPosturePostures,
  evidence: delegationPostureEvidenceKinds,
  planning: "Soloists get do-it-with-you drafts; delegators get done-for-you proposals.",
};
