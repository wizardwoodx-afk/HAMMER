/**
 * W3C Trace Context propagation codec.
 *
 * Parses and builds `traceparent` and `tracestate` headers exactly as the
 * W3C Trace Context specification defines them. Parsing is strict for
 * version 00 (the only version emitted) and validating for higher versions;
 * `ff` is always invalid. The codec has no dependencies on time, storage or
 * the environment.
 */

import type {
  PropagationHeaders,
  TraceParentContext,
  TraceParentParse,
  TraceStateEntry,
  TraceStateParse,
} from "./types";

const EMITTED_VERSION = "00";
const EXPECTED_FIELDS = 4;
const SAMPLED_FLAG_BIT = 0x01;
const TRACE_ID_LENGTH = 32;
const SPAN_ID_LENGTH = 16;

const HEX_RE = /^[0-9a-f]+$/;
const ALL_ZERO_RE = /^0+$/;
const WHITESPACE_RE = /\s/;

/** Serialize a parsed context back onto the wire. */
export function serializeTraceParent(context: TraceParentContext): string {
  return `${context.version}-${context.traceId}-${context.parentId}-${context.flags}`;
}

/** Build a `traceparent` header from raw parts. */
export function buildTraceParent(traceId: string, parentId: string, sampled: boolean): string {
  return `${EMITTED_VERSION}-${traceId}-${parentId}-${sampled ? "01" : "00"}`;
}

/**
 * Parse a `traceparent` header. Any spec violation returns a typed rejection
 * reason so callers can report exactly why a header was refused.
 */
export function parseTraceParent(raw: string): TraceParentParse {
  const value = raw.trim();
  if (value.length === 0) {
    return { ok: false, reason: "empty traceparent header" };
  }
  // Whitespace inside the value is forbidden; surrounding whitespace is not.
  if (WHITESPACE_RE.test(value)) {
    return { ok: false, reason: "traceparent must not contain whitespace" };
  }

  const parts = value.split("-");
  if (parts.length < EXPECTED_FIELDS) {
    return { ok: false, reason: "traceparent must have version-traceId-parentId-flags" };
  }
  const version = parts[0] ?? "";
  const traceId = parts[1] ?? "";
  const parentId = parts[2] ?? "";
  const flags = parts[3] ?? "";

  if (version.length !== 2 || !HEX_RE.test(version)) {
    return { ok: false, reason: `invalid version field "${version}" (expected 2 hex chars)` };
  }
  if (version === "ff") {
    return { ok: false, reason: "version ff is forbidden" };
  }
  if (version === EMITTED_VERSION && parts.length !== EXPECTED_FIELDS) {
    return { ok: false, reason: "version 00 must have exactly 4 fields" };
  }
  if (traceId.length !== TRACE_ID_LENGTH || !HEX_RE.test(traceId)) {
    return { ok: false, reason: `invalid trace id (expected ${TRACE_ID_LENGTH} hex chars)` };
  }
  if (ALL_ZERO_RE.test(traceId)) {
    return { ok: false, reason: "trace id must not be all zeros" };
  }
  if (parentId.length !== SPAN_ID_LENGTH || !HEX_RE.test(parentId)) {
    return { ok: false, reason: `invalid parent id (expected ${SPAN_ID_LENGTH} hex chars)` };
  }
  if (ALL_ZERO_RE.test(parentId)) {
    return { ok: false, reason: "parent id must not be all zeros" };
  }
  if (flags.length !== 2 || !HEX_RE.test(flags)) {
    return { ok: false, reason: `invalid flags "${flags}" (expected 2 hex chars)` };
  }

  return { ok: true, context: { version, traceId, parentId, flags } };
}

/** The sampled bit is bit 0 of the flags byte. */
export function isSampledFlag(flags: string): boolean {
  const parsed = Number.parseInt(flags, 16);
  return Number.isFinite(parsed) && (parsed & SAMPLED_FLAG_BIT) !== 0;
}

