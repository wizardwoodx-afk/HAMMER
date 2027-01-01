/**
 * Classifier module — pure byte utilities.
 *
 * The Host fs port returns decoded TEXT (`HostFs.readFile` → `string`), not
 * raw bytes, so the classifier re-derives a byte view where magic-byte
 * detection needs it. These helpers are pure (no `Buffer`, no TextEncoder —
 * CONVENTIONS §1) and total: every input produces a deterministic output.
 */

// ---------------------------------------------------------------------------
// UTF-8 encode / decode
// ---------------------------------------------------------------------------

/**
 * Encode a string to UTF-8 bytes (pure implementation).
 *
 * Re-encoding host-provided text reconstructs the original file bytes for
 * valid-UTF-8 files; for genuinely binary files the host decode has already
 * replaced invalid sequences with U+FFFD, which re-encodes as `EF BF BD`.
 * Either way the output is deterministic.
 *
 * @param text     - The string to encode.
 * @param maxBytes - Optional cap; encoding stops after this many bytes.
 * @returns The UTF-8 byte view (at most `maxBytes` long when given).
 */
export function utf8Encode(text: string, maxBytes?: number): Uint8Array {
  if (text.length === 0) return new Uint8Array(0);
  const cap = maxBytes ?? Number.MAX_SAFE_INTEGER;
  const out: number[] = [];
  let count = 0;
  for (let i = 0; i < text.length && count < cap; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
      count++;
    } else if (code < 0x800) {
      if (count + 2 > cap) break;
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      count += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      // Surrogate pair → 4-byte sequence.
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        if (count + 4 > cap) break;
        const cp = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f),
        );
        count += 4;
        i++;
      } else {
        out.push(0xef, 0xbf, 0xbd); // lone surrogate → replacement char
        count += 3;
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      out.push(0xef, 0xbf, 0xbd);
      count += 3;
    } else {
      if (count + 3 > cap) break;
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      count += 3;
    }
  }
  return Uint8Array.from(out);
}

/**
 * Decode UTF-8 bytes to a string (pure, lossy: invalid sequences become
 * U+FFFD). Used for base64url payloads in JWT validation and for ASCII
 * windows inside binary sniffing.
 *
 * @param bytes - The bytes to decode.
 * @param start - Optional start offset (inclusive).
 * @param end   - Optional end offset (exclusive).
 * @returns The decoded string.
 */
export function utf8Decode(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = "";
  let i = start;
  while (i < end) {
    const b0 = bytes[i]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i++;
      continue;
    }
    const len = b0 < 0xe0 ? 2 : b0 < 0xf0 ? 3 : 4;
    if (len === 2 && i + 1 < end && (bytes[i + 1]! & 0xc0) === 0x80) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i + 1]! & 0x3f));
      i += 2;
    } else if (
      len === 3 &&
      i + 2 < end &&
      (bytes[i + 1]! & 0xc0) === 0x80 &&
      (bytes[i + 2]! & 0xc0) === 0x80
    ) {
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((bytes[i + 1]! & 0x3f) << 6) | (bytes[i + 2]! & 0x3f));
      i += 3;
    } else if (
      len === 4 &&
      i + 3 < end &&
      (bytes[i + 1]! & 0xc0) === 0x80 &&
      (bytes[i + 2]! & 0xc0) === 0x80 &&
      (bytes[i + 3]! & 0xc0) === 0x80
    ) {
      const cp =
        ((b0 & 0x07) << 18) |
        ((bytes[i + 1]! & 0x3f) << 12) |
        ((bytes[i + 2]! & 0x3f) << 6) |
        (bytes[i + 3]! & 0x3f);
      out += cp <= 0x10ffff ? String.fromCodePoint(cp) : "\uFFFD";
      i += 4;
    } else {
      out += "\uFFFD";
      i++;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Byte inspection
// ---------------------------------------------------------------------------

/** True when `bytes` at `offset` equal `signature` exactly. */
export function bytesEqualAt(bytes: Uint8Array, offset: number, signature: readonly number[]): boolean {
  if (offset < 0 || offset + signature.length > bytes.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) return false;
  }
  return true;
}

