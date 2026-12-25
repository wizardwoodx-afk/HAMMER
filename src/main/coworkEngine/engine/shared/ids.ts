/**
 * Identifier generation.
 *
 * IDs must be stable, sortable where order matters, and safe for file names
 * and event payloads. Two families:
 *
 * - **Opaque IDs** — `run_01H...` style, prefixed ULID-ish (time-sortable,
 *   collision-resistant without coordination). Used for runs, events,
 *   sessions, memory records.
 * - **Canonical short IDs** — plan steps (`s1`, `s2`), check ids (`c1`),
 *   placeholders. Deterministic, readable in prompts, diff-friendly.
 *
 * Randomness comes from the injected crypto source (see `host.crypto`) so
 * replay and tests stay deterministic; a default `Math.random`-based source
 * is used only when none is provided.
 */

import { randomUUID } from "./randomSource";

/** A random-source function: returns `count` cryptographically-ish random bytes. */
export type RandomBytes = (count: number) => Uint8Array;

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ".split("") as [string, ...string[]];
/** Monotonic-ish time source used to build the sortable prefix. */
let lastTime = 0;

/**
 * Encode 10 bits of a timestamp + randomness into a ULID-like string.
 * Time-sortable within the process; 80 bits of entropy from the random
 * source make collisions negligible.
 */
function encodeSortableId(random: RandomBytes): string {
  let now = Date.now();
  if (now <= lastTime) now = lastTime + 1;
  lastTime = now;
  const timeChars: string[] = [];
  let t = now;
  for (let i = 0; i < 8; i++) {
    timeChars.push(CROCKFORD[t % 32] ?? "0");
    t = Math.floor(t / 32);
  }
  const timePart = timeChars.reverse().join("");
  let entropy = "";
  const bytes = random(16);
  for (let i = 0; i < 16; i++) {
    entropy += CROCKFORD[bytes[i]! % 32] ?? "0";
  }
  return timePart + entropy;
}

/** Create an opaque, time-sortable id with a snake_case prefix: `run_01HB...`. */
export function opaqueId(prefix: string, random: RandomBytes): string {
  return `${prefix}_${encodeSortableId(random)}`;
}

/** UUIDv4 through the injected random source. */
export function uuid(random: RandomBytes): string {
  return randomUUID(random);
}

/**
 * Canonical step id for plan position `n` (1-based): `s1`, `s2`, ...
 * Used by plans, `$s3.result.x` refs, DAG edges, and todo.md.
 */
export function stepId(n: number): string {
  return `s${n}`;
}

/** Canonical check id: `c1`, `c2`, ... within a step. */
export function checkId(n: number): string {
  return `c${n}`;
}

/**
 * Placeholder token for a dependency field:
 * `$s3.result.invoiceId` — see Spec §6.5 (the ReWOO trick).
 */
export function refToken(step: string, path: string): string {
  return `$${step}.${path}`;
}

/**
 * Parse `$s3.result.invoiceId` into `{ step: "s3", path: "result.invoiceId" }`.
 *
 * Structural validation (design review, binding-integrity fix): the step id
 * must be a canonical `s<digits>` id, and the path must be a clean dotted
 * structural path (`[A-Za-z0-9_.[\]]+`, no whitespace, no nested `$`
 * tokens). Without this, template strings like
 * `"$s1.result.content\n\n$s2.result.content"` misparse as ONE ref with a
 * garbage path containing newlines — validators then reject plans the model
 * meant as multi-ref templates.
 */
const REF_STEP_PATTERN = /^s\d+$/;
const REF_PATH_PATTERN = /^[A-Za-z0-9_.[\]]+$/;

export function parseRefToken(token: string): { step: string; path: string } | null {
  if (!token.startsWith("$")) return null;
  const dot = token.indexOf(".", 1);
  if (dot <= 1) return null;
  const step = token.slice(1, dot);
  const path = token.slice(dot + 1);
  if (!step || !path) return null;
  if (!REF_STEP_PATTERN.test(step)) return null;
  if (!REF_PATH_PATTERN.test(path)) return null;
  return { step, path };
}

/** True when a string is a well-formed `$step.path` reference. */
export function isRefToken(value: string): boolean {
  return parseRefToken(value) !== null;
}

/** Short, non-ambiguous digest for display: first 8 chars, `…` if longer. */
export function shortDigest(value: string, len = 8): string {
  if (value.length <= len) return value;
  return `${value.slice(0, len)}…`;
}

/** Sanitize arbitrary text into a file-name-safe slug (used for skill dirs). */
export function slugify(value: string, fallback = "item"): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || fallback;
}

/** Stable numeric hash for non-crypto purposes (bucketing, cache keys). */
export function fnv1a(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Zero-padded sequence number for event ordering in logs: `#000042`. */
export function seqLabel(n: number): string {
  return `#${n.toString().padStart(6, "0")}`;
}
