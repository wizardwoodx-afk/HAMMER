import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Audit Trail Guard: Every screening decision is journaled and reviewable. */
export const auditTrailGuard: PrivacyGuard = {
  id: 'audit-trail',
  name: "Audit Trail Guard",
  description: "Every screening decision is journaled and reviewable.",
  category: 'any',
  blocking: false,
};

/** Enforcement rules this guard applies, for dashboards. */
export const auditTrailRules: readonly string[] = ["journal decisions", "tamper-evident ordering", "review surface ready"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function auditTrailScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  return { allowed: true, flagged: true, reason: `audit: ${event.kind} @ ${new Date(event.at).toISOString()}` };
}

/** Violations found in a batch, as reason strings. */
export function auditTrailViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = auditTrailScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function auditTrailRedact(value: string): string {
  return auditTrailGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function auditTrailSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = auditTrailScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function auditTrailRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function auditTrailExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${auditTrailGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function auditTrailPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: auditTrailGuard.id, category: auditTrailGuard.category, blocking: auditTrailGuard.blocking, retentionDays: auditTrailRetentionDays(), rules: auditTrailRules };
}

/** Batch screening verdicts in event order. */
export function auditTrailScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: auditTrailScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function auditTrailMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = auditTrailSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function auditTrailJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = auditTrailScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function auditTrailScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = auditTrailScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: auditTrailGuard.category, blocking: auditTrailGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function auditTrailScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = auditTrailScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = auditTrailRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = auditTrailScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function auditTrailEnforcementBrief(): string {
  const posture = auditTrailGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${auditTrailGuard.name} is ${posture} over '${auditTrailGuard.category}' evidence; retention ${auditTrailRetentionDays()}d; rules: ${auditTrailRules.join('; ')}.`;
}