/** True when the ASCII string `text` occurs at `offset` (case-sensitive). */
export function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/** Read a big-endian 32-bit unsigned value at `offset` (0 when out of range). */
export function readU32Be(bytes: Uint8Array, offset: number): number {
  if (offset + 4 > bytes.length) return 0;
  return (
    ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
  );
}

/**
 * Decode an ASCII-ish view of the byte window: bytes in the printable range
 * map 1:1, everything else becomes `\u0000`-sentinels removed later — used
 * for substring sniffing (ZIP entry names, ftyp brands) where exact case
 * matters. Control and non-ASCII bytes are replaced by U+0000 so they can
 * never accidentally form keywords.
 *
 * @param bytes - Full byte buffer.
 * @param start - Window start (inclusive).
 * @param end   - Window end (exclusive).
 */
export function asciiWindow(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  const from = Math.max(0, start);
  const to = Math.min(end, bytes.length);
  for (let i = from; i < to; i++) {
    const b = bytes[i]!;
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : "\u0000";
  }
  return out;
}

/** Statistics about the first bytes of a file, for text/binary decisions. */
export interface ByteStats {
  /** Bytes examined. */
  examined: number;
  /** Count of NUL (0x00) bytes. */
  nul: number;
  /** Count of control bytes excluding TAB/LF/CR and high controls. */
  control: number;
  /** Count of bytes that are invalid in their UTF-8 sequence position. */
  invalidUtf8: number;
  /** NUL bytes / examined (0 when nothing examined). */
  nulRatio: number;
  /** Control bytes / examined. */
  controlRatio: number;
  /** Invalid UTF-8 bytes / examined. */
  invalidUtf8Ratio: number;
  /** True when the probe window is at least half the declared file size. */
  representative: boolean;
}

/**
 * Compute text/binary statistics over up to the first 8 KB of `bytes`.
 *
 * `byteSize` (the full file size) is used only to compute
 * {@link ByteStats.representative}; pass 0 to treat the probe as partial.
 */
export function byteStats(bytes: Uint8Array, byteSize: number): ByteStats {
  const limit = Math.min(bytes.length, 8192);
  let nul = 0;
  let control = 0;
  let invalid = 0;
  let i = 0;
  while (i < limit) {
    const b = bytes[i]!;
    if (b === 0) nul++;
    else if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) control++;
    else if (b === 0x7f) control++;
    // UTF-8 continuation scan: count leading bytes whose expected
    // continuation bytes are missing/invalid.
    if (b >= 0xc2 && b <= 0xdf) {
      if (i + 1 >= limit || (bytes[i + 1]! & 0xc0) !== 0x80) invalid++;
      else i++;
    } else if (b >= 0xe0 && b <= 0xef) {
      let ok = true;
      for (let k = 1; k <= 2; k++) {
        if (i + k >= limit || (bytes[i + k]! & 0xc0) !== 0x80) ok = false;
      }
      if (!ok) invalid++;
      else i += 2;
    } else if (b >= 0xf0 && b <= 0xf4) {
      let ok = true;
      for (let k = 1; k <= 3; k++) {
        if (i + k >= limit || (bytes[i + k]! & 0xc0) !== 0x80) ok = false;
      }
      if (!ok) invalid++;
      else i += 3;
    } else if (b >= 0x80 && b < 0xc2) {
      invalid++; // stray continuation byte
    }
    i++;
  }
  const examined = Math.max(1, limit);
  return {
    examined: limit,
    nul,
    control,
    invalidUtf8: invalid,
    nulRatio: nul / examined,
    controlRatio: control / examined,
    invalidUtf8Ratio: invalid / examined,
    representative: byteSize <= 0 || limit >= Math.max(1, byteSize / 2),
  };
}

/**
 * Control-character ratio over a decoded string's first 8 KB — the
 * text-only fallback when no byte view is available.
 */
export function controlRatioOfText(text: string): number {
  const probe = text.slice(0, 8192);
  if (probe.length === 0) return 0;
  let control = 0;
  for (const ch of probe) {
    const code = ch.charCodeAt(0);
    if (code >= 32 || code === 10 || code === 13 || code === 9) continue;
    control++;
  }
  return control / probe.length;
}
