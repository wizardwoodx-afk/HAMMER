import { retryBackoffPolicy, retryBackoffScore, retryBackoffEvaluate, retryBackoffNote } from './retry-backoff';
import { breakerThresholdsPolicy, breakerThresholdsScore, breakerThresholdsEvaluate, breakerThresholdsNote } from './breaker-thresholds';
import { sloTargetsPolicy, sloTargetsScore, sloTargetsEvaluate, sloTargetsNote } from './slo-targets';
import { degradationAlarmPolicy, degradationAlarmScore, degradationAlarmEvaluate, degradationAlarmNote } from './degradation-alarm';
import { timeoutBudgetPolicy, timeoutBudgetScore, timeoutBudgetEvaluate, timeoutBudgetNote } from './timeout-budget';
import { fallbackChainPolicy, fallbackChainScore, fallbackChainEvaluate, fallbackChainNote } from './fallback-chain';
import { idempotencyKeysPolicy, idempotencyKeysScore, idempotencyKeysEvaluate, idempotencyKeysNote } from './idempotency-keys';
import { attemptJournalPolicy, attemptJournalScore, attemptJournalEvaluate, attemptJournalNote } from './attempt-journal';
import { quietRetryPolicy, quietRetryScore, quietRetryEvaluate, quietRetryNote } from './quiet-retry';
import { userEscalationPolicy, userEscalationScore, userEscalationEvaluate, userEscalationNote } from './user-escalation';
import { classQuarantinePolicy, classQuarantineScore, classQuarantineEvaluate, classQuarantineNote } from './class-quarantine';
import { recoveryCheckPolicy, recoveryCheckScore, recoveryCheckEvaluate, recoveryCheckNote } from './recovery-check';
import { successDefinitionPolicy, successDefinitionScore, successDefinitionEvaluate, successDefinitionNote } from './success-definition';
import { partialCreditPolicy, partialCreditScore, partialCreditEvaluate, partialCreditNote } from './partial-credit';
import { shadowModePolicy, shadowModeScore, shadowModeEvaluate, shadowModeNote } from './shadow-mode';
import { canaryRatePolicy, canaryRateScore, canaryRateEvaluate, canaryRateNote } from './canary-rate';
import { retryCeilingPolicy, retryCeilingScore, retryCeilingEvaluate, retryCeilingNote } from './retry-ceiling';
import { timeoutLadderPolicy, timeoutLadderScore, timeoutLadderEvaluate, timeoutLadderNote } from './timeout-ladder';
import { alertThrottlePolicy, alertThrottleScore, alertThrottleEvaluate, alertThrottleNote } from './alert-throttle';
import { evidenceFirstPolicy, evidenceFirstScore, evidenceFirstEvaluate, evidenceFirstNote } from './evidence-first';
import { flakeWatchPolicy, flakeWatchScore, flakeWatchEvaluate, flakeWatchNote } from './flake-watch';
import { probePairPolicy, probePairScore, probePairEvaluate, probePairNote } from './probe-pair';
import { saturationGuardPolicy, saturationGuardScore, saturationGuardEvaluate, saturationGuardNote } from './saturation-guard';
import { latencyFloorPolicy, latencyFloorScore, latencyFloorEvaluate, latencyFloorNote } from './latency-floor';
import { staggerRetryPolicy, staggerRetryScore, staggerRetryEvaluate, staggerRetryNote } from './stagger-retry';
import { durableQueuePolicy, durableQueueScore, durableQueueEvaluate, durableQueueNote } from './durable-queue';
import { successStreakPolicy, successStreakScore, successStreakEvaluate, successStreakNote } from './success-streak';
import { circuitNotesPolicy, circuitNotesScore, circuitNotesEvaluate, circuitNotesNote } from './circuit-notes';
import { budgetGuardPolicy, budgetGuardScore, budgetGuardEvaluate, budgetGuardNote } from './budget-guard';
import { quietHoursPolicy, quietHoursScore, quietHoursEvaluate, quietHoursNote } from './quiet-hours';
import { schemaDriftGuardPolicy, schemaDriftGuardScore, schemaDriftGuardEvaluate, schemaDriftGuardNote } from './schema-drift-guard';
import { quotaPacingPolicy, quotaPacingScore, quotaPacingEvaluate, quotaPacingNote } from './quota-pacing';
import { cacheStaleWatchPolicy, cacheStaleWatchScore, cacheStaleWatchEvaluate, cacheStaleWatchNote } from './cache-stale-watch';
import { regressionWindowPolicy, regressionWindowScore, regressionWindowEvaluate, regressionWindowNote } from './regression-window';
import { rollbackDrillPolicy, rollbackDrillScore, rollbackDrillEvaluate, rollbackDrillNote } from './rollback-drill';
import { dependencyHealthPolicy, dependencyHealthScore, dependencyHealthEvaluate, dependencyHealthNote } from './dependency-health';
import { fallbackRehearsalPolicy, fallbackRehearsalScore, fallbackRehearsalEvaluate, fallbackRehearsalNote } from './fallback-rehearsal';
import { quotaHeadroomPolicy, quotaHeadroomScore, quotaHeadroomEvaluate, quotaHeadroomNote } from './quota-headroom';
import { retryLedgerPolicy, retryLedgerScore, retryLedgerEvaluate, retryLedgerNote } from './retry-ledger';

