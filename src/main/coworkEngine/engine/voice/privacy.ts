/**
 * Voice privacy rules.
 *
 * Three properties are enforced here: consent gating (fail-closed), retention
 * (in-memory descriptors older than policy are swept), and redaction
 * (PII-shaped tokens replaced with typed placeholders before persistence).
 * Patterns are ordered and deterministic; no storage or I/O is performed.
 */
import {
  emptyRedactionCounts,
  type CaptureGateResult,
  type DatedRecord,
  type Millis,
  type PiiKind,
  type RedactionReport,
  type RetentionSweepReport,
  type VoicePrivacyPolicy
} from './types';

/** Build a policy descriptor from a partial override of policy fields. */
export function resolvePrivacyPolicy(config: VoicePrivacyPolicy): VoicePrivacyPolicy {
  return { ...config };
}

/**
 * Fail-closed capture gate: a session must be active, and consent must be
 * present when required. No session, or a session without consent, denies.
 */
export function ensureCaptureAllowed(
  policy: VoicePrivacyPolicy,
  sessionActive: boolean
): CaptureGateResult {
  if (!sessionActive) {
    return {
      ok: false,
      code: 'voice.no_active_session',
      message: 'audio capture requires an active listening session'
    };
  }
  if (policy.consentRequired && !policy.userConsent) {
    return { ok: false, code: 'voice.consent_required', message: 'voice capture requires explicit user consent' };
  }
  return { ok: true };
}

/** Ordered PII patterns; cards before phones so a card is not half-redacted. */
const PII_PATTERNS: ReadonlyArray<{ readonly kind: PiiKind; readonly pattern: RegExp }> = Object.freeze([
  { kind: 'email', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { kind: 'card-number', pattern: /\b(?:\d[ -]?){13,19}\b/g },
  { kind: 'ssn-like', pattern: /\b\d{3}[- ]\d{2}[- ]\d{4}\b/g },
  { kind: 'api-key-like', pattern: /\b[A-Za-z0-9_-]{28,64}\b/g },
  { kind: 'ipv4', pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g },
  { kind: 'url-credential', pattern: /\bhttps?:\/\/[^\s/:@]+:[^\s/:@]+@[^\s]+/g },
  { kind: 'phone', pattern: /\b(?:\+?\d{1,2}[-. ]?)?(?:\(?\d{3}\)?[-. ]?)?\d{3}[-. ]?\d{4}\b/g }
]);

/** Redact PII-shaped tokens from text, returning a per-kind report. */
export function redactTranscript(text: string): { readonly text: string; readonly report: RedactionReport } {
  const kinds = emptyRedactionCounts();
  let out = text;
  let counter = 0;
  for (const { kind, pattern } of PII_PATTERNS) {
    out = out.replace(pattern, (match) => {
      if (kind === 'phone' && /^\d{1,4}$/.test(match)) return match;
      counter += 1;
      kinds[kind] += 1;
      return `[${kind}:${counter}]`;
    });
  }
  return { text: out, report: { redacted: counter, kinds } };
}

/** Policy holder with gate, redaction, and retention decisions. */
export class PrivacyGuard {
  private policy: VoicePrivacyPolicy;
  private consentChangedAt: Millis | null = null;
  private lastSweepAt: Millis | null = null;
  private totalRedactions = 0;
  private totalGateDenials = 0;

  /** Hold the policy and an injected clock. */
  constructor(policy: VoicePrivacyPolicy, private readonly now: () => Millis) {
    this.policy = { ...policy };
  }

  /** Current policy view. */
  get current(): VoicePrivacyPolicy {
    return this.policy;
  }

  /** Counters and recent timestamps. */
  get stats(): {
    readonly totalRedactions: number;
    readonly totalGateDenials: number;
    readonly consentChangedAt: Millis | null;
    readonly lastSweepAt: Millis | null;
  } {
    return {
      totalRedactions: this.totalRedactions,
      totalGateDenials: this.totalGateDenials,
      consentChangedAt: this.consentChangedAt,
      lastSweepAt: this.lastSweepAt
    };
  }

  /** Apply a partial policy update; consent changes are stamped. */
  update(partial: Partial<VoicePrivacyPolicy>): readonly string[] {
    const changed: string[] = [];
    const next = { ...this.policy };
    if (partial.consentRequired !== undefined && partial.consentRequired !== next.consentRequired) {
      next.consentRequired = partial.consentRequired;
      changed.push('consentRequired');
    }
    if (partial.userConsent !== undefined && partial.userConsent !== next.userConsent) {
      next.userConsent = partial.userConsent;
      changed.push('userConsent');
      this.consentChangedAt = this.now();
    }
    if (partial.artifactRetentionMs !== undefined) {
      next.artifactRetentionMs = partial.artifactRetentionMs;
      changed.push('artifactRetentionMs');
    }
    if (partial.transcriptRetentionMs !== undefined) {
      next.transcriptRetentionMs = partial.transcriptRetentionMs;
      changed.push('transcriptRetentionMs');
    }
    if (partial.redactPii !== undefined) {
      next.redactPii = partial.redactPii;
      changed.push('redactPii');
    }
    if (partial.maxArtifactBytes !== undefined) {
      next.maxArtifactBytes = partial.maxArtifactBytes;
      changed.push('maxArtifactBytes');
    }
    this.policy = next;
    return changed;
  }

  /** Check the capture gate, counting denials. */
  ensureCaptureAllowed(sessionActive: boolean): CaptureGateResult {
    const outcome = ensureCaptureAllowed(this.policy, sessionActive);
    if (!outcome.ok) this.totalGateDenials += 1;
    return outcome;
  }

  /** Redact a transcript when policy requires it. */
  redact(text: string): { readonly text: string; readonly report: RedactionReport; readonly applied: boolean } {
    if (!this.policy.redactPii) {
      return { text, report: { redacted: 0, kinds: emptyRedactionCounts() }, applied: false };
    }
    const result = redactTranscript(text);
    this.totalRedactions += result.report.redacted;
    return { ...result, applied: true };
  }

  /** Decide which in-memory records should be swept at the current time. */
  sweep(
    artifacts: readonly DatedRecord[],
    utterances: readonly DatedRecord[],
    wakeTemplates: readonly DatedRecord[]
  ): RetentionSweepReport {
    const now = this.now();
    const artifactCutoff = now - this.policy.artifactRetentionMs;
    const transcriptCutoff = now - this.policy.transcriptRetentionMs;
    const oldArtifacts = artifacts.filter((record) => record.createdAt < artifactCutoff);
    this.lastSweepAt = now;
    return {
      artifactsDeleted: oldArtifacts.length,
      artifactsBytesDeleted: oldArtifacts.reduce((sum, record) => sum + (record.byteLength ?? 0), 0),
      utterancesDeleted: utterances.filter((record) => record.createdAt < transcriptCutoff).length,
      wakeTemplatesDeleted: wakeTemplates.filter((record) => record.createdAt < artifactCutoff).length,
      atMs: now
    };
  }

  /** Next retention deadlines for a scheduler. */
  nextSweepDeadline(): { readonly artifactsAt: Millis; readonly transcriptsAt: Millis } {
    return {
      artifactsAt: this.now() + this.policy.artifactRetentionMs,
      transcriptsAt: this.now() + this.policy.transcriptRetentionMs
    };
  }
}

/** Validate a retention duration in millis. */
export function validateRetentionMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 60_000;
}

/** Validate a byte cap for stored audio. */
export function validateMaxArtifactBytes(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 100_000;
}
