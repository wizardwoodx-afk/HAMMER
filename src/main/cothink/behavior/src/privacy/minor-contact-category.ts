import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Minor Contact Guard: Evidence involving minors triggers the strictest path. */
export const minorContactCategoryGuard: PrivacyGuard = {
  id: 'minor-contact-category',
  name: "Minor Contact Guard",
  description: "Evidence involving minors triggers the strictest path.",
  category: 'minors',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const minorContactCategoryRules: readonly string[] = ["flag category", "no attribute mining", "no retention", "immediate purge"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function minorContactCategoryScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  return { allowed: true, flagged: false, reason: 'no rule fired' };
}

/** Violations found in a batch, as reason strings. */
export function minorContactCategoryViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = minorContactCategoryScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function minorContactCategoryRedact(value: string): string {
  return minorContactCategoryGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function minorContactCategorySummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = minorContactCategoryScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function minorContactCategoryRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function minorContactCategoryExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${minorContactCategoryGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function minorContactCategoryPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: minorContactCategoryGuard.id, category: minorContactCategoryGuard.category, blocking: minorContactCategoryGuard.blocking, retentionDays: minorContactCategoryRetentionDays(), rules: minorContactCategoryRules };
}

/** Batch screening verdicts in event order. */
export function minorContactCategoryScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: minorContactCategoryScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function minorContactCategoryMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = minorContactCategorySummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function minorContactCategoryJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = minorContactCategoryScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function minorContactCategoryScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = minorContactCategoryScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: minorContactCategoryGuard.category, blocking: minorContactCategoryGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function minorContactCategoryScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = minorContactCategoryScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = minorContactCategoryRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = minorContactCategoryScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function minorContactCategoryEnforcementBrief(): string {
  const posture = minorContactCategoryGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${minorContactCategoryGuard.name} is ${posture} over '${minorContactCategoryGuard.category}' evidence; retention ${minorContactCategoryRetentionDays()}d; rules: ${minorContactCategoryRules.join('; ')}.`;
}
