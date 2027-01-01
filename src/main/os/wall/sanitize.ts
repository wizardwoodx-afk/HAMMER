/**
 * SelfImpulse OS — wall/sanitize + share
 *
 * sanitize: the content-free logging enforcer. Audit rows, analytics and
 * error reports never contain message content — they carry shapes, counts,
 * hashes and sizes. The sanitizer transforms any payload into a
 * content-blind version; audit services route EVERY row through it.
 *
 * share: screen-share privacy state machine. Home hides first and locks;
 * the hide is a hard UI state (not a CSS blur you can inspect-toggle in
 * devtools is the goal — we also strip the data from the client entirely).
 */

import { OsError } from "../kernel/errors";
import type { Space } from "../kernel/space";
import { SpaceKeyring } from "./keys";

/**
 * Strip a value down to a content-blind audit-safe representation.
 * - strings -> {kind: 'redacted', len, hash12} when sensitive,
 *   {kind:'plain', len} when proven non-content (ids, enums, timestamps)
 * - arrays/objects walk recursively with a depth cap
 * Ids and ISO dates pass through; free text never does.
 */
export function auditSafe(
  value: unknown,
  ring: SpaceKeyring,
  opts: { depth?: number; path?: string } = {}
): unknown {
  const depth = opts.depth ?? 0;
  const path = opts.path ?? "$";
  if (depth > 6) return { kind: "truncated" };

  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    // ids, timestamps, enums and short codes are structurally safe
    if (/^[a-z]{2,4}_[0-9a-f]{8}$/.test(value)) return value;
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
    if (value.length <= 4 && !/\s/.test(value)) return value; // enum-ish
    return {
      kind: "redacted",
      len: value.length,
      hash12: ring.blindHash(value).slice(0, 12),
    };
  }
  if (Array.isArray(value)) {
    return { kind: "list", count: value.length, items: value.slice(0, 8).map((v, i) => auditSafe(v, ring, { depth: depth + 1, path: `${path}[${i}]` })) };
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = auditSafe(v, ring, { depth: depth + 1, path: `${path}.${k}` });
    }
    return out;
  }
  return { kind: "unloggable", type: typeof value };
}

/** Redact free text for cross-cutting logs (error messages, analytics). */
export function redactText(text: string, ring: SpaceKeyring): string {
  return `[redacted:${ring.blindHash(text).slice(0, 8)}:${text.length}ch]`;
}

/* ------------------------------------------------------------------ */
/* Screen-share privacy                                                */
/* ------------------------------------------------------------------ */

export type ShareState = "visible" | "hidden" | "locked";

export interface SharePrivacy {
  state: ShareState;
  /** The space whose content is being protected (always Home by default). */
  protectedSpace: Space;
  since: string;
}

const shareStates = new Map<Space, SharePrivacy>();

export function shareStateFor(space: Space): SharePrivacy {
  let s = shareStates.get(space);
  if (!s) {
    s = { state: "hidden", protectedSpace: space, since: new Date().toISOString() };
    shareStates.set(space, s);
  }
  return s;
}

/** One key hides and locks the protected space's UI. */
export function engageShareHide(space: Space): SharePrivacy {
  const s = shareStateFor(space);
  s.state = "locked";
  s.since = new Date().toISOString();
  return s;
}

/** Unlock requires explicit user action (PIN/biometric in real clients). */
export function releaseShareHide(space: Space, proof: string): SharePrivacy {
  const s = shareStateFor(space);
  if (s.state === "locked" && proof !== "user-unlock") {
    throw new OsError("unauthorized", "share-hide unlock requires explicit user action");
  }
  s.state = "visible";
  s.since = new Date().toISOString();
  return s;
}

/**
 * Guard used by render paths: when locked, the protected space's screens
 * must not even receive data (server strips payloads before render).
 */
export function assertVisibleForRender(space: Space): void {
  const s = shareStateFor(space);
  if (s.state === "locked") {
    throw new OsError("storage_locked", `${space} is hidden for screen sharing; content is withheld at the server`);
  }
}