import type { AttemptRecord, BreakerStateValue, ReliabilityPolicySpec, ReliabilityScore } from '../types';

/** Every reliability policy, in registry order. */
export const HORIZON_RELIABILITY_POLICIES: readonly ReliabilityPolicySpec[] = [
  retryBackoffPolicy,
  breakerThresholdsPolicy,
  sloTargetsPolicy,
  degradationAlarmPolicy,
  timeoutBudgetPolicy,
  fallbackChainPolicy,
  idempotencyKeysPolicy,
  attemptJournalPolicy,
  quietRetryPolicy,
  userEscalationPolicy,
  classQuarantinePolicy,
  recoveryCheckPolicy,
  successDefinitionPolicy,
  partialCreditPolicy,
  shadowModePolicy,
  canaryRatePolicy,
  retryCeilingPolicy,
  timeoutLadderPolicy,
  alertThrottlePolicy,
  evidenceFirstPolicy,
  flakeWatchPolicy,
  probePairPolicy,
  saturationGuardPolicy,
  latencyFloorPolicy,
  staggerRetryPolicy,
  durableQueuePolicy,
  successStreakPolicy,
  circuitNotesPolicy,
  budgetGuardPolicy,
  quietHoursPolicy,
  schemaDriftGuardPolicy,
  quotaPacingPolicy,
  cacheStaleWatchPolicy,
  regressionWindowPolicy,
  rollbackDrillPolicy,
  dependencyHealthPolicy,
  fallbackRehearsalPolicy,
  quotaHeadroomPolicy,
  retryLedgerPolicy,
];

export const RELIABILITY_POLICY_COUNT = HORIZON_RELIABILITY_POLICIES.length;

