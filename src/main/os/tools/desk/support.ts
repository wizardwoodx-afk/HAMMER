/**
 * SelfImpulse OS — tools/desk/support
 *
 * Shared machinery for every Desk tool cluster: the sealed-envelope helpers
 * (content-bearing fields are sealed with the Desk keyring, never stored
 * plaintext), ToolResult builders, the guarded-run wrapper that converts any
 * thrown OsError into a proper `ToolErrResult`, spreadsheet math (genuine
 * cell-range recomputation — the "totals don't match" demo lives on this), and
 * the safe arithmetic evaluator the code sandbox uses instead of `eval`.
 *
 * Node-runtime only, framework-free, no cross-space imports.
 */

import { systemClock, type Clock } from "@/main/os/kernel/clock";
import { osConfig } from "@/main/os/kernel/config";
import { OsError, toOsError, type OsErrorCode } from "@/main/os/kernel/errors";
import { keyringFor } from "@/main/os/wall/keys";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import type { ToolErrResult, ToolOkResult, ToolResult } from "../types";

/* ---------------------------------------------------------------- */
/* Sealed envelopes                                                   */
/* ---------------------------------------------------------------- */

/**
 * The Desk space keyring, derived from the configured root secret.
 * Every `…Enc` field written by Desk tools is sealed through this ring.
 */
export function deskKeyring(): SpaceKeyring {
  return keyringFor("desk", osConfig().keySecret);
}

/** Seal plaintext into a `…Enc` envelope with the Desk keyring. */
export function sealDesk(plaintext: string): string {
  return deskKeyring().seal(plaintext);
}

/**
 * Open a Desk `…Enc` envelope; throws `OsError('crypto_failure')` on tamper.
 * Callers route through `guardedRun` so a failure becomes a ToolErrResult.
 */
export function openDesk(envelope: string): string {
  try {
    return deskKeyring().open(envelope);
  } catch (error) {
    if (error instanceof OsError) throw error;
    throw new OsError("crypto_failure", "content envelope failed to open (desk)");
  }
}

/* ---------------------------------------------------------------- */
/* ToolResult builders + guarded run                                 */
/* ---------------------------------------------------------------- */

/** Build a success result (summary shown in the run timeline). */
export function okDesk(summary: string, data?: Record<string, unknown>, notes?: readonly string[]): ToolOkResult {
  return data === undefined && notes === undefined
    ? { ok: true, summary }
    : { ok: true, summary, ...(data !== undefined ? { data } : {}), ...(notes !== undefined ? { notes } : {}) };
}

/** Build a failure result from an OsError code + message (content-blind). */
export function errDesk(
  code: OsErrorCode,
  message: string,
  opts: { tool?: string; detail?: Record<string, string | number | boolean | null> } = {}
): ToolErrResult {
  return { ok: false, error: new OsError(code, message, opts) };
}

/**
 * Run a tool body with exceptions converted to `ToolErrResult`s — a tool must
 * never leak a raw stack into the loop. The error message stays content-blind.
 */
export async function guardedRun(tool: string, body: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await body();
  } catch (error) {
    const osError = toOsError(error, "internal");
    return { ok: false, error: osError.tool === undefined ? new OsError(osError.code, osError.message, { tool }) : osError };
  }
}

/** Now (ISO) from the system clock — every Desk write is timestamped through it. */
export function deskNow(): string {
  return systemClock.iso();
}

/** Injectable-clock variant used by seeds/tests that need deterministic time. */
export function deskNowOn(clock: Clock): string {
  return clock.iso();
}

/* ---------------------------------------------------------------- */
/* Argument pickers (planner compatibility)                           */
/* ---------------------------------------------------------------- */

/** Pick the first non-empty string among keys (case of dual arg spellings). */
export function pickStr(args: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return null;
}

/** Pick the first present value among keys (any type; undefined-safe). */
export function pickVal(args: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    const value = args[key];
    if (value !== undefined && value !== null) return value;
  }
  return null;
}

