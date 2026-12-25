import type { AttemptRecord, AttemptOutcomeValue, BreakerStateValue, ReliabilityScore, ReliabilityPolicySpec } from '../types';

/** Breaker Thresholds: A strict circuit breaker: five misses inside a ten-record window trips the class open. */
export const breakerThresholdsPolicy: ReliabilityPolicySpec = {
  id: "breaker-thresholds",
  name: "Breaker Thresholds",
  description: "A strict circuit breaker: five misses inside a ten-record window trips the class open.",
};

/** Failures inside the observation window that trip the breaker. */
export const breakerThresholdsThreshold = 5;

/** Observation window (records) the threshold counts over. */
export const breakerThresholdsWindow = 10;

/** Base backoff in ms before the next attempt after a failure. */
export const breakerThresholdsBackoffMs = 10000;

/** Retry delay shape: exponential, linear, or stepped. */
export const breakerThresholdsShape = "expo" as const;

/** Whether a timeout counts as a full failure under this policy. */
export const breakerThresholdsTimeoutCounts = true;

/** Usage note. */
export const breakerThresholdsNote: string = "Trips are information, not punishment; the class cools down and comes back half-open.";

/** Whether this policy counts the outcome as a failure. */
export function breakerThresholdsIsFailure(outcome: AttemptOutcomeValue): boolean {
  if (outcome === 'failed') return true;
  if (outcome === 'timeout') return breakerThresholdsTimeoutCounts;
  return false;
}

/** Weight an outcome contributes to partial-credit scoring, 0..1. */
export function breakerThresholdsOutcomeWeight(outcome: AttemptOutcomeValue): number {
  switch (outcome) {
    case 'success':
      return 1;
    case 'timeout':
      return breakerThresholdsTimeoutCounts ? 0.2 : 0.55;
    case 'cancelled':
      return 0.6;
    case 'failed':
      return 0;
    default:
      return 0;
  }
}

/** Scorecard for the class: success rate, half-vs-half trend, breaker state. */
export function breakerThresholdsScore(records: readonly AttemptRecord[]): ReliabilityScore {
  const total = records.length;
  const failures = records.filter((record) => breakerThresholdsIsFailure(record.outcome)).length;
  const successRate = total === 0 ? 1 : (total - failures) / total;
  const half = Math.floor(total / 2);
  const windowRate = (list: readonly AttemptRecord[]): number => {
    if (list.length === 0) return successRate;
    const misses = list.filter((record) => breakerThresholdsIsFailure(record.outcome)).length;
    return 1 - misses / list.length;
  };
  const trend = windowRate(records.slice(half)) - windowRate(records.slice(0, half));
  const recent = records.slice(-breakerThresholdsWindow);
  const recentFailures = recent.filter((record) => breakerThresholdsIsFailure(record.outcome)).length;
  let breaker: BreakerStateValue = 'closed';
  let trippedAt: number | null = null;
  if (total > 0 && recentFailures >= breakerThresholdsThreshold) {
    const lastFailure = [...records].reverse().find((record) => breakerThresholdsIsFailure(record.outcome));
    const lastFailureAt = lastFailure ? lastFailure.at : records[total - 1].at;
    trippedAt = lastFailureAt;
    const elapsed = records[total - 1].at - lastFailureAt;
    if (elapsed >= breakerThresholdsBackoffMs * 2) {
      const probe = records.filter((record) => record.at > lastFailureAt + breakerThresholdsBackoffMs * 2);
      const probeSuccess = probe.some((record) => record.outcome === 'success');
      breaker = probeSuccess ? 'closed' : 'half-open';
      if (probeSuccess) trippedAt = null;
    } else {
      breaker = 'open';
    }
  }
  const actionClass = records.length > 0 ? records[0].actionClass : "breaker-thresholds";
  return { actionClass, successRate, sampleSize: total, trend, breaker, trippedAt };
}

/** Health verdict from the scorecard. */
export function breakerThresholdsEvaluate(records: readonly AttemptRecord[]): { verdict: 'healthy' | 'degraded' | 'tripped'; detail: string } {
  const score = breakerThresholdsScore(records);
  if (score.breaker === 'open') return { verdict: 'tripped', detail: 'Breaker open since ' + (score.trippedAt === null ? 'unknown' : new Date(score.trippedAt).toISOString()) + '; stop proposing this action until the cool-down elapses.' };
  if (score.breaker === 'half-open') return { verdict: 'degraded', detail: 'Half-open probe in flight; success rate ' + Math.round(score.successRate * 100) + '% over ' + String(score.sampleSize) + ' attempts.' };
  if (score.successRate < 0.7 || score.trend < -0.15) return { verdict: 'degraded', detail: 'Success rate ' + Math.round(score.successRate * 100) + '% with trend ' + score.trend.toFixed(2) + '; watch this class.' };
  return { verdict: 'healthy', detail: 'Success rate ' + Math.round(score.successRate * 100) + '% over ' + String(score.sampleSize) + ' attempts; breaker closed.' };
}

