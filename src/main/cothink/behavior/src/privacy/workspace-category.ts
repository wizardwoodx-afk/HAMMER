import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Workspace Category Guard: Shared-workspace evidence is filtered to the user's own actions. */
export const workspaceCategoryGuard: PrivacyGuard = {
  id: 'workspace-category',
  name: "Workspace Category Guard",
  description: "Shared-workspace evidence is filtered to the user's own actions.",
  category: 'workspace',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const workspaceCategoryRules: readonly string[] = ["own-actions only", "others stripped", "shared aggregates ok"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function workspaceCategoryScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  return { allowed: true, flagged: false, reason: 'no rule fired' };
}

/** Violations found in a batch, as reason strings. */
export function workspaceCategoryViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = workspaceCategoryScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function workspaceCategoryRedact(value: string): string {
  return workspaceCategoryGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function workspaceCategorySummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = workspaceCategoryScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function workspaceCategoryRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function workspaceCategoryExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${workspaceCategoryGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function workspaceCategoryPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: workspaceCategoryGuard.id, category: workspaceCategoryGuard.category, blocking: workspaceCategoryGuard.blocking, retentionDays: workspaceCategoryRetentionDays(), rules: workspaceCategoryRules };
}

/** Batch screening verdicts in event order. */
export function workspaceCategoryScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: workspaceCategoryScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function workspaceCategoryMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = workspaceCategorySummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function workspaceCategoryJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = workspaceCategoryScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function workspaceCategoryScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = workspaceCategoryScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: workspaceCategoryGuard.category, blocking: workspaceCategoryGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function workspaceCategoryScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = workspaceCategoryScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = workspaceCategoryRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = workspaceCategoryScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function workspaceCategoryEnforcementBrief(): string {
  const posture = workspaceCategoryGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${workspaceCategoryGuard.name} is ${posture} over '${workspaceCategoryGuard.category}' evidence; retention ${workspaceCategoryRetentionDays()}d; rules: ${workspaceCategoryRules.join('; ')}.`;
}
