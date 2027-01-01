// ============================================================================
// OFFICE DEEP — OOXML / ODF / EPUB part-level inspection
// ----------------------------------------------------------------------------
// Compound document formats are ZIP containers whose *parts* carry the real
// semantics. This module opens the container with a self-contained ZIP
// central-directory reader and inspects the format-specific parts:
//
//   OOXML (ECMA-376 / ISO/IEC 29500, packaged per PKWARE APPNOTE.TXT)
//     [Content_Types].xml     content-type declarations (OPC §10.1)
//     _rels/.rels + *.rels    relationships, incl. TargetMode="External"
//                            hyperlinks (SSRF-relevant surface)
//     docProps/core.xml       Dublin Core + cp core properties (Part 2 §10)
//     docProps/app.xml        extended properties (Application, Pages, ...)
//     word/ | xl/ | ppt/      part trees → flavor, sheets, slides, media,
//                            embedded objects, vbaProject.bin (macro risk)
//   ODF (OASIS OpenDocument 1.3)
//     mimetype (stored, first entry, §22.2) + content.xml + meta.xml
//   EPUB (IDPF/W3C OCF 3.0 §3 + OPF 2.0/3.0)
//     META-INF/container.xml → rootfile OPF → metadata, spine, manifest
//
// ZIP structural citations (PKWARE APPNOTE.TXT):
//   §4.3.7  central directory structure      §4.3.14 End of Central Directory
//   §4.3.15 ZIP64 EOCD record                §4.3.16 ZIP64 EOCD locator
//   §4.4.4  general purpose bit flag (bit 0 = encrypted, bit 3 = data
//           descriptor present, bit 11 = UTF-8 name encoding)
//   §4.5.3  ZIP64 extra field (id 0x0001)    §4.4.5 compression method codes
//
// Every parser is a pure function over Uint8Array, bounds-checked via the
// ByteReader from ./media-metadata, never throws, and degrades to partial
// results plus warnings (the pipeline containment contract). Errors use the
// shared Result<T, DomainError> envelope from ./types (local adapter over the
// SelfImpulse wire-error vocabulary in ../../shared/wireErrors).
// ============================================================================

import { ByteReader } from './media-metadata';
import { Errors } from '../../shared/wireErrors';
import { err, ok, type Result } from './types';

// ---------------------------------------------------------------------------
// ZIP CONTAINER LAYER — signatures, tables, caps
// ---------------------------------------------------------------------------

/** End of Central Directory record signature (APPNOTE §4.3.14). */
const EOCD_SIGNATURE = 0x06054b50;
/** ZIP64 End of Central Directory record signature (APPNOTE §4.3.15). */
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
/** ZIP64 End of Central Directory locator signature (APPNOTE §4.3.16). */
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;
/** Central directory file header signature (APPNOTE §4.3.7). */
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
/** Local file header signature (APPNOTE §4.3.7 / §4.3.12). */
const LOCAL_HEADER_SIGNATURE = 0x04034b50;

/**
 * Compression method codes (APPNOTE §4.4.5 plus the widely-deployed
 * libarchive extensions 93-95 and the WinZip AES method 99). The methods the
 * deep pack extracts are 0 (stored) and 8 (deflate); everything else is
 * reported by name and skipped.
 */
export const ZIP_COMPRESSION_METHODS: Readonly<Record<number, string>> = {
  0: 'stored',
  1: 'shrunk',
  2: 'reduced (factor 1)',
  3: 'reduced (factor 2)',
  4: 'reduced (factor 3)',
  5: 'reduced (factor 4)',
  6: 'imploded',
  7: 'tokenizing (reserved)',
  8: 'deflate',
  9: 'deflate64',
  10: 'PKWARE DCL implode',
  11: 'reserved by PKWARE',
  12: 'bzip2',
  13: 'reserved by PKWARE',
  14: 'LZMA (EFS)',
  18: 'IBM TERSE',
  19: 'IBM LZ77 z',
  93: 'Zstandard (libarchive extension)',
  94: 'MP3 (libarchive extension)',
  95: 'XZ (libarchive extension)',
  96: 'JPEG (deprecated)',
  97: 'WavPack (deprecated)',
  98: 'PPMd version I, Rev 1',
  99: 'AES encrypted (WinZip AES)',
};

/** Declared entry counts above this are treated as a corrupt directory. */
const MAX_DECLARED_ZIP_ENTRIES = 1_000_000;
/** Hard cap on parsed entries — the listing is reported as truncated beyond. */
const MAX_PARSED_ZIP_ENTRIES = 100_000;
/** Largest single part this module will inflate (XML metadata parts are far smaller). */
const PART_MAX_INFLATE_OUT = 16 * 1024 * 1024;
/** XML text scan cap — beyond this the part is scanned as a truncated prefix. */
const XML_TEXT_SCAN_CAP = 2 * 1024 * 1024;

/**
 * One central-directory entry, projected for deep inspection. `flags` is the
 * general purpose bit flag word (APPNOTE §4.4.4): bit 0 = encrypted,
 * bit 3 = sizes live in a data descriptor after the data (the central
 * directory copy is still authoritative), bit 11 = name is UTF-8.
 */
export interface ZipEntryView {
  readonly name: string;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  /** Compression method code — see ZIP_COMPRESSION_METHODS. */
  readonly method: number;
  /** CRC-32 of the uncompressed data, as declared by the directory. */
  readonly crc32: number;
  /** Offset of the local file header for this entry. */
  readonly offset: number;
  readonly isDirectory: boolean;
  /** Raw general purpose bit flag word. */
  readonly flags: number;
}

/** Result of the EOCD backward scan, with ZIP64 resolution applied. */
interface EocdView {
  readonly entryCount: number;
  readonly cdSize: number;
  readonly cdOffset: number;
  readonly comment: string;
}

// ---------------------------------------------------------------------------
// UTF-8 decoding (hand-rolled, U+FFFD replacement — same contract as the
// media-metadata pack; duplicated here to stay dependency-free)
// ---------------------------------------------------------------------------

