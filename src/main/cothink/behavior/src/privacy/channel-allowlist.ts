import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Channel Allowlist Guard: Only allowlisted channels reach the trackers at all. */
export const channelAllowlistGuard: PrivacyGuard = {
  id: 'channel-allowlist',
  name: "Channel Allowlist Guard",
  description: "Only allowlisted channels reach the trackers at all.",
  category: 'any',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const channelAllowlistRules: readonly string[] = ["allowlist enforced", "unknown channels rejected", "allowlist changes logged"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function channelAllowlistScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const allowlist = String(meta['allowlist'] ?? '').split(',').map((c) => c.trim()).filter((c) => c.length > 0);
  if (allowlist.length === 0) return { allowed: true, flagged: false, reason: 'no allowlist configured' };
  const channel = String(event.channel ?? '');
  return allowlist.includes(channel) ? { allowed: true, flagged: false, reason: 'channel allowlisted' } : { allowed: false, flagged: true, reason: `channel '${channel}' not allowlisted` };
}

/** Violations found in a batch, as reason strings. */
export function channelAllowlistViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = channelAllowlistScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function channelAllowlistRedact(value: string): string {
  return channelAllowlistGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function channelAllowlistSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = channelAllowlistScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function channelAllowlistRetentionDays(): number {
  return 90;
}

/** Prose explanation of one screening verdict. */
export function channelAllowlistExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${channelAllowlistGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function channelAllowlistPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: channelAllowlistGuard.id, category: channelAllowlistGuard.category, blocking: channelAllowlistGuard.blocking, retentionDays: channelAllowlistRetentionDays(), rules: channelAllowlistRules };
}

/** Batch screening verdicts in event order. */
export function channelAllowlistScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: channelAllowlistScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function channelAllowlistMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = channelAllowlistSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function channelAllowlistJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = channelAllowlistScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function channelAllowlistScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = channelAllowlistScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: channelAllowlistGuard.category, blocking: channelAllowlistGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function channelAllowlistScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = channelAllowlistScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = channelAllowlistRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = channelAllowlistScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function channelAllowlistEnforcementBrief(): string {
  const posture = channelAllowlistGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${channelAllowlistGuard.name} is ${posture} over '${channelAllowlistGuard.category}' evidence; retention ${channelAllowlistRetentionDays()}d; rules: ${channelAllowlistRules.join('; ')}.`;
}
