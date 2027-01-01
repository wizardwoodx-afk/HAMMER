import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Consent Gate: Each channel needs explicit consent before its first event. */
export const consentGateGuard: PrivacyGuard = {
  id: 'consent-gate',
  name: "Consent Gate",
  description: "Each channel needs explicit consent before its first event.",
  category: 'any',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const consentGateRules: readonly string[] = ["per-channel consent", "revoke pauses ingest", "consent versioned"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function consentGateScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const consented = meta['consent'] === true;
  return consented ? { allowed: true, flagged: false, reason: 'channel consent present' } : { allowed: false, flagged: true, reason: 'channel consent missing' };
}

/** Violations found in a batch, as reason strings. */
export function consentGateViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = consentGateScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function consentGateRedact(value: string): string {
  return consentGateGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function consentGateSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = consentGateScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function consentGateRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function consentGateExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${consentGateGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function consentGatePolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: consentGateGuard.id, category: consentGateGuard.category, blocking: consentGateGuard.blocking, retentionDays: consentGateRetentionDays(), rules: consentGateRules };
}

/** Batch screening verdicts in event order. */
export function consentGateScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: consentGateScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function consentGateMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = consentGateSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function consentGateJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = consentGateScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function consentGateScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = consentGateScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: consentGateGuard.category, blocking: consentGateGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function consentGateScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = consentGateScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = consentGateRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = consentGateScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function consentGateEnforcementBrief(): string {
  const posture = consentGateGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${consentGateGuard.name} is ${posture} over '${consentGateGuard.category}' evidence; retention ${consentGateRetentionDays()}d; rules: ${consentGateRules.join('; ')}.`;
}