function decodeUtf8(b: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < b.length) {
    const c = b[i];
    if (c < 0x80) {
      out += String.fromCharCode(c);
      i += 1;
    } else if (c < 0xc0) {
      out += '\uFFFD';
      i += 1;
    } else if (c < 0xe0 && i + 1 < b.length) {
      out += String.fromCharCode(((c & 0x1f) << 6) | (b[i + 1] & 0x3f));
      i += 2;
    } else if (c < 0xf0 && i + 2 < b.length) {
      out += String.fromCharCode(((c & 0x0f) << 12) | ((b[i + 1] & 0x3f) << 6) | (b[i + 2] & 0x3f));
      i += 3;
    } else if (i + 3 < b.length) {
      const cp = ((c & 0x07) << 18) | ((b[i + 1] & 0x3f) << 12) | ((b[i + 2] & 0x3f) << 6) | (b[i + 3] & 0x3f);
      out += String.fromCodePoint(cp);
      i += 4;
    } else {
      out += '\uFFFD';
      i += 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// EOCD location — backward scan of the last 64 KiB + comment, ZIP64 follow
// ---------------------------------------------------------------------------

/**
 * Locate the End-of-Central-Directory record by scanning the last
 * (22 + 65535) bytes backward, per APPNOTE §4.3.14 (the archive comment can
 * be up to 65 535 bytes, and the EOCD is the last structure in the file).
 * When the classic record carries 0xFFFF/0xFFFFFFFF placeholders the ZIP64
 * EOCD locator (§4.3.16) sits 20 bytes earlier and points — via an 8-byte
 * offset — at the ZIP64 EOCD record (§4.3.15) whose entry count, directory
 * size and directory offset are true 64-bit values.
 */
function locateEocd(r: ByteReader): EocdView | null {
  if (r.length < 22) return null;
  const scanStart = Math.max(0, r.length - 22 - 65535);
  for (let pos = r.length - 22; pos >= scanStart; pos--) {
    r.seek(pos);
    if (r.u32le() !== EOCD_SIGNATURE) continue;
    // Comment length must place the record's tail exactly at (or before) EOF.
    r.seek(pos + 20);
    const commentLen = r.u16le();
    if (pos + 22 + commentLen > r.length) continue;
    r.seek(pos + 10);
    let entryCount = r.u16le();
    let cdSize = r.u32le();
    let cdOffset = r.u32le();
    let comment = '';
    if (commentLen > 0) {
      r.seek(pos + 22);
      comment = decodeUtf8(r.bytes(commentLen));
    }
    // ZIP64 placeholders → follow the locator chain for true 64-bit fields.
    if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locatorPos = pos - 20;
      if (locatorPos >= 0) {
        r.seek(locatorPos);
        if (r.u32le() === ZIP64_EOCD_LOCATOR_SIGNATURE) {
          r.skip(4); // number of the disk holding the ZIP64 EOCD
          const zip64EocdOffset = r.u64le();
          if (zip64EocdOffset > 0 && zip64EocdOffset + 56 <= r.length) {
            r.seek(zip64EocdOffset);
            if (r.u32le() === ZIP64_EOCD_SIGNATURE) {
              r.skip(8); // size of record
              r.skip(2 + 2); // version made by / version needed
              r.skip(4 + 4); // this disk / disk with CD start
              r.skip(8); // entries on this disk (64-bit)
              const totalEntries = r.u64le();
              const trueCdSize = r.u64le();
              const trueCdOffset = r.u64le();
              entryCount = totalEntries;
              cdSize = trueCdSize;
              cdOffset = trueCdOffset;
            }
          }
        }
      }
    }
    return { entryCount, cdSize, cdOffset, comment };
  }
  return null;
}

/** Scan for a 4-byte little-endian signature (bounded forward search). */
function scanForSignature(bytes: Uint8Array, signature: number, from: number, limit: number): number {
  const b0 = signature & 0xff;
  const b1 = (signature >>> 8) & 0xff;
  const b2 = (signature >>> 16) & 0xff;
  const b3 = (signature >>> 24) & 0xff;
  const end = Math.min(bytes.length - 3, limit);
  for (let i = Math.max(0, from); i < end; i++) {
    if (bytes[i] === b0 && bytes[i + 1] === b1 && bytes[i + 2] === b2 && bytes[i + 3] === b3) return i;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Central directory walk
// ---------------------------------------------------------------------------

/** ZIP64 extra field (id 0x0001, APPNOTE §4.5.3) resolution result. */
interface Zip64ExtraResult {
  readonly uncompressed: number | null;
  readonly compressed: number | null;
  readonly offset: number | null;
}

function readZip64Extra(
  extra: Uint8Array,
  needs: { uncompressed: boolean; compressed: boolean; offset: boolean },
): Zip64ExtraResult {
  const r = new ByteReader(extra);
  const out: { uncompressed: number | null; compressed: number | null; offset: number | null } = {
    uncompressed: null,
    compressed: null,
    offset: null,
  };
  while (r.remaining() >= 4) {
    const fieldId = r.u16le();
    const fieldSize = r.u16le();
    if (fieldId !== 0x0001) {
      r.skip(fieldSize); // bounds-checked skip; a bogus size ends the walk
      continue;
    }
    // Fields appear in order and only for the 0xFFFF/0xFFFFFFFF placeholders.
    if (needs.uncompressed && r.remaining() >= 8) out.uncompressed = r.u64le();
    if (needs.compressed && r.remaining() >= 8) out.compressed = r.u64le();
    if (needs.offset && r.remaining() >= 8) out.offset = r.u64le();
    return out;
  }
  return out;
}

/**
 * Entry-name decoding. Bit 11 (0x800) of the flags means UTF-8 (APPNOTE
 * §4.4.4); without it APPNOTE Appendix D nominally specifies CP437, but in
 * practice ASCII dominates — a lossless byte→char (latin-1) mapping is used,
 * matching the behavior of the base archive analyzer.
 */
function decodeZipEntryName(nameBytes: Uint8Array, utf8Flagged: boolean): string {
  if (nameBytes.length === 0) return '';
  if (utf8Flagged) return decodeUtf8(nameBytes);
  let out = '';
  for (let i = 0; i < nameBytes.length; i++) out += String.fromCharCode(nameBytes[i]);
  return out;
}

/**
 * Walk the central directory starting at `cdOffset` for at most
 * `expectedCount` entries (APPNOTE §4.3.7 fixed 46-byte header followed by
 * name, extra and comment). Stops cleanly on signature mismatch, truncation,
 * or the parse cap.
 */
function readCentralDirectory(r: ByteReader, cdOffset: number, expectedCount: number): ZipEntryView[] {
  const out: ZipEntryView[] = [];
  r.seek(cdOffset);
  while (out.length < expectedCount && out.length < MAX_PARSED_ZIP_ENTRIES) {
    if (r.remaining() < 46) break;
    const overflowsAtEntryStart = r.overflowCount();
    if (r.u32le() !== CENTRAL_DIRECTORY_SIGNATURE) break;
    const versionMadeBy = r.u16le();
    r.skip(2); // version needed to extract
    const flags = r.u16le();
    const method = r.u16le();
    r.skip(4); // last mod file time/date (DOS format — not surfaced here)
    const crc32 = r.u32le();
    let compressedSize = r.u32le();
    let uncompressedSize = r.u32le();
    const nameLen = r.u16le();
    const extraLen = r.u16le();
    const commentLen = r.u16le();
    r.skip(2); // disk number start
    r.skip(2); // internal file attributes
    const externalAttrs = r.u32le();
    let localOffset = r.u32le();
    if (r.overflowCount() > overflowsAtEntryStart) break; // truncated header
    if (nameLen + extraLen + commentLen > r.remaining()) break; // truncated tail
    const nameBytes = r.bytes(nameLen);
    const extraBytes = r.bytes(extraLen);
    r.skip(commentLen);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      const z64 = readZip64Extra(extraBytes, {
        uncompressed: uncompressedSize === 0xffffffff,
        compressed: compressedSize === 0xffffffff,
        offset: localOffset === 0xffffffff,
      });
      if (z64.uncompressed !== null) uncompressedSize = z64.uncompressed;
      if (z64.compressed !== null) compressedSize = z64.compressed;
      if (z64.offset !== null) localOffset = z64.offset;
    }
    const name = decodeZipEntryName(nameBytes, (flags & 0x800) !== 0);
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    const hostIsDos = (versionMadeBy >>> 8) === 0; // host system 0 = MS-DOS (§4.4.2)
    out.push({
      name,
      compressedSize,
      uncompressedSize,
      method,
      crc32,
      offset: localOffset,
      isDirectory:
        name.endsWith('/') ||
        unixMode === 0o040000 ||
        (hostIsDos && (externalAttrs & 0x10) !== 0), // DOS directory bit
      flags,
    });
  }
  return out;
}

/**
 * Read the ZIP central directory of `bytes` into typed entries plus the
 * archive comment. Self-contained: no external libraries, no reuse of the
 * base analyzer's untyped path. Handles ZIP64 (locator + record) and
 * self-extracting archives whose directory offsets are relative to a
 * prepended stub. `truncated` is true when the sanity cap cut the listing
 * short of the declared entry count.
 */
export function readZipEntries(
  bytes: Uint8Array,
): Result<{ entries: ZipEntryView[]; comment: string; truncated: boolean }> {
  const r = new ByteReader(bytes);
  const eocd = locateEocd(r);
  if (eocd === null) {
    return err(
      Errors.invalidInput('no End-of-Central-Directory record in the last 64 KiB — not a ZIP container (APPNOTE §4.3.14)'),
    );
  }
  if (eocd.entryCount > MAX_DECLARED_ZIP_ENTRIES) {
    return err(
      Errors.invalidInput(
        `declared entry count ${eocd.entryCount} exceeds the sanity cap of ${MAX_DECLARED_ZIP_ENTRIES}`,
      ),
    );
  }
  let entries = eocd.entryCount > 0 ? readCentralDirectory(r, eocd.cdOffset, eocd.entryCount) : [];
  // Self-extracting archives (and some e-mail attachment re-writers) prepend
  // a stub before the first local header; the EOCD's directory offset is then
  // relative to that stub. Retry shifted by the first local header position.
  if (entries.length === 0 && eocd.entryCount > 0) {
    const firstLocal = scanForSignature(bytes, LOCAL_HEADER_SIGNATURE, 0, 4 * 1024 * 1024);
    if (firstLocal > 0) entries = readCentralDirectory(r, eocd.cdOffset + firstLocal, eocd.entryCount);
  }
  const truncated = entries.length >= MAX_PARSED_ZIP_ENTRIES && eocd.entryCount > entries.length;
  return ok({ entries, comment: eocd.comment, truncated });
}

// ---------------------------------------------------------------------------
// DEFLATE (RFC 1951) — puff-style inflate so OOXML/ODF/EPUB parts can be read
// without any external dependency. Bounded output; partial data + error note.
// ---------------------------------------------------------------------------

/** LSB-first bit source over a byte window. */
class BitSource {
  private bitBuffer = 0;
  private bitCount = 0;

  constructor(
    private readonly src: Uint8Array,
    private pos: number,
    private readonly end: number,
  ) {}

  bit(): number {
    if (this.bitCount === 0) {
      if (this.pos >= this.end) return -1;
      this.bitBuffer = this.src[this.pos++];
      this.bitCount = 8;
    }
    const b = this.bitBuffer & 1;
    this.bitBuffer >>>= 1;
    this.bitCount -= 1;
    return b;
  }

  bits(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i++) {
      const b = this.bit();
      if (b < 0) return -1;
      value |= b << i;
    }
    return value;
  }

  alignToByte(): void {
    this.bitCount = 0;
  }
}

/** Canonical Huffman decode table (counts per length + symbol offsets). */
interface HuffmanCode {
  readonly counts: Uint16Array;
  readonly symbols: Uint16Array;
}

function buildHuffmanCode(lengths: Uint8Array, symbolCount: number): HuffmanCode | null {
  const counts = new Uint16Array(16);
  for (let i = 0; i < symbolCount; i++) counts[lengths[i]]++;
  counts[0] = 0;
  let left = 1;
  for (let len = 1; len <= 15; len++) {
    left <<= 1;
    left -= counts[len];
    if (left < 0) return null; // over-subscribed — not a valid code
  }
  const offsets = new Uint16Array(16);
  for (let len = 1; len < 15; len++) offsets[len + 1] = offsets[len] + counts[len];
  const symbols = new Uint16Array(symbolCount);
  for (let sym = 0; sym < symbolCount; sym++) {
    if (lengths[sym] !== 0) symbols[offsets[lengths[sym]]++] = sym;
  }
  return { counts, symbols };
}

function decodeHuffmanSymbol(source: BitSource, code: HuffmanCode): number {
  let codeValue = 0;
  let first = 0;
  let index = 0;
  for (let len = 1; len <= 15; len++) {
    const b = source.bit();
    if (b < 0) return -1;
    codeValue |= b;
    const count = code.counts[len];
    if (codeValue - first < count) return code.symbols[index + (codeValue - first)];
    index += count;
    first = (first + count) << 1;
    codeValue <<= 1;
  }
  return -1;
}

// RFC 1951 §3.2.5 code tables.
const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

const FIXED_HUFFMAN = (() => {
  const literalLengths = new Uint8Array(288);
  for (let i = 0; i < 144; i++) literalLengths[i] = 8;
  for (let i = 144; i < 256; i++) literalLengths[i] = 9;
  for (let i = 256; i < 280; i++) literalLengths[i] = 7;
  for (let i = 280; i < 288; i++) literalLengths[i] = 8;
  const distanceLengths = new Uint8Array(30);
  distanceLengths.fill(5);
  const literal = buildHuffmanCode(literalLengths, 288);
  const distance = buildHuffmanCode(distanceLengths, 30);
  return literal !== null && distance !== null ? { literal, distance } : null;
})();

/**
 * Inflate a raw deflate stream (RFC 1951). Returns whatever decoded before
 * an error plus the error note — callers decide whether partial data is
 * usable. Output is capped at PART_MAX_INFLATE_OUT.
 */
function inflate(src: Uint8Array, expectedSize: number): { data: Uint8Array; error: string | null } {
  if (FIXED_HUFFMAN === null) return { data: new Uint8Array(0), error: 'fixed Huffman tables unavailable' };
  const source = new BitSource(src, 0, src.length);
  const initial = Math.min(Math.max(expectedSize > 0 ? expectedSize : 512, 512), PART_MAX_INFLATE_OUT);
  let out = new Uint8Array(initial);
  let outLen = 0;
  let error: string | null = null;

  const emit = (byte: number): boolean => {
    if (outLen === out.length) {
      if (outLen >= PART_MAX_INFLATE_OUT) return false;
      const grown = new Uint8Array(Math.min(PART_MAX_INFLATE_OUT, out.length * 2));
      grown.set(out.subarray(0, outLen));
      out = grown;
    }
    out[outLen] = byte;
    outLen += 1;
    return true;
  };

  outer: for (;;) {
    const last = source.bit();
    if (last < 0) {
      error = 'unexpected end of stream';
      break;
    }
    const type = source.bits(2);
    if (type < 0) {
      error = 'unexpected end of stream';
      break;
    }
    if (type === 0) {
      // Stored block: skip to byte boundary, LEN/NLEN check, raw copy.
      source.alignToByte();
      const len = source.bits(16);
      const nlen = source.bits(16);
      if (len < 0 || nlen < 0) {
        error = 'stored block header truncated';
        break;
      }
      if ((len ^ 0xffff) !== nlen) {
        error = 'stored block length check failed';
        break;
      }
      for (let i = 0; i < len; i++) {
        const b = source.bits(8);
        if (b < 0) {
          error = 'stored block truncated';
          break outer;
        }
        if (!emit(b)) {
          error = 'output limit exceeded';
          break outer;
        }
      }
    } else {
      let literal: HuffmanCode;
      let distance: HuffmanCode;
      if (type === 1) {
        literal = FIXED_HUFFMAN.literal;
        distance = FIXED_HUFFMAN.distance;
      } else if (type === 2) {
        const hlit = source.bits(5);
        const hdist = source.bits(5);
        const hclen = source.bits(4);
        if (hlit < 0 || hdist < 0 || hclen < 0) {
          error = 'dynamic block header truncated';
          break;
        }
        const nlit = hlit + 257;
        const ndist = hdist + 1;
        const ncode = hclen + 4;
        const codeLengths = new Uint8Array(19);
        let bad = false;
        for (let i = 0; i < ncode; i++) {
          const v = source.bits(3);
          if (v < 0) {
            bad = true;
            break;
          }
          codeLengths[CODE_LENGTH_ORDER[i]] = v;
        }
        if (bad) {
          error = 'code-length run truncated';
          break;
        }
        const codeTable = buildHuffmanCode(codeLengths, 19);
        if (codeTable === null) {
          error = 'invalid code-length code';
          break;
        }
        const lengths = new Uint8Array(nlit + ndist);
        let i = 0;
        while (i < nlit + ndist) {
          const sym = decodeHuffmanSymbol(source, codeTable);
          if (sym < 0) {
            bad = true;
            break;
          }
          if (sym < 16) {
            lengths[i] = sym;
            i += 1;
          } else {
            let repeat: number;
            let value = 0;
            if (sym === 16) {
              if (i === 0) {
                bad = true;
                break;
              }
              value = lengths[i - 1];
              repeat = 3 + source.bits(2);
            } else if (sym === 17) {
              repeat = 3 + source.bits(3);
            } else {
              repeat = 11 + source.bits(7);
            }
            if (repeat < 0) {
              bad = true;
              break;
            }
            while (repeat > 0 && i < nlit + ndist) {
              lengths[i] = value;
              i += 1;
              repeat -= 1;
            }
          }
        }
        if (bad) {
          error = 'invalid dynamic code lengths';
          break;
        }
        const litTable = buildHuffmanCode(lengths.subarray(0, nlit), nlit);
        const distTable = buildHuffmanCode(lengths.subarray(nlit), ndist);
        if (litTable === null || distTable === null) {
          error = 'invalid dynamic code tables';
          break;
        }
        literal = litTable;
        distance = distTable;
      } else {
        error = 'invalid block type';
        break;
      }
      for (;;) {
        const sym = decodeHuffmanSymbol(source, literal);
        if (sym < 0) {
          error = 'literal decode failed';
          break outer;
        }
        if (sym < 256) {
          if (!emit(sym)) {
            error = 'output limit exceeded';
            break outer;
          }
        } else if (sym === 256) {
          break;
        } else {
          const li = sym - 257;
          if (li >= LENGTH_BASE.length) {
            error = 'invalid length code';
            break outer;
          }
          const extra = source.bits(LENGTH_EXTRA[li]);
          if (extra < 0) {
            error = 'length extra bits truncated';
            break outer;
          }
          const length = LENGTH_BASE[li] + extra;
          const dsym = decodeHuffmanSymbol(source, distance);
          if (dsym < 0 || dsym >= DISTANCE_BASE.length) {
            error = 'invalid distance code';
            break outer;
          }
          const dextra = source.bits(DISTANCE_EXTRA[dsym]);
          if (dextra < 0) {
            error = 'distance extra bits truncated';
            break outer;
          }
          const dist = DISTANCE_BASE[dsym] + dextra;
          if (dist > outLen) {
            error = 'distance too far back';
            break outer;
          }
          let from = outLen - dist;
          for (let k = 0; k < length; k++) {
            if (!emit(out[from])) {
              error = 'output limit exceeded';
              break outer;
            }
            from += 1;
          }
        }
      }
    }
    if (last === 1) break;
  }
  return { data: out.subarray(0, outLen), error };
}

// ---------------------------------------------------------------------------
// Part extraction — local file header walk + stored/deflate handling
// ---------------------------------------------------------------------------

type PartBytes =
  | { readonly ok: true; readonly data: Uint8Array }
  | { readonly ok: false; readonly reason: 'unsupported-method'; readonly method: string }
  | { readonly ok: false; readonly reason: 'oversize'; readonly declared: number }
  | { readonly ok: false; readonly reason: 'corrupt'; readonly note: string };

/**
 * Extract one entry's bytes via its local file header (APPNOTE §4.3.7).
 * Methods 0 (stored) and 8 (deflate) are handled; bzip2 (12), LZMA (14) and
 * friends are reported as unsupported. When flags bit 3 is set the local
 * header's sizes are zero (they live in a trailing data descriptor) — this
 * reader always trusts the central directory's sizes, which are authoritative
 * for exactly this case.
 */
function extractPart(bytes: Uint8Array, entry: ZipEntryView): PartBytes {
  if (entry.isDirectory) return { ok: false, reason: 'corrupt', note: 'part is a directory entry' };
  if (entry.uncompressedSize > PART_MAX_INFLATE_OUT) {
    return { ok: false, reason: 'oversize', declared: entry.uncompressedSize };
  }
  const r = new ByteReader(bytes);
  r.seek(entry.offset);
  if (r.u32le() !== LOCAL_HEADER_SIGNATURE) {
    return { ok: false, reason: 'corrupt', note: `local header signature mismatch at offset ${entry.offset}` };
  }
  r.seek(entry.offset + 26);
  const nameLen = r.u16le();
  const extraLen = r.u16le();
  const dataStart = entry.offset + 30 + nameLen + extraLen;
  if (dataStart > bytes.length) return { ok: false, reason: 'corrupt', note: 'local header runs past end of buffer' };
  if (entry.method === 0) {
    const end = Math.min(dataStart + entry.uncompressedSize, bytes.length);
    if (entry.uncompressedSize > 0 && end <= dataStart) {
      return { ok: false, reason: 'corrupt', note: 'stored part data truncated' };
    }
    return { ok: true, data: bytes.slice(dataStart, end) };
  }
  if (entry.method === 8) {
    const compEnd = entry.compressedSize > 0 ? Math.min(dataStart + entry.compressedSize, bytes.length) : bytes.length;
    const result = inflate(bytes.subarray(dataStart, compEnd), entry.uncompressedSize);
    if (result.error !== null && result.data.length === 0) {
      return { ok: false, reason: 'corrupt', note: `deflate stream error: ${result.error}` };
    }
    return { ok: true, data: result.data };
  }
  return {
    ok: false,
    reason: 'unsupported-method',
    method: ZIP_COMPRESSION_METHODS[entry.method] ?? `method ${entry.method}`,
  };
}

type PartText =
  | { readonly status: 'ok'; readonly text: string; readonly truncated: boolean }
  | { readonly status: 'missing' }
  | { readonly status: 'unsupported'; readonly method: string }
  | { readonly status: 'oversize'; readonly declared: number }
  | { readonly status: 'corrupt'; readonly note: string };

/**
 * Read one part as decoded UTF-8 text (BOM-stripped). Text longer than
 * XML_TEXT_SCAN_CAP is delivered as a truncated prefix with truncated=true —
 * every scanner below documents that its counts then cover the prefix only.
 */
function readPartText(bytes: Uint8Array, entries: ReadonlyArray<ZipEntryView>, name: string): PartText {
  const entry = entries.find((e) => e.name === name);
  if (entry === undefined) return { status: 'missing' };
  const part = extractPart(bytes, entry);
  if (!part.ok) {
    if (part.reason === 'unsupported-method') return { status: 'unsupported', method: part.method };
    if (part.reason === 'oversize') return { status: 'oversize', declared: part.declared };
    return { status: 'corrupt', note: part.note };
  }
  const truncated = part.data.length > XML_TEXT_SCAN_CAP;
  const slice = truncated ? part.data.subarray(0, XML_TEXT_SCAN_CAP) : part.data;
  let text = decodeUtf8(slice);
  if (text.length > 0 && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return { status: 'ok', text, truncated };
}

function notePartIssue(warnings: string[], name: string, part: PartText): void {
  if (part.status === 'missing') warnings.push(`part ${name} missing`);
  else if (part.status === 'unsupported') warnings.push(`part ${name} uses unsupported compression (${part.method})`);
  else if (part.status === 'oversize') warnings.push(`part ${name} declares ${part.declared} bytes — over the extraction cap`);
  else if (part.status === 'corrupt') warnings.push(`part ${name} unreadable: ${part.note}`);
}

// ---------------------------------------------------------------------------
// XML MICRO-EXTRACTION
// ----------------------------------------------------------------------------
// WHY NOT A FULL XML PARSER — deliberate engineering trade-off:
//   1. The elements read here (dc:*, cp:*, dcterms:*, app.xml leaf elements,
//      <sheet>, <Relationship>, <rootfile>, <package>, <itemref>, <item>) are
//      machine-generated by Office/LibreOffice/InDesign writers against
//      fixed schemas (ECMA-376 Part 1 §15.2.12, Part 2 §10; ODF 1.3 §22;
//      OPF 2.2/3.0). Their shapes are flat leaf elements or attribute bags —
//      there is no mixed content or arbitrary nesting to interpret.
//   2. A DOM/SAX pull would allocate per-node objects and choke on truncated
//      buffers; substring scanning degrades to "value not found" instead of
//      "document unparseable", which is exactly the failure mode wanted for
//      partial forensic results.
//   3. Zero dependencies: the classifier must stay importable from any
//      runtime context (edge, worker, CLI) without an XML package.
// The cost: unknown/unusual namespace prefixes on these well-known names are
// tolerated by falling back to the unprefixed local name, and any element we
// do not specifically scan for is simply not reported.
// ---------------------------------------------------------------------------

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const XML_ENTITY_PATTERN = /&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g;

function safeCodePoint(cp: number): string {
  try {
    return String.fromCodePoint(cp);
  } catch {
    return '\uFFFD';
  }
}

/** Decode the five predefined XML entities plus numeric character references. */
function decodeXmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(XML_ENTITY_PATTERN, (whole: string, body: string): string => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const cp = parseInt(body.slice(2), 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? safeCodePoint(cp) : whole;
    }
    if (body.startsWith('#')) {
      const cp = parseInt(body.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? safeCodePoint(cp) : whole;
    }
    switch (body) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'amp':
        return '&';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        return whole;
    }
  });
}

