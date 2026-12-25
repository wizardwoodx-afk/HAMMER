import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Raw Text Minimizer: Raw message text never persists past the extraction boundary. */
export const rawTextMinimizerGuard: PrivacyGuard = {
  id: 'raw-text-minimizer',
  name: "Raw Text Minimizer",
  description: "Raw message text never persists past the extraction boundary.",
  category: 'any',
  blocking: false,
};

/** Enforcement rules this guard applies, for dashboards. */
export const rawTextMinimizerRules: readonly string[] = ["features only", "no quotes in profile", "no example leakage"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function rawTextMinimizerScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const hasRaw = 'rawText' in meta || 'body' in meta || 'content' in meta;
  return hasRaw ? { allowed: false, flagged: true, reason: 'raw text fields must be stripped before ingestion' } : { allowed: true, flagged: false, reason: 'features only' };
}

/** Violations found in a batch, as reason strings. */
export function rawTextMinimizerViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = rawTextMinimizerScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function rawTextMinimizerRedact(value: string): string {
  return rawTextMinimizerGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function rawTextMinimizerSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = rawTextMinimizerScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function rawTextMinimizerRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function rawTextMinimizerExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${rawTextMinimizerGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function rawTextMinimizerPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: rawTextMinimizerGuard.id, category: rawTextMinimizerGuard.category, blocking: rawTextMinimizerGuard.blocking, retentionDays: rawTextMinimizerRetentionDays(), rules: rawTextMinimizerRules };
}

/** Batch screening verdicts in event order. */
export function rawTextMinimizerScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: rawTextMinimizerScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function rawTextMinimizerMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = rawTextMinimizerSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function rawTextMinimizerJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = rawTextMinimizerScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function rawTextMinimizerScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = rawTextMinimizerScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: rawTextMinimizerGuard.category, blocking: rawTextMinimizerGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function rawTextMinimizerScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = rawTextMinimizerScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = rawTextMinimizerRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = rawTextMinimizerScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function rawTextMinimizerEnforcementBrief(): string {
  const posture = rawTextMinimizerGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${rawTextMinimizerGuard.name} is ${posture} over '${rawTextMinimizerGuard.category}' evidence; retention ${rawTextMinimizerRetentionDays()}d; rules: ${rawTextMinimizerRules.join('; ')}.`;
}
