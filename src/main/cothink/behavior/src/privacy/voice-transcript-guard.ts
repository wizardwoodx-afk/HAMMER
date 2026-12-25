import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Voice Transcript Guard: Voice transcripts are stripped after feature extraction and never stored verbatim. */
export const voiceTranscriptGuardGuard: PrivacyGuard = {
  id: 'voice-transcript-guard',
  name: "Voice Transcript Guard",
  description: "Voice transcripts are stripped after feature extraction and never stored verbatim.",
  category: 'voice',
  blocking: true,
};

/** Enforcement rules this guard applies, for dashboards. */
export const voiceTranscriptGuardRules: readonly string[] = ["transcripts stripped after extraction", "verbatim never stored", "aggregate only", "short retention 7d"];

/** Screen one event: allowed / flagged / rejected with a reason. */
export function voiceTranscriptGuardScreen(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string } {
  const meta = event.metadata ?? {};
  const transcript = meta['transcript'] ?? meta['voiceText'];
  if (typeof transcript === 'string' && transcript.length > 0) return { allowed: false, flagged: true, reason: 'voice transcript present: strip verbatim text before ingest' };
  return { allowed: true, flagged: false, reason: 'no transcript payload in metadata' };
}

/** Violations found in a batch, as reason strings. */
export function voiceTranscriptGuardViolations(events: readonly BehaviorEvent[]): readonly string[] {
  const reasons: string[] = [];
  for (const event of events) {
    const verdict = voiceTranscriptGuardScreen(event);
    if (!verdict.allowed || verdict.flagged) reasons.push(`${event.id}: ${verdict.reason}`);
  }
  return reasons;
}

/** Redaction helper for identifier-bearing metadata values. */
export function voiceTranscriptGuardRedact(value: string): string {
  return voiceTranscriptGuardGuard.blocking ? '' : value;
}

/** Batch screening summary for the audit log. */
export function voiceTranscriptGuardSummary(events: readonly BehaviorEvent[]): { total: number; flagged: number; rejected: number } {
  let flagged = 0; let rejected = 0;
  for (const event of events) {
    const verdict = voiceTranscriptGuardScreen(event);
    if (verdict.flagged) flagged++;
    if (!verdict.allowed) rejected++;
  }
  return { total: events.length, flagged, rejected };
}

/** Retention policy in days for events this guard screens. */
export function voiceTranscriptGuardRetentionDays(): number {
  return 7; // sensitive categories: short retention by design
}

/** Prose explanation of one screening verdict. */
export function voiceTranscriptGuardExplain(verdict: { allowed: boolean; flagged: boolean; reason: string }): string {
  const state = verdict.allowed ? (verdict.flagged ? 'flagged' : 'clear') : 'rejected';
  return `${voiceTranscriptGuardGuard.name} [${state}]: ${verdict.reason}.`;
}

/** Policy card for config surfaces. */
export function voiceTranscriptGuardPolicyCard(): Readonly<Record<string, string | number | boolean | readonly string[]>> {
  return { id: voiceTranscriptGuardGuard.id, category: voiceTranscriptGuardGuard.category, blocking: voiceTranscriptGuardGuard.blocking, retentionDays: voiceTranscriptGuardRetentionDays(), rules: voiceTranscriptGuardRules };
}

/** Batch screening verdicts in event order. */
export function voiceTranscriptGuardScreenBatch(events: readonly BehaviorEvent[]): readonly { id: string; verdict: { allowed: boolean; flagged: boolean; reason: string } }[] {
  return events.map((event) => ({ id: event.id, verdict: voiceTranscriptGuardScreen(event) }));
}

/** Screening metrics: flag and rejection rates over a batch. */
export function voiceTranscriptGuardMetrics(events: readonly BehaviorEvent[]): { flagRate: number; rejectRate: number } {
  const summary = voiceTranscriptGuardSummary(events);
  const total = Math.max(1, summary.total);
  return { flagRate: summary.flagged / total, rejectRate: summary.rejected / total };
}

/** Jurisdiction: the share of a batch this guard actually rules on. */
export function voiceTranscriptGuardJurisdiction(events: readonly BehaviorEvent[]): { ruled: number; share: number } {
  const ruled = events.filter((event) => {
    const verdict = voiceTranscriptGuardScreen(event);
    return verdict.allowed || verdict.flagged;
  }).length;
  return { ruled, share: events.length === 0 ? 0 : ruled / events.length };
}

/** Verbose verdict: screening result plus the policy fields, for UI surfaces. */
export function voiceTranscriptGuardScreenVerbose(event: BehaviorEvent): { allowed: boolean; flagged: boolean; reason: string; category: string; blocking: boolean } {
  const verdict = voiceTranscriptGuardScreen(event);
  return { allowed: verdict.allowed, flagged: verdict.flagged, reason: verdict.reason, category: voiceTranscriptGuardGuard.category, blocking: voiceTranscriptGuardGuard.blocking };
}

/** Re-screen after redacting raw text: shows whether redaction changed the verdict. */
export function voiceTranscriptGuardScreenRedacted(event: BehaviorEvent): { before: string; after: string; changed: boolean } {
  const before = voiceTranscriptGuardScreen(event).reason;
  const redactedMeta: Record<string, string | number | boolean> = { ...(event.metadata ?? {}) };
  redactedMeta['rawText'] = voiceTranscriptGuardRedact(String(event.metadata?.['rawText'] ?? ''));
  const after = voiceTranscriptGuardScreen({ ...event, metadata: redactedMeta }).reason;
  return { before, after, changed: before !== after };
}

/** Enforcement brief: blocking posture, rules, and retention in one line. */
export function voiceTranscriptGuardEnforcementBrief(): string {
  const posture = voiceTranscriptGuardGuard.blocking ? 'hard-blocking' : 'advisory';
  return `${voiceTranscriptGuardGuard.name} is ${posture} over '${voiceTranscriptGuardGuard.category}' evidence; retention ${voiceTranscriptGuardRetentionDays()}d; rules: ${voiceTranscriptGuardRules.join('; ')}.`;
}
