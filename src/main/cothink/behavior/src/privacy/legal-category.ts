import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Legal Category Guard: Legal-topic evidence is flagged and kept out of attribute mining. */
export const legalCategoryGuard: PrivacyGuard = {
  id: 'legal-category',
  name: "Legal Category Guard",
  description: "Legal-topic evidence is flagged and kept out of attribute mining.",
  category: 'legal',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const legalCategoryRules: readonly string[] = ["flag category", "strip raw text", "no attribute mining", "short retention 7d"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function legalCategoryScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const text = JSON.stringify(meta).toLowerCase();
  const markers = ['lawsuit', 'attorney', 'court date', 'nda', 'litigation', 'settlement', 'lease dispute', 'contract dispute'];
  const hit = markers.some((m) => text.includes(m));
  return hit ? { allowed: false, flagged: true, reason: 'legal category: aggregate only, raw text stripped' } : { allowed: true, flagged: false, reason: 'no legal markers' };
}

/** Violations found in a batch, as reason strings. */
export function legalCategoryViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = legalCategoryScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function legalCategoryRedact(value: string): string {
  return legalCategoryGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function legalCategorySummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = legalCategoryScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function legalCategoryRetentionDays(): number {
  return 7; // sensitive categories: short retention by design
}

/** Prose explanation of one screening verdict. */
export function legalCategoryExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${legalCategoryGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function legalCategoryPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: legalCategoryGuard.id, category: legalCategoryGuard.category, blocking: legalCategoryGuard.blocking, retentionDays: legalCategoryRetentionDays(), rules: legalCategoryRules };
}

/** Batch screening verdicts in event order. */
export function legalCategoryScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: legalCategoryScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function legalCategoryMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = legalCategorySummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function legalCategoryJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = legalCategoryScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function legalCategoryScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = legalCategoryScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: legalCategoryGuard.category, blocking: legalCategoryGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function legalCategoryScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = legalCategoryScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = legalCategoryRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = legalCategoryScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function legalCategoryEnforcementBrief(): string {
  const posture = legalCategoryGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${legalCategoryGuard.name} is ${posture} over '${legalCategoryGuard.category}' evidence; retention ${legalCategoryRetentionDays()}d; rules: ${legalCategoryRules.join('; ')}.`;
}
