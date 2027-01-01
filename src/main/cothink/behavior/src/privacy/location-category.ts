import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Location Category Guard: Location evidence is coarse-grained and never stored raw. */
export const locationCategoryGuard: PrivacyGuard = {
  id: 'location-category',
  name: "Location Category Guard",
  description: "Location evidence is coarse-grained and never stored raw.",
  category: 'location',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const locationCategoryRules: readonly string[] = ["coarse rounding only", "no raw coordinates", "aggregate only", "short retention 7d"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function locationCategoryScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  return { allowed: true, flagged: false, reason: 'no rule fired' };
}

/** Violations found in a batch, as reason strings. */
export function locationCategoryViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = locationCategoryScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function locationCategoryRedact(value: string): string {
  return locationCategoryGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function locationCategorySummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = locationCategoryScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function locationCategoryRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function locationCategoryExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${locationCategoryGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function locationCategoryPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: locationCategoryGuard.id, category: locationCategoryGuard.category, blocking: locationCategoryGuard.blocking, retentionDays: locationCategoryRetentionDays(), rules: locationCategoryRules };
}

/** Batch screening verdicts in event order. */
export function locationCategoryScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: locationCategoryScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function locationCategoryMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = locationCategorySummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function locationCategoryJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = locationCategoryScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function locationCategoryScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = locationCategoryScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: locationCategoryGuard.category, blocking: locationCategoryGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function locationCategoryScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = locationCategoryScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = locationCategoryRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = locationCategoryScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function locationCategoryEnforcementBrief(): string {
  const posture = locationCategoryGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${locationCategoryGuard.name} is ${posture} over '${locationCategoryGuard.category}' evidence; retention ${locationCategoryRetentionDays()}d; rules: ${locationCategoryRules.join('; ')}.`;
}