/* ---------------------------------------------------------------- */
/* Spreadsheet math — genuine recomputation                          */
/* ---------------------------------------------------------------- */

/** Parse a float from a cell string ('48200' → 48200; junk → null). */
export function cellNum(value: string): number | null {
  const trimmed = value.trim().replace(/[€$£,]/g, "");
  if (trimmed === "" || !/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Split a cell ref like `D12` into 0-based column and 1-based row. */
export function cellToColRow(ref: string): { col: number; row: number } | null {
  const match = /^([A-Z]+)([1-9]\d*)$/.exec(ref.trim().toUpperCase());
  if (match === null) return null;
  let col = 0;
  for (const ch of match[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col: col - 1, row: Number(match[2]) };
}

/** Read one numeric cell from a grid (row 1 is the header row). */
function gridNum(rows: string[][], ref: string): number | null {
  const cell = cellToColRow(ref);
  if (cell === null) return null;
  const row = rows[cell.row - 1];
  if (row === undefined) return null;
  const text = row[cell.col];
  return text === undefined ? null : cellNum(text);
}

/**
 * Evaluate a supported formula over a grid — `=SUM(A1:B4)` range sums and
 * `=A1*B2` style two-cell arithmetic (with literals allowed on either side).
 * Returns null when the formula shape is unsupported (never fakes a result).
 */
export function evalFormula(formula: string, rows: string[][]): number | null {
  const text = formula.trim().replace(/^=/, "").replace(/\s+/g, "");
  const sum = /^SUM\(([A-Z]+\d+):([A-Z]+\d+)\)$/i.exec(text);
  if (sum !== null) {
    const from = cellToColRow(sum[1]);
    const to = cellToColRow(sum[2]);
    if (from === null || to === null) return null;
    let total = 0;
    let seen = 0;
    for (let r = Math.min(from.row, to.row); r <= Math.max(from.row, to.row); r++) {
      for (let c = Math.min(from.col, to.col); c <= Math.max(from.col, to.col); c++) {
        const raw = rows[r - 1]?.[c];
        const num = raw === undefined ? null : cellNum(raw);
        if (num !== null) {
          total += num;
          seen += 1;
        }
      }
    }
    return seen > 0 ? total : null;
  }
  const binary = /^([A-Z]+\d*|[0-9.]+)([*/+\-])([A-Z]+\d*|[0-9.]+)$/.exec(text);
  if (binary !== null) {
    const leftRaw = binary[1];
    const rightRaw = binary[3];
    const left = /^\d+(\.\d+)?$/.test(leftRaw) ? Number(leftRaw) : gridNum(rows, leftRaw);
    const right = /^\d+(\.\d+)?$/.test(rightRaw) ? Number(rightRaw) : gridNum(rows, rightRaw);
    if (left === null || right === null) return null;
    switch (binary[2]) {
      case "+": return left + right;
      case "-": return left - right;
      case "*": return left * right;
      case "/": return right === 0 ? null : left / right;
      default: return null;
    }
  }
  return null;
}

/**
 * The genuine grand total of a sheet: the sum of the last column whose data
 * rows are mostly numeric (the classic "line totals" column). Null when no
 * column qualifies — the caller then reports the check as unverifiable.
 */
export function grandTotal(rows: string[][]): number | null {
  if (rows.length < 2) return null;
  const width = Math.max(...rows.map((row) => row.length));
  let best: { col: number; hits: number } | null = null;
  for (let c = 0; c < width; c += 1) {
    let hits = 0;
    for (let r = 1; r < rows.length; r += 1) {
      const raw = rows[r]?.[c];
      if (raw !== undefined && cellNum(raw) !== null) hits += 1;
    }
    if (hits >= Math.ceil((rows.length - 1) / 2) && (best === null || hits >= best.hits)) best = { col: c, hits };
  }
  if (best === null) return null;
  let total = 0;
  for (let r = 1; r < rows.length; r += 1) {
    const raw = rows[r]?.[best.col];
    const num = raw === undefined ? null : cellNum(raw);
    if (num !== null) total += num;
  }
  return round2(total);
}

/** Compare two cell strings as numbers when both parse (else by text). */
export function sameCell(a: string, b: string): boolean {
  const na = cellNum(a);
  const nb = cellNum(b);
  if (na !== null && nb !== null) return Math.abs(na - nb) < 1e-9;
  return a.trim() === b.trim();
}

/** Format a computed number as a clean cell string (integers without .0). */
export function fmtCell(value: number): string {
  const rounded = round2(value);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/** Round to 2 decimals (money math everywhere — no float drift into rows). */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/* ---------------------------------------------------------------- */
/* Safe arithmetic evaluator (code sandbox — NEVER eval/Function)     */
/* ---------------------------------------------------------------- */

const ARITH_CHARS = /^[0-9+\-*/().\s]+$/;

/**
 * Recursive-descent parser for plain arithmetic (`2*(3+4)` → 14). Only digits,
 * the four operators and parentheses are admitted — no identifiers, no calls,
 * no property access, so untrusted code can never execute as JS. Returns null
 * when the input is not a closed arithmetic expression.
 */
export function evalArithmetic(source: string): number | null {
  const text = source.trim();
  if (text === "" || !ARITH_CHARS.test(text)) return null;
  let pos = 0;
  const peek = (): string => text[pos] ?? "";
  const eat = (): string => {
    const ch = text[pos];
    pos += 1;
    return ch ?? "";
  };
  const parseExpr = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;
    for (;;) {
      const op = peek();
      if (op !== "+" && op !== "-") break;
      eat();
      const right = parseTerm();
      if (right === null) return null;
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };
  const parseTerm = (): number | null => {
    let left = parseFactor();
    if (left === null) return null;
    for (;;) {
      const op = peek();
      if (op !== "*" && op !== "/") break;
      eat();
      const right = parseFactor();
      if (right === null) return null;
      if (op === "/" && right === 0) return null;
      left = op === "*" ? left * right : left / right;
    }
    return left;
  };
  const parseFactor = (): number | null => {
    if (peek() === "(") {
      eat();
      const inner = parseExpr();
      if (inner === null || peek() !== ")") return null;
      eat();
      return inner;
    }
    if (peek() === "-") {
      eat();
      const value = parseFactor();
      return value === null ? null : -value;
    }
    if (peek() === "+") {
      eat();
      return parseFactor();
    }
    const start = pos;
    while (peek() !== "" && /[0-9.]/.test(peek())) eat();
    const digits = text.slice(start, pos);
    if (digits === "" || !/^\d+(\.\d+)?$|^\.\d+$/.test(digits)) return null;
    const value = Number(digits);
    return Number.isFinite(value) ? value : null;
  };
  const result = parseExpr();
  if (result === null || pos !== text.length || !Number.isFinite(result)) return null;
  return result;
}

/**
 * Extract a literal echo/log payload from a one-liner (`console.log("x")`,
 * `print('x')`, `echo x`). Returns null when the line is not that shape.
 */
export function echoPayload(line: string): string | null {
  const trimmed = line.trim();
  const log = /^(?:console\.)?log\(\s*(?:"((?:[^"\\])*)"|'((?:[^'\\])*)')\s*\)\s*;?$/.exec(trimmed);
  if (log !== null) return log[1] ?? log[2] ?? "";
  const py = /^print\(\s*(?:"([^"]*)"|'([^']*)')\s*\)\s*;?$/.exec(trimmed);
  if (py !== null) return py[1] ?? py[2] ?? "";
  const shell = /^echo\s+(.+)$/.exec(trimmed);
  if (shell !== null) return shell[1].trim();
  return null;
}

/** True when shell code trips the sandbox guard (rm / sudo / cat /etc / etc.). */
export function shellRefused(code: string): boolean {
  return (
    /\brm\b/.test(code) ||
    /\bsudo\b/.test(code) ||
    /\bcat\s+\/etc\b/.test(code) ||
    /\/etc\/(passwd|shadow|hosts)\b/.test(code)
  );
}
