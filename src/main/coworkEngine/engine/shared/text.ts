/**
 * Text processing: token estimation, truncation, ANSI stripping, diff-shaped
 * helpers. Everything the context engine and observation hygiene need on
 * plain strings. No dependencies on host capabilities — pure functions.
 */

import { stableStringify } from "./json";

/** Rough tokens-per-character for English prose + code (heuristic blend). */
const CHARS_PER_TOKEN_PROSE = 4;

/**
 * Estimate token count for prompt-budget purposes. Blends a char heuristic
 * with a word-count heuristic; ±20% is acceptable for budgeting (the gateway
 * corrects with provider-reported usage after each call — Spec §4.1 cache
 * accounting).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const chars = text.length;
  const words = countWords(text);
  const byChars = Math.ceil(chars / CHARS_PER_TOKEN_PROSE);
  const byWords = Math.ceil(words * 1.3);
  // Code-heavy text (many symbols) compresses worse per char.
  const symbolRatio = countSymbols(text) / Math.max(1, chars);
  const codePenalty = 1 + Math.min(0.35, symbolRatio);
  return Math.max(1, Math.ceil(Math.max(byChars, byWords) * codePenalty * 0.92));
}

/** Token estimate specialized for a compact JSON payload (schemas, args). */
export function estimateJsonTokens(value: unknown): number {
  // JSON wastes tokens on punctuation; ~1 token per 3.5 chars of pretty JSON.
  return Math.ceil(stableStringify(value).length / 3.5);
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function countSymbols(text: string): number {
  let n = 0;
  for (const ch of text) {
    if ("{}[]()<>=+-*/&|!%#$@^~`.;:,_".includes(ch)) n++;
  }
  return n;
}

/** Truncation outcome so callers can record that a clip happened. */
export interface TruncationResult {
  text: string;
  clipped: boolean;
  originalLength: number;
}

/**
 * Clip to a character budget, appending an explicit marker that points at the
 * full artifact (Spec §3.3 observation hygiene: pointer, not the blob).
 */
export function truncateWithMarker(
  text: string,
  maxChars: number,
  pointer: string,
): TruncationResult {
  if (text.length <= maxChars) {
    return { text, clipped: false, originalLength: text.length };
  }
  const kept = text.slice(0, Math.max(0, maxChars - 1));
  const marker = `\n[… truncated ${text.length - kept.length} chars; full output: ${pointer}]`;
  return {
    text: kept + marker,
    clipped: true,
    originalLength: text.length,
  };
}

/**
 * Middle-out truncation: keep head and tail ( beginnings carry declarations,
 * endings carry results/exit codes ) — better for logs than head-only clips.
 */
export function truncateMiddle(text: string, maxChars: number, note = "…"): TruncationResult {
  if (text.length <= maxChars) return { text, clipped: false, originalLength: text.length };
  const half = Math.floor((maxChars - note.length) / 2);
  return {
    text: text.slice(0, half) + note + text.slice(text.length - half),
    clipped: true,
    originalLength: text.length,
  };
}

/** Keep at most `maxLines` lines; mark the cut like a log roller. */
export function clipLines(text: string, maxLines: number, pointer?: string): TruncationResult {
  const lines = text.split("\n");
  if (lines.length <= maxLines) {
    return { text, clipped: false, originalLength: text.length };
  }
  const kept = lines.slice(0, maxLines).join("\n");
  const dropped = lines.length - maxLines;
  const suffix = pointer ? ` (full: ${pointer})` : "";
  return {
    text: `${kept}\n[… ${dropped} more lines${suffix}]`,
    clipped: true,
    originalLength: text.length,
  };
}

/** Strip ANSI escape sequences from tool output before persistence. */
export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/\x1b\][^\x07]*\x07/g, "");
}

/** Dedent a template literal so prompts read nicely in source. */
export function dedent(text: string): string {
  const lines = text.split("\n");
  const indents = lines
    .filter((l) => l.trim().length > 0)
    .map((l) => /^ */.exec(l)?.[0].length ?? 0);
  const min = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(min)).join("\n").trim();
}

/** Number lines for prompt blocks that show file excerpts. */
export function numberLines(text: string, startAt = 1): string {
  const width = String(startAt + text.split("\n").length - 1).length;
  return text
    .split("\n")
    .map((l, i) => `${String(startAt + i).padStart(width, " ")} | ${l}`)
    .join("\n");
}

/** One-line digest of a (possibly long) value for a todo/status line. */
export function oneLineDigest(text: string, maxChars = 100): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars - 1)}…`;
}

/** Count lines — used by budget warnings and dashboards. */
export function countLines(text: string): number {
  if (!text) return 0;
  return text.split("\n").length;
}

/**
 * Split a unified-dav text into hunks at `@@` headers; used by fs.patch
 * conflict reporting (Spec F2 built-ins).
 */
export function splitUnifiedDiffHunks(diffText: string): string[] {
  const lines = diffText.split("\n");
  const hunks: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.startsWith("@@") && current.length) {
      hunks.push(current.join("\n"));
      current = [];
    }
    if (current.length || line.startsWith("@@") || line.startsWith("---") || line.startsWith("+++")) {
      current.push(line);
    }
  }
  if (current.length) hunks.push(current.join("\n"));
  return hunks.filter((h) => h.trim().length > 0);
}
