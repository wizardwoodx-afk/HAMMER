// ============================================================================
// FONT DEEP — sfnt / WOFF structural introspection
// ----------------------------------------------------------------------------
// Real font-format parsers that go far beyond the magic-byte registry: full
// sfnt table-directory walks, the OpenType 'name' string table (with
// platform/encoding-correct decoding), the version-dependent 'OS/2' metrics
// walk, 'head' (including the 1904 Macintosh epoch -> Date conversion),
// 'post' (16.16 fixed-point italic angle), 'hhea', 'maxp', TrueType
// collections ('ttcf' sub-font enumeration) and both WOFF generations
// (WOFF1 compressed directory walk; WOFF2 header-only with an honest
// "brotli stream not inspected" note — there is no brotli dependency here
// and we do not pretend otherwise).
//
// Specification references (values below are reproduced, not invented):
//   * OpenType specification — 'sfnt' header & table directory, 'name'
//     (nameID enumeration, platform/encoding records), 'OS/2' (versions
//     0..5 field layout, usWeightClass, usWidthClass, fsSelection),
//     'head' (unitsPerEm, macStyle, LongDateTime), 'post' (Fixed italic
//     angle, isFixedPitch), 'hhea', 'maxp'.
//   * Apple TrueType reference manual (sfnt container, 'true' flavor,
//     Macintosh epoch = seconds since 1904-01-01 00:00:00 UTC).
//   * W3C WOFF File Format 1.0 (Recommendation) — header + 20-byte
//     compressed table directory entries.
//   * W3C WOFF File Format 2.0 — header layout; table data lives in a
//     single brotli stream that this parser deliberately does not decode.
//
// Containment contract: every parser returns Result<…> (never throws) and
// produces partial results plus warnings on truncated or hostile input —
// the same convention as media-metadata.ts. ByteReader (from
// './media-metadata') provides the bounds-checked reads.
// ============================================================================

import { ByteReader } from './media-metadata';
import { Errors, type DomainError } from '../../shared/wireErrors';
import { err, ok, type Result } from './types';

// ---------------------------------------------------------------------------
// Contracts
// ---------------------------------------------------------------------------

/**
 * Result of structurally inspecting a font buffer. `names` is keyed by a
 * stable lowercase camelCase name (see NAME_ID_KEYS); `weight` carries both
 * the raw usWeightClass value and its spec name; `createdYear` comes from
 * the 'head' LongDateTime via the real Macintosh-epoch conversion.
 */
export interface FontInspection {
  /** Container family actually found in the buffer. */
  readonly format: 'truetype' | 'opentype-cff' | 'collection' | 'woff' | 'woff2';
  /** Decoded 'name' records keyed by stable name ('family', 'version', ...). */
  readonly names: Readonly<Record<string, string>>;
  /** usWeightClass (100..900) plus its spec name, when OS/2 was parseable. */
  readonly weight: { readonly value: number; readonly name: string } | null;
  /** Italic posture: OS/2 fsSelection bit 0 OR head macStyle bit 1. */
  readonly italic: boolean;
  /** Bold posture: OS/2 fsSelection bit 5 OR head macStyle bit 0. */
  readonly bold: boolean;
  /** post table isFixedPitch (monospace layouts like Courier variants). */
  readonly fixedPitch: boolean;
  /** head unitsPerEm (16..16384 per spec sanity). */
  readonly unitsPerEm: number | null;
  /** maxp numGlyphs. */
  readonly numGlyphs: number | null;
  /** OS/2 achVendID rendered as ASCII (e.g. 'GOOG'). */
  readonly vendor: string | null;
  /** name id 5 version string (e.g. 'Version 2.106'). */
  readonly version: string | null;
  /** UTC year from head created (Mac epoch 1904 conversion), if sane. */
  readonly createdYear: number | null;
  /** ttcf only: number of sub-fonts in the collection. */
  readonly subFontCount: number | null;
  /** Informational annotations (non-error), e.g. 'OpenType/CFF outlines'. */
  readonly notes: readonly string[];
  /** Structural problems encountered during the walk (truncation, caps). */
  readonly warnings: readonly string[];
}

/** One entry of a WOFF1 compressed table directory. */
export interface WoffTableEntry {
  readonly tag: string;
  /** Absolute file offset of the (possibly compressed) table data. */
  readonly offset: number;
  /** Stored (possibly deflated) length. */
  readonly compLength: number;
  /** Uncompressed sfnt-table length. */
  readonly origLength: number;
  /** Checksum of the *uncompressed* sfnt table. */
  readonly origChecksum: number;
  /** True when compLength < origLength — WOFF-deflate stored, not decoded. */
  readonly compressed: boolean;
}

/** WOFF-specific layer on top of FontInspection. */
export interface WoffInspection extends FontInspection {
  /** Inner sfnt flavor: 'TrueType (0x00010000)', 'OpenType/CFF (OTTO)', ... */
  readonly flavor: string;
  /** WOFF1: totalSfntSize header field. WOFF2: null until decoded. */
  readonly totalSfntSize: number | null;
  /** WOFF1 only: the walked table directory (bounded). */
  readonly tables: readonly WoffTableEntry[];
  /** Tags of tables stored WOFF-deflated (compLength < origLength). */
  readonly compressedTableTags: readonly string[];
  /** WOFF2 only: totalCompressedSize header field. */
  readonly totalCompressedSize: number | null;
  /** Metadata block placement, when present. */
  readonly metaData: { readonly offset: number; readonly length: number; readonly origLength: number } | null;
  /** Private data block placement, when present. */
  readonly privData: { readonly offset: number; readonly length: number } | null;
}

/** Internal mutable builder — frozen before returning. */
interface MutableFont {
  format: FontInspection['format'];
  names: Record<string, string>;
  weight: { value: number; name: string } | null;
  italic: boolean;
  bold: boolean;
  fixedPitch: boolean;
  unitsPerEm: number | null;
  numGlyphs: number | null;
  vendor: string | null;
  version: string | null;
  createdYear: number | null;
  subFontCount: number | null;
  notes: string[];
  warnings: string[];
}

function emptyFont(format: FontInspection['format']): MutableFont {
  return {
    format,
    names: {},
    weight: null,
    italic: false,
    bold: false,
    fixedPitch: false,
    unitsPerEm: null,
    numGlyphs: null,
    vendor: null,
    version: null,
    createdYear: null,
    subFontCount: null,
    notes: [],
    warnings: [],
  };
}

const MAX_WARNINGS = 16;

function warn(font: MutableFont, note: string): void {
  if (font.warnings.length < MAX_WARNINGS) font.warnings.push(note);
}

