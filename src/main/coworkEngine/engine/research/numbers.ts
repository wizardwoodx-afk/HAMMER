/**
 * Quantity parsing and comparison.
 *
 * Falsifiability scoring and numeric conflict detection need to understand
 * numbers in text, not just find them. This module parses quantity mentions
 * into typed captures with absolute offsets and provides a tolerance-aware
 * comparator. Parsing assumes English-style short-scale formatting.
 */

import type { QuantityCapture } from "./types";

const MAGNITUDES: Readonly<Record<string, number>> = Object.freeze({
  k: 1e3,
  thousand: 1e3,
  m: 1e6,
  million: 1e6,
  bn: 1e9,
  b: 1e9,
  billion: 1e9,
  tn: 1e12,
  trillion: 1e12,
});

/** Parse a plain numeric literal with optional commas or decimals. */
export function parseNumericLiteral(raw: string): number | null {
  const cleaned = raw.replace(/,/g, "").replace(/^\+/, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** Parse one quantity mention into value, unit and kind. */
export function parseQuantity(
  raw: string,
  kindHint: QuantityCapture["kind"],
): { value: number | null; unit: string | null; kind: QuantityCapture["kind"] } {
  const text = raw.trim();

  if (/%|percent|percentage/i.test(text)) {
    const num = parseNumericLiteral(text.replace(/%|percent|percentage/gi, "").trim());
    return { value: num, unit: "%", kind: "percent" };
  }

  const currency = /^(?:[$€£¥]\s?|(?:USD|EUR|GBP|JPY|CNY)\s?)([-\d.,]+)\s*([kKmMbBn]?|[a-z]+)?$/i.exec(text);
  if (currency !== null) {
    const symbol = text.trim().charAt(0);
    const unit = "$€£¥".includes(symbol) ? symbol : text.trim().match(/^(USD|EUR|GBP|JPY|CNY)/i)?.[0] ?? "$";
    const numRaw = currency[1] ?? "";
    const magRaw = (currency[2] ?? "").toLowerCase();
    const base = parseNumericLiteral(numRaw);
    const mag = Object.prototype.hasOwnProperty.call(MAGNITUDES, magRaw) ? MAGNITUDES[magRaw] ?? 1 : 1;
    return { value: base === null ? null : base * mag, unit, kind: "currency" };
  }

  if (/^\d{4}$/.test(text)) {
    const year = parseNumericLiteral(text);
    if (year !== null && year >= 1500 && year <= 2200) {
      return { value: year, unit: null, kind: "year" };
    }
  }

  const generic = /^([-\d.,]+)\s*([a-zA-Z]*)$/.exec(text);
  if (generic !== null) {
    const base = parseNumericLiteral(generic[1] ?? "");
    const rest = (generic[2] ?? "").toLowerCase();
    if (Object.prototype.hasOwnProperty.call(MAGNITUDES, rest)) {
      return { value: base === null ? null : base * (MAGNITUDES[rest] ?? 1), unit: null, kind: kindHint };
    }
    return { value: base, unit: rest.length > 0 ? rest : null, kind: kindHint };
  }

  return { value: null, unit: null, kind: kindHint };
}

/** Infer a quantity kind from surrounding words. */
function inferKind(text: string, start: number, end: number): QuantityCapture["kind"] {
  const before = text.slice(Math.max(0, start - 18), start).toLowerCase();
  const after = text.slice(end, end + 12).toLowerCase();
  if (/\b(?:in|since|by|until|year|years)\s*$/i.test(before) && /^\s*[,.)]?\s*$/.test(after)) return "year";
  if (/\b(?:kg|km|miles|tons|tonnes|liters|degrees|mw|gw|hours|days)\b/.test(after)) return "measure";
  if (/\b(?:days|months|years|hours|minutes|weeks|decades)\b/.test(before) || /duration/i.test(before)) {
    return "duration";
  }
  return "count";
}

/** Scan raw text for quantity mentions with absolute offsets. */
export function scanQuantities(text: string): readonly QuantityCapture[] {
  const captures: QuantityCapture[] = [];
  const re = new RegExp(
    [
      "(?:[$€£¥]\\s?\\d[\\d.,]*\\s?(?:k|m|bn|b|million|billion|trillion)?|\\b(?:USD|EUR|GBP|JPY|CNY)\\s?\\d[\\d.,]*)",
      "|\\b\\d[\\d.,]*\\s?(?:%|percent(?:age)?)\\b",
      "|\\b\\d[\\d.,]*\\s?(?:k|m|bn|b)\\b",
      "|\\b\\d[\\d.,]*\\b",
    ].join(""),
    "gi",
  );
  let m: RegExpExecArray | null = re.exec(text);
  while (m !== null) {
    const raw = m[0];
    const start = m.index;
    const end = start + raw.length;
    const after = text.slice(end, end + 2);
    if (/^(?:st|nd|rd|th)\b/i.test(after) || text.slice(start - 1, start) === ".") {
      m = re.exec(text);
      continue;
    }
    const parsed = parseQuantity(raw, inferKind(text, start, end));
    captures.push({
      raw,
      value: parsed.value,
      unit: parsed.unit,
      kind: parsed.kind,
      start,
      end,
    });
    m = re.exec(text);
  }
  return captures;
}

/** Result of comparing two quantities. */
export interface QuantityComparison {
  readonly comparable: boolean;
  readonly reason: string;
  readonly relativeDiff: number;
  readonly equal: boolean;
}

/** Compare two quantity captures with a relative tolerance. */
export function compareQuantities(
  a: QuantityCapture,
  b: QuantityCapture,
  tolerance: number,
): QuantityComparison {
  if (a.kind !== b.kind) {
    return { comparable: false, reason: `kind mismatch (${a.kind} vs ${b.kind})`, relativeDiff: 0, equal: false };
  }
  if (a.value === null || b.value === null) {
    return { comparable: false, reason: "unparseable value", relativeDiff: 0, equal: false };
  }
  const normUnit = (unit: string | null): string | null => (unit === null ? null : unit.toLowerCase());
  if (normUnit(a.unit) !== normUnit(b.unit)) {
    return { comparable: false, reason: "unit mismatch", relativeDiff: 0, equal: false };
  }
  const denom = Math.max(Math.abs(a.value), Math.abs(b.value));
  const relativeDiff = denom === 0 ? (a.value === b.value ? 0 : 1) : Math.abs(a.value - b.value) / denom;
  return { comparable: true, reason: "ok", relativeDiff, equal: relativeDiff <= tolerance };
}

/** Human rendering of a quantity for conflict explanations. */
export function formatQuantity(q: QuantityCapture): string {
  if (q.raw.trim().length > 0) return q.raw.trim();
  if (q.value !== null) return `${q.unit ?? ""}${q.value}`.trim();
  return "unparseable quantity";
}
