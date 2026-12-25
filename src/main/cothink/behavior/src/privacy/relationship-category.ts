import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Relationship Category Guard: Personal relationship topics are flagged, never profiled. */
export const relationshipCategoryGuard: PrivacyGuard = {
  id: 'relationship-category',
  name: "Relationship Category Guard",
  description: "Personal relationship topics are flagged, never profiled.",
  category: 'relationships',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const relationshipCategoryRules: readonly string[] = ["flag category", "no attribute mining", "aggregate only", "short retention 7d"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function relationshipCategoryScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const text = JSON.stringify(meta).toLowerCase();
  const markers = ['partner', 'family', 'wedding', 'divorce', 'anniversary', 'date night'];
  const hit = markers.some((m) => text.includes(m));
  return hit ? { allowed: false, flagged: true, reason: 'relationship category: no attribute mining' } : { allowed: true, flagged: false, reason: 'no relationship markers' };
}

/** Violations found in a batch, as reason strings. */
export function relationshipCategoryViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = relationshipCategoryScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function relationshipCategoryRedact(value: string): string {
  return relationshipCategoryGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function relationshipCategorySummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = relationshipCategoryScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function relationshipCategoryRetentionDays(): number {
  return 7; // sensitive categories: short retention by design
}

/** Prose explanation of one screening verdict. */
export function relationshipCategoryExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${relationshipCategoryGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function relationshipCategoryPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: relationshipCategoryGuard.id, category: relationshipCategoryGuard.category, blocking: relationshipCategoryGuard.blocking, retentionDays: relationshipCategoryRetentionDays(), rules: relationshipCategoryRules };
}

/** Batch screening verdicts in event order. */
export function relationshipCategoryScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: relationshipCategoryScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function relationshipCategoryMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = relationshipCategorySummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function relationshipCategoryJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = relationshipCategoryScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function relationshipCategoryScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = relationshipCategoryScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: relationshipCategoryGuard.category, blocking: relationshipCategoryGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function relationshipCategoryScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = relationshipCategoryScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = relationshipCategoryRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = relationshipCategoryScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function relationshipCategoryEnforcementBrief(): string {
  const posture = relationshipCategoryGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${relationshipCategoryGuard.name} is ${posture} over '${relationshipCategoryGuard.category}' evidence; retention ${relationshipCategoryRetentionDays()}d; rules: ${relationshipCategoryRules.join('; ')}.`;
}
