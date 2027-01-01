import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Search History Guard: Search queries are reduced to features at the boundary; no query text reaches the profile. */
export const searchHistoryGuardGuard: PrivacyGuard = {
  id: 'search-history-guard',
  name: "Search History Guard",
  description: "Search queries are reduced to features at the boundary; no query text reaches the profile.",
  category: 'search',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const searchHistoryGuardRules: readonly string[] = ["queries stripped after extraction", "no query text in profile", "aggregate only", "short retention 7d"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function searchHistoryGuardScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const query = meta['query'] ?? meta['searchText'];
  if (typeof query === 'string' && query.length > 0) return { allowed: false, flagged: true, reason: 'raw query present: only derived features may persist' };
  return { allowed: true, flagged: false, reason: 'query already reduced to features' };
}

/** Violations found in a batch, as reason strings. */
export function searchHistoryGuardViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = searchHistoryGuardScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function searchHistoryGuardRedact(value: string): string {
  return searchHistoryGuardGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function searchHistoryGuardSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = searchHistoryGuardScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function searchHistoryGuardRetentionDays(): number {
  return 7; // sensitive categories: short retention by design
}

/** Prose explanation of one screening verdict. */
export function searchHistoryGuardExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${searchHistoryGuardGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function searchHistoryGuardPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: searchHistoryGuardGuard.id, category: searchHistoryGuardGuard.category, blocking: searchHistoryGuardGuard.blocking, retentionDays: searchHistoryGuardRetentionDays(), rules: searchHistoryGuardRules };
}

/** Batch screening verdicts in event order. */
export function searchHistoryGuardScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: searchHistoryGuardScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function searchHistoryGuardMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = searchHistoryGuardSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function searchHistoryGuardJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = searchHistoryGuardScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function searchHistoryGuardScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = searchHistoryGuardScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: searchHistoryGuardGuard.category, blocking: searchHistoryGuardGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function searchHistoryGuardScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = searchHistoryGuardScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = searchHistoryGuardRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = searchHistoryGuardScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function searchHistoryGuardEnforcementBrief(): string {
  const posture = searchHistoryGuardGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${searchHistoryGuardGuard.name} is ${posture} over '${searchHistoryGuardGuard.category}' evidence; retention ${searchHistoryGuardRetentionDays()}d; rules: ${searchHistoryGuardRules.join('; ')}.`;
}
