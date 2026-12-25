import type { AttemptRecord, AttemptOutcomeValue, BreakerStateValue, ReliabilityScore, ReliabilityPolicySpec } from '../types';

/** Probe Pair: Sends two probes after a cool-down before reopening; one success alone is not recovery. */
export const probePairPolicy: ReliabilityPolicySpec = {
  id: "probe-pair",
  name: "Probe Pair",
  description: "Sends two probes after a cool-down before reopening; one success alone is not recovery.",
};

/** Failures inside the observation window that trip the breaker. */
export const probePairThreshold = 2;

/** Observation window (records) the threshold counts over. */
export const probePairWindow = 6;

/** Base backoff in ms before the next attempt after a failure. */
export const probePairBackoffMs = 7000;

/** Retry delay shape: exponential, linear, or stepped. */
export const probePairShape = "expo" as const;

/** Whether a timeout counts as a full failure under this policy. */
export const probePairTimeoutCounts = true;

/** Usage note. */
export const probePairNote: string = "Recovery on a single lucky probe is how breakers flap; two probes make recovery earned.";

/** Whether this policy counts the outcome as a failure. */
export function probePairIsFailure(outcome: AttemptOutcomeValue): boolean {
  if (outcome === 'failed') return true;
  if (outcome === 'timeout') return probePairTimeoutCounts;
  return false;
}

/** Weight an outcome contributes to partial-credit scoring, 0..1. */
export function probePairOutcomeWeight(outcome: AttemptOutcomeValue): number {
  switch (outcome) {
    case 'success':
      return 1;
    case 'timeout':
      return probePairTimeoutCounts ? 0.2 : 0.55;
    case 'cancelled':
      return 0.6;
    case 'failed':
      return 0;
    default:
      return 0;
  }
}

/** Scorecard for the class: success rate, half-vs-half trend, breaker state. */
export function probePairScore(records: readonly AttemptRecord[]): ReliabilityScore {
  const total = records.length;
  const failures = records.filter((record) => probePairIsFailure(record.outcome)).length;
  const successRate = total === 0 ? 1 : (total - failures) / total;
  const half = Math.floor(total / 2);
  const windowRate = (list: readonly AttemptRecord[]): number => {
    if (list.length === 0) return successRate;
    const misses = list.filter((record) => probePairIsFailure(record.outcome)).length;
    return 1 - misses / list.length;
  };
  const trend = windowRate(records.slice(half)) - windowRate(records.slice(0, half));
  const recent = records.slice(-probePairWindow);
  const recentFailures = recent.filter((record) => probePairIsFailure(record.outcome)).length;
  let breaker: BreakerStateValue = 'closed';
  let trippedAt: number | null = null;
  if (total > 0 && recentFailures >= probePairThreshold) {
    const lastFailure = [...records].reverse().find((record) => probePairIsFailure(record.outcome));
    const lastFailureAt = lastFailure ? lastFailure.at : records[total - 1].at;
    trippedAt = lastFailureAt;
    const elapsed = records[total - 1].at - lastFailureAt;
    if (elapsed >= probePairBackoffMs * 2) {
      const probe = records.filter((record) => record.at > lastFailureAt + probePairBackoffMs * 2);
      const probeSuccess = probe.some((record) => record.outcome === 'success');
      breaker = probeSuccess ? 'closed' : 'half-open';
      if (probeSuccess) trippedAt = null;
    } else {
      breaker = 'open';
    }
  }
  const actionClass = records.length > 0 ? records[0].actionClass : "probe-pair";
  return { actionClass, successRate, sampleSize: total, trend, breaker, trippedAt };
}

/** Health verdict from the scorecard. */
export function probePairEvaluate(records: readonly AttemptRecord[]): { verdict: 'healthy' | 'degraded' | 'tripped'; detail: string } {
  const score = probePairScore(records);
  if (score.breaker === 'open') return { verdict: 'tripped', detail: 'Breaker open since ' + (score.trippedAt === null ? 'unknown' : new Date(score.trippedAt).toISOString()) + '; stop proposing this action until the cool-down elapses.' };
  if (score.breaker === 'half-open') return { verdict: 'degraded', detail: 'Half-open probe in flight; success rate ' + Math.round(score.successRate * 100) + '% over ' + String(score.sampleSize) + ' attempts.' };
  if (score.successRate < 0.7 || score.trend < -0.15) return { verdict: 'degraded', detail: 'Success rate ' + Math.round(score.successRate * 100) + '% with trend ' + score.trend.toFixed(2) + '; watch this class.' };
  return { verdict: 'healthy', detail: 'Success rate ' + Math.round(score.successRate * 100) + '% over ' + String(score.sampleSize) + ' attempts; breaker closed.' };
}