/** Delay before retry number `attempt` (1-based), capped at eight times the base backoff. */
export function breakerThresholdsRetryDelay(attempt: number): number {
  const n = Math.max(1, attempt);
  let delay: number;
  if (breakerThresholdsShape === 'expo') delay = breakerThresholdsBackoffMs * 2 ** (n - 1);
  else if (breakerThresholdsShape === 'linear') delay = breakerThresholdsBackoffMs * n;
  else delay = breakerThresholdsBackoffMs * Math.ceil(n / 2) * 1.5;
  return Math.min(Math.round(delay), breakerThresholdsBackoffMs * 8);
}

/** Breaker gate: may the next attempt run right now? */
export function breakerThresholdsAllowsAttempt(score: ReliabilityScore, now: number): { allowed: boolean; reason: string } {
  if (score.breaker === 'closed') return { allowed: true, reason: 'Breaker closed; success rate ' + Math.round(score.successRate * 100) + '%.' };
  if (score.breaker === 'open') {
    const waited = score.trippedAt === null ? breakerThresholdsBackoffMs * 2 : now - score.trippedAt;
    if (waited >= breakerThresholdsBackoffMs * 2) return { allowed: true, reason: 'Cool-down elapsed; one probe attempt is allowed.' };
    return { allowed: false, reason: 'Breaker open for another ' + String(Math.max(0, breakerThresholdsBackoffMs * 2 - waited)) + ' ms.' };
  }
  return { allowed: true, reason: 'Half-open: a single probe decides whether the class recovers.' };
}

/** Consecutive-failure streak ending at the newest record. */
export function breakerThresholdsFailureStreak(records: readonly AttemptRecord[]): number {
  let streak = 0;
  for (let i = records.length - 1; i >= 0; i--) {
    if (breakerThresholdsIsFailure(records[i].outcome)) streak++;
    else break;
  }
  return streak;
}

/** Records inside the trailing observation window. */
export function breakerThresholdsRecent(records: readonly AttemptRecord[]): readonly AttemptRecord[] {
  return records.slice(-breakerThresholdsWindow);
}

/** Band label for dashboards: solid, watch, or risk. */
export function breakerThresholdsHealthBand(records: readonly AttemptRecord[]): 'solid' | 'watch' | 'risk' {
  const score = breakerThresholdsScore(records);
  if (score.breaker !== 'closed') return 'risk';
  if (score.successRate < 0.7 || score.trend < -0.15) return 'watch';
  return 'solid';
}

/** Timestamp of the next allowed retry after the current streak, given now. */
export function breakerThresholdsNextRetryAt(records: readonly AttemptRecord[], now: number): number {
  const streak = breakerThresholdsFailureStreak(records);
  if (streak === 0) return now;
  return now + breakerThresholdsRetryDelay(streak);
}

/** Trip plan after a fresh trip: when probing starts and when the class resets. */
export function breakerThresholdsTripPlan(now: number): { probeAt: number; resetAt: number } {
  return { probeAt: now + breakerThresholdsBackoffMs * 2, resetAt: now + breakerThresholdsBackoffMs * 4 };
}

/** Prose summary of a scorecard. */
export function breakerThresholdsDescribe(score: ReliabilityScore): string {
  const state = score.breaker === 'closed' ? 'closed' : score.breaker === 'open' ? 'open (tripped)' : 'half-open (probing)';
  return score.actionClass + ': ' + Math.round(score.successRate * 100) + '% success over ' + String(score.sampleSize) + ' attempts, trend ' + (score.trend >= 0 ? '+' : '') + score.trend.toFixed(2) + ', breaker ' + state + '.';
}

/** Trend direction of the success rate across the record halves. */
export function breakerThresholdsTrend(records: readonly AttemptRecord[]): { direction: 'improving' | 'steady' | 'decaying'; delta: number; detail: string } {
  const score = breakerThresholdsScore(records);
  const direction = score.trend > 0.05 ? 'improving' : score.trend < -0.05 ? 'decaying' : 'steady';
  const detail = 'Success moved ' + (score.trend >= 0 ? '+' : '') + score.trend.toFixed(2) + ' between the older and newer halves of ' + String(records.length) + ' record(s).';
  return { direction, delta: score.trend, detail };
}

