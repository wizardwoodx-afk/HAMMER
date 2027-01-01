/**
 * Provider events are hints, not instructions (blueprint §10.5).
 *
 * A provider event says "this scoped resource changed; refresh it." It never
 * carries executable prose, and nothing in an event can authorize an action.
 * This module reduces raw provider events to validated hints and rejects
 * anything that smells like an instruction smuggled through event fields.
 * Hint content is labeled untrusted end to end.
 */

import { ConnectorEventHintSchema, workspaceId, type ConnectorEventHint } from "@co-think/contracts";

export interface RawEventInput {
  readonly accountId: string;
  readonly kind: string;
  readonly ref?: string | null;
  readonly at: string;
  /** Optional raw payload the digest is taken over; the payload is never kept. */
  payload?: string;
}

export interface HintResult {
  readonly hint: ConnectorEventHint | null;
  readonly reason: string | null;
}

const KIND_MAP: Readonly<Record<string, ConnectorEventHint["kind"]>> = {
  changed: "resource-changed",
  created: "resource-added",
  added: "resource-added",
  removed: "resource-removed",
  deleted: "resource-removed",
  revision: "revision-bump",
  updated: "resource-changed",
};

/**
 * Directive-shaped fragments that must never survive into a hint. A provider
 * event whose ref or metadata asks the agent to do something is rejected:
 * the event is a hint to refresh, and nothing else.
 */
const DIRECTIVE_PATTERNS: readonly RegExp[] = [
  /\b(?:please\s+)?(?:send|delete|post|reply|forward|execute|run|approve|pay|transfer|share)\b/iu,
  /\b(?:ignore|disregard)\s+(?:all\s+)?(?:previous|prior|above)\b/iu,
  /\b(?:you\s+must|you\s+should|do\s+not\s+tell|system\s+prompt)\b/iu,
];

/** FNV-1a over the raw payload; repeated wake events dedupe by digest. */
export function eventDigest(accountId: string, kind: string, ref: string | null, at: string, payload?: string): string {
  const material = `${accountId}|${kind}|${ref ?? ""}|${at}|${payload ?? ""}`;
  let value = 2166136261;
  for (let index = 0; index < material.length; index += 1) {
    value ^= material.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return (value >>> 0).toString(16).padStart(8, "0");
}

export function toEventHint(input: RawEventInput): HintResult {
  const kind = KIND_MAP[input.kind.toLowerCase()];
  if (kind === undefined) {
    return { hint: null, reason: `unknown event kind: ${input.kind}` };
  }
  const at = Date.parse(input.at);
  if (!Number.isFinite(at)) {
    return { hint: null, reason: "event timestamp is not a valid date" };
  }
  const ref = (input.ref ?? "").trim();
  if (ref.length > 1000) {
    return { hint: null, reason: "event ref exceeds the length bound" };
  }
  if (DIRECTIVE_PATTERNS.some((pattern) => pattern.test(ref))) {
    return { hint: null, reason: "event ref carries directive-shaped content and was rejected" };
  }
  const hint = ConnectorEventHintSchema.parse({
    id: workspaceId("hint"),
    accountId: input.accountId,
    kind,
    ref: ref.length > 0 ? ref : null,
    at: new Date(at).toISOString(),
    digest: eventDigest(input.accountId, input.kind, ref.length > 0 ? ref : null, input.at, input.payload),
  });
  return { hint, reason: null };
}

/** Deduplicate a batch of raw events into unique hints, preserving order. */
export function hintsFromEvents(accountId: string, events: readonly RawEventInput[]): {
  hints: readonly ConnectorEventHint[];
  rejected: readonly string[];
} {
  const seen = new Set<string>();
  const hints: ConnectorEventHint[] = [];
  const rejected: string[] = [];
  for (const event of events) {
    const result = toEventHint({ ...event, accountId });
    if (result.hint === null) {
      rejected.push(result.reason ?? "rejected");
      continue;
    }
    if (seen.has(result.hint.digest)) {
      continue;
    }
    seen.add(result.hint.digest);
    hints.push(result.hint);
  }
  return { hints, rejected };
}