function note(font: MutableFont, text: string): void {
  if (font.notes.length < MAX_WARNINGS) font.notes.push(text);
}

function freezeFont(font: MutableFont): FontInspection {
  return {
    format: font.format,
    names: font.names,
    weight: font.weight,
    italic: font.italic,
    bold: font.bold,
    fixedPitch: font.fixedPitch,
    unitsPerEm: font.unitsPerEm,
    numGlyphs: font.numGlyphs,
    vendor: font.vendor,
    version: font.version,
    createdYear: font.createdYear,
    subFontCount: font.subFontCount,
    notes: font.notes,
    warnings: font.warnings,
  };
}

// ---------------------------------------------------------------------------
// Reference tables — OpenType 'name' table (nameID enumeration)
// ---------------------------------------------------------------------------

/**
 * The nameID enumeration from the OpenType 'name' table specification.
 * IDs 15, 20 and 23+ are either reserved or rare (15 reserved, 20 is the
 * PostScript CID findfont name, 21/22 are the WWS names).
 */
export const NAME_ID_TABLE: Readonly<Record<number, string>> = {
  0: 'copyright notice',
  1: 'font family name',
  2: 'font subfamily name',
  3: 'unique font identifier',
  4: 'full font name',
  5: 'version string',
  6: 'postscript name',
  7: 'trademark',
  8: 'manufacturer name',
  9: 'designer',
  10: 'description',
  11: 'vendor URL',
  12: 'designer URL',
  13: 'license description',
  14: 'license info URL',
  16: 'typographic family name (preferred family)',
  17: 'typographic subfamily name (preferred subfamily)',
  18: 'compatible full name (Macintosh only)',
  19: 'sample text',
  20: 'postscript CID findfont name',
  21: 'WWS family name',
  22: 'WWS subfamily name',
};

/**
 * Stable output keys for the name records this parser collects. Primary
 * identity names (family/subfamily/full/postscript/preferred) plus the
 * version string and the manufacturer cluster (manufacturer, designer,
 * vendor URL, designer URL) — exactly the ids the deep classifier reports.
 */
const NAME_ID_KEYS: Readonly<Record<number, string>> = {
  0: 'copyright',
  1: 'family',
  2: 'subfamily',
  3: 'uniqueId',
  4: 'fullName',
  5: 'version',
  6: 'postScript',
  7: 'trademark',
  8: 'manufacturer',
  9: 'designer',
  10: 'description',
  11: 'vendorUrl',
  12: 'designerUrl',
  13: 'license',
  14: 'licenseUrl',
  16: 'preferredFamily',
  17: 'preferredSubfamily',
  18: 'compatibleFullName',
  19: 'sampleText',
  20: 'postScriptCid',
  21: 'wwsFamily',
  22: 'wwsSubfamily',
};

// ---------------------------------------------------------------------------
// Reference tables — OS/2 classifications
// ---------------------------------------------------------------------------

/**
 * usWeightClass -> spec name (OpenType OS/2 table, "US Weight Class").
 * Values outside the table keep their raw number with an 'unknown' label.
 */
export const WEIGHT_CLASS_NAMES: Readonly<Record<number, string>> = {
  100: 'thin',
  200: 'extra-light',
  300: 'light',
  400: 'normal',
  500: 'medium',
  600: 'semi-bold',
  700: 'bold',
  800: 'extra-bold',
  900: 'black',
};

/** usWidthClass -> spec name (percentage of normal advance width). */
export const WIDTH_CLASS_NAMES: Readonly<Record<number, string>> = {
  1: 'ultra-condensed (50%)',
  2: 'extra-condensed (62.5%)',
  3: 'condensed (75%)',
  4: 'semi-condensed (87.5%)',
  5: 'normal (100%)',
  6: 'semi-expanded (112.5%)',
  7: 'expanded (125%)',
  8: 'extra-expanded (150%)',
  9: 'ultra-expanded (200%)',
};

/**
 * Panose byte 0 — family kind. (Full PANOSE digits are not decoded; the
 * family kind is the byte that discriminates text/script/decorative/symbol
 * faces, which is what the classifier reports.)
 */
export const PANOSE_FAMILY_KINDS: Readonly<Record<number, string>> = {
  0: 'any',
  1: 'no fit',
  2: 'text and display',
  3: 'script (handwriting)',
  4: 'decorative',
  5: 'pictorial (symbol / emoji)',
};

/** sfntVersion values recognized at offset 0 of an sfnt container. */
export const SFNT_FLAVORS: Readonly<Record<number, string>> = {
  0x00010000: 'TrueType (0x00010000)',
  0x4f54544f: 'OpenType/CFF (OTTO)',
  0x74727565: 'TrueType (true — legacy Apple flavor)',
  0x74746366: 'TrueType collection (ttcf)',
  0x774f4646: 'WOFF (wOFF)',
  0x774f4632: 'WOFF2 (wOF2)',
};

// ---------------------------------------------------------------------------
// Scalar decode helpers — fixed point, Mac epoch, fourcc, UTF-16BE
// ---------------------------------------------------------------------------

/**
 * Decode a signed 16.16 fixed-point value (the 'post' italicAngle, 'head'
 * fontRevision and table-version fields) into a JS number rounded to four
 * decimal places. `raw` is the unsigned 32-bit pattern as read from the
 * file; the sign bit of the 32-bit two's-complement value is honored.
 */
export function decodeFixed16x16(raw: number): number {
  const signed = raw >= 0x80000000 ? raw - 0x100000000 : raw;
  return Math.round((signed / 65536) * 10000) / 10000;
}

/**
 * Seconds since 1904-01-01 00:00:00 UTC (the Apple Macintosh epoch used by
 * 'head' LongDateTime fields) -> a real JavaScript Date. The epoch offset to
 * Unix time is exactly 2,082,844,800 seconds (24,107 days). Returns null for
 * values outside the range a Date can represent — some tools stamp garbage
 * there, and the classifier reports null rather than a fantasy year.
 */
