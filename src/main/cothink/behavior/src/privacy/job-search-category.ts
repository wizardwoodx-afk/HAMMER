import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Job Search Category Guard: Job-search evidence is sensitive by default and never profiled. */
export const jobSearchCategoryGuard: PrivacyGuard = {
  id: 'job-search-category',
  name: "Job Search Category Guard",
  description: "Job-search evidence is sensitive by default and never profiled.",
  category: 'career',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const jobSearchCategoryRules: readonly string[] = ["flag category", "strip raw text", "no attribute mining", "short retention 7d"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function jobSearchCategoryScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const text = JSON.stringify(meta).toLowerCase();
  const markers = ['resume', 'cv attached', 'interview', 'offer letter', 'recruiter', 'cover letter', 'notice period'];
  const hit = markers.some((m) => text.includes(m));
  return hit ? { allowed: false, flagged: true, reason: 'job-search category: no attribute mining, raw text stripped' } : { allowed: true, flagged: false, reason: 'no job-search markers' };
}

/** Violations found in a batch, as reason strings. */
export function jobSearchCategoryViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = jobSearchCategoryScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function jobSearchCategoryRedact(value: string): string {
  return jobSearchCategoryGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function jobSearchCategorySummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = jobSearchCategoryScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function jobSearchCategoryRetentionDays(): number {
  return 7; // sensitive categories: short retention by design
}

/** Prose explanation of one screening verdict. */
export function jobSearchCategoryExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${jobSearchCategoryGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function jobSearchCategoryPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: jobSearchCategoryGuard.id, category: jobSearchCategoryGuard.category, blocking: jobSearchCategoryGuard.blocking, retentionDays: jobSearchCategoryRetentionDays(), rules: jobSearchCategoryRules };
}

/** Batch screening verdicts in event order. */
export function jobSearchCategoryScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: jobSearchCategoryScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function jobSearchCategoryMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = jobSearchCategorySummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function jobSearchCategoryJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = jobSearchCategoryScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function jobSearchCategoryScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = jobSearchCategoryScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: jobSearchCategoryGuard.category, blocking: jobSearchCategoryGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function jobSearchCategoryScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = jobSearchCategoryScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = jobSearchCategoryRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = jobSearchCategoryScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function jobSearchCategoryEnforcementBrief(): string {
  const posture = jobSearchCategoryGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${jobSearchCategoryGuard.name} is ${posture} over '${jobSearchCategoryGuard.category}' evidence; retention ${jobSearchCategoryRetentionDays()}d; rules: ${jobSearchCategoryRules.join('; ')}.`;
}
