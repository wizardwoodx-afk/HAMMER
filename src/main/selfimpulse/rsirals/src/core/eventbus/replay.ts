/**
 * Event replay from JSONL files: parse, validate envelopes, and feed back
 * into a bus (or return them for analysis). Used to rebuild in-memory state
 * after restart and by the safety module for incident forensics.
 */
import { ValidationError } from '../errors/index.js';
import { parseJsonl } from '../utils/json.js';
import { z } from 'zod';
import type { Envelope } from './bus.js';
import { EventMetaSchema } from './topics.js';

const EnvelopeSchema = z.object({
  topic: z.string().min(1),
  payload: z.unknown(),
  meta: EventMetaSchema,
  id: z.number().int().nonnegative(),
});

export interface ReplayLine {
  line: number;
  ok: boolean;
  envelope?: Envelope;
  error?: string;
}

/**
 * Parse a JSONL replay file. Blank lines skipped; malformed lines reported
 * per line number rather than aborting the whole file.
 */
export function parseReplayFile(text: string): ReplayLine[] {
  const records = parseJsonl(text);
  return records.map((r) => {
    if (!r.ok) return { line: r.line, ok: false, error: r.error };
    const parsed = EnvelopeSchema.safeParse(r.value);
    if (!parsed.success) {
      return { line: r.line, ok: false, error: `envelope validation failed: ${parsed.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ')}` };
    }
    return { line: r.line, ok: true, envelope: parsed.data as Envelope };
  });
}

/**
 * Load envelopes from JSONL, throwing ValidationError only if `strict` and
 * any line is malformed. Otherwise returns the valid envelopes.
 */
export function loadEnvelopes(text: string, strict = false): Envelope[] {
  const lines = parseReplayFile(text);
  const bad = lines.filter((l) => !l.ok);
  if (bad.length > 0 && strict) {
    throw new ValidationError(`replay file has ${bad.length} malformed lines`, {
      firstBadLine: bad[0]!.line,
      error: bad[0]!.error,
    });
  }
  return lines.filter((l): l is ReplayLine & { ok: true; envelope: Envelope } => l.ok).map((l) => l.envelope!);
}

/** Serialize envelopes to JSONL (one per line, trailing newline). */
export function serializeEnvelopes(envelopes: readonly Envelope[]): string {
  return envelopes.map((e) => JSON.stringify(e)).join('\n') + (envelopes.length > 0 ? '\n' : '');
}

/** Filter envelopes by topic pattern and time range. */
export function filterEnvelopes(
  envelopes: readonly Envelope[],
  opts: { pattern?: string; afterMs?: number; beforeMs?: number; traceId?: string } = {},
): Envelope[] {
  return envelopes.filter((e) => {
    if (opts.pattern && !patternMatch(opts.pattern, e.topic)) return false;
    if (opts.afterMs !== undefined && e.meta.timestamp < opts.afterMs) return false;
    if (opts.beforeMs !== undefined && e.meta.timestamp > opts.beforeMs) return false;
    if (opts.traceId && e.meta.traceId !== opts.traceId) return false;
    return true;
  });
}

/** Minimal wildcard matcher ('*' per segment, '**' rest) duplicated from topics to avoid import cycle at type level. */
function patternMatch(pattern: string, topic: string): boolean {
  const p = pattern.split('.');
  const t = topic.split('.');
  let i = 0;
  for (; i < p.length; i++) {
    if (p[i] === '**') return true;
    if (i >= t.length) return false;
    if (p[i] !== '*' && p[i] !== t[i]) return false;
  }
  return i === t.length;
}
