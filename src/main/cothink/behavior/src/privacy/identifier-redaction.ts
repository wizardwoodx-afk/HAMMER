import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Identifier Redaction: Emails, phones, and handles are redacted before storage. */
export const identifierRedactionGuard: PrivacyGuard = {
  id: 'identifier-redaction',
  name: "Identifier Redaction",
  description: "Emails, phones, and handles are redacted before storage.",
  category: 'any',
  blocking: false,
};

/** Enforcement rules this guard applies, for dashboards. */
export const identifierRedactionRules: readonly string[] = ["email pattern redact", "phone pattern redact", "handle pattern redact"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function identifierRedactionScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const email = /[\w.+-]+@[\w-]+\.[\w.]+/g;
  const phone = /\b\d{3}[- ]?\d{3}[- ]?\d{4}\b/g;
  const handle = /@[a-z0-9_]{3,}/gi;
  const raw = JSON.stringify(meta);
  const hits = (raw.match(email) ?? []).length + (raw.match(phone) ?? []).length + (raw.match(handle) ?? []).length;
  return hits > 0 ? { allowed: true, flagged: true, reason: `${hits} identifier(s) to redact before storage` } : { allowed: true, flagged: false, reason: 'no identifiers found' };
}

/** Violations found in a batch, as reason strings. */
export function identifierRedactionViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = identifierRedactionScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function identifierRedactionRedact(value: string): string {
  return value
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/\b\d{3}[- ]?\d{3}[- ]?\d{4}\b/g, '[phone]')
    .replace(/@[a-z0-9_]{3,}/gi, '[handle]');
}

/** Batch screening summary for the audit log. */
export function identifierRedactionSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = identifierRedactionScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function identifierRedactionRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function identifierRedactionExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${identifierRedactionGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function identifierRedactionPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: identifierRedactionGuard.id, category: identifierRedactionGuard.category, blocking: identifierRedactionGuard.blocking, retentionDays: identifierRedactionRetentionDays(), rules: identifierRedactionRules };
}

/** Batch screening verdicts in event order. */
export function identifierRedactionScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: identifierRedactionScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function identifierRedactionMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = identifierRedactionSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function identifierRedactionJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = identifierRedactionScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function identifierRedactionScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = identifierRedactionScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: identifierRedactionGuard.category, blocking: identifierRedactionGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function identifierRedactionScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = identifierRedactionScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = identifierRedactionRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = identifierRedactionScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function identifierRedactionEnforcementBrief(): string {
  const posture = identifierRedactionGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${identifierRedactionGuard.name} is ${posture} over '${identifierRedactionGuard.category}' evidence; retention ${identifierRedactionRetentionDays()}d; rules: ${identifierRedactionRules.join('; ')}.`;
}