/** Key to spec lookup. */
export const RELIABILITY_REGISTRY: Readonly<Record<string, ReliabilityPolicySpec>> = {
  "retry-backoff": retryBackoffPolicy,
  "breaker-thresholds": breakerThresholdsPolicy,
  "slo-targets": sloTargetsPolicy,
  "degradation-alarm": degradationAlarmPolicy,
  "timeout-budget": timeoutBudgetPolicy,
  "fallback-chain": fallbackChainPolicy,
  "idempotency-keys": idempotencyKeysPolicy,
  "attempt-journal": attemptJournalPolicy,
  "quiet-retry": quietRetryPolicy,
  "user-escalation": userEscalationPolicy,
  "class-quarantine": classQuarantinePolicy,
  "recovery-check": recoveryCheckPolicy,
  "success-definition": successDefinitionPolicy,
  "partial-credit": partialCreditPolicy,
  "shadow-mode": shadowModePolicy,
  "canary-rate": canaryRatePolicy,
  "retry-ceiling": retryCeilingPolicy,
  "timeout-ladder": timeoutLadderPolicy,
  "alert-throttle": alertThrottlePolicy,
  "evidence-first": evidenceFirstPolicy,
  "flake-watch": flakeWatchPolicy,
  "probe-pair": probePairPolicy,
  "saturation-guard": saturationGuardPolicy,
  "latency-floor": latencyFloorPolicy,
  "stagger-retry": staggerRetryPolicy,
  "durable-queue": durableQueuePolicy,
  "success-streak": successStreakPolicy,
  "circuit-notes": circuitNotesPolicy,
  "budget-guard": budgetGuardPolicy,
  "quiet-hours": quietHoursPolicy,
  "schema-drift-guard": schemaDriftGuardPolicy,
  "quota-pacing": quotaPacingPolicy,
  "cache-stale-watch": cacheStaleWatchPolicy,
  "regression-window": regressionWindowPolicy,
  "rollback-drill": rollbackDrillPolicy,
  "dependency-health": dependencyHealthPolicy,
  "fallback-rehearsal": fallbackRehearsalPolicy,
  "quota-headroom": quotaHeadroomPolicy,
  "retry-ledger": retryLedgerPolicy,
};

/** Scorer dispatch: policy id to score function. */
export const RELIABILITY_SCORERS: Readonly<Record<string, (records: readonly AttemptRecord[]) => ReliabilityScore>> = {
  "retry-backoff": retryBackoffScore,
  "breaker-thresholds": breakerThresholdsScore,
  "slo-targets": sloTargetsScore,
  "degradation-alarm": degradationAlarmScore,
  "timeout-budget": timeoutBudgetScore,
  "fallback-chain": fallbackChainScore,
  "idempotency-keys": idempotencyKeysScore,
  "attempt-journal": attemptJournalScore,
  "quiet-retry": quietRetryScore,
  "user-escalation": userEscalationScore,
  "class-quarantine": classQuarantineScore,
  "recovery-check": recoveryCheckScore,
  "success-definition": successDefinitionScore,
  "partial-credit": partialCreditScore,
  "shadow-mode": shadowModeScore,
  "canary-rate": canaryRateScore,
  "retry-ceiling": retryCeilingScore,
  "timeout-ladder": timeoutLadderScore,
  "alert-throttle": alertThrottleScore,
  "evidence-first": evidenceFirstScore,
  "flake-watch": flakeWatchScore,
  "probe-pair": probePairScore,
  "saturation-guard": saturationGuardScore,
  "latency-floor": latencyFloorScore,
  "stagger-retry": staggerRetryScore,
  "durable-queue": durableQueueScore,
  "success-streak": successStreakScore,
  "circuit-notes": circuitNotesScore,
  "budget-guard": budgetGuardScore,
  "quiet-hours": quietHoursScore,
  "schema-drift-guard": schemaDriftGuardScore,
  "quota-pacing": quotaPacingScore,
  "cache-stale-watch": cacheStaleWatchScore,
  "regression-window": regressionWindowScore,
  "rollback-drill": rollbackDrillScore,
  "dependency-health": dependencyHealthScore,
  "fallback-rehearsal": fallbackRehearsalScore,
  "quota-headroom": quotaHeadroomScore,
  "retry-ledger": retryLedgerScore,
};

