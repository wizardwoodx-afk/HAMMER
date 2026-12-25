// ============================================================================
// TERMINAL COMMAND ENGINE — text, byte & formatting utilities
// ----------------------------------------------------------------------------
// Byte/text bridging for a UTF-8 terminal over VFS bytes, binary sniffing
// (NUL / invalid-sequence heuristic), and coreutils-style size/date formats.
// Server-only; uses Buffer from node:buffer.
// ============================================================================

import { Buffer } from 'node:buffer';

const UTF8_DECODER = new TextDecoder('utf-8');
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });

/** Decodes bytes as UTF-8, substituting U+FFFD for invalid sequences. */
export function decodeUtf8(bytes: Uint8Array): string {
  return UTF8_DECODER.decode(bytes);
}

/**
 * Binary sniff: a NUL byte or an undecodable UTF-8 sequence within the first
 * 8 KiB marks the payload binary (mirrors the classifier's quick heuristic).
 */
export function looksBinary(bytes: Uint8Array): boolean {
  const window = bytes.length > 8192 ? bytes.subarray(0, 8192) : bytes;
  for (const b of window) {
    if (b === 0) return true;
  }
  try {
    UTF8_FATAL.decode(window);
    return false;
  } catch {
    return true;
  }
}

/** Decodes bytes into text unless they look binary; returns null for binary. */
export function decodeTextOrNull(bytes: Uint8Array): string | null {
  return looksBinary(bytes) ? null : decodeUtf8(bytes);
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

export function fromBase64(text: string): Uint8Array {
  const buf = Buffer.from(text, 'base64');
  return new Uint8Array(buf);
}

/** Splits text into logical lines; a trailing newline yields no empty last line. */
export function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.endsWith('\n') ? text.slice(0, -1) : text;
  return normalized.split('\n');
}

/** Joins lines back into text with a trailing newline (echo/cat convention). */
export function joinLines(lines: readonly string[]): string {
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Size & date formatting (coreutils conventions)
// ---------------------------------------------------------------------------

/** 1536 -> '1.5K'; 0 -> '0'; 5 -> '5' (ls -h / du -h style). */
export function humanSize(n: number): string {
  if (n < 1024) return String(n);
  const units = ['K', 'M', 'G', 'T'];
  let value = n;
  let unit = -1;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)}${units[unit]}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * ls -l timestamp: 'Jun 12 09:41' for files within ~6 months, otherwise
 * 'Jun 12  2024' (coreutils switches to the year for older stamps).
 */
export function formatLsTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-            ';
  const month = MONTHS[d.getUTCMonth()];
  const day = pad2(d.getUTCDate());
  const sixMonthsMs = 183 * 24 * 60 * 60 * 1000;
  const age = now.getTime() - d.getTime();
  if (age > sixMonthsMs || age < -sixMonthsMs) {
    return `${month} ${day}  ${d.getUTCFullYear()}`;
  }
  return `${month} ${day} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

/** ISO-ish millisecond timestamp for stat output. */
export function formatIsoMs(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace('Z', 'UTC');
}

/** Right-pads/truncates a string to an exact display width. */
export function padRight(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

/** Left-pads a number to `width` characters. */
export function padNumber(n: number, width: number): string {
  return String(n).padStart(width, ' ');
}
