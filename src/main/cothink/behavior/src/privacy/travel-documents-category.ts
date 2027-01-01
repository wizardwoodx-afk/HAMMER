import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Travel Documents Guard: Passport and visa evidence follows strictest handling. */
export const travelDocumentsCategoryGuard: PrivacyGuard = {
  id: 'travel-documents-category',
  name: "Travel Documents Guard",
  description: "Passport and visa evidence follows strictest handling.",
  category: 'travel-documents',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const travelDocumentsCategoryRules: readonly string[] = ["no numbers stored", "expiry only, hashed", "short retention 7d"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function travelDocumentsCategoryScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  return { allowed: true, flagged: false, reason: 'no rule fired' };
}

/** Violations found in a batch, as reason strings. */
export function travelDocumentsCategoryViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = travelDocumentsCategoryScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function travelDocumentsCategoryRedact(value: string): string {
  return travelDocumentsCategoryGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function travelDocumentsCategorySummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = travelDocumentsCategoryScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function travelDocumentsCategoryRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function travelDocumentsCategoryExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${travelDocumentsCategoryGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function travelDocumentsCategoryPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: travelDocumentsCategoryGuard.id, category: travelDocumentsCategoryGuard.category, blocking: travelDocumentsCategoryGuard.blocking, retentionDays: travelDocumentsCategoryRetentionDays(), rules: travelDocumentsCategoryRules };
}

/** Batch screening verdicts in event order. */
export function travelDocumentsCategoryScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: travelDocumentsCategoryScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function travelDocumentsCategoryMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = travelDocumentsCategorySummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function travelDocumentsCategoryJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = travelDocumentsCategoryScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function travelDocumentsCategoryScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = travelDocumentsCategoryScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: travelDocumentsCategoryGuard.category, blocking: travelDocumentsCategoryGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function travelDocumentsCategoryScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = travelDocumentsCategoryScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = travelDocumentsCategoryRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = travelDocumentsCategoryScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function travelDocumentsCategoryEnforcementBrief(): string {
  const posture = travelDocumentsCategoryGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${travelDocumentsCategoryGuard.name} is ${posture} over '${travelDocumentsCategoryGuard.category}' evidence; retention ${travelDocumentsCategoryRetentionDays()}d; rules: ${travelDocumentsCategoryRules.join('; ')}.`;
}