/** Delay before retry number `attempt` (1-based), capped at eight times the base backoff. */
export function probePairRetryDelay(attempt: number): number {
  const n = Math.max(1, attempt);
  let delay: number;
  if (probePairShape === 'expo') delay = probePairBackoffMs * 2 ** (n - 1);
  else if (probePairShape === 'linear') delay = probePairBackoffMs * n;
  else delay = probePairBackoffMs * Math.ceil(n / 2) * 1.5;
  return Math.min(Math.round(delay), probePairBackoffMs * 8);
}

/** Breaker gate: may the next attempt run right now? */
export function probePairAllowsAttempt(score: ReliabilityScore, now: number): { allowed: boolean; reason: string } {
  if (score.breaker === 'closed') return { allowed: true, reason: 'Breaker closed; success rate ' + Math.round(score.successRate * 100) + '%.' };
  if (score.breaker === 'open') {
    const waited = score.trippedAt === null ? probePairBackoffMs * 2 : now - score.trippedAt;
    if (waited >= probePairBackoffMs * 2) return { allowed: true, reason: 'Cool-down elapsed; one probe attempt is allowed.' };
    return { allowed: false, reason: 'Breaker open for another ' + String(Math.max(0, probePairBackoffMs * 2 - waited)) + ' ms.' };
  }
  return { allowed: true, reason: 'Half-open: a single probe decides whether the class recovers.' };
}

/** Consecutive-failure streak ending at the newest record. */
export function probePairFailureStreak(records: readonly AttemptRecord[]): number {
  let streak = 0;
  for (let i = records.length - 1; i >= 0; i--) {
    if (probePairIsFailure(records[i].outcome)) streak++;
    else break;
  }
  return streak;
}

/** Records inside the trailing observation window. */
export function probePairRecent(records: readonly AttemptRecord[]): readonly AttemptRecord[] {
  return records.slice(-probePairWindow);
}

/** Band label for dashboards: solid, watch, or risk. */
export function probePairHealthBand(records: readonly AttemptRecord[]): 'solid' | 'watch' | 'risk' {
  const score = probePairScore(records);
  if (score.breaker !== 'closed') return 'risk';
  if (score.successRate < 0.7 || score.trend < -0.15) return 'watch';
  return 'solid';
}

/** Timestamp of the next allowed retry after the current streak, given now. */
export function probePairNextRetryAt(records: readonly AttemptRecord[], now: number): number {
  const streak = probePairFailureStreak(records);
  if (streak === 0) return now;
  return now + probePairRetryDelay(streak);
}

/** Trip plan after a fresh trip: when probing starts and when the class resets. */
export function probePairTripPlan(now: number): { probeAt: number; resetAt: number } {
  return { probeAt: now + probePairBackoffMs * 2, resetAt: now + probePairBackoffMs * 4 };
}

/** Prose summary of a scorecard. */
export function probePairDescribe(score: ReliabilityScore): string {
  const state = score.breaker === 'closed' ? 'closed' : score.breaker === 'open' ? 'open (tripped)' : 'half-open (probing)';
  return score.actionClass + ': ' + Math.round(score.successRate * 100) + '% success over ' + String(score.sampleSize) + ' attempts, trend ' + (score.trend >= 0 ? '+' : '') + score.trend.toFixed(2) + ', breaker ' + state + '.';
}

/** Trend direction of the success rate across the record halves. */
export function probePairTrend(records: readonly AttemptRecord[]): { direction: 'improving' | 'steady' | 'decaying'; delta: number; detail: string } {
  const score = probePairScore(records);
  const direction = score.trend > 0.05 ? 'improving' : score.trend < -0.05 ? 'decaying' : 'steady';
  const detail = 'Success moved ' + (score.trend >= 0 ? '+' : '') + score.trend.toFixed(2) + ' between the older and newer halves of ' + String(records.length) + ' record(s).';
  return { direction, delta: score.trend, detail };
}