export function macEpochToDate(macSeconds: number): Date | null {
  const MAC_TO_UNIX_SECONDS = 2082844800;
  const unixMs = (macSeconds - MAC_TO_UNIX_SECONDS) * 1000;
  if (!Number.isFinite(unixMs) || Math.abs(unixMs) > 8.64e15) return null;
  const date = new Date(unixMs);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Render an unsigned 32-bit value as a 4-byte ASCII tag ('OS/2', 'CFF '). */
function fourcc(raw: number): string {
  return String.fromCharCode(
    (raw >>> 24) & 0xff,
    (raw >>> 16) & 0xff,
    (raw >>> 8) & 0xff,
    raw & 0xff,
  );
}

/** Interpret an unsigned 16-bit pattern as a signed i16 (hhea ascenders...). */
function asInt16(raw: number): number {
  return raw >= 0x8000 ? raw - 0x10000 : raw;
}

/**
 * UTF-16BE decode with correct surrogate-pair assembly (the encoding of
 * every Unicode-platform and Windows-platform name record). Lone surrogates
 * pass through as-is, matching WHATWG decoder behavior for lone units.
 */
function decodeUtf16be(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = (bytes[i] << 8) | bytes[i + 1];
    out += String.fromCharCode(code);
  }
  return out;
}

/**
 * ASCII/ANSI decode for Symbol (platform 3, encoding 0) and Macintosh Roman
 * (platform 1, encoding 0) records. Bytes outside printable ASCII become
 * U+FFFD-free blanks — they are control bytes or high-bit noise in practice,
 * and the goal is a readable label, not a faithful re-encoding.
 */
function decodeAscii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '';
  }
  return out;
}

// ---------------------------------------------------------------------------
// sfnt header & table directory
// ---------------------------------------------------------------------------

/** One sfnt table-directory entry (16 bytes: tag, checksum, offset, length). */
export interface SfntTableEntry {
  readonly tag: string;
  readonly checksum: number;
  readonly offset: number;
  readonly length: number;
}

/** Hard cap on directory entries per font — real fonts stay under 30. */
const MAX_TABLES = 64;

/** Hard cap on sub-fonts enumerated inside a 'ttcf' collection. */
const MAX_SUBFONTS = 32;

interface DirectoryWalk {
  readonly entries: SfntTableEntry[];
  readonly warnings: string[];
}

/**
 * Walk an sfnt table directory at `headerOffset`:
 *
 *   sfntVersion   uint32   (already consumed by the caller)
 *   numTables     uint16
 *   searchRange   uint16   (binary-search hints — read, not validated)
 *   entrySelector uint16
 *   rangeShift    uint16
 *   entry[numTables]: tag uint32 | checksum uint32 | offset uint32 | length uint32
 *
 * numTables is capped at 64 (a truncation warning records the real count).
 * Every entry is bounds-checked against the buffer; entries that point
 * outside the file are dropped with a warning instead of being followed.
 */
function readTableDirectory(bytes: Uint8Array, headerOffset: number, flavorTag: string): DirectoryWalk | null {
  const reader = new ByteReader(bytes, headerOffset + 4); // skip sfntVersion
  const numTables = reader.u16be();
  reader.skip(6); // searchRange, entrySelector, rangeShift
  const warnings: string[] = [];
  if (numTables === 0) {
    warnings.push(`sfnt header (${flavorTag}) declares zero tables`);
    return { entries: [], warnings };
  }
  const bounded = Math.min(numTables, MAX_TABLES);
  if (numTables > MAX_TABLES) {
    warnings.push(`table directory declares ${numTables} tables; only the first ${MAX_TABLES} were walked`);
  }
  const entries: SfntTableEntry[] = [];
  for (let i = 0; i < bounded; i++) {
    const tagRaw = reader.u32be();
    const checksum = reader.u32be();
    const offset = reader.u32be();
    const length = reader.u32be();
    const tag = fourcc(tagRaw);
    if (!reader.ok()) {
      warnings.push(`table directory truncated at entry ${i} ('${tag}')`);
      break;
    }
    if (offset > bytes.length || length > bytes.length - offset) {
      warnings.push(`table '${tag}' (entry ${i}) out of bounds: offset ${offset}, length ${length}, file ${bytes.length} bytes`);
      continue;
    }
    entries.push({ tag, checksum, offset, length });
  }
  return { entries, warnings };
}

