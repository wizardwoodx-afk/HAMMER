// ============================================================================
// BINARY UTILITIES — shared deep-inspection toolbox
// ----------------------------------------------------------------------------
// Pure byte-level helpers for the deep parser packs (font-deep,
// executable-deep) and for any other consumer of raw buffers:
//
//   shannonEntropy / byteHistogram   canonical information-theory measures
//                                    (the same formula as
//                                    classifier/entropy.ts, restated here as
//                                    pure single-argument helpers so the
//                                    extra/ pack stays self-contained)
//   detectStrings                   classic strings(1)-style printable-run
//                                    extraction with ASCII + UTF-16LE passes,
//                                    dedup and sighting classification (URLs,
//                                    file paths, registry keys, e-mails,
//                                    base64 blobs, PE stub text, archive
//                                    markers, SQL fragments)
//   hexdump                         canonical 16-byte-per-row hexdump with an
//                                    ASCII gutter, capped at 4 KiB per call
//   findPattern                     masked byte-pattern search (signature
//                                    verification utility), bounded results
//   anomalyFlags                    quick structural heuristics: all-zero
//                                    tail, high-entropy payload, repeated
//                                    16-byte blocks, whitespace padding on
//                                    binary, appended-data-after-PE overlay
//   parseHexAscii                   strict hex-ASCII -> Uint8Array parser
//
// Every function is pure, allocation-bounded and NEVER throws. Validation
// failures (parseHexAscii) travel through the shared Result channel
// (src/lib/engine/shared/errors.ts); heuristic functions degrade to empty or
// zero results on degenerate input instead of failing.
// ============================================================================

import { Errors, type DomainError } from '../../shared/wireErrors';
import { err, ok, type Result } from './types';

// ---------------------------------------------------------------------------
// Shared constants
// ---------------------------------------------------------------------------

/** Default minimum run length for detectStrings — the strings(1) default. */
const DEFAULT_MIN_STRING = 4;

/** Default sighting cap for detectStrings — plenty for a report snapshot. */
const DEFAULT_STRING_LIMIT = 200;

/** Hexdump hard cap per call: 4096 bytes = 256 rows of 16. */
const HEXDUMP_CAP = 4096;

/** Bytes per hexdump row (canonical). */
const HEXDUMP_ROW = 16;

/** Default result cap for findPattern. */
const DEFAULT_PATTERN_LIMIT = 32;

/** anomalyFlags: block-repetition analysis block size and scan window. */
const BLOCK_SIZE = 16;
const BLOCK_WINDOW = 65536;

/** anomalyFlags: entropy posture window / thresholds. */
const ENTROPY_WINDOW = 65536;
const ENTROPY_MIN_SAMPLE = 1024;
const ENTROPY_THRESHOLD = 7.5;

/** anomalyFlags: minimum overlay delta (bytes) after the PE image. */
const PE_OVERLAY_THRESHOLD = 16384;

/**
 * Printable ASCII range used by every string pass: 0x20 (space) through
 * 0x7E (tilde) — the exact range strings(1) calls "printable".
 */
function isPrintable(byte: number): boolean {
  return byte >= 0x20 && byte <= 0x7e;
}