/** Evaluator dispatch: policy id to verdict function. */
export const RELIABILITY_EVALUATORS: Readonly<Record<string, (records: readonly AttemptRecord[]) => { verdict: 'healthy' | 'degraded' | 'tripped'; detail: string }>> = {
  "retry-backoff": retryBackoffEvaluate,
  "breaker-thresholds": breakerThresholdsEvaluate,
  "slo-targets": sloTargetsEvaluate,
  "degradation-alarm": degradationAlarmEvaluate,
  "timeout-budget": timeoutBudgetEvaluate,
  "fallback-chain": fallbackChainEvaluate,
  "idempotency-keys": idempotencyKeysEvaluate,
  "attempt-journal": attemptJournalEvaluate,
  "quiet-retry": quietRetryEvaluate,
  "user-escalation": userEscalationEvaluate,
  "class-quarantine": classQuarantineEvaluate,
  "recovery-check": recoveryCheckEvaluate,
  "success-definition": successDefinitionEvaluate,
  "partial-credit": partialCreditEvaluate,
  "shadow-mode": shadowModeEvaluate,
  "canary-rate": canaryRateEvaluate,
  "retry-ceiling": retryCeilingEvaluate,
  "timeout-ladder": timeoutLadderEvaluate,
  "alert-throttle": alertThrottleEvaluate,
  "evidence-first": evidenceFirstEvaluate,
  "flake-watch": flakeWatchEvaluate,
  "probe-pair": probePairEvaluate,
  "saturation-guard": saturationGuardEvaluate,
  "latency-floor": latencyFloorEvaluate,
  "stagger-retry": staggerRetryEvaluate,
  "durable-queue": durableQueueEvaluate,
  "success-streak": successStreakEvaluate,
  "circuit-notes": circuitNotesEvaluate,
  "budget-guard": budgetGuardEvaluate,
  "quiet-hours": quietHoursEvaluate,
  "schema-drift-guard": schemaDriftGuardEvaluate,
  "quota-pacing": quotaPacingEvaluate,
  "cache-stale-watch": cacheStaleWatchEvaluate,
  "regression-window": regressionWindowEvaluate,
  "rollback-drill": rollbackDrillEvaluate,
  "dependency-health": dependencyHealthEvaluate,
  "fallback-rehearsal": fallbackRehearsalEvaluate,
  "quota-headroom": quotaHeadroomEvaluate,
  "retry-ledger": retryLedgerEvaluate,
};

/** Usage notes keyed by policy id. */
export const RELIABILITY_NOTES: Readonly<Record<string, string>> = {
  "retry-backoff": retryBackoffNote,
  "breaker-thresholds": breakerThresholdsNote,
  "slo-targets": sloTargetsNote,
  "degradation-alarm": degradationAlarmNote,
  "timeout-budget": timeoutBudgetNote,
  "fallback-chain": fallbackChainNote,
  "idempotency-keys": idempotencyKeysNote,
  "attempt-journal": attemptJournalNote,
  "quiet-retry": quietRetryNote,
  "user-escalation": userEscalationNote,
  "class-quarantine": classQuarantineNote,
  "recovery-check": recoveryCheckNote,
  "success-definition": successDefinitionNote,
  "partial-credit": partialCreditNote,
  "shadow-mode": shadowModeNote,
  "canary-rate": canaryRateNote,
  "retry-ceiling": retryCeilingNote,
  "timeout-ladder": timeoutLadderNote,
  "alert-throttle": alertThrottleNote,
  "evidence-first": evidenceFirstNote,
  "flake-watch": flakeWatchNote,
  "probe-pair": probePairNote,
  "saturation-guard": saturationGuardNote,
  "latency-floor": latencyFloorNote,
  "stagger-retry": staggerRetryNote,
  "durable-queue": durableQueueNote,
  "success-streak": successStreakNote,
  "circuit-notes": circuitNotesNote,
  "budget-guard": budgetGuardNote,
  "quiet-hours": quietHoursNote,
  "schema-drift-guard": schemaDriftGuardNote,
  "quota-pacing": quotaPacingNote,
  "cache-stale-watch": cacheStaleWatchNote,
  "regression-window": regressionWindowNote,
  "rollback-drill": rollbackDrillNote,
  "dependency-health": dependencyHealthNote,
  "fallback-rehearsal": fallbackRehearsalNote,
  "quota-headroom": quotaHeadroomNote,
  "retry-ledger": retryLedgerNote,
};

/** Which policy guards which common action class; unmapped classes use the default. */
const POLICY_FOR_CLASS: Readonly<Record<string, string>> = {
  'draft-follow-up': 'quiet-retry',
  'schedule-hold': 'retry-backoff',
  'file-fetch': 'timeout-budget',
  'message-send': 'idempotency-keys',
  'calendar-write': 'fallback-chain',
  'journal-append': 'attempt-journal',
  'summarize-page': 'evidence-first',
};