/** Look up a table entry by tag ('name', 'OS/2', ...). */
function findTable(entries: readonly SfntTableEntry[], tag: string): SfntTableEntry | null {
  for (const entry of entries) {
    if (entry.tag === tag) return entry;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 'name' table — format 0 record walk + platform-correct decoding
// ---------------------------------------------------------------------------

/** Preference rank for a name record: lower wins (Windows en-US first). */
function nameRecordRank(platformId: number, encodingId: number, languageId: number): number {
  if (platformId === 3) {
    if (encodingId === 1) return languageId === 0x0409 ? 0 : 2;
    if (encodingId === 10) return languageId === 0x0409 ? 1 : 3;
    if (encodingId === 0) return languageId === 0x0409 ? 4 : 5;
    return 6;
  }
  if (platformId === 0) return 7; // Unicode platform, any encoding/language
  if (platformId === 1 && encodingId === 0) return 8; // Macintosh Roman/English
  return 9;
}

/**
 * Decode one name-record string per the OpenType spec's platform/encoding
 * matrix:
 *
 *   platform 0 (Unicode)            -> UTF-16BE
 *   platform 3, encoding 1 (BMP)    -> UTF-16BE
 *   platform 3, encoding 10 (UCS-4) -> UTF-16BE (surrogate pairs)
 *   platform 3, encoding 0 (Symbol) -> ASCII
 *   platform 1, encoding 0 (Roman)  -> ASCII
 *
 * Anything else returns null (record skipped) — guessing encodings is how
//  mojibake names get into reports.
 */
function decodeNameRecord(
  bytes: Uint8Array,
  platformId: number,
  encodingId: number,
  start: number,
  length: number,
): string | null {
  if (start < 0 || length < 0 || start + length > bytes.length) return null;
  const slice = bytes.subarray(start, start + length);
  if (platformId === 0) return decodeUtf16be(slice);
  if (platformId === 3) {
    if (encodingId === 1 || encodingId === 10) return decodeUtf16be(slice);
    if (encodingId === 0) return decodeAscii(slice);
    return null;
  }
  if (platformId === 1) {
    if (encodingId === 0) return decodeAscii(slice);
    return null;
  }
  return null;
}

interface NameWalk {
  readonly names: Record<string, string>;
  readonly warnings: string[];
}

/**
 * Parse the 'name' table (OpenType spec layout):
 *
 *   format uint16 | count uint16 | stringOffset uint16
 *   NameRecord[count]: platformID, encodingID, languageID, nameID,
 *                      length, offset (six uint16 each; offset is relative
 *                      to stringOffset)
 *
 * Format 1 additionally stores language-tag records before the string data;
 * those are counted and noted but not used for record selection (only the
 * standard en-US/English preference ladder is applied). The best-ranked
 * non-empty decode per nameID wins; un-decodable records are skipped and
 * counted so a font whose only family name is in an exotic encoding still
 * reports honestly.
 */
function parseNameTable(bytes: Uint8Array, entry: SfntTableEntry): NameWalk {
  const names: Record<string, string> = {};
  const warnings: string[] = [];
  const reader = new ByteReader(bytes, entry.offset);
  const format = reader.u16be();
  const count = reader.u16be();
  const stringOffset = reader.u16be();
  if (!reader.ok()) {
    warnings.push("'name' table header truncated");
    return { names, warnings };
  }
  if (format !== 0 && format !== 1) {
    warnings.push(`'name' table has unknown format ${format}; attempting format-0 record walk anyway`);
  }
  if (format === 1 && entry.length >= 8) {
    // Format 1: langTagCount + langTagRecord[langTagCount] follow the
    // standard records. Read the count for honest reporting only.
    const probe = new ByteReader(bytes, entry.offset + 6 + count * 12);
    const langTagCount = probe.u16be();
    if (probe.ok() && langTagCount > 0) {
      warnings.push(`'name' table format 1 carries ${langTagCount} language-tag record(s) (noted, not used for selection)`);
    }
  }
  if (count > 4096) {
    warnings.push(`'name' table declares ${count} records; only the first 4096 were walked`);
  }
  const bounded = Math.min(count, 4096);

  // best[nameId] = { rank, value }
  const best = new Map<number, { rank: number; value: string }>();
  let undecodable = 0;
  for (let i = 0; i < bounded; i++) {
    const platformId = reader.u16be();
    const encodingId = reader.u16be();
    const languageId = reader.u16be();
    const nameId = reader.u16be();
    const length = reader.u16be();
    const offset = reader.u16be();
    if (!reader.ok()) {
      warnings.push(`'name' record ${i} truncated`);
      break;
    }
    const key = NAME_ID_KEYS[nameId];
    if (key === undefined) continue; // reserved / uninteresting nameID
    const rank = nameRecordRank(platformId, encodingId, languageId);
    if (rank >= 9) continue; // encoding we deliberately do not guess
    const decoded = decodeNameRecord(
      bytes,
      platformId,
      encodingId,
      entry.offset + stringOffset + offset,
      length,
    );
    if (decoded === null) {
      undecodable++;
      continue;
    }
    const trimmed = decoded.trim();
    if (trimmed.length === 0) continue;
    const previous = best.get(nameId);
    if (previous === undefined || rank < previous.rank) {
      best.set(nameId, { rank, value: trimmed });
    }
  }
  if (undecodable > 0) {
    warnings.push(`${undecodable} 'name' record(s) skipped (unsupported platform/encoding combination)`);
  }
  best.forEach((candidate, nameId) => {
    const key = NAME_ID_KEYS[nameId];
    if (key !== undefined) names[key] = candidate.value;
  });
  return { names, warnings };
}

// ---------------------------------------------------------------------------
// 'OS/2' — version-dependent metrics walk
// ---------------------------------------------------------------------------

/** Internal walk result — fields are filled in as the record is decoded. */
interface Os2Walk {
  weight: { value: number; name: string } | null;
  widthClass: number | null;
  widthClassName: string | null;
  italic: boolean;
  bold: boolean;
  vendor: string | null;
  typoAscender: number | null;
  typoDescender: number | null;
  panoseFamilyKind: string | null;
  version: number | null;
  readonly warnings: string[];
}

/**
 * Walk the 'OS/2' table. The record layout is version-dependent (OpenType
 * spec): version 0 is 78 bytes, version 1 adds the code-page range (86),
 * versions 2..4 add xHeight/capHeight/context metrics (96), version 5 adds
 * the optical-point-size pair (100). Field positions up to fsSelection are
 * identical across versions, so the fixed head of the record is read first
 * and the version-gated tail only when the declared length allows.
 *
 * Fields extracted: usWeightClass (+spec name), fsSelection bit 0 (ITALIC)
 * and bit 5 (BOLD), usWidthClass (+spec name), sTypoAscender/sTypoDescender
 * (signed), achVendID (ASCII fourcc, trailing spaces trimmed) and the Panose
 * family-kind byte.
 */
function parseOs2Table(bytes: Uint8Array, entry: SfntTableEntry): Os2Walk {
  const warnings: string[] = [];
  const result: Os2Walk = {
    weight: null,
    widthClass: null,
    widthClassName: null,
    italic: false,
    bold: false,
    vendor: null,
    typoAscender: null,
    typoDescender: null,
    panoseFamilyKind: null,
    version: null,
    warnings,
  };
  const reader = new ByteReader(bytes, entry.offset);
  const version = reader.u16be();
  result.version = version;
  if (version > 5) {
    warnings.push(`'OS/2' table version ${version} is newer than the walk (fields up to v5 decoded)`);
  }
  // Minimum usable record: through usWinDescent is 78 bytes (version 0).
  if (entry.length < 78) {
    warnings.push(`'OS/2' table too short (${entry.length} bytes; version 0 needs 78)`);
    return result;
  }
  reader.skip(2); // xAvgCharWidth
  const usWeightClass = reader.u16be();
  const usWidthClass = reader.u16be();
  reader.skip(2); // fsType
  reader.skip(20); // subscript/superscript/strikeout metrics (10 x i16)
  reader.skip(2); // sFamilyClass
  const panoseKind = reader.u8(); // panose[0] — family kind
  reader.skip(9); // panose[1..9]
  reader.skip(16); // ulUnicodeRange1..4
  const vendorRaw = reader.bytes(4); // achVendID
  const fsSelection = reader.u16be();
  reader.skip(4); // usFirstCharIndex, usLastCharIndex
  const typoAscender = asInt16(reader.u16be());
  const typoDescender = asInt16(reader.u16be());
  if (!reader.ok()) {
    warnings.push("'OS/2' record body truncated");
    return result;
  }
  const weightName = WEIGHT_CLASS_NAMES[usWeightClass];
  result.weight = {
    value: usWeightClass,
    name: weightName ?? `unknown (${usWeightClass})`,
  };
  result.widthClass = usWidthClass;
  result.widthClassName = WIDTH_CLASS_NAMES[usWidthClass] ?? null;
  result.italic = (fsSelection & 0x0001) !== 0; // bit 0: ITALIC
  result.bold = (fsSelection & 0x0020) !== 0; // bit 5: BOLD
  result.typoAscender = typoAscender;
  result.typoDescender = typoDescender;
  result.panoseFamilyKind = PANOSE_FAMILY_KINDS[panoseKind] ?? null;
  let vendor = '';
  for (const b of vendorRaw) vendor += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '';
  result.vendor = vendor.trim().length > 0 ? vendor.trim() : null;

  // Version-gated tail (read but not required for the report fields).
  const needed = version >= 5 ? 100 : version >= 2 ? 96 : version >= 1 ? 86 : 78;
  if (entry.length < needed) {
    warnings.push(`'OS/2' version ${version} record is ${entry.length} bytes; expected ${needed}`);
  }
  return result;
}

// ---------------------------------------------------------------------------
// 'head' — units, style bits, Mac-epoch timestamps
// ---------------------------------------------------------------------------

/** Internal walk result — fields are filled in as the record is decoded. */
interface HeadWalk {
  unitsPerEm: number | null;
  bold: boolean;
  italic: boolean;
  created: Date | null;
  modified: Date | null;
  fontRevision: number | null;
  readonly warnings: string[];
}

/**
 * Parse the 54-byte 'head' table (OpenType spec layout):
 *
 *   version Fixed | fontRevision Fixed | checkSumAdjustment uint32 |
 *   magicNumber uint32 (0x5F0F3CF5) | flags uint16 | unitsPerEm uint16 |
 *   created LongDateTime | modified LongDateTime | xMin/yMin/xMax/yMax i16 |
 *   macStyle uint16 | lowestRecPPEM uint16 | fontDirectionHint i16 |
 *   indexToLocFormat i16 | glyphDataFormat i16
 *
 * macStyle bit 0 is BOLD and bit 1 is ITALIC. created/modified are signed
 * 64-bit counts of seconds since 1904-01-01 UTC — macEpochToDate() performs
 * the real epoch arithmetic. unitsPerEm is validated against the spec range
 * 16..16384.
 */
function parseHeadTable(bytes: Uint8Array, entry: SfntTableEntry): HeadWalk {
  const warnings: string[] = [];
  const result: HeadWalk = {
    unitsPerEm: null,
    bold: false,
    italic: false,
    created: null,
    modified: null,
    fontRevision: null,
    warnings,
  };
  if (entry.length < 54) {
    warnings.push(`'head' table too short (${entry.length} bytes; needs 54)`);
    return result;
  }
  const reader = new ByteReader(bytes, entry.offset);
  reader.skip(4); // version
  result.fontRevision = decodeFixed16x16(reader.u32be());
  reader.skip(4); // checkSumAdjustment
  const magic = reader.u32be();
  if (magic !== 0x5f0f3cf5) {
    warnings.push(`'head' magic number is 0x${magic.toString(16)} (expected 0x5F0F3CF5)`);
  }
  reader.skip(2); // flags
  const unitsPerEm = reader.u16be();
  if (unitsPerEm >= 16 && unitsPerEm <= 16384) {
    result.unitsPerEm = unitsPerEm;
  } else if (unitsPerEm !== 0) {
    warnings.push(`'head' unitsPerEm ${unitsPerEm} outside the spec range 16..16384`);
  }
  const createdSeconds = reader.u64be();
  const modifiedSeconds = reader.u64be();
  result.created = macEpochToDate(createdSeconds);
  result.modified = macEpochToDate(modifiedSeconds);
  reader.skip(8); // xMin, yMin, xMax, yMax
  const macStyle = reader.u16be();
  result.bold = (macStyle & 0x0001) !== 0;
  result.italic = (macStyle & 0x0002) !== 0;
  if (!reader.ok()) {
    warnings.push("'head' record body truncated");
  }
  return result;
}

// ---------------------------------------------------------------------------
// 'post' — italic angle & fixed-pitch flag
// ---------------------------------------------------------------------------

/** Internal walk result — fields are filled in as the record is decoded. */
interface PostWalk {
  italicAngle: number | null;
  fixedPitch: boolean;
  readonly warnings: string[];
}

/**
 * Parse the 'post' table: version Fixed, italicAngle Fixed (16.16 signed —
 * decoded by decodeFixed16x16), underlinePosition i16, underlineThickness
 * i16, isFixedPitch uint32 (non-zero means a monospaced font), then four
 * memory-management uint32s that are always zero in modern fonts.
 */
function parsePostTable(bytes: Uint8Array, entry: SfntTableEntry): PostWalk {
  const warnings: string[] = [];
  const result: PostWalk = { italicAngle: null, fixedPitch: false, warnings };
  if (entry.length < 16) {
    warnings.push(`'post' table too short (${entry.length} bytes; needs 16)`);
    return result;
  }
  const reader = new ByteReader(bytes, entry.offset);
  reader.skip(4); // version
  const angleRaw = reader.u32be();
  reader.skip(4); // underlinePosition + underlineThickness
  const isFixedPitch = reader.u32be();
  result.italicAngle = decodeFixed16x16(angleRaw);
  result.fixedPitch = isFixedPitch !== 0;
  if (!reader.ok()) {
    warnings.push("'post' record body truncated");
  }
  return result;
}

// ---------------------------------------------------------------------------
// 'hhea' & 'maxp'
// ---------------------------------------------------------------------------

/** Internal walk result — fields are filled in as the record is decoded. */
interface HheaWalk {
  ascender: number | null;
  descender: number | null;
  lineGap: number | null;
  numberOfHMetrics: number | null;
  readonly warnings: string[];
}

/**
 * Parse the 36-byte 'hhea' table: version Fixed, ascender i16, descender
 * i16, lineGap i16, advanceWidthMax u16, three bearing/extents i16s, caret
 * slope/offset i16s, four reserved i16s, metricDataFormat i16 and
 * numberOfHMetrics u16 (the count of longHorMetric entries in 'hmtx').
 */
function parseHheaTable(bytes: Uint8Array, entry: SfntTableEntry): HheaWalk {
  const warnings: string[] = [];
  const result: HheaWalk = {
    ascender: null,
    descender: null,
    lineGap: null,
    numberOfHMetrics: null,
    warnings,
  };
  if (entry.length < 36) {
    warnings.push(`'hhea' table too short (${entry.length} bytes; needs 36)`);
    return result;
  }
  const reader = new ByteReader(bytes, entry.offset);
  reader.skip(4); // version
  result.ascender = asInt16(reader.u16be());
  result.descender = asInt16(reader.u16be());
  result.lineGap = asInt16(reader.u16be());
  reader.seek(entry.offset + 34);
  result.numberOfHMetrics = reader.u16be();
  if (!reader.ok()) {
    warnings.push("'hhea' record body truncated");
    if (result.numberOfHMetrics === 0) result.numberOfHMetrics = null;
  }
  return result;
}

/** Internal walk result — fields are filled in as the record is decoded. */
interface MaxpWalk {
  numGlyphs: number | null;
  readonly warnings: string[];
}

/**
 * Parse the 'maxp' table: version Fixed (0.5 TrueType core / 1.0 OpenType
 * with hinting fields) followed by numGlyphs u16. Only the first 6 bytes are
 * needed, but the version word is checked so a truncated or bogus table is
 * reported rather than silently trusted.
 */
function parseMaxpTable(bytes: Uint8Array, entry: SfntTableEntry): MaxpWalk {
  const warnings: string[] = [];
  const result: MaxpWalk = { numGlyphs: null, warnings };
  if (entry.length < 6) {
    warnings.push(`'maxp' table too short (${entry.length} bytes; needs 6)`);
    return result;
  }
  const reader = new ByteReader(bytes, entry.offset);
  const version = reader.u32be();
  if (version !== 0x00005000 && version !== 0x00010000) {
    warnings.push(`'maxp' version 0x${version.toString(16)} is neither 0.5 nor 1.0`);
  }
  const numGlyphs = reader.u16be();
  if (reader.ok()) result.numGlyphs = numGlyphs;
  else warnings.push("'maxp' record body truncated");
  return result;
}

// ---------------------------------------------------------------------------
// Deep table application — shared by every sfnt-flavored container
// ---------------------------------------------------------------------------

/**
 * Run the full deep-parse pass (name/OS-2/head/post/hhea/maxp + CFF note)
 * over an already-walked table directory and merge the results into the
 * builder. Shared by inspectTtf (all four sfnt flavors, including the first
 * sub-font of a collection) and inspectWoff (for tables stored uncompressed).
 */
function applyDeepTables(
  font: MutableFont,
  bytes: Uint8Array,
  entries: readonly SfntTableEntry[],
  directoryWarnings: readonly string[],
): void {
  for (const w of directoryWarnings) warn(font, w);

  const nameEntry = findTable(entries, 'name');
  if (nameEntry) {
    const walk = parseNameTable(bytes, nameEntry);
    for (const [key, value] of Object.entries(walk.names)) font.names[key] = value;
    for (const w of walk.warnings) warn(font, w);
  } else {
    warn(font, "no 'name' table — font identity strings unavailable");
  }

  const os2Entry = findTable(entries, 'OS/2');
  if (os2Entry) {
    const walk = parseOs2Table(bytes, os2Entry);
    font.weight = walk.weight;
    font.italic = font.italic || walk.italic;
    font.bold = font.bold || walk.bold;
    if (font.vendor === null) font.vendor = walk.vendor;
    if (walk.widthClassName) font.names.widthClass = walk.widthClassName;
    if (walk.panoseFamilyKind) font.names.panoseFamilyKind = walk.panoseFamilyKind;
    if (walk.typoAscender !== null) font.names.typoAscender = String(walk.typoAscender);
    if (walk.typoDescender !== null) font.names.typoDescender = String(walk.typoDescender);
    if (walk.version !== null) font.names.os2Version = String(walk.version);
    for (const w of walk.warnings) warn(font, w);
  } else {
    warn(font, "no 'OS/2' table — weight/style classification unavailable");
  }

  const headEntry = findTable(entries, 'head');
  if (headEntry) {
    const walk = parseHeadTable(bytes, headEntry);
    font.unitsPerEm = walk.unitsPerEm;
    font.bold = font.bold || walk.bold;
    font.italic = font.italic || walk.italic;
    if (walk.created) font.createdYear = walk.created.getUTCFullYear();
    if (walk.created) font.names.created = walk.created.toISOString().slice(0, 10);
    if (walk.modified) font.names.modified = walk.modified.toISOString().slice(0, 10);
    if (walk.fontRevision !== null) font.names.fontRevision = String(walk.fontRevision);
    for (const w of walk.warnings) warn(font, w);
  } else {
    warn(font, "no 'head' table — units/style bits unavailable");
  }

  const postEntry = findTable(entries, 'post');
  if (postEntry) {
    const walk = parsePostTable(bytes, postEntry);
    font.fixedPitch = walk.fixedPitch;
    if (walk.italicAngle !== null) font.names.italicAngle = String(walk.italicAngle);
    for (const w of walk.warnings) warn(font, w);
  }

  const hheaEntry = findTable(entries, 'hhea');
  if (hheaEntry) {
    const walk = parseHheaTable(bytes, hheaEntry);
    if (walk.ascender !== null) font.names.ascender = String(walk.ascender);
    if (walk.descender !== null) font.names.descender = String(walk.descender);
    if (walk.lineGap !== null) font.names.lineGap = String(walk.lineGap);
    if (walk.numberOfHMetrics !== null) font.names.numberOfHMetrics = String(walk.numberOfHMetrics);
    for (const w of walk.warnings) warn(font, w);
  }

  const maxpEntry = findTable(entries, 'maxp');
  if (maxpEntry) {
    const walk = parseMaxpTable(bytes, maxpEntry);
    font.numGlyphs = walk.numGlyphs;
    for (const w of walk.warnings) warn(font, w);
  }

  // CFF outlines: OTTO flavor with a real 'CFF ' table.
  const cffEntry = findTable(entries, 'CFF ');
  if (cffEntry) {
    note(font, `OpenType/CFF outlines: 'CFF ' table present (${cffEntry.length} bytes)`);
  }
}

// ---------------------------------------------------------------------------
// TrueType collections ('ttcf')
// ---------------------------------------------------------------------------

/**
 * Collection header (OpenType spec): 'ttcf' tag, version uint32 (0x00010000
 * or 0x00020000), numFonts uint32, offsets uint32[numFonts] (each pointing
 * at a complete sfnt font), and — in version 2 — a Digital Signature block
 * (dsigTag/dsigLength/dsigOffset) after the offsets.
 *
 * Per sub-font we enumerate the flavor, table count and the first four
 * directory tags (bounded walk — full deep parsing of every face would
 * multiply work for little classifier value). The first sub-font additionally
 * gets the full deep pass so the inspection carries real identity strings.
 */
function inspectCollection(bytes: Uint8Array, font: MutableFont): void {
  const reader = new ByteReader(bytes, 4);
  const version = reader.u32be();
  const numFonts = reader.u32be();
  if (version !== 0x00010000 && version !== 0x00020000) {
    warn(font, `ttcf version 0x${version.toString(16)} is neither 1.0 nor 2.0`);
  }
  if (!reader.ok() || numFonts === 0) {
    warn(font, 'ttcf header truncated or declares zero fonts');
    font.subFontCount = reader.ok() ? numFonts : null;
    return;
  }
  font.subFontCount = numFonts;
  const bounded = Math.min(numFonts, MAX_SUBFONTS);
  if (numFonts > MAX_SUBFONTS) {
    warn(font, `collection declares ${numFonts} sub-fonts; only the first ${MAX_SUBFONTS} were enumerated`);
  }
  const offsets: number[] = [];
  for (let i = 0; i < bounded; i++) {
    const offset = reader.u32be();
    if (!reader.ok()) {
      warn(font, `ttcf offsets array truncated at sub-font ${i}`);
      break;
    }
    offsets.push(offset);
  }
  if (version === 0x00020000 && reader.remaining() >= 12) {
    const dsigTag = reader.u32be();
    reader.skip(8); // dsigLength, dsigOffset
    if (dsigTag !== 0) note(font, 'collection carries a DSIG digital signature block');
  }

  // Enumerate each sub-font: flavor + numTables + first four table tags.
  offsets.forEach((offset, index) => {
    if (offset + 12 > bytes.length) {
      warn(font, `sub-font ${index + 1} offset ${offset} out of bounds`);
      return;
    }
    const sub = new ByteReader(bytes, offset);
    const flavor = sub.u32be();
    const numTables = sub.u16be();
    if (!sub.ok() || numTables === 0) {
      warn(font, `sub-font ${index + 1} header truncated`);
      return;
    }
    const flavorName =
      flavor === 0x00010000 ? 'TrueType' : flavor === 0x4f54544f ? 'OpenType/CFF' : fourcc(flavor);
    sub.skip(6); // searchRange, entrySelector, rangeShift
    const tags: string[] = [];
    for (let t = 0; t < Math.min(4, numTables); t++) {
      const tagRaw = sub.u32be();
      if (!sub.ok()) break;
      tags.push(fourcc(tagRaw));
    }
    const tagList = tags.length > 0 ? ` (first tables: ${tags.join(', ')})` : '';
    note(font, `sub-font ${index + 1}/${numFonts}: ${flavorName}, ${numTables} tables${tagList}`);
  });

  // Deep-parse the first sub-font so identity/metrics fields are populated.
  if (offsets.length > 0 && offsets[0] + 12 <= bytes.length) {
    const firstFlavor = new ByteReader(bytes, offsets[0]).u32be();
    const walk = readTableDirectory(bytes, offsets[0], fourcc(firstFlavor));
    if (walk) {
      applyDeepTables(font, bytes, walk.entries, walk.warnings);
    }
  }
}

// ---------------------------------------------------------------------------
// inspectTtf — the sfnt dispatcher
// ---------------------------------------------------------------------------

/**
 * Deep-inspect an sfnt container (TTF / OTF / TTC):
 *
 *   0x00010000  TrueType outlines           -> format 'truetype'
 *   'true'      legacy Apple TrueType       -> format 'truetype'
 *   'OTTO'      OpenType with CFF outlines  -> format 'opentype-cff'
 *   'ttcf'      TrueType collection         -> format 'collection'
 *
 * The walk covers the table directory (bounded, bounds-checked), the 'name',
 * 'OS/2', 'head', 'post', 'hhea' and 'maxp' tables, and the CFF note for
 * OTTO. Collections enumerate their sub-fonts (flavor, table count, first
 * four tags each) and deep-parse the first face. Non-sfnt input is an
 * INVALID_INPUT error; truncated sfnt input is a partial result with
 * warnings. Never throws.
 */
export function inspectTtf(bytes: Uint8Array): Result<FontInspection, DomainError> {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) {
    return err(Errors.invalidInput('buffer too small for an sfnt header (need >= 12 bytes)', 'bytes'));
  }
  const flavor = new ByteReader(bytes).u32be();
  if (flavor !== 0x00010000 && flavor !== 0x4f54544f && flavor !== 0x74727565 && flavor !== 0x74746366) {
    return err(
      Errors.invalidInput(
        `not an sfnt container: sfntVersion 0x${flavor.toString(16)} ('${fourcc(flavor)}')`,
        'bytes',
      ),
    );
  }

  if (flavor === 0x74746366) {
    const font = emptyFont('collection');
    inspectCollection(bytes, font);
    font.version = font.names.version ?? null;
    return ok(freezeFont(font));
  }

  const format = flavor === 0x4f54544f ? 'opentype-cff' : 'truetype';
  const font = emptyFont(format);
  if (flavor === 0x74727565) {
    note(font, 'legacy Apple "true" sfnt version tag (0x74727565) instead of 1.0');
  }
  const walk = readTableDirectory(bytes, 0, fourcc(flavor));
  if (walk === null) {
    warn(font, 'table directory walk failed');
    return ok(freezeFont(font));
  }
  applyDeepTables(font, bytes, walk.entries, walk.warnings);

  if (format === 'opentype-cff' && findTable(walk.entries, 'CFF ') === null) {
    warn(font, "OTTO flavor without a 'CFF ' table — outlines table missing or out of bounds");
  }
  font.version = font.names.version ?? null;
  return ok(freezeFont(font));
}

// ---------------------------------------------------------------------------
// WOFF — W3C WOFF 1.0 compressed wrapper
// ---------------------------------------------------------------------------

/** WOFF2 header size in bytes. */
const WOFF2_HEADER_SIZE = 48;

/** Cap on WOFF1 directory entries walked. */
const MAX_WOFF_TABLES = 64;

/**
 * WOFF File Format 1.0 (W3C Recommendation) — header layout:
 *
 *   signature uint32 'wOFF' | flavor uint32 (inner sfntVersion) |
 *   length uint32 | numTables uint16 | reserved uint16 (must be 0) |
 *   totalSfntSize uint32 | majorVersion uint16 | minorVersion uint16 |
 *   metaOffset uint32 | metaLength uint32 | metaOrigLength uint32 |
 *   privOffset uint32 | privLength uint32
 *
 * followed by numTables directory entries of 20 bytes: tag, offset,
 * compLength, origLength, origChecksum. Tables with compLength < origLength
 * are WOFF-deflate (zlib) compressed: this parser records them and does NOT
 * decompress (documented limitation — the record alone is enough for the
 * classifier). Tables stored raw (compLength == origLength) are parsed in
 * place with the full deep pass above.
 */
export function inspectWoff(bytes: Uint8Array): Result<WoffInspection, DomainError> {
  if (!(bytes instanceof Uint8Array) || bytes.length < WOFF2_HEADER_SIZE) {
    return err(Errors.invalidInput('buffer too small for a WOFF header (need >= 44 bytes)', 'bytes'));
  }
  const reader = new ByteReader(bytes);
  const signature = reader.u32be();
  if (signature === 0x774f4632) return inspectWoff2(bytes);
  if (signature !== 0x774f4646) {
    return err(
      Errors.invalidInput(
        `not a WOFF container: signature 0x${signature.toString(16)} ('${fourcc(signature)}')`,
        'bytes',
      ),
    );
  }

  const flavorRaw = reader.u32be();
  const flavor = SFNT_FLAVORS[flavorRaw] ?? `unknown (0x${flavorRaw.toString(16)})`;
  const declaredLength = reader.u32be();
  const numTables = reader.u16be();
  const reserved = reader.u16be();
  const totalSfntSize = reader.u32be();
  const majorVersion = reader.u16be();
  const minorVersion = reader.u16be();
  const metaOffset = reader.u32be();
  const metaLength = reader.u32be();
  const metaOrigLength = reader.u32be();
  const privOffset = reader.u32be();
  const privLength = reader.u32be();
  if (!reader.ok()) {
    return err(Errors.invalidInput('WOFF header truncated', 'bytes'));
  }

  const font = emptyFont('woff');
  const tables: WoffTableEntry[] = [];
  const compressedTags: string[] = [];
  if (reserved !== 0) warn(font, `WOFF reserved field is ${reserved} (spec requires 0)`);
  if (declaredLength !== bytes.length) {
    warn(font, `WOFF length field says ${declaredLength} bytes; file is ${bytes.length} bytes`);
  }
  if (majorVersion !== 0 || minorVersion !== 0) {
    note(font, `WOFF version ${majorVersion}.${minorVersion}`);
  }

  const bounded = Math.min(numTables, MAX_WOFF_TABLES);
  if (numTables > MAX_WOFF_TABLES) {
    warn(font, `WOFF directory declares ${numTables} tables; only the first ${MAX_WOFF_TABLES} were walked`);
  }
  const rawEntries: SfntTableEntry[] = [];
  for (let i = 0; i < bounded; i++) {
    const tagRaw = reader.u32be();
    const offset = reader.u32be();
    const compLength = reader.u32be();
    const origLength = reader.u32be();
    const origChecksum = reader.u32be();
    if (!reader.ok()) {
      warn(font, `WOFF table directory truncated at entry ${i}`);
      break;
    }
    const tag = fourcc(tagRaw);
    const compressed = compLength < origLength;
    if (offset > bytes.length || compLength > bytes.length - offset) {
      warn(font, `WOFF table '${tag}' out of bounds: offset ${offset}, compLength ${compLength}`);
      continue;
    }
    tables.push({ tag, offset, compLength, origLength, origChecksum, compressed });
    if (compressed) {
      compressedTags.push(tag);
    } else {
      // Stored raw — usable directly by the deep pass.
      rawEntries.push({ tag, checksum: origChecksum, offset, length: origLength });
    }
  }
  if (compressedTags.length > 0) {
    note(
      font,
      `${compressedTags.length} table(s) are woff-encoded deflate (${compressedTags.join(', ')}) — recorded, not decompressed (documented limitation)`,
    );
  }
  applyDeepTables(font, bytes, rawEntries, []);
  font.version = font.names.version ?? null;

  const metaData =
    metaOffset !== 0 && metaLength > 0
      ? { offset: metaOffset, length: metaLength, origLength: metaOrigLength }
      : null;
  const privData = privOffset !== 0 && privLength > 0 ? { offset: privOffset, length: privLength } : null;
  if (metaData) note(font, `WOFF metadata block at ${metaOffset} (${metaLength} bytes compressed, ${metaOrigLength} original)`);
  if (privData) note(font, `WOFF private data block at ${privOffset} (${privLength} bytes)`);

  return ok({
    ...freezeFont(font),
    flavor,
    totalSfntSize: totalSfntSize > 0 ? totalSfntSize : null,
    tables,
    compressedTableTags: compressedTags,
    totalCompressedSize: null,
    metaData,
    privData,
  });
}

// ---------------------------------------------------------------------------
// WOFF2 — header-only, honest about the brotli stream
// ---------------------------------------------------------------------------

/**
 * WOFF File Format 2.0 header (48 bytes):
 *
 *   signature 'wOF2' | flavor | length | numTables | reserved |
 *   totalSfntSize | totalCompressedSize | majorVersion | minorVersion |
 *   metaOffset | metaLength | metaOrigLength | privOffset | privLength
 *
 * After the variable-length table directory, ALL font data (and in fact the
 * directory's transformed-length data) lives inside a single brotli-com-
 * pressed stream. This module has no brotli decoder and does not fake one:
 * we parse the header fields, report totalCompressedSize, and emit the
 * honest note 'WOFF2 brotli stream not inspected'. Identity strings are
 * therefore unavailable from WOFF2 buffers and the warnings say so.
 */
function inspectWoff2(bytes: Uint8Array): Result<WoffInspection, DomainError> {
  const reader = new ByteReader(bytes);
  reader.skip(4); // signature 'wOF2' (already matched by the caller)
  const flavorRaw = reader.u32be();
  const flavor = SFNT_FLAVORS[flavorRaw] ?? `unknown (0x${flavorRaw.toString(16)})`;
  reader.u32be(); // length (WOFF1 path cross-checks; here informational)
  const numTables = reader.u16be();
  const reserved = reader.u16be();
  const totalSfntSize = reader.u32be();
  const totalCompressedSize = reader.u32be();
  const majorVersion = reader.u16be();
  const minorVersion = reader.u16be();
  const metaOffset = reader.u32be();
  const metaLength = reader.u32be();
  const metaOrigLength = reader.u32be();
  const privOffset = reader.u32be();
  const privLength = reader.u32be();
  if (!reader.ok()) {
    return err(Errors.invalidInput('WOFF2 header truncated', 'bytes'));
  }

  const font = emptyFont('woff2');
  if (reserved !== 0) warn(font, `WOFF2 reserved field is ${reserved} (spec requires 0)`);
  note(font, `WOFF2 ${majorVersion}.${minorVersion}: ${numTables} table(s), brotli stream of ${totalCompressedSize} bytes`);
  note(font, 'WOFF2 brotli stream not inspected');
  warn(font, 'WOFF2 table data is brotli-compressed; name/metrics tables could not be decoded');

  const metaData =
    metaOffset !== 0 && metaLength > 0
      ? { offset: metaOffset, length: metaLength, origLength: metaOrigLength }
      : null;
  const privData = privOffset !== 0 && privLength > 0 ? { offset: privOffset, length: privLength } : null;

  return ok({
    ...freezeFont(font),
    flavor,
    totalSfntSize: totalSfntSize > 0 ? totalSfntSize : null,
    tables: [],
    compressedTableTags: [],
    totalCompressedSize,
    metaData,
    privData,
  });
}
