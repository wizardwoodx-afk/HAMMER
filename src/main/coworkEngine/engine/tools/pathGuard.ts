/**
 * Path confinement for every filesystem-touching tool (Spec §3.4 F4:
 * "fs.write outside the workspace root is denied").
 *
 * All tool paths are WORKSPACE-RELATIVE. Before any host fs operation the
 * candidate path is resolved against the workspace root and must stay
 * inside it. This module implements that purely — no `node:path` import
 * (CONVENTIONS §1), no platform quirks leaking into the engine:
 *
 * - both `/` and `\` are treated as separators (so Windows-style input
 *   cannot smuggle a traversal past a Unix check or vice versa);
 * - `.` segments collapse; `..` segments are applied and REJECTED when
 *   they would climb above the root;
 * - absolute candidates are rejected unless they already live under the
 *   root (in which case they are re-expressed relatively);
 * - NUL bytes and other control characters are rejected outright (they
 *   corrupt C-based fs APIs and event payloads);
 * - drive letters (`C:\…`) are always rejected — the engine's world is
 *   the workspace, not the machine.
 */

import { ValidationError } from "../shared/errors";

// ---------------------------------------------------------------------------
// Result shape
// ---------------------------------------------------------------------------

/** Successful confinement: the absolute path inside the workspace. */
export interface PathWithin {
  ok: true;
  /** Absolute, separator-normalized path (`/`-separated, no trailing slash). */
  abs: string;
}

/** Rejected candidate. `code` is stable for policy/event consumption. */
export interface PathEscape {
  ok: false;
  code: "path_escape";
  message: string;
}

export type PathGuardResult = PathWithin | PathEscape;

// ---------------------------------------------------------------------------
// Segment parsing
// ---------------------------------------------------------------------------

/** Split a raw candidate into segments on `/` and `\`, dropping empties. */
function splitRaw(candidate: string): string[] {
  return candidate.split(/[\\/]+/).filter((s) => s.length > 0);
}