/** The policy reached for when an action class has no mapping. */
export const RELIABILITY_DEFAULT_POLICY = 'retry-backoff';

/** Policy id that guards an action class. */
export function policyForClass(actionClass: string): string {
  return POLICY_FOR_CLASS[actionClass] ?? RELIABILITY_DEFAULT_POLICY;
}

/** Score one action class under its guarding policy. */
export function scoreClass(actionClass: string, records: readonly AttemptRecord[]): ReliabilityScore {
  const policyId = policyForClass(actionClass);
  const score = RELIABILITY_SCORERS[policyId];
  const scoped = records.filter((record) => record.actionClass === actionClass);
  if (score) return score(scoped);
  return { actionClass, successRate: 1, sampleSize: 0, trend: 0, breaker: 'closed', trippedAt: null };
}

/** Verdict for one action class under its guarding policy. */
export function evaluateClass(actionClass: string, records: readonly AttemptRecord[]): { verdict: 'healthy' | 'degraded' | 'tripped'; detail: string } {
  const evaluator = RELIABILITY_EVALUATORS[policyForClass(actionClass)];
  const scoped = records.filter((record) => record.actionClass === actionClass);
  if (evaluator) return evaluator(scoped);
  return { verdict: 'healthy', detail: 'No policy mapped for ' + actionClass + '; assumed healthy.' };
}

/** All action classes whose breaker is not closed, worst success rate first. */
export function openBreakers(records: readonly AttemptRecord[]): readonly { actionClass: string; policyId: string; breaker: BreakerStateValue; successRate: number }[] {
  const classes = new Set(records.map((record) => record.actionClass));
  const open: { actionClass: string; policyId: string; breaker: BreakerStateValue; successRate: number }[] = [];
  for (const actionClass of classes) {
    const score = scoreClass(actionClass, records);
    if (score.breaker !== 'closed') open.push({ actionClass, policyId: policyForClass(actionClass), breaker: score.breaker, successRate: score.successRate });
  }
  return open.sort((a, b) => a.successRate - b.successRate);
}

/** Prose note for one policy id, or a stable fallback line. */
export function reliabilityNoteFor(policyId: string): string {
  return RELIABILITY_NOTES[policyId] ?? 'No note recorded for this policy.';
}

/** Class-by-class health table under each class’s guarding policy, worst first. */
export function healthTable(records: readonly AttemptRecord[]): readonly { actionClass: string; policyId: string; verdict: 'healthy' | 'degraded' | 'tripped'; detail: string }[] {
  const classes = [...new Set(records.map((record) => record.actionClass))];
  const rows = classes.map((actionClass) => {
    const verdict = evaluateClass(actionClass, records);
    return { actionClass, policyId: policyForClass(actionClass), verdict: verdict.verdict, detail: verdict.detail };
  });
  const rank = (verdict: 'healthy' | 'degraded' | 'tripped'): number => (verdict === 'tripped' ? 0 : verdict === 'degraded' ? 1 : 2);
  return rows.sort((a, b) => rank(a.verdict) - rank(b.verdict));
}

/** Prose summary for a whole reliability review. */
export function reliabilityReview(records: readonly AttemptRecord[]): string {
  const table = healthTable(records);
  if (table.length === 0) return 'No attempts recorded; nothing to review yet.';
  const tripped = table.filter((row) => row.verdict === 'tripped').length;
  const degraded = table.filter((row) => row.verdict === 'degraded').length;
  return String(table.length) + ' class(es) reviewed: ' + String(tripped) + ' tripped, ' + String(degraded) + ' degraded. Worst: ' + table[0].actionClass + ' — ' + table[0].detail;
}

/** Engine-facing diagnostics: attempt volume plus breaker pressure. */
export function reliabilityDiagnostics(records: readonly AttemptRecord[]): { attempts: number; breakersOpen: number; worstClass: string | null } {
  const open = openBreakers(records);
  return { attempts: records.length, breakersOpen: open.length, worstClass: open.length > 0 ? open[0].actionClass : null };
}