/**
 * Text content of the first `<tagName …>text</tagName>` leaf element, or null
 * when absent/empty. Prefixed name first (dc:title), unprefixed fallback
 * (<title>) for writers that rebind prefixes.
 */
function xmlElementText(xml: string, tagName: string): string | null {
  const direct = xmlElementTextExact(xml, tagName);
  if (direct !== null) return direct;
  if (tagName.includes(':')) return xmlElementTextExact(xml, tagName.slice(tagName.indexOf(':') + 1));
  return null;
}

function xmlElementTextExact(xml: string, tagName: string): string | null {
  const tag = escapeRegExp(tagName);
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}\\s*>`, 'i').exec(xml);
  if (m === null) return null;
  return m[1].length > 0 ? decodeXmlEntities(m[1]) : null;
}

/**
 * Raw opening-tag strings for `tagName` (e.g. `<sheet name="Sheet1"/>`),
 * capped. The `(?:\s[^>]*)?/?>` shape only matches the exact tag name —
 * `<item>` never matches `<itemref>`.
 */
function xmlTags(xml: string, tagName: string, cap: number): string[] {
  const pattern = new RegExp(`<${escapeRegExp(tagName)}(?:\\s[^>]*)?/?>`, 'gi');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(xml)) !== null) {
    out.push(m[0]);
    if (out.length >= cap) break;
  }
  return out;
}

/** Attribute value from a single tag string (double or single quoted). */
function xmlAttr(subject: string, attr: string): string | null {
  const quoted = new RegExp(`${escapeRegExp(attr)}\\s*=\\s*"([^"]*)"`, 'i').exec(subject);
  if (quoted !== null) return decodeXmlEntities(quoted[1]);
  const single = new RegExp(`${escapeRegExp(attr)}\\s*=\\s*'([^']*)'`, 'i').exec(subject);
  return single !== null ? decodeXmlEntities(single[1]) : null;
}

