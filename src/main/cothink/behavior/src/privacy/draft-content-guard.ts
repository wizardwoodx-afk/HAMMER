import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Draft Content Guard: Draft bodies are working surfaces, not profile evidence. */
export const draftContentGuardGuard: PrivacyGuard = {
  id: 'draft-content-guard',
  name: "Draft Content Guard",
  description: "Draft bodies are working surfaces, not profile evidence.",
  category: 'drafts',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const draftContentGuardRules: readonly string[] = ["drafts excluded from mining", "bodies never persisted past send", "versions purged on send"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function draftContentGuardScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const isDraft = meta['surface'] === 'draft' || meta['draft'] === true;
  if (isDraft) return { allowed: false, flagged: true, reason: 'draft bodies are working surfaces, never profile evidence' };
  return { allowed: true, flagged: false, reason: 'event is not draft content' };
}

/** Violations found in a batch, as reason strings. */
export function draftContentGuardViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = draftContentGuardScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function draftContentGuardRedact(value: string): string {
  return draftContentGuardGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function draftContentGuardSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = draftContentGuardScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function draftContentGuardRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function draftContentGuardExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${draftContentGuardGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function draftContentGuardPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: draftContentGuardGuard.id, category: draftContentGuardGuard.category, blocking: draftContentGuardGuard.blocking, retentionDays: draftContentGuardRetentionDays(), rules: draftContentGuardRules };
}

/** Batch screening verdicts in event order. */
export function draftContentGuardScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: draftContentGuardScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function draftContentGuardMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = draftContentGuardSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function draftContentGuardJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = draftContentGuardScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function draftContentGuardScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = draftContentGuardScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: draftContentGuardGuard.category, blocking: draftContentGuardGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function draftContentGuardScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = draftContentGuardScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = draftContentGuardRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = draftContentGuardScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function draftContentGuardEnforcementBrief(): string {
  const posture = draftContentGuardGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${draftContentGuardGuard.name} is ${posture} over '${draftContentGuardGuard.category}' evidence; retention ${draftContentGuardRetentionDays()}d; rules: ${draftContentGuardRules.join('; ')}.`;
}