/** Rebuild the flags byte with the sampled bit set or cleared. */
export function withSampledFlag(flags: string, sampled: boolean): string {
  const parsed = Number.parseInt(flags, 16);
  const current = Number.isFinite(parsed) ? parsed : 0;
  const next = sampled ? current | SAMPLED_FLAG_BIT : current & ~SAMPLED_FLAG_BIT;
  return next.toString(16).padStart(2, "0");
}

/**
 * Continue an upstream trace: parse the header, keep its trace id, substitute
 * the local span id as the new parent and force the sampled bit to the local
 * decision. Null means the header is invalid and a fresh root should start.
 */
export function continueFromHeader(
  raw: string,
  localSpanId: string,
  sampled: boolean,
): TraceParentContext | null {
  const parsed = parseTraceParent(raw);
  if (!parsed.ok) return null;
  return {
    version: EMITTED_VERSION,
    traceId: parsed.context.traceId,
    parentId: localSpanId,
    flags: withSampledFlag(parsed.context.flags, sampled),
  };
}

/** Outbound header bundle for a span that was just created. */
export function propagateHeaders(
  traceId: string,
  spanId: string,
  sampled: boolean,
  tracestate?: string | null,
): PropagationHeaders {
  const state = tracestate !== undefined && tracestate !== null && tracestate.length > 0
    ? tracestate
    : null;
  return { traceparent: buildTraceParent(traceId, spanId, sampled), tracestate: state };
}

const STATE_KEY_RE = /^[a-z0-9_\-*/]{1,240}(@[a-z0-9_\-*/]{1,240})?$/;
const MAX_TRACE_STATE_ENTRIES = 32;

/** Parse a `tracestate` header in left-to-right priority order. */
export function parseTraceState(raw: string): TraceStateParse {
  const value = raw.trim();
  if (value.length === 0) return { ok: true, entries: [] };

  const entries: TraceStateEntry[] = [];
  for (const member of value.split(",")) {
    const trimmed = member.trim();
    if (trimmed.length === 0) {
      return { ok: false, reason: "empty member in tracestate list" };
    }
    const eq = trimmed.indexOf("=");
    if (eq <= 0) {
      return { ok: false, reason: `tracestate member "${trimmed}" is not key=value` };
    }
    const key = trimmed.slice(0, eq);
    const memberValue = trimmed.slice(eq + 1);
    if (!STATE_KEY_RE.test(key)) {
      return { ok: false, reason: `tracestate key "${key}" violates the system-id grammar` };
    }
    if (memberValue.length === 0 || memberValue.length > 256) {
      return { ok: false, reason: `tracestate value for "${key}" has an invalid length` };
    }
    for (const ch of memberValue) {
      const code = ch.charCodeAt(0);
      if (code < 0x20 || code > 0x7e || ch === "," || ch === "=") {
        return { ok: false, reason: `tracestate value for "${key}" contains a forbidden char` };
      }
    }
    entries.push({ key, value: memberValue });
    if (entries.length > MAX_TRACE_STATE_ENTRIES) {
      return { ok: false, reason: `tracestate exceeds ${MAX_TRACE_STATE_ENTRIES} entries` };
    }
  }
  return { ok: true, entries };
}

/** Serialize entries, de-duplicating keys (first wins). */
export function serializeTraceState(entries: readonly TraceStateEntry[]): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const entry of entries) {
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    parts.push(`${entry.key}=${entry.value}`);
  }
  return parts.join(",");
}

/**
 * Upsert a tracestate member. The new member goes last, the lowest-priority
 * slot, so an upstream vendor's entry is never overridden.
 */
export function upsertTraceStateMember(
  entries: readonly TraceStateEntry[],
  key: string,
  value: string,
): readonly TraceStateEntry[] {
  const filtered = entries.filter((entry) => entry.key !== key);
  return [...filtered, { key, value }];
}