/**
 * Count opening tags for `tagName` with a real tag boundary — `<definedName`
 * must not match the `<definedNames>` container element, so the character
 * after the name has to be whitespace, '/' or '>'.
 */
function countTagOpenings(xml: string, tagName: string): number {
  const pattern = new RegExp(`<${escapeRegExp(tagName)}(?=[\\s/>])`, 'g');
  let count = 0;
  while (pattern.exec(xml) !== null) count += 1;
  return count;
}

function parseIntSafe(value: string): number | null {
  if (!/^[0-9]+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

/** Host (authority) component of an absolute URL; null for relative/urn/mailto targets. */
function hostOf(target: string): string | null {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]+)/.exec(target);
  return m !== null ? m[2] : null;
}

// ---------------------------------------------------------------------------
// OOXML / ODF contracts
// ---------------------------------------------------------------------------

/** Dublin Core + cp core properties (ECMA-376 Part 2 §10, dc: prefix per §15.2.12). */
export interface OoxmlCoreProps {
  readonly title: string | null;
  readonly creator: string | null;
  readonly lastModifiedBy: string | null;
  readonly created: string | null;
  readonly modified: string | null;
}

/** Extended properties (ECMA-376 Part 1 §22.2, docProps/app.xml). */
export interface OoxmlAppProps {
  readonly application: string | null;
  readonly appVersion: string | null;
  /** Total editing time in minutes. */
  readonly totalEditingMinutes: number | null;
  readonly pages: number | null;
  readonly words: number | null;
  readonly characters: number | null;
  readonly company: string | null;
}