/** Half-open gate check: is a recovery probe allowed right now? */
export function probePairHalfOpenCheck(records: readonly AttemptRecord[], now: number): { probe: boolean; reason: string } {
  const score = probePairScore(records);
  if (score.breaker === 'closed') return { probe: false, reason: 'Breaker closed; no probe needed.' };
  if (score.breaker === 'half-open') return { probe: true, reason: 'Already half-open: the in-flight probe decides recovery.' };
  const sinceTrip = score.trippedAt === null ? Number.MAX_SAFE_INTEGER : now - score.trippedAt;
  if (sinceTrip >= probePairBackoffMs * 2) return { probe: true, reason: 'Cool-down of ' + String(probePairBackoffMs * 2) + ' ms has elapsed; one probe may run.' };
  return { probe: false, reason: 'Breaker stays open for another ' + String(Math.max(0, probePairBackoffMs * 2 - sinceTrip)) + ' ms before probing.' };
}

/** 0..1 proximity to tripping the breaker within the current window. */
export function probePairTripRisk(records: readonly AttemptRecord[]): number {
  const recent = probePairRecent(records);
  const failures = recent.filter((record) => probePairIsFailure(record.outcome)).length;
  return Math.min(1, failures / Math.max(1, probePairThreshold));
}

/** Milliseconds until a probe is allowed after the last failure; null when nothing is pending. */
export function probePairRecoveryEta(records: readonly AttemptRecord[], now: number): number | null {
  const lastFailure = [...records].reverse().find((record) => probePairIsFailure(record.outcome));
  if (!lastFailure) return null;
  return Math.max(0, lastFailure.at + probePairBackoffMs * 2 - now);
}

/** Latency brief: mean and worst latency across the records, in prose. */
export function probePairLatencyBrief(records: readonly AttemptRecord[]): string {
  if (records.length === 0) return 'No attempts recorded; latency unknown.';
  const mean = records.reduce((sum, record) => sum + record.latencyMs, 0) / records.length;
  const worst = records.reduce((best, record) => Math.max(best, record.latencyMs), 0);
  return 'Mean latency ' + String(Math.round(mean)) + ' ms, worst ' + String(worst) + ' ms over ' + String(records.length) + ' attempt(s).';
}

/** Escalation level 0-3 with the action it calls for. */
export function probePairEscalation(records: readonly AttemptRecord[]): { level: 0 | 1 | 2 | 3; action: string } {
  const score = probePairScore(records);
  const streak = probePairFailureStreak(records);
  if (score.breaker === 'open') return { level: 3, action: 'park the class and surface the trip to the user with evidence' };
  if (score.breaker === 'half-open' || streak >= probePairThreshold) return { level: 2, action: 'stop and evaluate before the next attempt' };
  if (score.trend < -0.15 || score.successRate < 0.7) return { level: 1, action: 'watch the class and shrink its blast radius' };
  return { level: 0, action: 'no action; the class is healthy' };
}

/** Apply the policy to a hypothetical outcome sequence: what would happen. */
export function probePairSimulate(outcomes: readonly AttemptOutcomeValue[]): { failures: number; wouldTrip: boolean; breaker: BreakerStateValue } {
  let failures = 0;
  let tripped = false;
  const seen: AttemptOutcomeValue[] = [];
  for (const outcome of outcomes) {
    seen.push(outcome);
    if (probePairIsFailure(outcome)) failures++;
    const recent = seen.slice(-probePairWindow);
    const misses = recent.filter((entry) => probePairIsFailure(entry)).length;
    if (misses >= probePairThreshold) tripped = true;
  }
  const breaker: BreakerStateValue = tripped ? 'open' : 'closed';
  return { failures, wouldTrip: tripped, breaker };
}

/** Retry budget state: how many attempts the window still allows. */
export function probePairBudget(records: readonly AttemptRecord[]): { retriesUsed: number; retriesLeft: number; capped: boolean } {
  const recent = probePairRecent(records);
  const retriesUsed = recent.reduce((sum, record) => sum + record.retries, 0);
  const ceiling = probePairThreshold * 2;
  const retriesLeft = Math.max(0, ceiling - retriesUsed);
  return { retriesUsed, retriesLeft, capped: retriesLeft === 0 };
}

