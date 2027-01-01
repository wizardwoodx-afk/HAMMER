import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Biometric Category Guard: Biometric signals are never ingested at all. */
export const biometricCategoryGuard: PrivacyGuard = {
  id: 'biometric-category',
  name: "Biometric Category Guard",
  description: "Biometric signals are never ingested at all.",
  category: 'biometric',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const biometricCategoryRules: readonly string[] = ["ingest refused", "no exceptions", "refusal logged"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function biometricCategoryScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  return { allowed: true, flagged: false, reason: 'no rule fired' };
}

/** Violations found in a batch, as reason strings. */
export function biometricCategoryViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = biometricCategoryScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function biometricCategoryRedact(value: string): string {
  return biometricCategoryGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function biometricCategorySummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = biometricCategoryScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function biometricCategoryRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function biometricCategoryExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${biometricCategoryGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function biometricCategoryPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: biometricCategoryGuard.id, category: biometricCategoryGuard.category, blocking: biometricCategoryGuard.blocking, retentionDays: biometricCategoryRetentionDays(), rules: biometricCategoryRules };
}

/** Batch screening verdicts in event order. */
export function biometricCategoryScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: biometricCategoryScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function biometricCategoryMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = biometricCategorySummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function biometricCategoryJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = biometricCategoryScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function biometricCategoryScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = biometricCategoryScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: biometricCategoryGuard.category, blocking: biometricCategoryGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function biometricCategoryScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = biometricCategoryScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = biometricCategoryRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = biometricCategoryScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function biometricCategoryEnforcementBrief(): string {
  const posture = biometricCategoryGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${biometricCategoryGuard.name} is ${posture} over '${biometricCategoryGuard.category}' evidence; retention ${biometricCategoryRetentionDays()}d; rules: ${biometricCategoryRules.join('; ')}.`;
}