/** Reject control characters (NUL, newline, DEL, C0/C1 ranges). */
function hasControlChars(candidate: string): boolean {
  for (const ch of candidate) {
    const code = ch.charCodeAt(0);
    if (code === 0 || code === 7 || (code >= 8 && code <= 0x1f) || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** Windows drive letter at the start of the candidate (`C:` / `C:\`). */
function hasDriveLetter(candidate: string): boolean {
  return /^[a-zA-Z]:/.test(candidate);
}

/** UNC prefix (`\\server\share`) — absolute by definition. */
function isUncPath(candidate: string): boolean {
  return /^[\\/]{2}[^\\/]/.test(candidate);
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/**
 * Resolve `candidate` against the absolute workspace `root` and guarantee
 * the result stays inside it.
 *
 * Accepted inputs (all confined):
 * - relative paths: `"src/index.ts"`, `"./src/../src/a.ts"`, `"a\\b"` →
 *   the same file, resolved under the root;
 * - absolute paths THAT ALREADY sit under the root (after normalization):
 *   `"/ws/src/x.ts"` when `root === "/ws"` → `/ws/src/x.ts`;
 * - `"."` and `""` → the root itself.
 *
 * Rejected with `code: "path_escape"`:
 * - `..` traversal that would climb above the root (`"../secrets"`);
 * - absolute paths outside the root (`"/etc/passwd"`);
 * - drive letters (`"C:\\Windows"`), UNC paths, NUL/control characters.
 *
 * @param root      - Absolute workspace root (no trailing slash needed).
 * @param candidate - The model-supplied path.
 * @returns The confined absolute path, or the structured rejection.
 *
 * @example
 * ```ts
 * resolveWithin("/ws", "src/../src/tool.ts"); // { ok: true, abs: "/ws/src/tool.ts" }
 * resolveWithin("/ws", "../outside.txt");     // { ok: false, code: "path_escape", … }
 * resolveWithin("/ws", "/etc/passwd");        // { ok: false, code: "path_escape", … }
 * ```
 */
export function resolveWithin(root: string, candidate: string): PathGuardResult {
  if (typeof candidate !== "string") {
    return { ok: false, code: "path_escape", message: "Path must be a string" };
  }
  if (hasControlChars(candidate)) {
    return {
      ok: false,
      code: "path_escape",
      message: "Path contains control characters (NUL/newline/etc.) — rejected",
    };
  }
  if (candidate.includes("\0")) {
    // Redundant with hasControlChars but kept as the named NUL case for clarity.
    return { ok: false, code: "path_escape", message: "Path contains a NUL byte" };
  }
  if (hasDriveLetter(candidate)) {
    return {
      ok: false,
      code: "path_escape",
      message: `Drive-letter paths are not allowed; use a workspace-relative path (got "${candidate}")`,
    };
  }
  if (isUncPath(candidate)) {
    return {
      ok: false,
      code: "path_escape",
      message: `UNC paths are not allowed; use a workspace-relative path (got "${candidate}")`,
    };
  }

  const rootSegs = normalizeAbsoluteSegments(root);
  if (rootSegs.length === 0) {
    return { ok: false, code: "path_escape", message: `Workspace root "${root}" is not an absolute path` };
  }

  const isCandidateAbsolute = candidate.startsWith("/") || candidate.startsWith("\\");
  let work: string[];
  if (isCandidateAbsolute) {
    // Absolute candidate: only acceptable when it is (or begins with) the
    // root itself; otherwise it points outside the workspace.
    const candSegs = splitRaw(candidate);
    if (candSegs.length < rootSegs.length) {
      return absoluteEscape(candidate);
    }
    for (let i = 0; i < rootSegs.length; i++) {
      if (candSegs[i] !== rootSegs[i]) return absoluteEscape(candidate);
    }
    work = candSegs.slice(rootSegs.length);
  } else {
    work = splitRaw(candidate);
  }

  // Apply `.` / `..` relative to the root, rejecting any climb above it.
  const out: string[] = [];
  for (const seg of work) {
    if (seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) {
        return {
          ok: false,
          code: "path_escape",
          message: `Path traversal escapes the workspace root (at "${seg}" in "${candidate}")`,
        };
      }
      out.pop();
      continue;
    }
    out.push(seg);
  }

  return { ok: true, abs: `/${[...rootSegs, ...out].join("/")}` };
}

function absoluteEscape(candidate: string): PathEscape {
  return {
    ok: false,
    code: "path_escape",
    message: `Absolute path is outside the workspace root: "${candidate}"; use a workspace-relative path`,
  };
}

/**
 * Normalize an absolute path (the root) into clean segments.
 * Rejects relative roots — a workspace root is always absolute.
 */
function normalizeAbsoluteSegments(root: string): string[] {
  const trimmed = root.trim();
  if (!trimmed.startsWith("/") || hasDriveLetter(trimmed) || isUncPath(trimmed)) {
    return [];
  }
  const segs: string[] = [];
  for (const seg of splitRaw(trimmed)) {
    if (seg === ".") continue;
    if (seg === "..") {
      // Roots like /a/b/.. are still absolute — apply the pop defensively.
      segs.pop();
      continue;
    }
    segs.push(seg);
  }
  return segs;
}

/**
 * Throwing variant for engine-internal preconditions (the tool layer itself
 * uses {@link resolveWithin} and returns `ok: false` to the model; internal
 * helpers that must be confined use this to fail loudly).
 *
 * @throws {ValidationError} with code `path_escape` when the candidate escapes.
 */
export function assertWithin(root: string, candidate: string): string {
  const res = resolveWithin(root, candidate);
  if (!res.ok) {
    throw new ValidationError("path_escape", res.message, { root, candidate });
  }
  return res.abs;
}

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

/**
 * Turn an absolute path under `root` back into the workspace-relative form
 * the model sees in results and prompts (`/ws/src/a.ts` → `src/a.ts`).
 * Paths outside the root are returned unchanged (they only occur in
 * diagnostics, never in tool results by construction).
 */
export function relWithin(root: string, abs: string): string {
  const rootSegs = normalizeAbsoluteSegments(root);
  const absSegs = splitRaw(abs);
  if (rootSegs.length === 0) return abs;
  if (absSegs.length < rootSegs.length) return abs;
  for (let i = 0; i < rootSegs.length; i++) {
    if (absSegs[i] !== rootSegs[i]) return abs;
  }
  const rel = absSegs.slice(rootSegs.length).join("/");
  return rel === "" ? "." : rel;
}

/** True when `abs` (absolute) lies inside `root` — pure containment check. */
export function isWithin(root: string, abs: string): boolean {
  const rootSegs = normalizeAbsoluteSegments(root);
  const absSegs = splitRaw(abs);
  if (rootSegs.length === 0) return false;
  if (absSegs.length < rootSegs.length) return false;
  for (let i = 0; i < rootSegs.length; i++) {
    if (absSegs[i] !== rootSegs[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Pure path primitives (replacing node:path for the engine's needs)
// ---------------------------------------------------------------------------

/**
 * Join path segments with `/`, collapsing `.` segments and applying `..`
 * (clamped at the top — never produces `..` in the output). Unlike
 * {@link resolveWithin} this is pure string work with no confinement.
 */
export function joinPath(...segments: string[]): string {
  const parts: string[] = [];
  let absolute = false;
  for (const segment of segments) {
    if (segment === "") continue;
    if (segment.startsWith("/") || segment.startsWith("\\")) absolute = true;
    for (const seg of splitRaw(segment)) {
      if (seg === ".") continue;
      if (seg === "..") {
        if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
        else if (!absolute) parts.push("..");
        continue;
      }
      parts.push(seg);
    }
  }
  const joined = parts.join("/");
  if (absolute) return `/${joined}`;
  return joined === "" ? "." : joined;
}

/** Directory portion of a path (`a/b/c.ts` → `a/b`; `/x` → `/`). */
export function dirname(p: string): string {
  const segs = splitRaw(p);
  segs.pop();
  const absolute = p.startsWith("/") || p.startsWith("\\");
  if (segs.length === 0) return absolute ? "/" : ".";
  return (absolute ? "/" : "") + segs.join("/");
}

/** Final segment of a path (`a/b/c.ts` → `c.ts`; `a/` → `a`). */
export function basename(p: string): string {
  const segs = splitRaw(p);
  return segs.length === 0 ? "" : (segs[segs.length - 1] ?? "");
}

/** True when the path ends with a separator (`a/b/`). */
export function hasTrailingSlash(p: string): boolean {
  return p.length > 1 && /[\\/]$/.test(p);
}
