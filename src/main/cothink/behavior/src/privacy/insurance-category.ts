import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Insurance Category Guard: Insurance-topic evidence follows strict aggregate-only handling. */
export const insuranceCategoryGuard: PrivacyGuard = {
  id: 'insurance-category',
  name: "Insurance Category Guard",
  description: "Insurance-topic evidence follows strict aggregate-only handling.",
  category: 'insurance',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const insuranceCategoryRules: readonly string[] = ["flag category", "strip raw text", "aggregate only", "short retention 7d"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function insuranceCategoryScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const text = JSON.stringify(meta).toLowerCase();
  const markers = ['premium', 'claim', 'deductible', 'policy number', 'coverage', 'beneficiary', 'underwriter'];
  const hit = markers.some((m) => text.includes(m));
  return hit ? { allowed: false, flagged: true, reason: 'insurance category: aggregate only, raw text stripped' } : { allowed: true, flagged: false, reason: 'no insurance markers' };
}

/** Violations found in a batch, as reason strings. */
export function insuranceCategoryViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = insuranceCategoryScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function insuranceCategoryRedact(value: string): string {
  return insuranceCategoryGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function insuranceCategorySummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = insuranceCategoryScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function insuranceCategoryRetentionDays(): number {
  return 7; // sensitive categories: short retention by design
}

/** Prose explanation of one screening verdict. */
export function insuranceCategoryExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${insuranceCategoryGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function insuranceCategoryPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: insuranceCategoryGuard.id, category: insuranceCategoryGuard.category, blocking: insuranceCategoryGuard.blocking, retentionDays: insuranceCategoryRetentionDays(), rules: insuranceCategoryRules };
}

/** Batch screening verdicts in event order. */
export function insuranceCategoryScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: insuranceCategoryScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function insuranceCategoryMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = insuranceCategorySummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function insuranceCategoryJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = insuranceCategoryScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function insuranceCategoryScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = insuranceCategoryScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: insuranceCategoryGuard.category, blocking: insuranceCategoryGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function insuranceCategoryScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = insuranceCategoryScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = insuranceCategoryRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = insuranceCategoryScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function insuranceCategoryEnforcementBrief(): string {
  const posture = insuranceCategoryGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${insuranceCategoryGuard.name} is ${posture} over '${insuranceCategoryGuard.category}' evidence; retention ${insuranceCategoryRetentionDays()}d; rules: ${insuranceCategoryRules.join('; ')}.`;
}
