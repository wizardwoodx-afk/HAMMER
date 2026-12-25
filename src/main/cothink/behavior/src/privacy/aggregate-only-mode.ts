import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Aggregate Only Mode: Strict mode: only aggregates may exist; no per-event records. */
export const aggregateOnlyModeGuard: PrivacyGuard = {
  id: 'aggregate-only-mode',
  name: "Aggregate Only Mode",
  description: "Strict mode: only aggregates may exist; no per-event records.",
  category: 'any',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const aggregateOnlyModeRules: readonly string[] = ["aggregates only", "event store disabled", "reports remain truthful"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function aggregateOnlyModeScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const perEvent = 'rawText' in (event.metadata ?? {}) || 'body' in (event.metadata ?? {});
  return perEvent ? { allowed: false, flagged: true, reason: 'aggregate-only mode: per-event payloads rejected' } : { allowed: true, flagged: false, reason: 'aggregate-safe event' };
}

/** Violations found in a batch, as reason strings. */
export function aggregateOnlyModeViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = aggregateOnlyModeScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function aggregateOnlyModeRedact(value: string): string {
  return aggregateOnlyModeGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function aggregateOnlyModeSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = aggregateOnlyModeScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function aggregateOnlyModeRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function aggregateOnlyModeExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${aggregateOnlyModeGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function aggregateOnlyModePolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: aggregateOnlyModeGuard.id, category: aggregateOnlyModeGuard.category, blocking: aggregateOnlyModeGuard.blocking, retentionDays: aggregateOnlyModeRetentionDays(), rules: aggregateOnlyModeRules };
}

/** Batch screening verdicts in event order. */
export function aggregateOnlyModeScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: aggregateOnlyModeScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function aggregateOnlyModeMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = aggregateOnlyModeSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function aggregateOnlyModeJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = aggregateOnlyModeScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function aggregateOnlyModeScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = aggregateOnlyModeScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: aggregateOnlyModeGuard.category, blocking: aggregateOnlyModeGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function aggregateOnlyModeScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = aggregateOnlyModeScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = aggregateOnlyModeRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = aggregateOnlyModeScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function aggregateOnlyModeEnforcementBrief(): string {
  const posture = aggregateOnlyModeGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${aggregateOnlyModeGuard.name} is ${posture} over '${aggregateOnlyModeGuard.category}' evidence; retention ${aggregateOnlyModeRetentionDays()}d; rules: ${aggregateOnlyModeRules.join('; ')}.`;
}