/** Half-open gate check: is a recovery probe allowed right now? */
export function breakerThresholdsHalfOpenCheck(records: readonly AttemptRecord[], now: number): { probe: boolean; reason: string } {
  const score = breakerThresholdsScore(records);
  if (score.breaker === 'closed') return { probe: false, reason: 'Breaker closed; no probe needed.' };
  if (score.breaker === 'half-open') return { probe: true, reason: 'Already half-open: the in-flight probe decides recovery.' };
  const sinceTrip = score.trippedAt === null ? Number.MAX_SAFE_INTEGER : now - score.trippedAt;
  if (sinceTrip >= breakerThresholdsBackoffMs * 2) return { probe: true, reason: 'Cool-down of ' + String(breakerThresholdsBackoffMs * 2) + ' ms has elapsed; one probe may run.' };
  return { probe: false, reason: 'Breaker stays open for another ' + String(Math.max(0, breakerThresholdsBackoffMs * 2 - sinceTrip)) + ' ms before probing.' };
}

/** 0..1 proximity to tripping the breaker within the current window. */
export function breakerThresholdsTripRisk(records: readonly AttemptRecord[]): number {
  const recent = breakerThresholdsRecent(records);
  const failures = recent.filter((record) => breakerThresholdsIsFailure(record.outcome)).length;
  return Math.min(1, failures / Math.max(1, breakerThresholdsThreshold));
}

/** Milliseconds until a probe is allowed after the last failure; null when nothing is pending. */
export function breakerThresholdsRecoveryEta(records: readonly AttemptRecord[], now: number): number | null {
  const lastFailure = [...records].reverse().find((record) => breakerThresholdsIsFailure(record.outcome));
  if (!lastFailure) return null;
  return Math.max(0, lastFailure.at + breakerThresholdsBackoffMs * 2 - now);
}

/** Latency brief: mean and worst latency across the records, in prose. */
export function breakerThresholdsLatencyBrief(records: readonly AttemptRecord[]): string {
  if (records.length === 0) return 'No attempts recorded; latency unknown.';
  const mean = records.reduce((sum, record) => sum + record.latencyMs, 0) / records.length;
  const worst = records.reduce((best, record) => Math.max(best, record.latencyMs), 0);
  return 'Mean latency ' + String(Math.round(mean)) + ' ms, worst ' + String(worst) + ' ms over ' + String(records.length) + ' attempt(s).';
}

/** Escalation level 0-3 with the action it calls for. */
export function breakerThresholdsEscalation(records: readonly AttemptRecord[]): { level: 0 | 1 | 2 | 3; action: string } {
  const score = breakerThresholdsScore(records);
  const streak = breakerThresholdsFailureStreak(records);
  if (score.breaker === 'open') return { level: 3, action: 'park the class and surface the trip to the user with evidence' };
  if (score.breaker === 'half-open' || streak >= breakerThresholdsThreshold) return { level: 2, action: 'stop and evaluate before the next attempt' };
  if (score.trend < -0.15 || score.successRate < 0.7) return { level: 1, action: 'watch the class and shrink its blast radius' };
  return { level: 0, action: 'no action; the class is healthy' };
}

/** Apply the policy to a hypothetical outcome sequence: what would happen. */
export function breakerThresholdsSimulate(outcomes: readonly AttemptOutcomeValue[]): { failures: number; wouldTrip: boolean; breaker: BreakerStateValue } {
  let failures = 0;
  let tripped = false;
  const seen: AttemptOutcomeValue[] = [];
  for (const outcome of outcomes) {
    seen.push(outcome);
    if (breakerThresholdsIsFailure(outcome)) failures++;
    const recent = seen.slice(-breakerThresholdsWindow);
    const misses = recent.filter((entry) => breakerThresholdsIsFailure(entry)).length;
    if (misses >= breakerThresholdsThreshold) tripped = true;
  }
  const breaker: BreakerStateValue = tripped ? 'open' : 'closed';
  return { failures, wouldTrip: tripped, breaker };
}

/** Retry budget state: how many attempts the window still allows. */
export function breakerThresholdsBudget(records: readonly AttemptRecord[]): { retriesUsed: number; retriesLeft: number; capped: boolean } {
  const recent = breakerThresholdsRecent(records);
  const retriesUsed = recent.reduce((sum, record) => sum + record.retries, 0);
  const ceiling = breakerThresholdsThreshold * 2;
  const retriesLeft = Math.max(0, ceiling - retriesUsed);
  return { retriesUsed, retriesLeft, capped: retriesLeft === 0 };
}

/** One-line health line for dashboards. */
export function breakerThresholdsHealthLine(records: readonly AttemptRecord[]): string {
  const band = breakerThresholdsHealthBand(records);
  const score = breakerThresholdsScore(records);
  return band.toUpperCase() + ' | ' + Math.round(score.successRate * 100) + '% over ' + String(score.sampleSize) + ' | trend ' + (score.trend >= 0 ? '+' : '') + score.trend.toFixed(2);
}

