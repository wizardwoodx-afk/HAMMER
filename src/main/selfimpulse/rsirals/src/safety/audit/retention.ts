/**
 * Audit retention + redaction. Retention policies archive or purge events by
 * age/severity while PRESERVING chain integrity (purges happen only at
 * segment boundaries covered by anchors; the anchor store keeps roots for
 * expired segments so old segments remain verifiable via their root).
 * Redaction removes sensitive fields from event context before export or
 * third-party sharing, without breaking hashes (redaction is applied to
 * derived copies, never to the log itself).
 */
import type { AuditEvent } from '../../core/types/index.js';

/** Stored audit events carry reason/context extensions beyond the core schema. */
type StoredEvent = AuditEvent & { reason?: string; context?: Record<string, unknown> };
import { sha256 } from '../../core/utils/index.js';

/** Retention policy entry. */
export interface RetentionRule {
  /** Match severity (one of) — omit to match all. */
  severities?: ReadonlyArray<AuditEvent['severity']>;
  /** Match kinds (one of) — omit to match all. */
  kinds?: ReadonlyArray<AuditEvent['kind']>;
  /** Retain events younger than this many ms. */
  retainMs: number;
  /** Action once the retain window passes. */
  onExpire: 'purge' | 'archive';
}

export interface RetentionDecision {
  seq: number;
  action: 'keep' | 'purge' | 'archive';
  ruleIndex: number;
}

/** Evaluate retention for one event at time `now`. First matching rule wins. */
export function evaluateRetention(event: StoredEvent, rules: readonly RetentionRule[], now: number): RetentionDecision {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    if (rule.severities && !rule.severities.includes(event.severity)) continue;
    if (rule.kinds && !rule.kinds.includes(event.kind)) continue;
    const age = now - event.timestamp;
    if (age < rule.retainMs) return { seq: event.seq, action: 'keep', ruleIndex: i };
    return { seq: event.seq, action: rule.onExpire, ruleIndex: i };
  }
  return { seq: event.seq, action: 'keep', ruleIndex: -1 };
}

/** Partition events into keep/purge/archive per policy. */
export function partitionByRetention(events: readonly StoredEvent[], rules: readonly RetentionRule[], now: number): {
  keep: AuditEvent[];
  purge: AuditEvent[];
  archive: AuditEvent[];
} {
  const keep: StoredEvent[] = [];
  const purge: StoredEvent[] = [];
  const archive: StoredEvent[] = [];
  for (const e of events) {
    const d = evaluateRetention(e, rules, now);
    (d.action === 'keep' ? keep : d.action === 'purge' ? purge : archive).push(e);
  }
  return { keep, purge, archive };
}

/** Fields never exported (matched as dotted prefixes). */
const DEFAULT_REDACT_PATHS = [
  'context.env',
  'context.credentials',
  'context.apiKey',
  'context.token',
  'context.password',
  'action.params.env',
  'action.params.apiKey',
  'action.params.token',
  'action.params.password',
];

export interface RedactionOptions {
  /** Extra dotted paths to strip. */
  paths?: string[];
  /** Replace with this marker. */
  marker?: string;
}

/** Deep-redact a JSON value at dotted paths. */
function redactValue(value: unknown, paths: ReadonlySet<string>, prefix: string, marker: string): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v, i) => redactValue(v, paths, `${prefix}.${i}`, marker));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const path = `${prefix}.${k}`;
    if (paths.has(path)) {
      out[k] = marker;
    } else {
      out[k] = redactValue(v, paths, path, marker);
    }
  }
  return out;
}

/**
 * Produce a redacted COPY of an event (the log itself is immutable).
 * Returns the event plus a redaction receipt (paths redacted + content hash
 * of the redacted form for sharing attestations).
 */
export function redactEvent(event: StoredEvent, opts: RedactionOptions = {}): { event: StoredEvent; redactedPaths: string[]; redactedHash: string } {
  const marker = opts.marker ?? '[REDACTED]';
  const paths = new Set([...DEFAULT_REDACT_PATHS, ...(opts.paths ?? [])]);
  const before = JSON.stringify(event.context ?? {});
  const redactedContext = redactValue(event.context ?? {}, paths, 'context', marker) as Record<string, unknown>;
  const redactedParams = redactValue(event.action.params, paths, 'action.params', marker) as Record<string, unknown>;
  const redactedPaths: string[] = [];
  if (JSON.stringify(redactedContext) !== before) redactedPaths.push('context');
  if (JSON.stringify(redactedParams) !== JSON.stringify(event.action.params)) redactedPaths.push('action.params');
  const redacted: StoredEvent = {
    ...event,
    context: redactedContext,
    action: { ...event.action, params: redactedParams },
  };
  return { event: redacted, redactedPaths, redactedHash: sha256(JSON.stringify(redacted)) };
}
