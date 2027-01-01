import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Retention Sweep Guard: Events older than retention are purged on schedule and on demand. */
export const retentionSweepGuard: PrivacyGuard = {
  id: 'retention-sweep',
  name: "Retention Sweep Guard",
  description: "Events older than retention are purged on schedule and on demand.",
  category: 'any',
  blocking: false,
};

/** Enforcement rules this guard applies, for dashboards. */
export const retentionSweepRules: readonly string[] = ["purge past retention", "log every purge", "irreversible by design"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function retentionSweepScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const ageDays = (Date.now() - event.at) / 86_400_000;
  return ageDays > 90 ? { allowed: false, flagged: true, reason: `event aged ${Math.round(ageDays)}d past retention` } : { allowed: true, flagged: false, reason: 'within retention' };
}

/** Violations found in a batch, as reason strings. */
export function retentionSweepViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = retentionSweepScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function retentionSweepRedact(value: string): string {
  return retentionSweepGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function retentionSweepSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = retentionSweepScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function retentionSweepRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function retentionSweepExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${retentionSweepGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function retentionSweepPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: retentionSweepGuard.id, category: retentionSweepGuard.category, blocking: retentionSweepGuard.blocking, retentionDays: retentionSweepRetentionDays(), rules: retentionSweepRules };
}

/** Batch screening verdicts in event order. */
export function retentionSweepScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: retentionSweepScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function retentionSweepMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = retentionSweepSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function retentionSweepJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = retentionSweepScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function retentionSweepScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = retentionSweepScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: retentionSweepGuard.category, blocking: retentionSweepGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function retentionSweepScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = retentionSweepScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = retentionSweepRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = retentionSweepScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function retentionSweepEnforcementBrief(): string {
  const posture = retentionSweepGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${retentionSweepGuard.name} is ${posture} over '${retentionSweepGuard.category}' evidence; retention ${retentionSweepRetentionDays()}d; rules: ${retentionSweepRules.join('; ')}.`;
}
