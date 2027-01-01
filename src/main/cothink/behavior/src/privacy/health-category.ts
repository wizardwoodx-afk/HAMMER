import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Health Category Guard: Health-topic evidence is flagged and never stored as raw text. */
export const healthCategoryGuard: PrivacyGuard = {
  id: 'health-category',
  name: "Health Category Guard",
  description: "Health-topic evidence is flagged and never stored as raw text.",
  category: 'health',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const healthCategoryRules: readonly string[] = ["flag category", "strip raw text", "aggregate only", "short retention 7d"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function healthCategoryScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const text = JSON.stringify(meta).toLowerCase();
  const markers = ['health', 'symptom', 'doctor', 'medication', 'diagnosis', 'therapy', 'sleep score'];
  const hit = markers.some((m) => text.includes(m));
  return hit ? { allowed: false, flagged: true, reason: 'health category: aggregate only, raw text stripped' } : { allowed: true, flagged: false, reason: 'no health markers' };
}

/** Violations found in a batch, as reason strings. */
export function healthCategoryViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = healthCategoryScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function healthCategoryRedact(value: string): string {
  return healthCategoryGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function healthCategorySummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = healthCategoryScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function healthCategoryRetentionDays(): number {
  return 7; // sensitive categories: short retention by design
}

/** Prose explanation of one screening verdict. */
export function healthCategoryExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${healthCategoryGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function healthCategoryPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: healthCategoryGuard.id, category: healthCategoryGuard.category, blocking: healthCategoryGuard.blocking, retentionDays: healthCategoryRetentionDays(), rules: healthCategoryRules };
}

/** Batch screening verdicts in event order. */
export function healthCategoryScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: healthCategoryScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function healthCategoryMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = healthCategorySummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function healthCategoryJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = healthCategoryScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function healthCategoryScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = healthCategoryScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: healthCategoryGuard.category, blocking: healthCategoryGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function healthCategoryScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = healthCategoryScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = healthCategoryRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = healthCategoryScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function healthCategoryEnforcementBrief(): string {
  const posture = healthCategoryGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${healthCategoryGuard.name} is ${posture} over '${healthCategoryGuard.category}' evidence; retention ${healthCategoryRetentionDays()}d; rules: ${healthCategoryRules.join('; ')}.`;
}
