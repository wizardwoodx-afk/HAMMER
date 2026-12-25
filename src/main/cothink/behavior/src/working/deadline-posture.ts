import type { BehaviorEvent, WorkingStyleLens } from '../types';

/** Deadline Posture Lens: How the user relates to deadlines: early, edge, or slip. */
export const deadlinePostureLensId = 'deadline-posture';
export const deadlinePostureLensName = "Deadline Posture Lens";
export const deadlinePosturePostures: readonly string[] = ["early-finisher", "deadline-rider", "slipper"];
export const deadlinePostureEvidenceKinds: readonly string[] = ["correction-loop", "session-span", "calendar-drift"];

/** Classify the posture from evidence events. */
export function deadlinePostureClassify(events: readonly BehaviorEvent[], now: number): WorkingStyleLens {
  const kinds = new Set(deadlinePostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const sampleSize = evidence.length;
  if (sampleSize < 8) {
    return { id: deadlinePostureLensId, name: "Deadline Posture Lens", description: "How the user relates to deadlines: early, edge, or slip.", posture: "early-finisher", confidence: Math.min(0.3, sampleSize / 8 * 0.3), sampleSize, implication: "Deadline-riders get front-loaded buffers disguised as earlier personal deadlines." };
  }
  const score = deadlinePostureEvidenceScore(evidence, now);
  const posture = deadlinePosturePostureFor(score, sampleSize);
  const confidence = Math.min(1, 0.4 + sampleSize / 60);
  return { id: deadlinePostureLensId, name: "Deadline Posture Lens", description: "How the user relates to deadlines: early, edge, or slip.", posture, confidence, sampleSize, implication: deadlinePostureImplication(posture) };
}

/** Evidence score 0..1: share of the dominant behavioral signature. */
export function deadlinePostureEvidenceScore(evidence: readonly BehaviorEvent[], now: number): number {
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
export function deadlinePosturePostureFor(score: number, sampleSize: number): string {
  const index = Math.min(deadlinePosturePostures.length - 1, Math.floor(score * deadlinePosturePostures.length));
  void sampleSize;
  return deadlinePosturePostures[index] ?? deadlinePosturePostures[0]!;
}

/** What the posture means for planning, per bucket. */
export function deadlinePostureImplication(posture: string): string {
  return `${posture}: Deadline-riders get front-loaded buffers disguised as earlier personal deadlines.`;
}

/** Counterfactual: would one more week of evidence change the verdict? */
export function deadlinePostureSettled(events: readonly BehaviorEvent[], now: number): boolean {
  const verdict = deadlinePostureClassify(events, now);
  return verdict.confidence >= 0.75 && verdict.sampleSize >= 30;
}

/** Posture-to-planning table for dashboards. */
export function deadlinePosturePostureTable(): Readonly<Record<string, string>> {
  return Object.fromEntries(deadlinePosturePostures.map((p) => [p, deadlinePostureImplication(p)]));
}

/** Posture trend across trailing windows: stable, moving, or split. */
export function deadlinePostureTrend(events: readonly BehaviorEvent[], now: number, windowDays: number): { verdict: string; history: readonly string[] } {
  const windowMs = windowDays * 86_400_000;
  const history: string[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    history.push(deadlinePostureClassify(slice, end).posture);
  }
  const unique = [...new Set(history)];
  const verdict = unique.length === 1 ? `stable: ${history[0]!}` : unique.length === 2 ? `split between ${unique.join(' and ')}` : 'moving across postures';
  return { verdict, history };
}

/** How close the current evidence is to a posture boundary. */
export function deadlinePostureFlipRisk(events: readonly BehaviorEvent[], now: number): { risk: number; nearestBoundary: string | null } {
  const lens = deadlinePostureClassify(events, now);
  const kinds = new Set(deadlinePostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const score = deadlinePostureEvidenceScore(evidence, now);
  const bandSize = 1 / deadlinePosturePostures.length;
  const position = score / bandSize;
  const index = deadlinePosturePostures.indexOf(lens.posture);
  const distanceToLower = position - index;
  const distanceToUpper = (index + 1) - position;
  const distance = Math.min(distanceToLower, distanceToUpper);
  const risk = Math.max(0, Math.min(1, 1 - distance));
  return { risk, nearestBoundary: distance < 0.25 ? `near '${distanceToLower < distanceToUpper ? deadlinePosturePostures[Math.max(0, index - 1)]! : deadlinePosturePostures[Math.min(deadlinePosturePostures.length - 1, index + 1)]!}'` : null };
}

/** Missing evidence kinds for this lens, for gap reports. */
export function deadlinePostureEvidenceGaps(events: readonly BehaviorEvent[], now: number): readonly string[] {
  const windowStart = now - 21 * 86_400_000;
  return deadlinePostureEvidenceKinds.filter((kind) => !events.some((e) => e.kind === kind && e.at >= windowStart));
}

/** Evidence reliability: sample count and spread quality in one score. */
export function deadlinePostureReliability(events: readonly BehaviorEvent[], now: number): number {
  const lens = deadlinePostureClassify(events, now);
  const volume = Math.min(1, lens.sampleSize / 40);
  return Math.max(0, Math.min(1, volume * 0.6 + lens.confidence * 0.4));
}

/** Contrast this lens's evidence score against another lens's score. */
export function deadlinePostureCompare(otherLensId: string, otherScore: number, events: readonly BehaviorEvent[], now: number): { delta: number; verdict: string } {
  const kinds = new Set(deadlinePostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  const mine = deadlinePostureEvidenceScore(evidence, now);
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `deadlinePostureLensId and ${otherLensId} read the evidence equally`
    : `deadlinePostureLensId reads ${delta > 0 ? 'stronger' : 'weaker'} than ${otherLensId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}

/** Evidence volume per kind: the lens's raw material, counted. */
export function deadlinePostureEvidenceVolume(events: readonly BehaviorEvent[], now: number): Readonly<Record<string, number>> {
  const windowStart = now - 21 * 86_400_000;
  const out: Record<string, number> = {};
  for (const kind of deadlinePostureEvidenceKinds) {
    out[kind] = events.filter((e) => e.kind === kind && e.at >= windowStart).length;
  }
  return out;
}

/** Posture history over trailing windows, oldest first. */
export function deadlinePosturePostureHistory(events: readonly BehaviorEvent[], now: number, windowDays: number): readonly { end: number; posture: string; confidence: number }[] {
  const windowMs = windowDays * 86_400_000;
  const out: { end: number; posture: string; confidence: number }[] = [];
  for (let i = 3; i >= 1; i--) {
    const end = now - (i - 1) * windowMs;
    const slice = events.filter((e) => e.at >= end - windowMs && e.at < end);
    const verdict = deadlinePostureClassify(slice, end);
    out.push({ end, posture: verdict.posture, confidence: verdict.confidence });
  }
  return out;
}

/** Share of the lens's evidence drawn from the most recent third of the window. */
export function deadlinePostureFreshEvidenceShare(events: readonly BehaviorEvent[], now: number): number {
  const kinds = new Set(deadlinePostureEvidenceKinds);
  const evidence = events.filter((e) => kinds.has(e.kind) && e.at >= now - 21 * 86_400_000);
  if (evidence.length === 0) return 0;
  const fresh = evidence.filter((e) => e.at >= now - 7 * 86_400_000).length;
  return fresh / evidence.length;
}

/** Example row for docs and dashboards. */
export const deadlinePostureExample = {
  postures: deadlinePosturePostures,
  evidence: deadlinePostureEvidenceKinds,
  planning: "Deadline-riders get front-loaded buffers disguised as earlier personal deadlines.",
};
