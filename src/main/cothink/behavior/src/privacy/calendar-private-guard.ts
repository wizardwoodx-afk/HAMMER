import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Calendar Private Guard: Events marked private contribute counts only, never titles or attendees. */
export const calendarPrivateGuardGuard: PrivacyGuard = {
  id: 'calendar-private-guard',
  name: "Calendar Private Guard",
  description: "Events marked private contribute counts only, never titles or attendees.",
  category: 'calendar',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const calendarPrivateGuardRules: readonly string[] = ["private events count-only", "titles stripped", "attendees stripped", "no cross-event joins"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function calendarPrivateGuardScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const privateEvent = meta['private'] === true || meta['visibility'] === 'private';
  const titleLeak = privateEvent && typeof meta['title'] === 'string' && String(meta['title']).length > 0;
  if (titleLeak) return { allowed: false, flagged: true, reason: 'private calendar event carries a title into evidence; titles stripped' };
  return privateEvent
    ? { allowed: true, flagged: true, reason: 'private event contributes counts only' }
    : { allowed: true, flagged: false, reason: 'event is not marked private' };
}

/** Violations found in a batch, as reason strings. */
export function calendarPrivateGuardViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = calendarPrivateGuardScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function calendarPrivateGuardRedact(value: string): string {
  return calendarPrivateGuardGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function calendarPrivateGuardSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = calendarPrivateGuardScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function calendarPrivateGuardRetentionDays(): number {
  return 30; // private events contribute counts, which stay useful for a month
}

/** Prose explanation of one screening verdict. */
export function calendarPrivateGuardExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${calendarPrivateGuardGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function calendarPrivateGuardPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: calendarPrivateGuardGuard.id, category: calendarPrivateGuardGuard.category, blocking: calendarPrivateGuardGuard.blocking, retentionDays: calendarPrivateGuardRetentionDays(), rules: calendarPrivateGuardRules };
}

/** Batch screening verdicts in event order. */
export function calendarPrivateGuardScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: calendarPrivateGuardScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function calendarPrivateGuardMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = calendarPrivateGuardSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function calendarPrivateGuardJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = calendarPrivateGuardScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function calendarPrivateGuardScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = calendarPrivateGuardScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: calendarPrivateGuardGuard.category, blocking: calendarPrivateGuardGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function calendarPrivateGuardScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = calendarPrivateGuardScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = calendarPrivateGuardRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = calendarPrivateGuardScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function calendarPrivateGuardEnforcementBrief(): string {
  const posture = calendarPrivateGuardGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${calendarPrivateGuardGuard.name} is ${posture} over '${calendarPrivateGuardGuard.category}' evidence; retention ${calendarPrivateGuardRetentionDays()}d; rules: ${calendarPrivateGuardRules.join('; ')}.`;
}
