import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Contact Graph Guard: The who-talks-to-whom graph stays at aggregate strength, never as named edges. */
export const contactGraphGuardGuard: PrivacyGuard = {
  id: 'contact-graph-guard',
  name: "Contact Graph Guard",
  description: "The who-talks-to-whom graph stays at aggregate strength, never as named edges.",
  category: 'contacts',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const contactGraphGuardRules: readonly string[] = ["aggregate weights only", "no named edges", "no third-party inference"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function contactGraphGuardScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const edgeWeight = meta['contactEdge'];
  if (typeof edgeWeight === 'number') return { allowed: false, flagged: true, reason: 'named contact edge refused: the graph stays aggregate-only' };
  return { allowed: true, flagged: false, reason: 'no named contact edge in metadata' };
}

/** Violations found in a batch, as reason strings. */
export function contactGraphGuardViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = contactGraphGuardScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function contactGraphGuardRedact(value: string): string {
  return contactGraphGuardGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function contactGraphGuardSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = contactGraphGuardScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function contactGraphGuardRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function contactGraphGuardExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${contactGraphGuardGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function contactGraphGuardPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: contactGraphGuardGuard.id, category: contactGraphGuardGuard.category, blocking: contactGraphGuardGuard.blocking, retentionDays: contactGraphGuardRetentionDays(), rules: contactGraphGuardRules };
}

/** Batch screening verdicts in event order. */
export function contactGraphGuardScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: contactGraphGuardScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function contactGraphGuardMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = contactGraphGuardSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function contactGraphGuardJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = contactGraphGuardScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function contactGraphGuardScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = contactGraphGuardScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: contactGraphGuardGuard.category, blocking: contactGraphGuardGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function contactGraphGuardScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = contactGraphGuardScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = contactGraphGuardRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = contactGraphGuardScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function contactGraphGuardEnforcementBrief(): string {
  const posture = contactGraphGuardGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${contactGraphGuardGuard.name} is ${posture} over '${contactGraphGuardGuard.category}' evidence; retention ${contactGraphGuardRetentionDays()}d; rules: ${contactGraphGuardRules.join('; ')}.`;
}