/** Whitespace bytes tolerated inside relaxed printable runs. */
function isLoosePrintable(byte: number): boolean {
  return isPrintable(byte) || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

/** Whitespace bytes for the binary-padding heuristic. */
function isWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

// ---------------------------------------------------------------------------
// Histogram & entropy — the canonical formulas
// ---------------------------------------------------------------------------

/**
 * 256-bucket byte histogram of the sample. Returns plain numbers so the
 * result is deeply readonly and structure-free (`counts[byteValue]`).
 */
export function byteHistogram(sample: Uint8Array): ReadonlyArray<number> {
  const counts: number[] = new Array<number>(256).fill(0);
  for (let i = 0; i < sample.length; i++) counts[sample[i]]++;
  return counts;
}

/**
 * Shannon entropy in bits per byte over the byte histogram of the sample:
 *
 *     H = -sum( p_i * log2(p_i) )   for p_i = count_i / n, count_i > 0
 *
 * Range 0..8. Zero-length input yields 0. This is the same measure the
 * pipeline's entropy stage reports (classifier/entropy.ts); it is restated
 * here as a pure single-argument helper so the extra/ pack can use it
 * without widening its import graph.
 */
export function shannonEntropy(sample: Uint8Array): number {
  const total = sample.length;
  if (total <= 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < total; i++) counts[sample[i]]++;
  let entropy = 0;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / total;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** Round to `digits` decimal places (report-friendly entropy/percent values). */
function round(value: number, digits: number): number {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

// ---------------------------------------------------------------------------
// String sightings — classic strings(1) with classification
// ---------------------------------------------------------------------------

/** One extracted printable run. */
export interface StringSighting {
  /** The decoded run (already whitespace-trimmed at both ends). */
  readonly value: string;
  /** Absolute byte offset of the first character of the run. */
  readonly offset: number;
  /** Which pass found it: plain ASCII or UTF-16LE (wide) characters. */
  readonly encoding: 'ascii' | 'utf-16le';
  /** Classification tags (e.g. 'url', 'file-path') — empty when unremarkable. */
  readonly tags: readonly string[];
}

export interface DetectStringsOptions {
  /** Minimum run length in characters (default 4, the strings(1) default). */
  readonly minLength?: number;
  /**
   * true (default): only 0x20..0x7E counts as printable. false: also accepts
   * tab/LF/CR inside runs (rendered as spaces in the value) — useful for
   * extracting readable blobs from log-like binaries.
   */
  readonly printableOnly?: boolean;
  /** Maximum sightings returned (default 200). */
  readonly limit?: number;
}

// Classification patterns (evaluated against the trimmed value).

const URL_RE = /https?:\/\/[^\s"'<>]{4,}/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const UNIX_PATH_RE = /^\/(?:usr|etc|var|opt|home|lib|lib64|bin|sbin|tmp|proc|sys|dev|mnt|media|root|boot)\//;
const WINDOWS_PATH_RE = /^[A-Za-z]:[\\/]/;
const REGISTRY_RE = /^HKEY_(?:LOCAL_MACHINE|CURRENT_USER|CLASSES_ROOT|USERS|CURRENT_CONFIG|PERFORMANCE_DATA|DYN_DATA)/;
const BASE64_RE = /^[A-Za-z0-9+/]{40,}={0,2}$/;
const SQL_RE =
  /\b(?:select\b[\s\S]*\bfrom\b|insert\s+into\b|update\s+\S+\s+set\b|delete\s+from\b|create\s+(?:table|database|index|view)\b|drop\s+(?:table|database|index|view)\b|alter\s+table\b)/i;
/** The DOS stub message every linker emits into PE files. */
const PE_STUB_MARKER = 'This program cannot be run in DOS mode';
/** ASCII fragments that only appear inside archive structures. */
const ARCHIVE_MARKERS: readonly string[] = ['ustar', 'MSCF', 'Rar!', '7z\xbc\xaf\x27\x1c', '-lh'];

/**
 * Tag a decoded run with everything notable about it. Order is stable and
 * reflects specificity: a URL is also often an e-mail-ish blob, but 'url'
 * wins because it is checked first.
 */
function classifySighting(value: string): string[] {
  const tags: string[] = [];
  if (URL_RE.test(value)) tags.push('url');
  if (REGISTRY_RE.test(value)) tags.push('registry-key');
  if (UNIX_PATH_RE.test(value) || WINDOWS_PATH_RE.test(value)) tags.push('file-path');
  if (EMAIL_RE.test(value)) tags.push('email');
  if (BASE64_RE.test(value)) tags.push('base64-blob');
  if (value.includes(PE_STUB_MARKER)) tags.push('pe-stub');
  for (const marker of ARCHIVE_MARKERS) {
    if (value.includes(marker)) {
      tags.push('archive-marker');
      break;
    }
  }
  if (SQL_RE.test(value)) tags.push('sql');
  return tags;
}

/**
 * Extract printable strings from a binary buffer, the way strings(1) does:
 *
 *   - ASCII pass: maximal runs of printable bytes (0x20..0x7E by default),
 *     kept when at least `minLength` characters survive trimming.
 *   - UTF-16LE pass: maximal runs of (printable, 0x00) byte pairs — the
 *     classic wide-string layout of Windows binaries.
 *
 * Runs are deduplicated by value (first occurrence wins), classified with
 * tags, sorted by length (longest first, offsets as tie-breaker) and capped
 * at `limit` (default 200). Never throws; empty input yields no sightings.
 */
export function detectStrings(bytes: Uint8Array, opts?: DetectStringsOptions): ReadonlyArray<StringSighting> {
  const minLength = Math.max(1, Math.floor(opts?.minLength ?? DEFAULT_MIN_STRING));
  const printableOnly = opts?.printableOnly ?? true;
  const limit = Math.max(1, Math.floor(opts?.limit ?? DEFAULT_STRING_LIMIT));
  const accept = printableOnly ? isPrintable : isLoosePrintable;
  const render = (b: number): string => (isPrintable(b) ? String.fromCharCode(b) : ' ');

  const seen = new Set<string>();
  const sightings: StringSighting[] = [];

  // ---- Pass 1: ASCII runs -------------------------------------------------
  let runStart = -1;
  for (let i = 0; i <= bytes.length; i++) {
    const inRun = i < bytes.length && accept(bytes[i]);
    if (inRun && runStart < 0) runStart = i;
    if (!inRun && runStart >= 0) {
      pushRun(sightings, seen, bytes, runStart, i, 'ascii');
      runStart = -1;
    }
  }

  // ---- Pass 2: UTF-16LE runs ----------------------------------------------
  // A wide run is a maximal sequence of byte pairs where the low byte is a
  // printable ASCII character and the high byte is NUL.
  let wideStart = -1;
  let i = 0;
  while (i < bytes.length) {
    const isWidePair =
      i + 1 < bytes.length && isPrintable(bytes[i]) && bytes[i + 1] === 0x00;
    if (isWidePair) {
      if (wideStart < 0) wideStart = i;
      i += 2;
      continue;
    }
    if (wideStart >= 0) {
      pushWideRun(sightings, seen, bytes, wideStart, i, minLength);
      wideStart = -1;
    }
    i += 1;
  }
  if (wideStart >= 0) pushWideRun(sightings, seen, bytes, wideStart, bytes.length, minLength);

  // ---- Sort (length desc, offset asc) and cap ------------------------------
  sightings.sort((a, b) => b.value.length - a.value.length || a.offset - b.offset);
  return sightings.slice(0, limit);

  /** Collect one ASCII run [start, end) if it clears the length floor. */
  function pushRun(
    out: StringSighting[],
    dedupe: Set<string>,
    buf: Uint8Array,
    start: number,
    end: number,
    encoding: 'ascii',
  ): void {
    let text = '';
    for (let j = start; j < end; j++) text += render(buf[j]);
    text = text.trim();
    if (text.length < minLength) return;
    if (dedupe.has(text)) return;
    dedupe.add(text);
    out.push({ value: text, offset: start, encoding, tags: classifySighting(text) });
  }

  /** Collect one UTF-16LE run of pairs in [start, end). */
  function pushWideRun(
    out: StringSighting[],
    dedupe: Set<string>,
    buf: Uint8Array,
    start: number,
    end: number,
    floor: number,
  ): void {
    let text = '';
    for (let j = start; j + 1 <= end - 1; j += 2) text += String.fromCharCode(buf[j]);
    if (text.trim().length < floor) return;
    if (dedupe.has(text)) return;
    dedupe.add(text);
    out.push({ value: text, offset: start, encoding: 'utf-16le', tags: classifySighting(text) });
  }
}

// ---------------------------------------------------------------------------
// Hexdump — canonical 16-byte rows with an ASCII gutter
// ---------------------------------------------------------------------------

/**
 * Canonical hexdump, 16 bytes per row:
 *
 *   00000000  4d 5a 90 00 03 00 00 00  04 00 00 00 ff ff 00 00  |MZ......|
 *
 * The left column is the absolute file offset of the row, bytes are grouped
 * 8 + 8, and the ASCII gutter renders non-printable bytes as '.'. Output is
 * capped at 4096 bytes (256 rows) per call; when the requested range exceeds
 * the cap a final `...` line records what was elided so callers can page.
 * Out-of-range requests clamp to the buffer and never throw; an entirely
 * out-of-range request yields ''.
 */
export function hexdump(bytes: Uint8Array, offset: number, length: number): string {
  if (bytes.length === 0) return '';
  const start = Math.max(0, Math.floor(offset));
  if (start >= bytes.length) return '';
  const requested = Math.min(Math.floor(length), bytes.length - start);
  if (requested <= 0) return '';
  const shown = Math.min(requested, HEXDUMP_CAP);
  const lines: string[] = [];
  for (let rowStart = 0; rowStart < shown; rowStart += HEXDUMP_ROW) {
    const rowEnd = Math.min(rowStart + HEXDUMP_ROW, shown);
    let hexLeft = '';
    let hexRight = '';
    let ascii = '';
    for (let j = 0; j < HEXDUMP_ROW; j++) {
      if (rowStart + j < rowEnd) {
        const b = bytes[start + rowStart + j];
        const pair = b.toString(16).padStart(2, '0');
        if (j < 8) hexLeft += (j === 0 ? '' : ' ') + pair;
        else hexRight += (j === 8 ? '' : ' ') + pair;
        ascii += isPrintable(b) ? String.fromCharCode(b) : '.';
      } else {
        // Pad the gutter so the ASCII column stays aligned on short rows.
        if (j < 8) hexLeft += '   ';
        else hexRight += '   ';
      }
    }
    const address = (start + rowStart).toString(16).padStart(8, '0');
    lines.push(`${address}  ${hexLeft}  ${hexRight}  |${ascii}|`);
  }
  if (requested > shown) {
    lines.push(`... (${requested - shown} more bytes not shown; hexdump capped at ${HEXDUMP_CAP} bytes per call)`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Masked pattern search
// ---------------------------------------------------------------------------

/**
 * Find occurrences of a byte pattern, optionally masked. For pattern index i
 * a mask byte of 0 means "wildcard" (any byte matches) and any non-zero mask
 * byte means "must equal pattern[i]"; a missing or short mask defaults the
 * remaining positions to exact-match. The scan starts at `from` and stops
 * after `limit` hits (default 32) — the result list is bounded by design so
 * pathological repeated patterns cannot flood callers.
 *
 * Empty patterns, patterns longer than the buffer, or fully-masked patterns
 * return no hits rather than matching everywhere.
 */
export function findPattern(
  bytes: Uint8Array,
  pattern: Uint8Array,
  from = 0,
  mask?: Uint8Array,
  limit = DEFAULT_PATTERN_LIMIT,
): number[] {
  if (pattern.length === 0 || pattern.length > bytes.length) return [];
  // Fully wild-carded patterns would match every offset — refuse instead.
  let required = 0;
  for (let i = 0; i < pattern.length; i++) {
    const m = mask !== undefined && i < mask.length ? mask[i] : 1;
    if (m !== 0) required++;
  }
  if (required === 0) return [];

  const hits: number[] = [];
  const scanStart = Math.max(0, Math.floor(from));
  const lastStart = bytes.length - pattern.length;
  for (let pos = scanStart; pos <= lastStart && hits.length < limit; pos++) {
    let matched = true;
    for (let i = 0; i < pattern.length; i++) {
      const m = mask !== undefined && i < mask.length ? mask[i] : 1;
      if (m === 0) continue;
      if (bytes[pos + i] !== pattern[i]) {
        matched = false;
        break;
      }
    }
    if (matched) hits.push(pos);
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Anomaly heuristics
// ---------------------------------------------------------------------------

/** One anomaly observation: a stable flag name plus human-readable detail. */
export interface AnomalyFlag {
  readonly flag: string;
  readonly detail: string;
}

/**
 * Quick structural heuristics over a buffer. These are intentionally cheap
 * (single passes, bounded windows) and produce *observations*, not verdicts —
 * the classifier's risk stage makes the call. Current checks:
 *
 *   zero-tail              last >= 256 bytes all zero (padding / sparse tail)
 *   high-entropy           Shannon entropy > 7.5 bits/byte over the first
 *                          64 KiB (packed or encrypted content tends here)
 *   block-repetition       a non-zero 16-byte block repeating >= 16 times in
 *                          the first 64 KiB (padding / repetitive structure)
 *   leading-whitespace-    >= 4 leading whitespace bytes on a buffer that
 *   on-binary              also contains NULs (a binary masquerading as text)
 *   trailing-whitespace-   same at the tail
 *   on-binary
 *   pe-overlay             MZ/PE image where the file extends more than
 *                          16 KiB past the last section's raw data — the
 *                          classic appended-overlay (installer/packed) layout
 */
export function anomalyFlags(bytes: Uint8Array): ReadonlyArray<AnomalyFlag> {
  const flags: AnomalyFlag[] = [];
  if (bytes.length === 0) return flags;

  // ---- all-zero tail ------------------------------------------------------
  if (bytes.length >= 1024) {
    const tail = Math.min(256, bytes.length);
    let allZero = true;
    for (let i = bytes.length - tail; i < bytes.length; i++) {
      if (bytes[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) {
      flags.push({
        flag: 'zero-tail',
        detail: `last ${tail} bytes are all zero — trailing padding or sparse tail`,
      });
    }
  }

  // ---- high-entropy payload ----------------------------------------------
  const entropySample = bytes.subarray(0, Math.min(bytes.length, ENTROPY_WINDOW));
  if (entropySample.length >= ENTROPY_MIN_SAMPLE) {
    const entropy = shannonEntropy(entropySample);
    if (entropy > ENTROPY_THRESHOLD) {
      flags.push({
        flag: 'high-entropy',
        detail: `Shannon entropy ${round(entropy, 3)} bits/byte over the first ${entropySample.length} bytes — packed or encrypted content`,
      });
    }
  }

  // ---- repeated 16-byte blocks -------------------------------------------
  if (bytes.length >= BLOCK_SIZE * 16) {
    const window = Math.min(bytes.length, BLOCK_WINDOW);
    const counts = new Map<string, number>();
    for (let off = 0; off + BLOCK_SIZE <= window; off += BLOCK_SIZE) {
      let allZero = true;
      let key = '';
      for (let j = 0; j < BLOCK_SIZE; j++) {
        const b = bytes[off + j];
        if (b !== 0) allZero = false;
        key += b.toString(16).padStart(2, '0');
      }
      if (allZero) continue; // zero runs are covered by the zero-tail check
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let bestKey = '';
    let bestCount = 0;
    counts.forEach((count, key) => {
      if (count > bestCount) {
        bestCount = count;
        bestKey = key;
      }
    });
    if (bestCount >= 16) {
      flags.push({
        flag: 'block-repetition',
        detail: `16-byte block ${bestKey.slice(0, 16)}... repeats ${bestCount} times in the first ${window} bytes — padding or repetitive structure`,
      });
    }
  }

  // ---- whitespace padding on a binary buffer ------------------------------
  let hasNul = false;
  const probe = Math.min(bytes.length, 4096);
  for (let i = 0; i < probe; i++) {
    if (bytes[i] === 0) {
      hasNul = true;
      break;
    }
  }
  if (hasNul) {
    let leading = 0;
    while (leading < bytes.length && isWhitespace(bytes[leading])) leading++;
    if (leading >= 4) {
      flags.push({
        flag: 'leading-whitespace-on-binary',
        detail: `${leading} leading whitespace bytes before binary content (contains NUL)`,
      });
    }
    let trailing = 0;
    while (trailing < bytes.length && isWhitespace(bytes[bytes.length - 1 - trailing])) trailing++;
    if (trailing >= 4) {
      flags.push({
        flag: 'trailing-whitespace-on-binary',
        detail: `${trailing} trailing whitespace bytes after binary content (contains NUL)`,
      });
    }
  }

  // ---- appended data after a PE image -------------------------------------
  const overlay = estimatePeOverlay(bytes);
  if (overlay !== null) {
    flags.push({
      flag: 'pe-overlay',
      detail: `${overlay} bytes appended after the last PE section's raw data (overlay)`,
    });
  }

  return flags;
}

/**
 * Overlay estimate for a PE image: file size minus the end of the last
 * section's raw data (max over sections of pointerToRawData + sizeOfRawData).
 * Returns null when the buffer is not a parseable PE or the delta is below
 * the 16 KiB reporting threshold. Bounds-failures simply return null — this
 * is a heuristic, not a parser.
 */
function estimatePeOverlay(bytes: Uint8Array): number | null {
  if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return null; // 'MZ'
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lfanew = view.getUint32(0x3c, true);
  if (lfanew < 0x40 || lfanew + 24 > bytes.length) return null;
  if (!(bytes[lfanew] === 0x50 && bytes[lfanew + 1] === 0x45 && bytes[lfanew + 2] === 0 && bytes[lfanew + 3] === 0)) {
    return null; // 'PE\0\0'
  }
  const sectionCount = view.getUint16(lfanew + 6, true);
  const optionalSize = view.getUint16(lfanew + 20, true);
  const sectionTable = lfanew + 24 + optionalSize;
  if (sectionCount === 0 || sectionCount > 96) return null;
  let rawEnd = 0;
  for (let i = 0; i < sectionCount; i++) {
    const entry = sectionTable + i * 40;
    if (entry + 40 > bytes.length) return null;
    const sizeOfRawData = view.getUint32(entry + 16, true);
    const pointerToRawData = view.getUint32(entry + 20, true);
    rawEnd = Math.max(rawEnd, pointerToRawData + sizeOfRawData);
  }
  if (rawEnd === 0 || rawEnd > bytes.length) return null;
  const delta = bytes.length - rawEnd;
  if (delta > PE_OVERLAY_THRESHOLD) return delta;
  return null;
}

// ---------------------------------------------------------------------------
// Hex-ASCII parsing
// ---------------------------------------------------------------------------

function isHexDigit(ch: string): boolean {
  return (
    (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')
  );
}

function hexDigitValue(ch: string): number {
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
  if (ch >= 'a' && ch <= 'f') return ch.charCodeAt(0) - 87;
  return ch.charCodeAt(0) - 55; // 'A'..'F'
}

/**
 * Parse a hex-ASCII string (as used throughout the signature registries)
 * into bytes. Strict by design: the string must have even length and consist
 * only of [0-9A-Fa-f]; anything else is an INVALID_INPUT Result naming the
 * offending index. The empty string parses to the empty byte array. Never
 * throws.
 */
export function parseHexAscii(hex: string): Result<Uint8Array, DomainError> {
  if (typeof hex !== 'string') {
    return err(Errors.invalidInput('hex input must be a string', 'hex'));
  }
  if (hex.length % 2 !== 0) {
    return err(
      Errors.invalidInput(`hex string must have even length (got ${hex.length})`, 'hex'),
    );
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    const hi = hex[i];
    const lo = hex[i + 1];
    if (!isHexDigit(hi) || !isHexDigit(lo)) {
      const bad = isHexDigit(hi) ? hex[i + 1] : hex[i];
      return err(
        Errors.invalidInput(
          `invalid hex character '${bad}' at index ${isHexDigit(hi) ? i + 1 : i} (expected 0-9, a-f, A-F)`,
          'hex',
        ),
      );
    }
    out[i / 2] = (hexDigitValue(hi) << 4) | hexDigitValue(lo);
  }
  return ok(out);
}