/** Prose contrast with a sibling policy’s shape. */
export function breakerThresholdsContrast(other: { id: string; threshold: number; window: number; backoffMs: number }): string {
  const lines: string[] = [];
  lines.push('This policy trips at ' + String(breakerThresholdsThreshold) + ' misses in a ' + String(breakerThresholdsWindow) + '-record window; ' + other.id + ' trips at ' + String(other.threshold) + ' in ' + String(other.window) + '.');
  if (breakerThresholdsBackoffMs < other.backoffMs) {
    lines.push('It backs off faster (' + String(breakerThresholdsBackoffMs) + ' ms base vs ' + String(other.backoffMs) + ' ms).');
  } else {
    lines.push('It backs off more patiently (' + String(breakerThresholdsBackoffMs) + ' ms base vs ' + String(other.backoffMs) + ' ms).');
  }
  return lines.join(' ');
}

/** Latency percentiles (p50, p90) across the records, for dashboards. */
export function breakerThresholdsLatencyPercentiles(records: readonly AttemptRecord[]): { p50Ms: number; p90Ms: number; samples: number } {
  if (records.length === 0) return { p50Ms: 0, p90Ms: 0, samples: 0 };
  const sorted = records.map((record) => record.latencyMs).sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  return { p50Ms: at(0.5), p90Ms: at(0.9), samples: sorted.length };
}

/** Flat export row for notebooks and dashboards. */
export function breakerThresholdsExportRow(score: ReliabilityScore): Readonly<Record<string, string | number>> {
  return {
    policy: breakerThresholdsPolicy.id,
    actionClass: score.actionClass,
    successRate: Number(score.successRate.toFixed(4)),
    sampleSize: score.sampleSize,
    trend: Number(score.trend.toFixed(4)),
    breaker: score.breaker,
    threshold: breakerThresholdsThreshold,
    window: breakerThresholdsWindow,
  };
}

/** Worked example: a window of attempts and what the policy concludes. */
export const breakerThresholdsExample = {
  records: [
    { id: 'ex-1', actionClass: 'draft-follow-up', at: 0, outcome: 'success', latencyMs: 900, retries: 0 },
    { id: 'ex-2', actionClass: 'draft-follow-up', at: 60_000, outcome: 'failed', latencyMs: 1400, retries: 1 },
    { id: 'ex-3', actionClass: 'draft-follow-up', at: 120_000, outcome: 'success', latencyMs: 1100, retries: 0 },
    { id: 'ex-4', actionClass: 'draft-follow-up', at: 180_000, outcome: 'timeout', latencyMs: 5000, retries: 2 },
    { id: 'ex-5', actionClass: 'draft-follow-up', at: 240_000, outcome: 'success', latencyMs: 800, retries: 0 },
  ] as readonly AttemptRecord[],
  expectedVerdict: 'healthy' as 'healthy' | 'degraded' | 'tripped',
  interpretation: "With 5 misses needed inside a 10-record window, this five-record stretch stays under the trip line, so the breaker holds closed.",
};

/** Outcome histogram across the records: every AttemptOutcomeValue counted. */
export function breakerThresholdsFailureHistogram(records: readonly AttemptRecord[]): { success: number; failed: number; timeout: number; cancelled: number; failureShare: number } {
  const counts = { success: 0, failed: 0, timeout: 0, cancelled: 0 };
  for (const record of records) {
    const outcome = record.outcome;
    if (outcome === 'success') counts.success++;
    else if (outcome === 'failed') counts.failed++;
    else if (outcome === 'timeout') counts.timeout++;
    else if (outcome === 'cancelled') counts.cancelled++;
  }
  const total = Math.max(1, records.length);
  const failures = counts.failed + counts.timeout;
  return { ...counts, failureShare: Math.round((failures / total) * 1000) / 1000 };
}

/** Recovery plan: the next concrete steps implied by the current escalation level. */
export function breakerThresholdsRecoveryPlan(records: readonly AttemptRecord[]): readonly string[] {
  const escalation = breakerThresholdsEscalation(records);
  const plan: string[] = [];
  if (escalation.level >= 2) plan.push('stop new attempts and evaluate the class with fresh evidence');
  if (escalation.level >= 1) plan.push('shrink the blast radius: park dependent work until the class stabilizes');
  if (breakerThresholdsWindow < 6) plan.push('widen the observation window; the current one is too small to trust');
  if (plan.length === 0) plan.push('no recovery steps needed; keep collecting attempt records');
  plan.push(escalation.action);
  return plan;
}