/** One TargetMode="External" relationship — the outbound network surface. */
export interface ExternalRelation {
  /** The .rels part the relationship was declared in. */
  readonly relsPart: string;
  /** The part the .rels file belongs to ('(package)' for _rels/.rels). */
  readonly ownerPart: string;
  readonly type: string | null;
  readonly target: string;
  readonly host: string | null;
}

/** ODF-specific details (OASIS OpenDocument 1.3). */
export interface OdfDetails {
  /** Value of the stored `mimetype` first entry, e.g. application/vnd.oasis.opendocument.text. */
  readonly mimetype: string | null;
  readonly generator: string | null;
  readonly title: string | null;
  readonly creator: string | null;
  readonly creationDate: string | null;
  /** The office:body content class (ODF 1.3 §4.2 office:text/spreadsheet/…). */
  readonly bodyKind: 'text' | 'spreadsheet' | 'presentation' | 'drawing' | 'image' | 'chart' | 'formula' | 'unknown';
  readonly styleCount: number | null;
  /** office:version attribute of the content.xml root element. */
  readonly version: string | null;
}

export interface OoxmlInspection {
  readonly kind: 'ooxml' | 'odf';
  /** Flavor derived from the part tree: word/ → document, xl/ → workbook, ppt/ → presentation. */
  readonly flavor: 'document' | 'workbook' | 'presentation' | 'drawing' | 'chart' | 'formula' | 'image' | 'master-document' | null;
  /** Stable label, e.g. 'ooxml-word-document' or 'odf-spreadsheet'. */
  readonly formatLabel: string;
  readonly partCount: number;
  readonly hasContentTypes: boolean;
  readonly hasRelsRoot: boolean;
  readonly hasCoreProps: boolean;
  readonly hasAppProps: boolean;
  readonly coreProps: OoxmlCoreProps;
  readonly appProps: OoxmlAppProps;
  /** Workbook only: number of xl/worksheets/sheetN.xml parts. */
  readonly sheetCount: number | null;
  /** Workbook only: sheet names from xl/workbook.xml (capped). */
  readonly sheetNames: readonly string[];
  /** Workbook only: <definedName> count in xl/workbook.xml. */
  readonly definedNamesCount: number | null;
  /** Presentation only: number of ppt/slides/slideN.xml parts. */
  readonly slideCount: number | null;
  /** Embedded OLE/package objects under word|xl|ppt/embeddings/ (capped list). */
  readonly embeddedObjects: readonly string[];
  /** Total media part count (word|xl|ppt/media/ or ODF Pictures/). */
  readonly mediaCount: number;
  /** Media census by file extension, e.g. { png: 3, jpeg: 1 }. */
  readonly mediaCensus: Readonly<Record<string, number>>;
  /** TargetMode="External" relationships (capped at 10) — SSRF-relevant. */
  readonly externalRelations: readonly ExternalRelation[];
  /** Distinct external target hosts (capped at 10). */
  readonly externalHosts: readonly string[];
  /** True when a vbaProject.bin part exists (macro-enabled document). */
  readonly hasVbaProject: boolean;
  /** Human-readable macro risk note when hasVbaProject is true. */
  readonly macroRisk: string | null;
  /** customXml/ part names (capped) — custom XML data parts. */
  readonly customXmlParts: readonly string[];
  /** ODF containers only; null for OOXML. */
  readonly odf: OdfDetails | null;
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------------------
// Shared entry-name helpers
// ---------------------------------------------------------------------------

function extensionOf(name: string): string | null {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return null; // no/hidden/empty extension
  return base.slice(dot + 1).toLowerCase();
}

function relsOwnerName(relsPath: string): string {
  // 'word/_rels/document.xml.rels' → 'word/document.xml'; '_rels/.rels' → '(package)'.
  const withoutRels = relsPath.replace(/(^|\/)_rels\//, '$1').replace(/\.rels$/, '');
  return withoutRels.length > 0 ? withoutRels : '(package)';
}

// ---------------------------------------------------------------------------
// External relationship collection (SSRF surface)
// ---------------------------------------------------------------------------

const MAX_RELS_PARTS = 64;
const MAX_EXTERNAL_RELATIONS = 10;

function collectExternalRelations(
  bytes: Uint8Array,
  entries: ReadonlyArray<ZipEntryView>,
  warnings: string[],
): { relations: ExternalRelation[]; hosts: string[] } {
  const relations: ExternalRelation[] = [];
  const hosts: string[] = [];
  let scanned = 0;
  for (const entry of entries) {
    if (entry.isDirectory || !entry.name.endsWith('.rels')) continue;
    if (scanned >= MAX_RELS_PARTS) {
      warnings.push(`relationship scan capped at ${MAX_RELS_PARTS} .rels parts`);
      break;
    }
    scanned += 1;
    const part = readPartText(bytes, entries, entry.name);
    if (part.status !== 'ok') continue;
    const ownerPart = relsOwnerName(entry.name);
    for (const tag of xmlTags(part.text, 'Relationship', 400)) {
      const mode = xmlAttr(tag, 'TargetMode');
      if (mode === null || mode.toLowerCase() !== 'external') continue;
      const target = xmlAttr(tag, 'Target');
      if (target === null || target.length === 0) continue;
      const host = hostOf(target);
      if (relations.length < MAX_EXTERNAL_RELATIONS) {
        relations.push({ relsPart: entry.name, ownerPart, type: xmlAttr(tag, 'Type'), target, host });
      }
      if (host !== null && !hosts.includes(host) && hosts.length < MAX_EXTERNAL_RELATIONS) hosts.push(host);
      if (relations.length >= MAX_EXTERNAL_RELATIONS) {
        warnings.push(`external relationship list capped at ${MAX_EXTERNAL_RELATIONS}`);
        break;
      }
    }
    if (relations.length >= MAX_EXTERNAL_RELATIONS) break;
  }
  return { relations, hosts };
}

// ---------------------------------------------------------------------------
// OOXML part-tree inspection (word/ | xl/ | ppt/)
// ---------------------------------------------------------------------------

const MAX_SHEET_NAMES = 64;
const MAX_EMBEDDED_OBJECTS = 20;
const MAX_CUSTOM_XML_PARTS = 8;
const SHEET_PART_PATTERN = /^xl\/worksheets\/sheet\d+\.xml$/i;
const SLIDE_PART_PATTERN = /^ppt\/slides\/slide\d+\.xml$/i;

function parseOoxmlContainer(
  bytes: Uint8Array,
  entries: ReadonlyArray<ZipEntryView>,
  byName: Map<string, ZipEntryView>,
  names: readonly string[],
  warnings: string[],
): OoxmlInspection {
  const hasContentTypes = byName.has('[Content_Types].xml');
  const hasRelsRoot = byName.has('_rels/.rels');
  const hasCoreProps = byName.has('docProps/core.xml');
  const hasAppProps = byName.has('docProps/app.xml');

  // ---- docProps/core.xml — dc:/cp:/dcterms: leaf elements ----------------
  const core: MutableCoreProps = { title: null, creator: null, lastModifiedBy: null, created: null, modified: null };
  if (hasCoreProps) {
    const part = readPartText(bytes, entries, 'docProps/core.xml');
    if (part.status === 'ok') {
      core.title = xmlElementText(part.text, 'dc:title');
      core.creator = xmlElementText(part.text, 'dc:creator');
      core.lastModifiedBy = xmlElementText(part.text, 'cp:lastModifiedBy');
      core.created = xmlElementText(part.text, 'dcterms:created');
      core.modified = xmlElementText(part.text, 'dcterms:modified');
      if (part.truncated) warnings.push('docProps/core.xml scanned as truncated prefix');
    } else {
      notePartIssue(warnings, 'docProps/core.xml', part);
    }
  }

  // ---- docProps/app.xml — extended properties ----------------------------
  const app: MutableAppProps = {
    application: null,
    appVersion: null,
    totalEditingMinutes: null,
    pages: null,
    words: null,
    characters: null,
    company: null,
  };
  if (hasAppProps) {
    const part = readPartText(bytes, entries, 'docProps/app.xml');
    if (part.status === 'ok') {
      app.application = xmlElementText(part.text, 'Application');
      app.appVersion = xmlElementText(part.text, 'AppVersion');
      app.company = xmlElementText(part.text, 'Company');
      const totalTime = xmlElementText(part.text, 'TotalTime');
      const pages = xmlElementText(part.text, 'Pages');
      const words = xmlElementText(part.text, 'Words');
      const characters = xmlElementText(part.text, 'Characters');
      app.totalEditingMinutes = totalTime === null ? null : parseIntSafe(totalTime);
      app.pages = pages === null ? null : parseIntSafe(pages);
      app.words = words === null ? null : parseIntSafe(words);
      app.characters = characters === null ? null : parseIntSafe(characters);
      if (part.truncated) warnings.push('docProps/app.xml scanned as truncated prefix');
    } else {
      notePartIssue(warnings, 'docProps/app.xml', part);
    }
  }

  // ---- Flavor from part-tree prefixes ------------------------------------
  let wordParts = 0;
  let xlParts = 0;
  let pptParts = 0;
  for (const name of names) {
    if (name.startsWith('word/')) wordParts += 1;
    else if (name.startsWith('xl/')) xlParts += 1;
    else if (name.startsWith('ppt/')) pptParts += 1;
  }
  const families = wordParts > 0 ? 1 : 0 + (xlParts > 0 ? 1 : 0) + (pptParts > 0 ? 1 : 0);
  if (families > 1) warnings.push('part tree mixes word/, xl/ and/or ppt/ prefixes — picking the dominant family');
  let flavor: OoxmlInspection['flavor'] = null;
  if (families === 1 || families > 1) {
    if (wordParts >= xlParts && wordParts >= pptParts && wordParts > 0) flavor = 'document';
    else if (xlParts >= pptParts && xlParts > 0) flavor = 'workbook';
    else if (pptParts > 0) flavor = 'presentation';
  }

  // ---- Workbook numbers: sheet parts + workbook.xml names + defined names -
  let sheetCount: number | null = null;
  const sheetNames: string[] = [];
  let definedNamesCount: number | null = null;
  if (xlParts > 0) {
    sheetCount = names.filter((n) => SHEET_PART_PATTERN.test(n)).length;
    const workbook = readPartText(bytes, entries, 'xl/workbook.xml');
    if (workbook.status === 'ok') {
      for (const tag of xmlTags(workbook.text, 'sheet', MAX_SHEET_NAMES)) {
        const sheetName = xmlAttr(tag, 'name');
        if (sheetName !== null && sheetNames.length < MAX_SHEET_NAMES) sheetNames.push(sheetName);
      }
      definedNamesCount = countTagOpenings(workbook.text, 'definedName');
      if (workbook.truncated) warnings.push('xl/workbook.xml scanned as truncated prefix');
    } else {
      notePartIssue(warnings, 'xl/workbook.xml', workbook);
    }
    if (sheetCount > 0 && sheetNames.length > 0 && sheetCount !== sheetNames.length) {
      warnings.push(
        `sheet part count (${sheetCount}) differs from workbook.xml <sheet> declarations (${sheetNames.length})`,
      );
    }
  }

  // ---- Presentation numbers: slide parts ---------------------------------
  let slideCount: number | null = null;
  if (pptParts > 0) slideCount = names.filter((n) => SLIDE_PART_PATTERN.test(n)).length;

  // ---- Embedded objects / media census / customXml ------------------------
  const embeddedObjects: string[] = [];
  const mediaCensus: Record<string, number> = {};
  let mediaCount = 0;
  const customXmlParts: string[] = [];
  let customXmlCount = 0;
  for (const name of names) {
    if (/^(word|xl|ppt)\/embeddings\//.test(name) && embeddedObjects.length < MAX_EMBEDDED_OBJECTS) {
      embeddedObjects.push(name);
    }
    if (/^(word|xl|ppt)\/media\/.+/.test(name)) {
      mediaCount += 1;
      const ext = extensionOf(name);
      if (ext !== null) mediaCensus[ext] = (mediaCensus[ext] ?? 0) + 1;
    }
    if (name.startsWith('customXml/')) {
      customXmlCount += 1;
      if (customXmlParts.length < MAX_CUSTOM_XML_PARTS) customXmlParts.push(name);
    }
  }
  if (customXmlCount > customXmlParts.length) {
    customXmlParts.push(`… +${customXmlCount - customXmlParts.length} more customXml parts`);
  }

  // ---- VBA macro presence (macro-enabled container note) ------------------
  const hasVbaProject = names.some((n) => /(^|\/)vbaProject\.bin$/i.test(n));
  const macroRisk = hasVbaProject
    ? 'vbaProject.bin present — macro-enabled document; VBA macros can execute arbitrary code on open (verify trust before extraction)'
    : null;

  // ---- External relationships (SSRF-relevant) -----------------------------
  const { relations, hosts } = collectExternalRelations(bytes, entries, warnings);

  const formatLabel =
    flavor === 'workbook'
      ? 'ooxml-xl-workbook'
      : flavor === 'presentation'
        ? 'ooxml-ppt-presentation'
        : flavor === 'document'
          ? 'ooxml-word-document'
          : 'ooxml-unknown';

  return {
    kind: 'ooxml',
    flavor,
    formatLabel,
    partCount: entries.length,
    hasContentTypes,
    hasRelsRoot,
    hasCoreProps,
    hasAppProps,
    coreProps: core,
    appProps: app,
    sheetCount,
    sheetNames,
    definedNamesCount,
    slideCount,
    embeddedObjects,
    mediaCount,
    mediaCensus,
    externalRelations: relations,
    externalHosts: hosts,
    hasVbaProject,
    macroRisk,
    customXmlParts,
    odf: null,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// ODF part inspection (mimetype + content.xml + meta.xml)
// ---------------------------------------------------------------------------

/** ODF 1.3 §4.2 content classes carried by the office:body child element. */
const ODF_BODY_ELEMENTS: ReadonlyArray<{ readonly element: string; readonly kind: OdfDetails['bodyKind'] }> = [
  { element: '<office:text', kind: 'text' },
  { element: '<office:spreadsheet', kind: 'spreadsheet' },
  { element: '<office:presentation', kind: 'presentation' },
  { element: '<office:drawing', kind: 'drawing' },
  { element: '<office:image', kind: 'image' },
  { element: '<office:chart', kind: 'chart' },
  { element: '<office:formula', kind: 'formula' },
];

const ODF_FLAVOR_BY_BODY: Readonly<Record<OdfDetails['bodyKind'], OoxmlInspection['flavor']>> = {
  text: 'document',
  spreadsheet: 'workbook',
  presentation: 'presentation',
  drawing: 'drawing',
  image: 'image',
  chart: 'chart',
  formula: 'formula',
  unknown: null,
};

/** Mutable builder shapes (house pattern: build mutable, expose readonly). */
interface MutableCoreProps {
  title: string | null;
  creator: string | null;
  lastModifiedBy: string | null;
  created: string | null;
  modified: string | null;
}

interface MutableAppProps {
  application: string | null;
  appVersion: string | null;
  totalEditingMinutes: number | null;
  pages: number | null;
  words: number | null;
  characters: number | null;
  company: string | null;
}

interface MutableOdfDetails {
  mimetype: string | null;
  generator: string | null;
  title: string | null;
  creator: string | null;
  creationDate: string | null;
  bodyKind: OdfDetails['bodyKind'];
  styleCount: number | null;
  version: string | null;
}

function odfFlavorFromMimetype(mimetype: string): OoxmlInspection['flavor'] {
  if (mimetype.endsWith('.text') || mimetype.endsWith('.text-master')) return mimetype.endsWith('.text-master') ? 'master-document' : 'document';
  if (mimetype.endsWith('.spreadsheet')) return 'workbook';
  if (mimetype.endsWith('.presentation')) return 'presentation';
  if (mimetype.endsWith('.drawing')) return 'drawing';
  if (mimetype.endsWith('.chart')) return 'chart';
  if (mimetype.endsWith('.formula')) return 'formula';
  if (mimetype.endsWith('.image')) return 'image';
  return null;
}

function parseOdfContainer(
  bytes: Uint8Array,
  entries: ReadonlyArray<ZipEntryView>,
  names: readonly string[],
  mimetypeValue: string | null,
  warnings: string[],
): OoxmlInspection {
  // ---- meta.xml — generator, identity, creation date ----------------------
  const details: MutableOdfDetails = {
    mimetype: mimetypeValue,
    generator: null,
    title: null,
    creator: null,
    creationDate: null,
    bodyKind: 'unknown',
    styleCount: null,
    version: null,
  };
  const meta = readPartText(bytes, entries, 'meta.xml');
  if (meta.status === 'ok') {
    details.generator = xmlElementText(meta.text, 'meta:generator');
    details.title = xmlElementText(meta.text, 'dc:title');
    details.creator = xmlElementText(meta.text, 'dc:creator');
    details.creationDate = xmlElementText(meta.text, 'meta:creation-date');
    if (meta.truncated) warnings.push('meta.xml scanned as truncated prefix');
  } else {
    notePartIssue(warnings, 'meta.xml', meta);
  }

  // ---- content.xml — body class, style census, version -------------------
  let sheetCount: number | null = null;
  let slideCount: number | null = null;
  const mediaCensus: Record<string, number> = {};
  let mediaCount = 0;
  const content = readPartText(bytes, entries, 'content.xml');
  if (content.status === 'ok') {
    // Body class: the earliest office:* content element inside office:body.
    let bestIndex = -1;
    for (const candidate of ODF_BODY_ELEMENTS) {
      const idx = content.text.indexOf(candidate.element);
      if (idx >= 0 && (bestIndex < 0 || idx < bestIndex)) {
        bestIndex = idx;
        details.bodyKind = candidate.kind;
      }
    }
    details.styleCount = countTagOpenings(content.text, 'style:style');
    const rootTags = xmlTags(content.text, 'office:document-content', 2);
    if (rootTags.length > 0) details.version = xmlAttr(rootTags[0] ?? '', 'office:version');
    // Content-class specific counts, mirroring the OOXML sheet/slide numbers.
    if (details.bodyKind === 'spreadsheet') sheetCount = countTagOpenings(content.text, 'table:table');
    if (details.bodyKind === 'presentation') slideCount = countTagOpenings(content.text, 'draw:page');
    if (content.truncated) warnings.push('content.xml scanned as truncated prefix — style/sheet/page counts cover the prefix only');
  } else {
    notePartIssue(warnings, 'content.xml', content);
  }

  // ---- ODF media live under Pictures/ (ODF 1.3 §22.2 package layout) ------
  for (const name of names) {
    if (name.startsWith('Pictures/')) {
      mediaCount += 1;
      const ext = extensionOf(name);
      if (ext !== null) mediaCensus[ext] = (mediaCensus[ext] ?? 0) + 1;
    }
  }

  // Spec note: ODF requires `mimetype` as the FIRST entry, stored uncompressed.
  const first = entries.length > 0 ? entries[0] : undefined;
  if (first !== undefined && first.name === 'mimetype' && first.method !== 0) {
    warnings.push('mimetype part is not STORED (method 0) — violates the ODF package layout recommendation');
  }

  const flavor = details.bodyKind !== 'unknown' ? ODF_FLAVOR_BY_BODY[details.bodyKind] ?? null : odfFlavorFromMimetype(mimetypeValue ?? '');
  const formatLabel =
    flavor === null
      ? 'odf-unknown'
      : `odf-${flavor === 'master-document' ? 'text-master' : flavor === 'image' ? 'image' : flavor}`;

  const { relations, hosts } = collectExternalRelations(bytes, entries, warnings);

  return {
    kind: 'odf',
    flavor,
    formatLabel,
    partCount: entries.length,
    hasContentTypes: false, // ODF has no [Content_Types].xml (that is OPC/OOXML)
    hasRelsRoot: false,
    hasCoreProps: false,
    hasAppProps: false,
    coreProps: { title: details.title, creator: details.creator, lastModifiedBy: null, created: details.creationDate, modified: null },
    appProps: {
      application: details.generator,
      appVersion: details.version,
      totalEditingMinutes: null,
      pages: null,
      words: null,
      characters: null,
      company: null,
    },
    sheetCount,
    sheetNames: [],
    definedNamesCount: null,
    slideCount,
    embeddedObjects: [],
    mediaCount,
    mediaCensus,
    externalRelations: relations,
    externalHosts: hosts,
    hasVbaProject: false,
    macroRisk: null,
    customXmlParts: [],
    odf: details,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// inspectOoxml — dispatcher over the ZIP container
// ---------------------------------------------------------------------------

/**
 * Deep-inspect a ZIP-based office document (OOXML or ODF). The container is
 * opened with the local central-directory reader; the family is decided from
 * marker parts — 'mimetype' + content.xml/meta.xml for ODF (OASIS ODF 1.3
 * §22.2), [Content_Types].xml or word//xl//ppt/ prefixes for OOXML (ECMA-376
 * Part 2 §10). Containers with neither marker set are rejected as
 * INVALID_INPUT. Partial part reads degrade to warnings, never to a throw.
 */
export function inspectOoxml(bytes: Uint8Array): Result<OoxmlInspection> {
  const zip = readZipEntries(bytes);
  if (!zip.ok) return zip;
  const entries = zip.value.entries;
  const warnings: string[] = [];
  if (zip.value.truncated) {
    warnings.push(`central directory listing truncated at ${MAX_PARSED_ZIP_ENTRIES} entries — part census is partial`);
  }

  const byName = new Map<string, ZipEntryView>();
  for (const entry of entries) {
    if (!byName.has(entry.name)) byName.set(entry.name, entry);
  }
  const names = entries.map((e) => e.name);

  // ---- Family detection ----------------------------------------------------
  let mimetypeValue: string | null = null;
  const mimetypeEntry = byName.get('mimetype');
  if (mimetypeEntry !== undefined) {
    const part = readPartText(bytes, entries, 'mimetype');
    if (part.status === 'ok') {
      const value = part.text.trim();
      if (value.startsWith('application/vnd.oasis.opendocument') || value.startsWith('application/vnd.sun.xml.')) {
        mimetypeValue = value;
      }
    }
  }
  const isOoxml = byName.has('[Content_Types].xml');
  const hasOoxmlTree = names.some((n) => n.startsWith('word/') || n.startsWith('xl/') || n.startsWith('ppt/'));
  const hasOdfTree = byName.has('content.xml') || byName.has('meta.xml');

  if (mimetypeValue === null && !isOoxml && !hasOoxmlTree && !hasOdfTree) {
    return err(
      Errors.invalidInput(
        'ZIP container has no OOXML/ODF marker parts (no [Content_Types].xml, word|xl|ppt tree, mimetype or content.xml)',
      ),
    );
  }

  // An ODF mimetype wins; a bare content.xml tree without OOXML markers is
  // also ODF (writer omitted the mimetype part). Everything else is OOXML.
  if (mimetypeValue !== null || (hasOdfTree && !isOoxml && !hasOoxmlTree)) {
    return ok(parseOdfContainer(bytes, entries, names, mimetypeValue, warnings));
  }
  return ok(parseOoxmlContainer(bytes, entries, byName, names, warnings));
}

// ---------------------------------------------------------------------------
// EPUB contracts + inspection (OCF 3.0 §3, OPF 2.0/3.0)
// ---------------------------------------------------------------------------

export interface EpubInspection {
  /** <package version="…"> — '2.0' or '3.0' in practice. */
  readonly version: string | null;
  /** Zip path of the OPF rootfile from META-INF/container.xml. */
  readonly rootfilePath: string | null;
  readonly title: string | null;
  readonly creator: string | null;
  readonly language: string | null;
  readonly date: string | null;
  /** Number of <itemref> elements in the spine. */
  readonly spineItemCount: number | null;
  readonly manifestItemCount: number;
  /** Manifest census by media-type, e.g. { 'application/xhtml+xml': 12, 'image/jpeg': 3 }. */
  readonly manifestCensus: Readonly<Record<string, number>>;
  /** Zip path of the cover image (properties="cover-image", or EPUB2 <meta name="cover">). */
  readonly coverPath: string | null;
  readonly tocKind: 'nav' | 'ncx' | 'both' | 'none';
  readonly navPath: string | null;
  readonly ncxPath: string | null;
  readonly warnings: readonly string[];
}

/**
 * Resolve an OPF-relative href to a zip part path ('images/c1.png' against
 * 'OEBPS/content.opf' → 'OEBPS/images/c1.png'), normalizing '.' and '..'.
 */
function resolveZipPath(basePath: string, relative: string): string {
  const dir = basePath.includes('/') ? basePath.slice(0, basePath.lastIndexOf('/')) : '';
  const combined = dir.length > 0 ? `${dir}/${relative}` : relative;
  const segments: string[] = [];
  for (const segment of combined.split('/')) {
    if (segment.length === 0 || segment === '.') continue;
    if (segment === '..') {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join('/');
}

/**
 * Deep-inspect an EPUB (OCF container). The chain is exactly the one the
 * spec mandates: META-INF/container.xml → <rootfile full-path=…> → OPF →
 * dc: metadata, spine itemrefs, manifest media-type census, cover detection
 * (EPUB3 properties="cover-image" with the EPUB2 <meta name="cover">
 * fallback) and TOC presence (EPUB3 nav document / EPUB2-3 NCX). A missing
 * or unreadable OPF degrades to warnings; a missing container.xml with no
 * application/epub+zip mimetype is rejected as INVALID_INPUT.
 */
export function inspectEpub(bytes: Uint8Array): Result<EpubInspection> {
  const zip = readZipEntries(bytes);
  if (!zip.ok) return zip;
  const entries = zip.value.entries;
  const warnings: string[] = [];
  if (zip.value.truncated) warnings.push(`central directory listing truncated at ${MAX_PARSED_ZIP_ENTRIES} entries`);

  const names = entries.map((e) => e.name);

  // ---- mimetype (OCF 3.0 §3.3: 'application/epub+zip', stored, first) -----
  const mimetype = readPartText(bytes, entries, 'mimetype');
  const isEpubMimetype = mimetype.status === 'ok' && mimetype.text.trim() === 'application/epub+zip';
  if (mimetype.status === 'ok' && !isEpubMimetype) {
    warnings.push(`mimetype part is '${clipText(mimetype.text.trim(), 40)}' — expected 'application/epub+zip' (OCF 3.0 §3.3)`);
  } else if (mimetype.status === 'missing' || mimetype.status === 'corrupt' || mimetype.status === 'unsupported' || mimetype.status === 'oversize') {
    warnings.push('mimetype part missing — container does not follow the OCF mimetype recommendation');
  }

  // ---- META-INF/container.xml → rootfile ----------------------------------
  const container = readPartText(bytes, entries, 'META-INF/container.xml');
  if (container.status !== 'ok' && !isEpubMimetype) {
    return err(
      Errors.invalidInput('no readable META-INF/container.xml and no application/epub+zip mimetype — not an EPUB (OCF 3.0 §3.4)'),
    );
  }
  let rootfilePath: string | null = null;
  if (container.status === 'ok') {
    const rootfiles = xmlTags(container.text, 'rootfile', 8);
    // Prefer the oebps-package+xml rootfile when several are declared.
    let chosen: string | null = null;
    for (const tag of rootfiles) {
      const mediaType = xmlAttr(tag, 'media-type');
      if (mediaType === 'application/oebps-package+xml') {
        chosen = xmlAttr(tag, 'full-path');
        break;
      }
      if (chosen === null) chosen = xmlAttr(tag, 'full-path');
    }
    rootfilePath = chosen;
  } else if (container.status !== 'missing') {
    notePartIssue(warnings, 'META-INF/container.xml', container);
  }
  if (rootfilePath === null && container.status === 'ok') {
    warnings.push('container.xml declares no rootfile — falling back to any *.opf part');
  }
  if (rootfilePath === null) {
    // Fallback: single .opf part anywhere in the package.
    const opfPart = names.find((n) => n.toLowerCase().endsWith('.opf'));
    if (opfPart !== undefined) rootfilePath = opfPart;
  }

  const empty: EpubInspection = {
    version: null,
    rootfilePath,
    title: null,
    creator: null,
    language: null,
    date: null,
    spineItemCount: null,
    manifestItemCount: 0,
    manifestCensus: {},
    coverPath: null,
    tocKind: 'none',
    navPath: null,
    ncxPath: null,
    warnings,
  };
  if (rootfilePath === null) {
    warnings.push('no OPF rootfile located — metadata unavailable');
    return ok(empty);
  }

  // ---- OPF ------------------------------------------------------------------
  const opf = readPartText(bytes, entries, rootfilePath);
  if (opf.status !== 'ok') {
    notePartIssue(warnings, rootfilePath, opf);
    return ok(empty);
  }
  if (opf.truncated) warnings.push(`${rootfilePath} scanned as truncated prefix`);

  const packageTags = xmlTags(opf.text, 'package', 2);
  const version = packageTags.length > 0 ? xmlAttr(packageTags[0] ?? '', 'version') : null;

  const title = xmlElementText(opf.text, 'dc:title');
  const creator = xmlElementText(opf.text, 'dc:creator');
  const language = xmlElementText(opf.text, 'dc:language');
  const date = xmlElementText(opf.text, 'dc:date');

  const spineItemCount = countTagOpenings(opf.text, 'itemref');

  // ---- Manifest census + cover + TOC --------------------------------------
  const manifestCensus: Record<string, number> = {};
  let manifestItemCount = 0;
  let coverHref: string | null = null;
  let navHref: string | null = null;
  let ncxHref: string | null = null;
  const itemTags = xmlTags(opf.text, 'item', 2000);
  for (const tag of itemTags) {
    manifestItemCount += 1;
    const mediaType = xmlAttr(tag, 'media-type');
    if (mediaType !== null) manifestCensus[mediaType] = (manifestCensus[mediaType] ?? 0) + 1;
    const properties = (xmlAttr(tag, 'properties') ?? '').split(/\s+/);
    const href = xmlAttr(tag, 'href');
    if (href === null) continue;
    if (properties.includes('cover-image') && coverHref === null) coverHref = href;
    if (properties.includes('nav') && navHref === null) navHref = href;
    if (mediaType === 'application/x-dtbncx+xml' && ncxHref === null) ncxHref = href;
  }

  // EPUB2 cover fallback: <meta name="cover" content="cover-id"/> → item id.
  if (coverHref === null) {
    for (const tag of xmlTags(opf.text, 'meta', 200)) {
      if (xmlAttr(tag, 'name') === 'cover') {
        const coverId = xmlAttr(tag, 'content');
        if (coverId === null) break;
        for (const itemTag of itemTags) {
          if (xmlAttr(itemTag, 'id') === coverId) {
            coverHref = xmlAttr(itemTag, 'href');
            break;
          }
        }
        break;
      }
    }
  }

  // Spine toc attribute points at the NCX id when no media-type match found.
  if (ncxHref === null) {
    for (const tag of xmlTags(opf.text, 'spine', 4)) {
      const tocId = xmlAttr(tag, 'toc');
      if (tocId === null) continue;
      for (const itemTag of itemTags) {
        if (xmlAttr(itemTag, 'id') === tocId) {
          ncxHref = xmlAttr(itemTag, 'href');
          break;
        }
      }
    }
  }

  const coverPath = coverHref !== null ? resolveZipPath(rootfilePath, coverHref) : null;
  const navPath = navHref !== null ? resolveZipPath(rootfilePath, navHref) : null;
  const ncxPath = ncxHref !== null ? resolveZipPath(rootfilePath, ncxHref) : null;
  const tocKind: EpubInspection['tocKind'] =
    navPath !== null && ncxPath !== null ? 'both' : navPath !== null ? 'nav' : ncxPath !== null ? 'ncx' : 'none';
  if (tocKind === 'none') {
    warnings.push('neither a nav document nor an NCX toc was found in the manifest');
  }

  return ok({
    version,
    rootfilePath,
    title,
    creator,
    language,
    date,
    spineItemCount,
    manifestItemCount,
    manifestCensus,
    coverPath,
    tocKind,
    navPath,
    ncxPath,
    warnings,
  });
}

/** Clip text for warning messages (keeps noise bounded). */
function clipText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