/** One-line health line for dashboards. */
export function probePairHealthLine(records: readonly AttemptRecord[]): string {
  const band = probePairHealthBand(records);
  const score = probePairScore(records);
  return band.toUpperCase() + ' | ' + Math.round(score.successRate * 100) + '% over ' + String(score.sampleSize) + ' | trend ' + (score.trend >= 0 ? '+' : '') + score.trend.toFixed(2);
}

/** Prose contrast with a sibling policy’s shape. */
export function probePairContrast(other: { id: string; threshold: number; window: number; backoffMs: number }): string {
  const lines: string[] = [];
  lines.push('This policy trips at ' + String(probePairThreshold) + ' misses in a ' + String(probePairWindow) + '-record window; ' + other.id + ' trips at ' + String(other.threshold) + ' in ' + String(other.window) + '.');
  if (probePairBackoffMs < other.backoffMs) {
    lines.push('It backs off faster (' + String(probePairBackoffMs) + ' ms base vs ' + String(other.backoffMs) + ' ms).');
  } else {
    lines.push('It backs off more patiently (' + String(probePairBackoffMs) + ' ms base vs ' + String(other.backoffMs) + ' ms).');
  }
  return lines.join(' ');
}

/** Latency percentiles (p50, p90) across the records, for dashboards. */
export function probePairLatencyPercentiles(records: readonly AttemptRecord[]): { p50Ms: number; p90Ms: number; samples: number } {
  if (records.length === 0) return { p50Ms: 0, p90Ms: 0, samples: 0 };
  const sorted = records.map((record) => record.latencyMs).sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  return { p50Ms: at(0.5), p90Ms: at(0.9), samples: sorted.length };
}

/** Flat export row for notebooks and dashboards. */
export function probePairExportRow(score: ReliabilityScore): Readonly<Record<string, string | number>> {
  return {
    policy: probePairPolicy.id,
    actionClass: score.actionClass,
    successRate: Number(score.successRate.toFixed(4)),
    sampleSize: score.sampleSize,
    trend: Number(score.trend.toFixed(4)),
    breaker: score.breaker,
    threshold: probePairThreshold,
    window: probePairWindow,
  };
}

/** Worked example: a window of attempts and what the policy concludes. */
export const probePairExample = {
  records: [
    { id: 'ex-1', actionClass: 'draft-follow-up', at: 0, outcome: 'success', latencyMs: 900, retries: 0 },
    { id: 'ex-2', actionClass: 'draft-follow-up', at: 60_000, outcome: 'failed', latencyMs: 1400, retries: 1 },
    { id: 'ex-3', actionClass: 'draft-follow-up', at: 120_000, outcome: 'success', latencyMs: 1100, retries: 0 },
    { id: 'ex-4', actionClass: 'draft-follow-up', at: 180_000, outcome: 'timeout', latencyMs: 5000, retries: 2 },
    { id: 'ex-5', actionClass: 'draft-follow-up', at: 240_000, outcome: 'success', latencyMs: 800, retries: 0 },
  ] as readonly AttemptRecord[],
  expectedVerdict: 'degraded' as 'healthy' | 'degraded' | 'tripped',
  interpretation: "With 2 misses needed inside a 6-record window, this five-record stretch crosses the line and the class degrades.",
};

/** Outcome histogram across the records: every AttemptOutcomeValue counted. */
export function probePairFailureHistogram(records: readonly AttemptRecord[]): { success: number; failed: number; timeout: number; cancelled: number; failureShare: number } {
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
export function probePairRecoveryPlan(records: readonly AttemptRecord[]): readonly string[] {
  const escalation = probePairEscalation(records);
  const plan: string[] = [];
  if (escalation.level >= 2) plan.push('stop new attempts and evaluate the class with fresh evidence');
  if (escalation.level >= 1) plan.push('shrink the blast radius: park dependent work until the class stabilizes');
  if (probePairWindow < 6) plan.push('widen the observation window; the current one is too small to trust');
  if (plan.length === 0) plan.push('no recovery steps needed; keep collecting attempt records');
  plan.push(escalation.action);
  return plan;
}
