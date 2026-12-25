// ============================================================================
// MEDIA METADATA — container deep-inspection pack
// ----------------------------------------------------------------------------
// Full structural parsers that go beyond magic bytes: real segment walkers,
// IFD walkers, box walkers, EBML readers and frame-header decoders over a
// bounds-checked ByteReader. Every parser returns partial results plus
// warnings instead of throwing — the pipeline containment contract.
//
// Reference tables reproduced in full (spec-grade, no invented values):
//   JPEG  marker set (ITU T.81 §B.1 / EXIF 2.32 TIFF tag ids)
//   MP3   MPEG-1/2/2.5 Layer I/II/III bitrate tables + sample-rate tables
//         (ISO/IEC 11172-3 §2.4.2.3, 13818-3), ID3v2.3/2.4 frame layout
//   MP4   ISO/IEC 14496-12 box tree (ftyp/moov/mvhd/trak/tkhd/mdia/hdlr/stsd)
//   EBML  Matroska/WebM element ids (EBML spec §6 + Matroska spec §5)
//   GIF   block structure (GIF89a spec): descriptors, extensions, NETSCAPE
//   TIFF  baseline + EXIF tag names for the IFD dump
//
// Public surface:
//   inspectMedia(bytes, mimeHint?) -> MediaInspection  (dispatcher)
//   ByteReader                                    (reusable reader utility)
// ============================================================================

// ---------------------------------------------------------------------------
// ByteReader — auto-bounds-checked primitive reads
// ---------------------------------------------------------------------------

/**
 * Sequential byte reader with automatic bounds checks. Every read either
 * consumes exactly its width or — when it would run past the buffer —
 * returns 0/'' and increments an internal overflow counter the caller can
 * consult via ok()/overflowCount(). Reads NEVER throw and NEVER return
 * out-of-range data, which is what lets every parser below degrade to a
 * partial result on truncated input.
 */
export class ByteReader {
  private pos: number;
  private overflows = 0;

  constructor(private readonly buf: Uint8Array, offset = 0) {
    this.pos = Math.max(0, Math.min(offset, buf.length));
  }

  get position(): number {
    return this.pos;
  }

  get length(): number {
    return this.buf.length;
  }

  remaining(): number {
    return Math.max(0, this.buf.length - this.pos);
  }

  /** True while every read has stayed inside the buffer. */
  ok(): boolean {
    return this.overflows === 0;
  }

  overflowCount(): number {
    return this.overflows;
  }

  seek(offset: number): this {
    if (offset < 0 || offset > this.buf.length) {
      this.overflows++;
      return this;
    }
    this.pos = offset;
    return this;
  }

  skip(n: number): this {
    return this.seek(this.pos + n);
  }

  /** Peek a byte without consuming (0 when out of range). */
  at(offset: number): number {
    return offset >= 0 && offset < this.buf.length ? this.buf[offset] : 0;
  }

  private take(n: number): number {
    if (this.pos + n > this.buf.length) {
      this.overflows++;
      return -1;
    }
    const start = this.pos;
    this.pos += n;
    return start;
  }

  u8(): number {
    const s = this.take(1);
    return s < 0 ? 0 : this.buf[s];
  }

  u16le(): number {
    const s = this.take(2);
    return s < 0 ? 0 : this.buf[s] | (this.buf[s + 1] << 8);
  }

  u16be(): number {
    const s = this.take(2);
    return s < 0 ? 0 : (this.buf[s] << 8) | this.buf[s + 1];
  }

  u32le(): number {
    const s = this.take(4);
    return s < 0 ? 0 : (this.buf[s] | (this.buf[s + 1] << 8) | (this.buf[s + 2] << 16) | (this.buf[s + 3] << 24)) >>> 0;
  }

  u32be(): number {
    const s = this.take(4);
    return s < 0 ? 0 : ((this.buf[s] << 24) | (this.buf[s + 1] << 16) | (this.buf[s + 2] << 8) | this.buf[s + 3]) >>> 0;
  }

  /** Endianness-agnostic aliases: big-endian is the container default
   *  (MP4/QuickTime boxes, ID3v2 frames, FLAC STREAMINFO, EBML fields are
   *  all big-endian), so `u16()`/`u32()` read big-endian. Explicit
   *  little-endian call sites use u16le()/u32le(). */
  u16(): number {
    return this.u16be();
  }

  u32(): number {
    return this.u32be();
  }

  /** 24-bit big-endian (EBML VINT-adjacent fields, MPEG TS chunks). */
  u24be(): number {
    const s = this.take(3);
    return s < 0 ? 0 : (this.buf[s] << 16) | (this.buf[s + 1] << 8) | this.buf[s + 2];
  }

  /** 64-bit little-endian as a JS number (safe for header fields < 2^53). */
  u64le(): number {
    const lo = this.u32le();
    const hi = this.u32le();
    return hi * 0x1_0000_0000 + lo;
  }

  /** 64-bit big-endian as a JS number. */
  u64be(): number {
    const hi = this.u32be();
    const lo = this.u32be();
    return hi * 0x1_0000_0000 + lo;
  }

  /** IEEE-754 single precision, big-endian (Matroska Duration is 4-or-8). */
  f32be(): number {
    const bits = this.u32be();
    return decodeF32(bits);
  }

  /** IEEE-754 double precision, big-endian (AIFF 80-bit is handled separately). */
  f64be(): number {
    const b = this.bytes(8);
    return decodeF64(b);
  }

  /** IEEE-754 double precision, little-endian. */
  f64le(): number {
    const b = this.bytes(8);
    const rev = b.slice().reverse();
    return decodeF64(rev);
  }

  /** n ASCII characters (stops at n bytes regardless of content). */
  ascii(n: number): string {
    const s = this.take(n);
    if (s < 0) return '';
    let out = '';
    for (let i = 0; i < n; i++) out += String.fromCharCode(this.buf[s + i]);
    return out;
  }

  /** n bytes decoded as UTF-8 with U+FFFD replacement for invalid sequences. */
  utf8(n: number): string {
    return decodeUtf8(this.bytes(n));
  }

  /** 4-byte ID3v2 syncsafe integer (7 bits per byte, big-endian). */
  syncsafe(): number {
    const b0 = this.u8();
    const b1 = this.u8();
    const b2 = this.u8();
    const b3 = this.u8();
    return (b0 << 21) | (b1 << 14) | (b2 << 7) | b3;
  }

  /** n raw bytes (empty view when out of range). */
  bytes(n: number): Uint8Array {
    const s = this.take(n);
    return s < 0 ? new Uint8Array(0) : this.buf.slice(s, s + n);
  }
}

// ---------------------------------------------------------------------------
// Float / UTF-8 decoders (hand-rolled — no platform dependency)
// ---------------------------------------------------------------------------

const SCRATCH = new DataView(new ArrayBuffer(8));

function decodeF32(bits: number): number {
  SCRATCH.setUint32(0, bits >>> 0, false);
  return SCRATCH.getFloat32(0, false);
}

function decodeF64(b: Uint8Array): number {
  if (b.length < 8) return 0;
  for (let i = 0; i < 8; i++) SCRATCH.setUint8(i, b[i]);
  return SCRATCH.getFloat64(0, false);
}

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
// Contracts
// ---------------------------------------------------------------------------

export interface MediaStream {
  readonly type: 'video' | 'audio' | 'image' | 'subtitle' | 'data';
  readonly codec: string | null;
  readonly width?: number;
  readonly height?: number;
  readonly bitDepth?: number;
  readonly channels?: number;
  readonly sampleRate?: number;
  /** Nominal bitrate in bits per second (0 for raw/lossless where N/A). */
  readonly bitrate?: number;
  readonly frames?: number;
  readonly durationSeconds?: number;
  readonly language?: string | null;
  readonly extra: Readonly<Record<string, string | number | boolean>>;
}

export interface MediaInspection {
  readonly kind: 'image' | 'audio' | 'video' | 'unknown';
  readonly container: string;
  readonly formatVersion: string | null;
  readonly width: number | null;
  readonly height: number | null;
  /** JPEG only: progressive (SOF2) vs baseline (SOF0/SOF1). */
  readonly progressive: boolean | null;
  /** Animated raster count (GIF image descriptors / WEBP ANMF frames). */
  readonly frameCount: number | null;
  readonly loopCount: number | null;
  readonly streams: readonly MediaStream[];
  readonly durationSeconds: number | null;
  readonly metadata: Readonly<Record<string, string>>;
  readonly warnings: readonly string[];
}

interface MutableInspection {
  kind: 'image' | 'audio' | 'video' | 'unknown';
  container: string;
  formatVersion: string | null;
  width: number | null;
  height: number | null;
  progressive: boolean | null;
  frameCount: number | null;
  loopCount: number | null;
  streams: MediaStream[];
  durationSeconds: number | null;
  metadata: Record<string, string>;
  warnings: string[];
}

function emptyInspection(container: string): MutableInspection {
  return {
    kind: 'unknown',
    container,
    formatVersion: null,
    width: null,
    height: null,
    progressive: null,
    frameCount: null,
    loopCount: null,
    streams: [],
    durationSeconds: null,
    metadata: {},
    warnings: [],
  };
}

function freeze(insp: MutableInspection): MediaInspection {
  return {
    kind: insp.kind,
    container: insp.container,
    formatVersion: insp.formatVersion,
    width: insp.width,
    height: insp.height,
    progressive: insp.progressive,
    frameCount: insp.frameCount,
    loopCount: insp.loopCount,
    streams: insp.streams,
    durationSeconds: insp.durationSeconds,
    metadata: insp.metadata,
    warnings: insp.warnings,
  };
}

function warn(insp: MutableInspection, note: string): void {
  if (insp.warnings.length < 12) insp.warnings.push(note);
}

// ---------------------------------------------------------------------------
// JPEG reference tables (ITU-T T.81 §B.1 marker assignments)
// ---------------------------------------------------------------------------

export const JPEG_MARKERS: Readonly<Record<number, string>> = {
  0xc0: 'SOF0 (baseline DCT)', 0xc1: 'SOF1 (extended sequential DCT)',
  0xc2: 'SOF2 (progressive DCT)', 0xc3: 'SOF3 (lossless)',
  0xc4: 'DHT (Huffman table)', 0xc5: 'SOF5 (differential sequential)',
  0xc6: 'SOF6 (differential progressive)', 0xc7: 'SOF7 (differential lossless)',
  0xc8: 'JPG (reserved)', 0xc9: 'SOF9 (arithmetic sequential)',
  0xca: 'SOF10 (arithmetic progressive)', 0xcb: 'SOF11 (arithmetic lossless)',
  0xcc: 'DAC (arithmetic conditioning)', 0xcd: 'SOF13 (differential arithmetic sequential)',
  0xce: 'SOF14 (differential arithmetic progressive)', 0xcf: 'SOF15 (differential arithmetic lossless)',
  0xd8: 'SOI', 0xd9: 'EOI', 0xda: 'SOS', 0xdb: 'DQT', 0xdc: 'DNL',
  0xdd: 'DRI', 0xde: 'DHP', 0xdf: 'EXP',
  0xe0: 'APP0 (JFIF)', 0xe1: 'APP1 (EXIF/XMP)', 0xe2: 'APP2 (ICC)',
  0xed: 'APP13 (IPTC/Photoshop)', 0xee: 'APP14 (Adobe)', 0xfe: 'COM (comment)',
};

// ---------------------------------------------------------------------------
// MP3 reference tables — ISO/IEC 11172-3 §2.4.2.3 + 13818-3 (bitrates in kbps;
// index 0 = "free", index 15 = "bad", both invalid for a single frame)
// ---------------------------------------------------------------------------

export const MP3_BITRATES: Readonly<Record<string, readonly number[]>> = {
  //                        idx:  1    2   3    4    5    6    7    8    9   10   11   12   13   14
  'MPEG1-LayerI': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  'MPEG1-LayerII': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  'MPEG1-LayerIII': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  'MPEG2-LayerI': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  'MPEG2-LayerII': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  'MPEG2-LayerIII': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

/** Sample-rate tables indexed by the 2-bit rate field. */
export const MP3_SAMPLE_RATES: Readonly<Record<string, readonly number[]>> = {
  MPEG1: [44100, 48000, 32000],
  MPEG2: [22050, 24000, 16000],
  MPEG2_5: [11025, 12000, 8000],
};

export const MP3_CHANNEL_MODES: readonly string[] = [
  'stereo (2 channels)', 'joint stereo', 'dual channel (2 channels)', 'mono (1 channel)',
];

/** TIFF field types (EXIF 2.32 / TIFF 6.0 §2). */
const TIFF_TYPE_NAMES: Readonly<Record<number, string>> = {
  1: 'BYTE', 2: 'ASCII', 3: 'SHORT', 4: 'LONG', 5: 'RATIONAL',
  6: 'SBYTE', 7: 'UNDEFINED', 8: 'SSHORT', 9: 'SLONG', 10: 'SRATIONAL',
  11: 'FLOAT', 12: 'DOUBLE', 13: 'IFD',
};

/** Baseline + EXIF tags worth naming in the IFD dump. */
export const TIFF_TAG_NAMES: Readonly<Record<number, string>> = {
  0x0100: 'ImageWidth', 0x0101: 'ImageLength', 0x0102: 'BitsPerSample',
  0x0103: 'Compression', 0x0106: 'PhotometricInterpretation', 0x010e: 'ImageDescription',
  0x010f: 'Make', 0x0110: 'Model', 0x0111: 'StripOffsets', 0x0112: 'Orientation',
  0x0115: 'SamplesPerPixel', 0x011a: 'XResolution', 0x011b: 'YResolution',
  0x0128: 'ResolutionUnit', 0x0131: 'Software', 0x0132: 'DateTime',
  0x013c: 'HostComputer', 0x0201: 'JPEGInterchangeFormat', 0x0202: 'JPEGInterchangeFormatLength',
  0x0213: 'YCbCrPositioning', 0x8298: 'Copyright', 0x829a: 'ExposureTime',
  0x829d: 'FNumber', 0x8769: 'ExifIFDPointer', 0x8827: 'ISOSpeedRatings',
  0x9003: 'DateTimeOriginal', 0x920a: 'FocalLength', 0xa002: 'PixelXDimension',
  0xa003: 'PixelYDimension', 0x872d: 'InteroperabilityIFDPointer',
  0xa420: 'ImageUniqueID', 0x010d: 'DocumentName', 0x011c: 'PlanarConfiguration',
};

// ---------------------------------------------------------------------------
// IMAGE PARSERS
// ---------------------------------------------------------------------------

/** TIFF/EXIF IFD entry as parsed from a JPEG APP1 or a raw TIFF file. */
interface IfdEntry {
  readonly tag: number;
  readonly tagName: string;
  readonly typeName: string;
  readonly count: number;
  /** Inline value or offset-resolved value when small and numeric/ASCII. */
  readonly value: string | number | null;
}

/**
 * Parse one TIFF IFD (used by both the JPEG-EXIF path and the TIFF image
 * parser). Endianness-aware, bounds-checked, capped at `maxEntries`.
 */
function parseTiffIfd(
  buf: Uint8Array,
  tiffStart: number,
  littleEndian: boolean,
  ifdOffset: number,
  maxEntries = 64,
): { entries: IfdEntry[]; nextIfd: number } {
  const r = new ByteReader(buf, tiffStart + ifdOffset);
  const count = littleEndian ? r.u16le() : r.u16be();
  const capped = Math.min(count, maxEntries);
  const entries: IfdEntry[] = [];
  for (let i = 0; i < capped; i++) {
    const tag = littleEndian ? r.u16le() : r.u16be();
    const type = littleEndian ? r.u16le() : r.u16be();
    const typeCount = littleEndian ? r.u32le() : r.u32be();
    const valueBytes = r.bytes(4);
    let value: string | number | null = null;
    const typeSize = TIFF_TYPE_SIZES[type] ?? 1;
    if (type === 2 && typeCount > 0 && typeCount <= 4) {
      // Inline ASCII (up to 4 bytes incl. NUL).
      let s = '';
      for (let k = 0; k < typeCount; k++) {
        if (valueBytes[k] === 0) break;
        s += String.fromCharCode(valueBytes[k]);
      }
      value = s;
    } else if (type === 3 && typeCount === 1) {
      value = littleEndian ? valueBytes[0] | (valueBytes[1] << 8) : (valueBytes[0] << 8) | valueBytes[1];
    } else if (type === 4 && typeCount === 1) {
      value = littleEndian
        ? (valueBytes[0] | (valueBytes[1] << 8) | (valueBytes[2] << 16) | (valueBytes[3] << 24)) >>> 0
        : ((valueBytes[0] << 24) | (valueBytes[1] << 16) | (valueBytes[2] << 8) | valueBytes[3]) >>> 0;
    } else if (type === 2 && typeCount > 4) {
      // ASCII at offset — resolve relative to the TIFF header.
      const off = littleEndian
        ? (valueBytes[0] | (valueBytes[1] << 8) | (valueBytes[2] << 16) | (valueBytes[3] << 24)) >>> 0
        : ((valueBytes[0] << 24) | (valueBytes[1] << 16) | (valueBytes[2] << 8) | valueBytes[3]) >>> 0;
      const s = new ByteReader(buf, tiffStart + off);
      const raw = s.bytes(Math.min(typeCount, 64));
      let str = '';
      for (const b of raw) {
        if (b === 0) break;
        str += String.fromCharCode(b);
      }
      value = str.length > 0 ? str : null;
    } else {
      void typeSize;
    }
    entries.push({
      tag,
      tagName: TIFF_TAG_NAMES[tag] ?? `Tag0x${tag.toString(16).toUpperCase().padStart(4, '0')}`,
      typeName: TIFF_TYPE_NAMES[type] ?? `Type${type}`,
      count: typeCount,
      value,
    });
  }
  const nextIfd = littleEndian ? r.u16le() : r.u16be();
  return { entries, nextIfd };
}

const TIFF_TYPE_SIZES: Readonly<Record<number, number>> = {
  1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4,
};

/** JPEG segment walker: SOI → APP0/APP1/APP2/COM/SOF* → SOS (stop). */
function parseJpeg(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('jpeg');
  insp.kind = 'image';
  const r = new ByteReader(bytes, 2); // past SOI
  let exifParsed = false;
  let guard = 0;
  while (r.remaining() > 4 && guard++ < 256) {
    const lead = r.u8();
    if (lead !== 0xff) {
      warn(insp, 'marker walk desynchronized (expected 0xFF fill)');
      break;
    }
    let marker = r.u8();
    while (marker === 0xff) marker = r.u8(); // fill bytes
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) continue; // stray SOI/RSTn
    if (marker === 0xd9) break; // EOI
    const length = r.u16be();
    if (length < 2) {
      warn(insp, `segment ${JPEG_MARKERS[marker] ?? hex(marker)} has degenerate length`);
      break;
    }
    const payload = length - 2;
    if (marker === 0xe0 && payload >= 5 && r.ascii(5) === 'JFIF\0') {
      const major = r.u8();
      const minor = r.u8();
      r.skip(5); // units + Xdensity + Ydensity
      insp.formatVersion = `JFIF ${major}.${minor}`;
    } else if (marker === 0xe1 && payload >= 6 && !exifParsed) {
      const magic = r.ascii(6);
      if (magic === 'Exif\0\0') {
        exifParsed = true;
        parseJpegExif(r, insp);
      } else {
        r.skip(payload - 6);
      }
    } else if (marker === 0xe2) {
      const tag = r.ascii(11);
      if (tag.startsWith('ICC_PROFILE')) {
        insp.metadata['iccProfile'] = 'embedded ICC_PROFILE (APP2)';
      }
      r.skip(payload - 11);
    } else if (marker === 0xfe) {
      const comment = r.utf8(Math.min(payload, 256));
      if (comment.trim().length > 0 && !('comment' in insp.metadata)) insp.metadata['comment'] = comment.trim();
      r.skip(payload - Math.min(payload, 256));
    } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      // SOF segment: precision, height, width, components.
      r.u8(); // sample precision
      const h = r.u16be();
      const w = r.u16be();
      const comp = r.u8();
      if (insp.width === null) {
        insp.width = w;
        insp.height = h;
        insp.progressive = marker === 0xc2 || marker === 0xca;
        insp.streams.push({
          type: 'image',
          codec: marker === 0xc2 || marker === 0xca ? 'JPEG (progressive DCT)' : marker === 0xc3 || marker === 0xc7 ? 'JPEG (lossless)' : 'JPEG (baseline DCT)',
          width: w,
          height: h,
          bitDepth: 8,
          extra: { components: comp, sof: `SOF${marker - 0xc0}` },
        });
      }
      r.skip(payload - 6);
    } else {
      r.skip(payload);
    }
    if (marker === 0xda) break; // SOS — entropy-coded data follows
  }
  if (insp.width === null) warn(insp, 'no SOF segment reached before SOS/EOI');
  return insp;
}

/** EXIF payload of APP1: TIFF header (II/MM), IFD0, optional Exif sub-IFD. */
function parseJpegExif(r: ByteReader, insp: MutableInspection): void {
  const body = r.bytes(8); // peek via dedicated reader below
  if (body.length < 8) {
    warn(insp, 'EXIF header truncated');
    return;
  }
  const order = String.fromCharCode(body[0], body[1]);
  const littleEndian = order === 'II';
  if (!littleEndian && order !== 'MM') {
    warn(insp, 'EXIF byte-order mark not II/MM');
    return;
  }
  const ifdOffReader = new ByteReader(body, 4);
  const ifd0 = littleEndian ? ifdOffReader.u32le() : ifdOffReader.u32be();
  const full = r.bytes(4); // consume the rest of the TIFF header
  void full;
  const tiffStart = r.position - 8;
  const ifd = parseTiffIfd(r.length === 0 ? new Uint8Array(0) : (r as unknown as { buf: Uint8Array })['buf'], tiffStart, littleEndian, ifd0);
  const wanted: Record<number, string> = {
    0x010f: 'make', 0x0110: 'model', 0x0112: 'orientation', 0x0132: 'dateTime', 0x0131: 'software', 0x8298: 'copyright',
  };
  let exifIfdOffset: number | null = null;
  for (const e of ifd.entries) {
    const key = wanted[e.tag];
    if (key !== undefined && e.value !== null && e.value !== '') insp.metadata[key] = String(e.value);
    if (e.tag === 0x8769 && typeof e.value === 'number') exifIfdOffset = e.value;
  }
  if (exifIfdOffset !== null) {
    const sub = parseTiffIfd((r as unknown as { buf: Uint8Array })['buf'], tiffStart, littleEndian, exifIfdOffset);
    const subWanted: Record<number, string> = {
      0x9003: 'dateTimeOriginal', 0x8827: 'iso', 0x829a: 'exposureTime', 0x829d: 'fNumber', 0x920a: 'focalLength',
    };
    for (const e of sub.entries) {
      const key = subWanted[e.tag];
      if (key !== undefined && e.value !== null && e.value !== '') insp.metadata[key] = String(e.value);
    }
  }
}

function hex(n: number): string {
  return `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;
}

/** PNG chunk walk: IHDR geometry, tEXt pairs, tIME stamp. */
function parsePng(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('png');
  insp.kind = 'image';
  const r = new ByteReader(bytes, 8); // past signature
  let guard = 0;
  let textCount = 0;
  while (r.remaining() >= 8 && guard++ < 512) {
    const length = r.u32be();
    const type = r.ascii(4);
    if (type === 'IHDR' && length >= 13) {
      const w = r.u32be();
      const h = r.u32be();
      const depth = r.u8();
      const colorType = r.u8();
      const compression = r.u8();
      const filter = r.u8();
      const interlace = r.u8();
      insp.width = w;
      insp.height = h;
      const colorNames: Record<number, string> = { 0: 'grayscale', 2: 'RGB', 3: 'indexed', 4: 'grayscale+alpha', 6: 'RGBA' };
      insp.streams.push({
        type: 'image',
        codec: 'PNG',
        width: w,
        height: h,
        bitDepth: depth,
        extra: {
          colorType: colorNames[colorType] ?? colorType,
          alpha: colorType === 4 || colorType === 6,
          compression: compression === 0 ? 'zlib/deflate' : compression,
          filter: filter === 0 ? 'adaptive 5-tap' : filter,
          interlace: interlace === 1 ? 'Adam7' : 'none',
        },
      });
      r.skip(length - 13 + 4);
    } else if (type === 'tEXt' && textCount < 4) {
      const body = r.bytes(length);
      const nul = body.indexOf(0);
      if (nul > 0) {
        const keyword = String.fromCharCode(...body.slice(0, Math.min(nul, 32)));
        const value = decodeUtf8(body.slice(nul + 1, nul + 1 + 256));
        if (value.length > 0) insp.metadata[keyword] = value;
      }
      r.skip(4);
      textCount++;
    } else if (type === 'tIME' && length >= 7) {
      const year = r.u16be();
      const month = r.u8();
      const day = r.u8();
      const hour = r.u8();
      const minute = r.u8();
      const second = r.u8();
      insp.metadata['lastModified'] = `${year}-${pad2(month)}-${pad2(day)} ${pad2(hour)}:${pad2(minute)}:${pad2(second)}Z`;
      r.skip(length - 7 + 4);
    } else if (type === 'IEND') {
      break;
    } else {
      r.skip(length + 4);
    }
  }
  if (insp.width === null) warn(insp, 'IHDR chunk not found');
  return insp;
}

function pad2(n: number): string {
  return n.toString().padStart(2, '0');
}

/** GIF89a spec block walk: descriptors, extensions, NETSCAPE loop count. */
function parseGif(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('gif');
  insp.kind = 'image';
  const r = new ByteReader(bytes);
  const version = r.ascii(6); // GIF87a | GIF89a
  insp.formatVersion = version;
  const w = r.u16le();
  const h = r.u16le();
  const flags = r.u8();
  r.u8(); // background color index
  r.u8(); // pixel aspect ratio
  insp.width = w;
  insp.height = h;
  if ((flags & 0x80) !== 0) r.skip(3 * (1 << ((flags & 0x07) + 1))); // global color table
  let frames = 0;
  let loop: number | null = null;
  let guard = 0;
  while (r.remaining() > 0 && guard++ < 8192) {
    const block = r.u8();
    if (block === 0x3b) break; // trailer
    if (block === 0x2c) {
      // Image descriptor
      r.skip(8); // left, top, width, height
      const lflags = r.u8();
      if ((lflags & 0x80) !== 0) r.skip(3 * (1 << ((lflags & 0x07) + 1)));
      r.u8(); // LZW minimum code size
      skipDataSubBlocks(r);
      frames++;
    } else if (block === 0x21) {
      // Extension: label, then sub-blocks.
      const label = r.u8();
      if (label === 0xff) {
        const blockSize = r.u8();
        const appId = r.ascii(blockSize);
        if (appId === 'NETSCAPE2.0') {
          const sub = r.u8();
          if (sub === 3) {
            r.u8(); // sub-block id 1
            loop = r.u16le();
          }
        }
        skipDataSubBlocks(r);
      } else if (label === 0xfe) {
        // Comment extension — sub-blocks of text.
        let text = '';
        let sub = r.u8();
        while (sub > 0 && r.remaining() > 0) {
          text += r.ascii(Math.min(sub, 128));
          sub = r.u8();
        }
        if (text.trim().length > 0 && !('comment' in insp.metadata)) insp.metadata['comment'] = text.trim();
      } else {
        // Graphic control (0xf9) / plain text (0x01) / application (0xff handled).
        if (label === 0xf9 && r.remaining() >= 6) {
          r.u8(); // block size 4
          const gceFlags = r.u8();
          r.skip(2); // delay
          r.u8(); // transparent index
          r.u8(); // terminator
          if ((gceFlags & 0x01) !== 0) insp.metadata['transparent'] = 'graphic-control transparency';
        } else {
          skipDataSubBlocks(r);
        }
      }
    } else {
      warn(insp, `unexpected block introducer ${hex(block)} at byte ${r.position - 1}`);
      break;
    }
  }
  insp.frameCount = frames;
  insp.loopCount = loop;
  insp.streams.push({
    type: 'image',
    codec: `GIF (${version})`,
    width: w,
    height: h,
    bitDepth: 8,
    frames,
    extra: { animation: frames > 1, loop: loop ?? 'none' },
  });
  return insp;
}

function skipDataSubBlocks(r: ByteReader): void {
  let n = r.u8();
  let guard = 0;
  while (n > 0 && r.remaining() > 0 && guard++ < 65536) {
    r.skip(n);
    n = r.u8();
  }
}

/** WebP chunk walk: VP8/VP8L/VP8X discrimination + ANMF frame counting. */
function parseWebp(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('webp');
  insp.kind = 'image';
  const r = new ByteReader(bytes, 12); // past RIFF size + 'WEBP'
  let codec: string | null = null;
  let animation = false;
  let alpha = false;
  let exif = false;
  let icc = false;
  let frames = 0;
  let w: number | null = null;
  let h: number | null = null;
  let guard = 0;
  while (r.remaining() >= 8 && guard++ < 512) {
    const fourcc = r.ascii(4);
    const size = r.u32le();
    if (fourcc === 'VP8X' && size >= 10) {
      const vflags = r.u8();
      r.skip(3); // reserved
      const canvasW = (r.u8() | (r.u8() << 8) | (r.u8() << 16)) + 1; // 24-bit, stored -1
      const canvasH = (r.u8() | (r.u8() << 8) | (r.u8() << 16)) + 1;
      alpha = (vflags & 0x10) !== 0;
      animation = (vflags & 0x02) !== 0;
      icc = (vflags & 0x20) !== 0;
      exif = (vflags & 0x08) !== 0;
      w = canvasW;
      h = canvasH;
      codec = 'VP8X (extended)';
      r.skip(size - 10 + (size & 1));
    } else if (fourcc === 'VP8 ' && size >= 10) {
      r.skip(6); // frame tag (3) + start code (3, verified below)
      const sync = r.ascii(3);
      if (sync === '\x9d\x01\x23') {
        const wv = r.u16le() & 0x3fff;
        const hv = r.u16le() & 0x3fff;
        if (w === null) {
          w = wv;
          h = hv;
        }
        codec = codec ?? 'VP8 (lossy)';
      } else {
        warn(insp, 'VP8 start code mismatch');
      }
      r.skip(size - 9 + (size & 1));
    } else if (fourcc === 'VP8L' && size >= 5) {
      const sig = r.u8();
      if (sig === 0x2f) {
        const b = r.bytes(4);
        const wv = ((b[0] | (b[1] << 8)) & 0x3fff) + 1;
        const hv = (((b[1] >> 6) | (b[2] << 2) | (b[3] << 10)) & 0x3fff) + 1;
        if (w === null) {
          w = wv;
          h = hv;
        }
        alpha = ((b[3] >> 6) & 1) === 1 || alpha;
        codec = codec ?? 'VP8L (lossless)';
      }
      r.skip(size - 5 + (size & 1));
    } else if (fourcc === 'ANMF') {
      frames++;
      r.skip(size + (size & 1));
    } else if (fourcc === 'EXIF') {
      insp.metadata['exif'] = `${size}-byte EXIF payload`;
      r.skip(size + (size & 1));
    } else if (fourcc === 'ICCP') {
      insp.metadata['iccProfile'] = 'embedded ICC (ICCP chunk)';
      r.skip(size + (size & 1));
    } else {
      r.skip(size + (size & 1));
    }
  }
  insp.width = w;
  insp.height = h;
  insp.frameCount = frames > 0 ? frames : 1;
  insp.streams.push({
    type: 'image',
    codec: codec ?? 'WebP',
    width: w ?? undefined,
    height: h ?? undefined,
    frames: insp.frameCount,
    extra: { animation, alpha, exif, icc },
  });
  return insp;
}

/** BMP DIB header variants: BITMAPCOREHEADER(12), INFO(40), V4(108), V5(124). */
function parseBmp(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('bmp');
  insp.kind = 'image';
  const r = new ByteReader(bytes, 2);
  r.skip(8); // file size + reserved
  const dataOffset = r.u32le();
  const headerSize = r.u32le();
  const variants: Record<number, string> = { 12: 'BITMAPCOREHEADER', 40: 'BITMAPINFOHEADER', 52: 'BITMAPV2INFOHEADER', 56: 'BITMAPV3INFOHEADER', 64: 'OS22XBITMAPHEADER', 108: 'BITMAPV4HEADER', 124: 'BITMAPV5HEADER' };
  insp.formatVersion = variants[headerSize] ?? `DIB header ${headerSize}B`;
  if (headerSize === 12) {
    const w = r.u16le();
    const h = r.u16le();
    r.u16le(); // planes
    const bpp = r.u16le();
    insp.width = w;
    insp.height = h;
    pushBmpStream(insp, bpp);
  } else {
    const w = r.u32le();
    const h = r.u32le();
    r.u16le(); // planes
    const bpp = r.u16le();
    insp.width = w;
    insp.height = h;
    pushBmpStream(insp, bpp);
  }
  void dataOffset;
  if (insp.width === null) warn(insp, 'unrecognized DIB header size');
  return insp;
}

function pushBmpStream(insp: MutableInspection, bpp: number): void {
  insp.streams.push({
    type: 'image',
    codec: 'BMP/DIB',
    width: insp.width ?? undefined,
    height: insp.height ?? undefined,
    bitDepth: bpp,
    extra: { bottomUp: true },
  });
}

/** TIFF image: endian header + IFD0 walk + top-20 tag dump + EXIF pointer. */
function parseTiff(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('tiff');
  insp.kind = 'image';
  const order = String.fromCharCode(bytes[0], bytes[1]);
  const littleEndian = order === 'II';
  insp.formatVersion = littleEndian ? 'II (little-endian)' : 'MM (big-endian)';
  const r = new ByteReader(bytes, 2);
  const magic = littleEndian ? r.u16le() : r.u16be();
  if (magic !== 42) warn(insp, `TIFF magic word ${magic} is not 42`);
  const ifd0 = littleEndian ? r.u32le() : r.u32be();
  const ifd = parseTiffIfd(bytes, 0, littleEndian, ifd0, 20);
  for (const e of ifd.entries) {
    if (e.tag === 0x0100 && typeof e.value === 'number') insp.width = e.value;
    if (e.tag === 0x0101 && typeof e.value === 'number') insp.height = e.value;
    if (e.tagName === 'Make' && e.value) insp.metadata['make'] = String(e.value);
    if (e.tagName === 'Model' && e.value) insp.metadata['model'] = String(e.value);
    const key = `tiff:${e.tagName}`;
    if (!(key in insp.metadata)) insp.metadata[key] = e.value === null ? `${e.typeName}×${e.count}` : `${e.value} (${e.typeName}×${e.count})`;
  }
  insp.streams.push({ type: 'image', codec: 'TIFF', width: insp.width ?? undefined, height: insp.height ?? undefined, extra: { tagDump: ifd.entries.length } });
  return insp;
}

/** HEIF/AVIF: ftyp brands + pitm primary item + iinf item census. */
function parseHeif(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('isobmff');
  insp.kind = 'image';
  const boxes = readBoxList(bytes, 0, bytes.length);
  let brand: string | null = null;
  for (const box of boxes) {
    if (box.type === 'ftyp') {
      const r = new ByteReader(bytes, box.start + box.headerSize);
      brand = r.ascii(4);
      r.u32(); // minor version
      const compat: string[] = [];
      while (r.remaining() >= 4 && r.position < box.start + box.size) compat.push(r.ascii(4));
      insp.formatVersion = `ftyp ${brand}${compat.length > 0 ? ` (compatible: ${compat.join(' ')})` : ''}`;
      insp.container = brand !== null && (brand.startsWith('avi') || brand === 'avio' || compat.includes('avif')) ? 'avif' : 'heif';
    } else if (box.type === 'pitm' && box.size >= box.headerSize + 6) {
      const r = new ByteReader(bytes, box.start + box.headerSize + 4);
      insp.metadata['primaryItem'] = String(r.u16be());
    } else if (box.type === 'iinf' && box.size >= box.headerSize + 6) {
      const r = new ByteReader(bytes, box.start + box.headerSize + 4);
      insp.metadata['itemCount'] = String(r.u16be());
    } else if (box.type === 'iprp') {
      insp.metadata['itemProperties'] = 'iprp box present';
    } else if (box.type === 'meta') {
      // meta carries 4-byte version/flags before its children.
      const children = readBoxList(bytes, box.start + box.headerSize + 4, box.start + box.size);
      for (const child of children) {
        if (child.type === 'pitm' && child.size >= child.headerSize + 6) {
          const r = new ByteReader(bytes, child.start + child.headerSize + 4);
          insp.metadata['primaryItem'] = String(r.u16be());
        }
        if (child.type === 'iinf' && child.size >= child.headerSize + 6) {
          const r = new ByteReader(bytes, child.start + child.headerSize + 4);
          insp.metadata['itemCount'] = String(r.u16be());
        }
      }
    }
  }
  const codec = insp.container === 'avif' ? 'AV1' : 'HEVC';
  insp.streams.push({ type: 'image', codec, extra: { brands: brand ?? 'unknown' } });
  return insp;
}

/** ICO directory: entry count, sizes, bit depths, PNG-in-ICO detection. */
function parseIco(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('ico');
  insp.kind = 'image';
  const r = new ByteReader(bytes, 4);
  const count = r.u16le();
  let pngEntries = 0;
  for (let i = 0; i < count && i < 32; i++) {
    const entry = new ByteReader(bytes, 6 + i * 16);
    const w = entry.u8();
    const h = entry.u8();
    entry.u8(); // colors
    entry.u8(); // reserved
    entry.u16le(); // planes
    const bpp = entry.u16le();
    const size = entry.u32le();
    const offset = entry.u32le();
    const peek = new ByteReader(bytes, offset);
    const isPng = peek.u8() === 0x89 && peek.u8() === 0x50 && peek.u8() === 0x4e && peek.u8() === 0x47;
    if (isPng) pngEntries++;
    insp.streams.push({
      type: 'image',
      codec: isPng ? 'PNG-in-ICO' : 'BMP-in-ICO',
      width: w === 0 ? 256 : w,
      height: h === 0 ? 256 : h,
      bitDepth: bpp,
      extra: { entrySize: size },
    });
  }
  insp.formatVersion = count > 0 ? `${count} icon${count === 1 ? '' : 's'}` : 'empty directory';
  if (pngEntries > 0) insp.metadata['pngEntries'] = String(pngEntries);
  if (insp.streams.length > 0) {
    insp.width = insp.streams[0].width ?? null;
    insp.height = insp.streams[0].height ?? null;
  }
  return insp;
}

/** SVG (text): viewBox/width/height with units + embedded raster probe. */
function parseSvg(text: string): MutableInspection {
  const insp = emptyInspection('svg');
  insp.kind = 'image';
  const viewBox = /\bviewBox\s*=\s*"([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)"/.exec(text);
  if (viewBox !== null) {
    insp.width = Number(viewBox[3]);
    insp.height = Number(viewBox[4]);
    insp.metadata['viewBox'] = `${viewBox[1]} ${viewBox[2]} ${viewBox[3]} ${viewBox[4]}`;
  }
  const parseLength = (attr: string): number | null => {
    const m = new RegExp(`\\b${attr}\\s*=\\s*"([\\d.]+)\\s*([a-z%]*)"`).exec(text);
    if (m === null) return null;
    const value = Number(m[1]);
    if (!Number.isFinite(value)) return null;
    const unit = m[2];
    insp.metadata[attr === 'width' ? 'widthSpec' : 'heightSpec'] = `${value}${unit}`;
    // Only unitless/px map cleanly to pixels; other units stay as declared.
    return unit === '' || unit === 'px' ? value : null;
  };
  const w = parseLength('width');
  const h = parseLength('height');
  if (insp.width === null && w !== null) insp.width = w;
  if (insp.height === null && h !== null) insp.height = h;
  if (/data:image\/(?:png|jpeg|gif|webp);base64/.test(text)) insp.metadata['embeddedRaster'] = 'data: URI raster found';
  insp.streams.push({ type: 'image', codec: 'SVG (vector)', width: insp.width ?? undefined, height: insp.height ?? undefined, extra: { vector: true } });
  return insp;
}

// ---------------------------------------------------------------------------
// AUDIO PARSERS
// ---------------------------------------------------------------------------

/** MP3: ID3v2 tag walker + first-frame header decode with REAL tables. */
function parseMp3(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('mp3');
  insp.kind = 'audio';
  let audioStart = 0;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const r = new ByteReader(bytes, 3);
    const major = r.u8();
    r.u8(); // revision
    r.u8(); // flags
    const size = r.syncsafe();
    insp.formatVersion = `ID3v2.${major}`;
    const tagEnd = 10 + size;
    if (major >= 3) {
      const tag = new ByteReader(bytes, 10);
      let guard = 0;
      while (tag.position + 10 <= tagEnd && guard++ < 256) {
        const id = tag.ascii(4);
        if (!/^[A-Z0-9]{4}$/.test(id)) break;
        const frameSize = major === 4 ? tag.syncsafe() : tag.u32be();
        tag.u16(); // frame flags
        if (frameSize === 0) break;
        if (id === 'TIT2' || id === 'TPE1' || id === 'TALB' || id === 'TDRC' || id === 'TYER' || id === 'TCON') {
          const encoding = tag.u8();
          const raw = tag.bytes(Math.min(frameSize - 1, 512));
          const text = decodeId3Text(raw, encoding);
          const key: Record<string, string> = { TIT2: 'title', TPE1: 'artist', TALB: 'album', TDRC: 'date', TYER: 'year', TCON: 'genre' };
          const k = key[id];
          if (k !== undefined && text.length > 0 && !(k in insp.metadata)) insp.metadata[k] = text;
        } else {
          tag.skip(frameSize);
        }
      }
    }
    audioStart = tagEnd;
    if (tagEnd > bytes.length) {
      warn(insp, 'ID3v2 tag size exceeds buffer');
      return insp;
    }
  }
  // First audio frame: locate the 11-bit sync, then decode the header.
  const header = findMp3FrameSync(bytes, audioStart);
  if (header === null) {
    warn(insp, 'no MPEG audio frame sync found');
    return insp;
  }
  const { version, layer, bitrateIndex, sampleIndex, channelMode } = header;
  const vKey = version === 3 ? 'MPEG1' : version === 2 ? 'MPEG2' : 'MPEG2_5';
  const lKey = layer === 1 ? 'LayerI' : layer === 2 ? 'LayerII' : 'LayerIII';
  const bitrates = MP3_BITRATES[`${vKey}-${lKey}`];
  const rates = MP3_SAMPLE_RATES[vKey];
  const bitrateKbps = bitrates !== undefined && bitrateIndex >= 1 && bitrateIndex <= 14 ? bitrates[bitrateIndex] : null;
  const sampleRate = rates !== undefined && sampleIndex >= 0 && sampleIndex <= 2 ? rates[sampleIndex] : null;
  const audioBytes = Math.max(0, bytes.length - audioStart);
  const duration = bitrateKbps !== null && bitrateKbps > 0 ? (audioBytes * 8) / (bitrateKbps * 1000) : null;
  insp.streams.push({
    type: 'audio',
    codec: `MPEG ${vKey.replace('_', '.')} ${lKey.replace('Layer', 'Layer ')}`,
    bitrate: bitrateKbps !== null ? bitrateKbps * 1000 : undefined,
    sampleRate: sampleRate ?? undefined,
    channels: channelMode === 3 ? 1 : 2,
    durationSeconds: duration ?? undefined,
    extra: {
      channelMode: MP3_CHANNEL_MODES[channelMode] ?? channelMode,
      durationIsEstimate: true, // CBR assumption — VBR/Xing headers change this
    },
  });
  return insp;
}

function decodeId3Text(raw: Uint8Array, encoding: number): string {
  if (encoding === 1 || encoding === 2) {
    // UTF-16 with BOM (1) or big-endian (2).
    if (raw.length < 2) return '';
    const be = encoding === 2 || (raw[0] === 0xfe && raw[1] === 0xff);
    let out = '';
    let i = raw[0] === 0xff && raw[1] === 0xfe ? 2 : 0;
    while (i + 1 < raw.length) {
      const code = be ? (raw[i] << 8) | raw[i + 1] : raw[i] | (raw[i + 1] << 8);
      if (code === 0) break;
      out += String.fromCharCode(code);
      i += 2;
    }
    return out;
  }
  // 0 = Latin-1, 3 = UTF-8.
  let out = '';
  for (const b of raw) {
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out;
}

interface Mp3FrameHeader {
  readonly version: number; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  readonly layer: number; // 1..3 (layer number, 4 = reserved)
  readonly bitrateIndex: number;
  readonly sampleIndex: number;
  readonly channelMode: number;
}

/** Scan for a valid 11-bit frame sync, validating the decoded fields. */
function findMp3FrameSync(bytes: Uint8Array, from: number): Mp3FrameHeader | null {
  for (let i = from; i < bytes.length - 4; i++) {
    if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe0) !== 0xe0) continue;
    const versionBits = (bytes[i + 1] >> 3) & 0x03;
    const layerBits = (bytes[i + 1] >> 1) & 0x03;
    if (versionBits === 1 || layerBits === 0) continue; // reserved values
    const bitrateIndex = (bytes[i + 2] >> 4) & 0x0f;
    const sampleIndex = (bytes[i + 2] >> 2) & 0x03;
    if (bitrateIndex === 0 || bitrateIndex === 15) continue; // free/bad
    if (sampleIndex === 3) continue; // reserved
    return {
      version: versionBits === 3 ? 3 : versionBits === 2 ? 2 : 0,
      layer: layerBits === 3 ? 1 : layerBits === 2 ? 2 : layerBits === 1 ? 3 : 4,
      bitrateIndex,
      sampleIndex,
      channelMode: (bytes[i + 3] >> 6) & 0x03,
    };
  }
  return null;
}

/** WAV/RIFF: fmt chunk (PCM/float/ext), data chunk size → duration, INFO tags. */
function parseWav(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('wav');
  insp.kind = 'audio';
  insp.container = 'riff-wav';
  const r = new ByteReader(bytes, 12); // past RIFF size + 'WAVE'
  const formats: Record<number, string> = { 1: 'PCM', 3: 'IEEE float', 6: 'A-law', 7: 'μ-law', 0xfffe: 'WAVE_FORMAT_EXTENSIBLE' };
  let dataBytes: number | null = null;
  let byteRate = 0;
  let guard = 0;
  while (r.remaining() >= 8 && guard++ < 128) {
    const id = r.ascii(4);
    const size = r.u32le();
    if (id === 'fmt ' && size >= 16) {
      const audioFormat = r.u16le();
      const channels = r.u16le();
      const sampleRate = r.u32le();
      byteRate = r.u32le();
      r.u16le(); // block align
      const bits = r.u16le();
      insp.streams.push({
        type: 'audio',
        codec: formats[audioFormat] ?? `format 0x${audioFormat.toString(16)}`,
        channels,
        sampleRate,
        bitDepth: bits,
        extra: { audioFormatCode: audioFormat },
      });
      r.skip(size - 16 + (size & 1));
    } else if (id === 'data') {
      dataBytes = Math.min(size, r.remaining());
      r.skip(size + (size & 1));
    } else if (id === 'LIST' && size >= 4) {
      r.ascii(4);
      const infoEnd = r.position + size - 4;
      while (r.position + 8 <= infoEnd) {
        const subId = r.ascii(4);
        const subSize = r.u32le();
        const value = r.ascii(Math.min(subSize, 128)).replace(/\0+$/, '');
        const keys: Record<string, string> = { INAM: 'title', IART: 'artist', IPRD: 'album', ICRD: 'date', ISFT: 'software', ICMT: 'comment' };
        const k = keys[subId];
        if (k !== undefined && value.length > 0) insp.metadata[k] = value;
        r.skip(subSize - Math.min(subSize, 128) + (subSize & 1));
      }
      r.seek(Math.min(infoEnd, r.length));
    } else {
      r.skip(size + (size & 1));
    }
  }
  if (byteRate > 0 && dataBytes !== null) insp.durationSeconds = dataBytes / byteRate;
  else warn(insp, 'duration unavailable (missing fmt rate or data chunk)');
  return insp;
}

/** FLAC STREAMINFO (packed 20/3/5/36-bit fields) + VORBIS_COMMENT census. */
function parseFlac(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('flac');
  insp.kind = 'audio';
  const r = new ByteReader(bytes, 4); // past 'fLaC'
  let guard = 0;
  let sawStreamInfo = false;
  let sawComments = false;
  while (r.remaining() >= 4 && guard++ < 32) {
    const header = r.u8();
    const last = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const size = (r.u8() << 16) | (r.u8() << 8) | r.u8();
    if (type === 0 && size >= 34 && !sawStreamInfo) {
      sawStreamInfo = true;
      r.u16(); // minimum block size
      r.u16(); // maximum block size
      r.skip(6); // min/max frame size (u24 each)
      // STREAMINFO bits: 20 sample rate | 3 channels-1 | 5 bps-1 | 36 total samples.
      const a = r.u32be();
      const b = r.u32be();
      const c = r.u8();
      const sampleRate = (a >>> 12) & 0xfffff;
      const channels = ((a >>> 9) & 0x07) + 1;
      const bits = ((a >>> 4) & 0x1f) + 1;
      const totalSamples = ((a & 0x0f) * 2 ** 32) + b + 0; // 4 low bits + u32
      void c;
      const total = (a & 0x0f) * 4294967296 + b;
      insp.streams.push({
        type: 'audio',
        codec: 'FLAC (lossless)',
        channels,
        sampleRate: sampleRate > 0 ? sampleRate : undefined,
        bitDepth: bits,
        frames: total > 0 ? total : undefined,
        durationSeconds: sampleRate > 0 && total > 0 ? total / sampleRate : undefined,
        extra: { totalSamples: total > 0 ? total : 'unknown' },
      });
      void totalSamples;
      r.skip(size - 34);
    } else if (type === 4 && !sawComments) {
      sawComments = true;
      const vendorLen = r.u32le();
      const vendor = r.utf8(Math.min(vendorLen, 128));
      if (vendor.length > 0) insp.metadata['vendor'] = vendor;
      const count = r.u32le();
      let parsed = 0;
      for (let i = 0; i < Math.min(count, 32); i++) {
        const len = r.u32le();
        const entry = r.utf8(Math.min(len, 256));
        const eq = entry.indexOf('=');
        if (eq > 0) {
          const key = entry.slice(0, eq).toUpperCase();
          const value = entry.slice(eq + 1);
          if (!['TITLE', 'ARTIST', 'ALBUM', 'DATE', 'GENRE', 'TRACKNUMBER'].includes(key)) continue;
          const map: Record<string, string> = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', DATE: 'date', GENRE: 'genre', TRACKNUMBER: 'track' };
          const k = map[key];
          if (k !== undefined && value.length > 0 && !(k in insp.metadata)) insp.metadata[k] = value;
          parsed++;
        }
      }
      if (parsed === 0 && count > 0) insp.metadata['vorbisComments'] = `${count} comments (first 32 scanned)`;
      r.skip(Math.max(0, size - 4 - Math.min(vendorLen, 128) - 4 - parsed * 0));
      // Positioning is best-effort; the `last` flag ends the walk anyway.
    } else {
      r.skip(size);
    }
    if (last) break;
  }
  if (!sawStreamInfo) warn(insp, 'STREAMINFO metadata block missing');
  return insp;
}

/** Ogg page structure (RFC 3533) + first-packet codec identification. */
function parseOgg(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('ogg');
  insp.kind = 'audio';
  const r = new ByteReader(bytes);
  if (r.ascii(4) !== 'OggS') {
    warn(insp, 'missing OggS capture pattern');
    return insp;
  }
  const version = r.u8();
  if (version !== 0) warn(insp, `Ogg stream version ${version} (expected 0)`);
  const headerType = r.u8();
  r.u64le(); // granule position
  r.u32le(); // serial number
  r.u32le(); // page sequence
  r.u32le(); // CRC
  const segmentCount = r.u8();
  let packetLength = 0;
  const segmentTable: number[] = [];
  for (let i = 0; i < segmentCount; i++) {
    const s = r.u8();
    segmentTable.push(s);
    packetLength += s;
  }
  // Assemble the first packet from the page's segments (first-page packets
  // end with a segment < 255 or run to the page end).
  const firstPacket = r.bytes(Math.min(packetLength, 512));
  const codecs: Record<string, string> = {
    '\x01vorbis': 'Vorbis',
    'OpusHead': 'Opus',
    '\x7fFLAC': 'FLAC (Ogg mapping)',
    '\x80theora': 'Theora',
    'Speex   ': 'Speex',
    'CELT    ': 'CELT',
    'fishead': 'Ogg Skeleton (fishead)',
  };
  let codec = 'unknown';
  for (const [magic, name] of Object.entries(codecs)) {
    if (firstPacket.length >= magic.length && String.fromCharCode(...firstPacket.slice(0, magic.length)) === magic) {
      codec = name;
      break;
    }
  }
  insp.formatVersion = `page v${version} (${headerType & 0x02 ? 'start' : headerType & 0x04 ? 'end' : 'continuation'})`;
  const isVideo = codec === 'Theora';
  if (isVideo) insp.kind = 'video';
  if (codec === 'Vorbis' && firstPacket.length >= 10) {
    const pr = new ByteReader(firstPacket, 7);
    const channels = pr.u8();
    const sampleRate = pr.u32le();
    insp.streams.push({ type: 'audio', codec: 'Vorbis', channels, sampleRate, extra: { identificationHeader: true } });
  } else if (codec === 'Opus' && firstPacket.length >= 13) {
    const pr = new ByteReader(firstPacket, 8);
    pr.u8(); // version
    const channels = pr.u8();
    const preSkip = pr.u16le();
    const inputSampleRate = pr.u32le();
    insp.streams.push({
      type: 'audio', codec: 'Opus', channels,
      extra: { preSkip, inputSampleRate, decodedRate: 48000 },
    });
  } else {
    insp.streams.push({ type: isVideo ? 'video' : 'audio', codec, extra: { firstPageSegments: segmentTable.length } });
  }
  return insp;
}

// ---------------------------------------------------------------------------
// ISO-BMFF / MP4 box machinery (ISO/IEC 14496-12)
// ---------------------------------------------------------------------------

interface Mp4Box {
  readonly type: string;
  readonly start: number;
  readonly size: number; // total size incl. header
  readonly headerSize: number;
}

/** MP4 box-type names (ISO/IEC 14496-12 §4.3 + common codec boxes). */
export const MP4_BOX_TYPES: Readonly<Record<string, string>> = {
  ftyp: 'file type box', pdin: 'progressive download info', moov: 'movie box',
  mvhd: 'movie header', trak: 'track box', tkhd: 'track header',
  mdia: 'media box', mdhd: 'media header', hdlr: 'handler reference',
  minf: 'media information', vmhd: 'video media header', smhd: 'sound media header',
  stbl: 'sample table', stsd: 'sample description', stts: 'time-to-sample',
  stsc: 'sample-to-chunk', stsz: 'sample sizes', stco: 'chunk offsets',
  stss: 'sync samples', ctts: 'composition offsets', stz2: 'compact sample sizes',
  mdat: 'media data', free: 'free space', skip: 'free space',
  udta: 'user data', meta: 'metadata', ilst: 'iTunes-style metadata',
  edts: 'edit list', elst: 'edit list entry', moof: 'movie fragment',
  traf: 'track fragment', tfhd: 'track fragment header', trun: 'track run',
  mfhd: 'movie fragment header', mvex: 'movie extends', trex: 'track extends',
  wide: 'placeholder', load: 'placeholder', uuid: 'extended type',
  dimm: 'direct media markers', dref: 'data reference', url: 'data entry url',
};

/** Walk the box list in [start, end); size 0 = to-EOF, size 1 = 64-bit. */
function readBoxList(bytes: Uint8Array, start: number, end: number): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  let pos = start;
  let guard = 0;
  while (pos + 8 <= end && guard++ < 4096) {
    const r = new ByteReader(bytes, pos);
    let size = r.u32be();
    const type = r.ascii(4);
    let headerSize = 8;
    if (size === 1) {
      size = r.u64be();
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos; // box extends to end of the enclosing container
    }
    if (size < headerSize) break;
    boxes.push({ type, start: pos, size: Math.min(size, end - pos), headerSize });
    pos += size;
  }
  return boxes;
}

/** MP4/MOV/M4A deep walk: ftyp brands, mvhd duration, per-trak streams. */
function parseMp4(bytes: Uint8Array, quicktime: boolean): MutableInspection {
  const insp = emptyInspection(quicktime ? 'quicktime' : 'mp4');
  insp.kind = 'video';
  const top = readBoxList(bytes, 0, bytes.length);
  for (const box of top) {
    if (box.type === 'ftyp') {
      const r = new ByteReader(bytes, box.start + box.headerSize);
      const brand = r.ascii(4);
      r.u32();
      const compat: string[] = [];
      while (r.position + 4 <= box.start + box.size) compat.push(r.ascii(4));
      insp.formatVersion = `ftyp ${brand.trim() || '(none)'}${compat.length > 0 ? ` [${compat.join(' ').trim()}]` : ''}`;
    } else if (box.type === 'moov') {
      parseMoov(bytes, box, insp, () => undefined);
    }
  }
  if (insp.streams.length === 0) warn(insp, quicktime ? 'no moov/trak structure found' : 'no moov box found (possibly fragmented/streamed file)');
  // A file whose streams are all audio is an audio container (m4a).
  if (insp.streams.length > 0 && insp.streams.every((s) => s.type === 'audio')) {
    insp.kind = 'audio';
    insp.container = 'm4a';
  }
  return insp;
}

/**
 * moov walker: mvhd (timescale/duration), then every trak (tkhd width/height,
 * hdlr handler type, stsd codec fourcc + audio sample entry fields). The tkhd
 * width/height are 16.16 fixed-point values at the end of the tkhd payload —
 * extracted from the display (upper 2×2) matrix transform documentation.
 */
function parseMoov(
  bytes: Uint8Array,
  moov: Mp4Box,
  insp: MutableInspection,
  setTimescale: (ts: number) => void,
): void {
  const boxes = readBoxList(bytes, moov.start + moov.headerSize, moov.start + moov.size);
  for (const box of boxes) {
    if (box.type === 'mvhd') {
      const r = new ByteReader(bytes, box.start + box.headerSize);
      const version = r.u8();
      r.skip(3); // flags
      if (version === 1) {
        r.skip(16); // creation + modification (64-bit each)
        const ts = r.u32be();
        const dur = r.u64be();
        setTimescale(ts);
        if (ts > 0) insp.durationSeconds = dur / ts;
      } else {
        r.skip(8); // creation + modification (32-bit each)
        const ts = r.u32be();
        const dur = r.u32be();
        setTimescale(ts);
        if (ts > 0 && dur !== 0xffffffff) insp.durationSeconds = dur / ts;
      }
    } else if (box.type === 'trak') {
      parseTrak(bytes, box, insp);
    }
  }
}

function parseTrak(bytes: Uint8Array, trak: Mp4Box, insp: MutableInspection): void {
  const boxes = readBoxList(bytes, trak.start + trak.headerSize, trak.start + trak.size);
  let handler = '';
  let width: number | undefined;
  let height: number | undefined;
  let trackDuration: number | null = null;
  let mediaTimescale: number | null = null;
  for (const box of boxes) {
    if (box.type === 'tkhd') {
      const r = new ByteReader(bytes, box.start + box.headerSize);
      const version = r.u8();
      r.skip(3);
      if (version === 1) r.skip(16);
      else r.skip(8);
      r.u32(); // track id
      r.u32(); // reserved
      const dur = version === 1 ? r.u64be() : r.u32be();
      trackDuration = dur;
      r.skip(8); // reserved + layer/alternate group (2×u16 after 8 reserved)
      r.skip(8); // volume(2) + reserved(2) + matrix begins
      // Layout: after volume+reserved comes the 3×3 matrix (36 B) then the
      // 16.16 width/height pair. We are at: volume(2)+reserved(2) skipped as 8
      // above — recompute precisely: skip to the matrix via arithmetic.
      const matrixStart = box.start + box.headerSize + 4 + (version === 1 ? 32 : 20);
      const r2 = new ByteReader(bytes, matrixStart);
      r2.skip(36); // display matrix
      const w16 = r2.u32be();
      const h16 = r2.u32be();
      width = w16 / 65536;
      height = h16 / 65536;
    } else if (box.type === 'mdia') {
      const mdiaBoxes = readBoxList(bytes, box.start + box.headerSize, box.start + box.size);
      for (const m of mdiaBoxes) {
        if (m.type === 'hdlr') {
          const r = new ByteReader(bytes, m.start + m.headerSize + 4);
          handler = r.ascii(4).trim();
        } else if (m.type === 'mdhd') {
          const r = new ByteReader(bytes, m.start + m.headerSize);
          const version = r.u8();
          r.skip(3);
          r.skip(version === 1 ? 16 : 8);
          mediaTimescale = r.u32be();
        } else if (m.type === 'minf') {
          const minf = readBoxList(bytes, m.start + m.headerSize, m.start + m.size);
          for (const s of minf) {
            if (s.type === 'stbl') {
              const stbl = readBoxList(bytes, s.start + s.headerSize, s.start + s.size);
              for (const sd of stbl) {
                if (sd.type === 'stsd') {
                  const entry = readStsdEntry(bytes, sd, handler);
                  if (entry !== null) {
                    insp.streams.push({
                      ...entry,
                      width: entry.type === 'video' ? width ?? entry.width : entry.width,
                      height: entry.type === 'video' ? height ?? entry.height : entry.height,
                      durationSeconds:
                        trackDuration !== null && mediaTimescale !== null && mediaTimescale > 0 && trackDuration < 0xffffffff
                          ? trackDuration / mediaTimescale
                          : undefined,
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}

/** Decode one stsd sample entry (video fourcc or audio sample entry). */
function readStsdEntry(bytes: Uint8Array, stsd: Mp4Box, handler: string): MediaStream | null {
  const r = new ByteReader(bytes, stsd.start + stsd.headerSize);
  r.u32(); // entry count (assume the first entry)
  const entryStart = r.position;
  const size = r.u32be();
  const fourcc = r.ascii(4).trim();
  if (fourcc.length === 0) return null;
  void size;
  if (handler === 'vide' || ['avc1', 'hvc1', 'hev1', 'mp4v', 'av01', 'vp09'].includes(fourcc)) {
    // VisualSampleEntry: 6 reserved + 2 data_ref_index + 16 pre_defined/reserved
    const vr = new ByteReader(bytes, entryStart + 8 + 6 + 2 + 16);
    vr.skip(4); // horizresolution (16.16) — read via 4 bytes
    vr.skip(4); // vertresolution
    vr.skip(4); // reserved
    vr.u16(); // frame count
    vr.skip(32); // compressor name
    const w = vr.u16();
    const h = vr.u16();
    return {
      type: 'video',
      codec: MP4_CODEC_NAMES[fourcc] ?? fourcc,
      width: w,
      height: h,
      extra: { fourcc },
    };
  }
  if (handler === 'soun' || ['mp4a', 'opus', 'ac-3', 'ec-3', 'alac', 'fLaC', 'samr'].includes(fourcc)) {
    // AudioSampleEntry: 6 reserved + 2 data_ref + 8 reserved, then channel info.
    const ar = new ByteReader(bytes, entryStart + 8 + 6 + 2 + 8);
    const channels = ar.u16();
    const sampleSize = ar.u16();
    ar.u16(); // pre_defined
    ar.u16(); // reserved
    const rate16 = ar.u32be();
    return {
      type: 'audio',
      codec: MP4_CODEC_NAMES[fourcc] ?? fourcc,
      channels,
      bitDepth: sampleSize,
      sampleRate: rate16 / 65536,
      extra: { fourcc },
    };
  }
  return {
    type: handler === 'text' || handler === 'sbtl' ? 'subtitle' : 'data',
    codec: fourcc,
    extra: { handler },
  };
}

/** Common codec fourccs → friendly names. */
const MP4_CODEC_NAMES: Readonly<Record<string, string>> = {
  avc1: 'H.264/AVC', avc3: 'H.264/AVC', hvc1: 'H.265/HEVC', hev1: 'H.265/HEVC',
  mp4v: 'MPEG-4 Visual', av01: 'AV1', vp09: 'VP9', mp4a: 'AAC (MPEG-4 audio)',
  opus: 'Opus', 'ac-3': 'Dolby AC-3', 'ec-3': 'Dolby E-AC-3', alac: 'Apple Lossless',
  fLaC: 'FLAC (MP4 mapping)', samr: 'AMR-NB', ulaw: 'PCM μ-law', sowt: 'PCM little-endian',
  raw: ' uncompressed', tmcd: 'timecode',
};

/** AIFF: COMM chunk (channels, frames, bits) + 80-bit IEEE extended rate. */
function parseAiff(bytes: Uint8Array, compressed: boolean): MutableInspection {
  const insp = emptyInspection(compressed ? 'aifc' : 'aiff');
  insp.kind = 'audio';
  const r = new ByteReader(bytes, 12); // past FORM size + form type
  let guard = 0;
  while (r.remaining() >= 8 && guard++ < 64) {
    const id = r.ascii(4);
    const size = r.u32be();
    if (id === 'COMM' && size >= 18) {
      const channels = r.u16be();
      const frames = r.u32be();
      const bits = r.u16be();
      const rate = readIeee80Extended(r);
      insp.streams.push({
        type: 'audio',
        codec: compressed ? 'AIFF-C (compressed)' : 'AIFF PCM',
        channels,
        bitDepth: bits,
        frames,
        sampleRate: rate,
        durationSeconds: rate > 0 && frames > 0 ? frames / rate : undefined,
        extra: { sampleFrames: frames },
      });
      r.skip(size - 18 + (size & 1));
    } else if (id === 'SSND') {
      r.skip(size + (size & 1));
    } else {
      r.skip(size + (size & 1));
    }
  }
  if (insp.streams.length === 0) warn(insp, 'COMM chunk missing');
  return insp;
}

/** Decode the AIFF 80-bit IEEE-754 extended sample-rate field. */
function readIeee80Extended(r: ByteReader): number {
  const exponent = r.u16be() - 16383 - 63;
  const mantissaHi = r.u32be();
  const mantissaLo = r.u32be();
  void mantissaLo; // low 32 bits are irrelevant for audio rates (< 2^31)
  return mantissaHi * Math.pow(2, exponent);
}

/** ASF header probe: GUID + object sizes + content-description census. */
function parseAsf(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('asf');
  insp.kind = 'video';
  const r = new ByteReader(bytes, 16);
  r.u32le(); // object count (header object)
  if (r.u8() !== 0x01) warn(insp, 'ASF reserved bytes unexpected');
  r.skip(1);
  if (r.u8() !== 0x02) warn(insp, 'ASF reserved byte 2 unexpected');
  // Walk header objects; count stream-properties objects by type GUID.
  const objects = readBoxList(bytes, 30, bytes.length);
  let audio = 0;
  let video = 0;
  for (const obj of objects) {
    const tag = new ByteReader(bytes, obj.start).ascii(4);
    if (tag === '\x91\x07\xDC\xB7') audio++;
    if (tag === '\xC0\xEF\x19\xBC') video++;
  }
  insp.streams.push({
    type: audio > 0 && video === 0 ? 'audio' : 'video',
    codec: 'ASF system stream',
    extra: { streamPropertiesObjects: audio + video },
  });
  insp.container = audio > 0 && video === 0 ? 'wma' : 'wmv';
  return insp;
}

// ---------------------------------------------------------------------------
// VIDEO PARSERS
// ---------------------------------------------------------------------------

/** Matroska/WebM EBML walk: DocType, Info (TimecodeScale/Duration), Tracks. */
function parseMatroska(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('ebml');
  insp.kind = 'video';
  const r = new ByteReader(bytes);
  let timecodeScale = 1_000_000; // Matroska default (1 ms)
  let duration: number | null = null;
  let docType = 'matroska';
  let docTypeVersion = 0;
  let guard = 0;
  const id = readEbmlId(r);
  if (id !== 0x1a45dfa3) {
    warn(insp, 'EBML header id missing');
    return insp;
  }
  const headerSize = readEbmlSize(r);
  const headerEnd = Math.min(r.position + headerSize, bytes.length);
  while (r.position < headerEnd && guard++ < 64) {
    const elId = readEbmlId(r);
    const elSize = readEbmlSize(r);
    if (elId === 0x4282) docType = r.ascii(elSize).replace(/\0+$/, '');
    else if (elId === 0x4287) docTypeVersion = readEbmlUint(r, elSize);
    else r.skip(elSize);
  }
  insp.container = docType === 'webm' ? 'webm' : 'matroska';
  insp.formatVersion = `EBML ${docType} v${docTypeVersion}`;
  // Find the Segment and walk first-level children.
  while (r.remaining() > 0) {
    const elId = readEbmlId(r);
    if (elId === 0x18538067) {
      readEbmlSize(r); // segment size (often "unknown" 0xFF…)
      const segEnd = bytes.length;
      let segGuard = 0;
      while (r.position < segEnd && segGuard++ < 512) {
        const childId = readEbmlId(r);
        const childSize = readEbmlSize(r);
        if (r.overflowCount() > 0) break;
        if (childId === 0x1549a966) {
          // Info segment
          const infoEnd = Math.min(r.position + childSize, segEnd);
          let infoGuard = 0;
          while (r.position < infoEnd && infoGuard++ < 64) {
            const fId = readEbmlId(r);
            const fSize = readEbmlSize(r);
            if (fId === 0x2ad7b1) timecodeScale = readEbmlUint(r, fSize);
            else if (fId === 0x4489) duration = readEbmlFloat(r, fSize);
            else if (fId === 0x7ba9) insp.metadata['title'] = r.utf8(Math.min(fSize, 128));
            else if (fId === 0x4d80) insp.metadata['muxingApp'] = r.utf8(Math.min(fSize, 128));
            else if (fId === 0x5741) insp.metadata['writingApp'] = r.utf8(Math.min(fSize, 128));
            else r.skip(fSize);
          }
        } else if (childId === 0x1654ae6b) {
          // Tracks: iterate TrackEntry children.
          const tracksEnd = Math.min(r.position + childSize, segEnd);
          while (r.position < tracksEnd) {
            const entryId = readEbmlId(r);
            const entrySize = readEbmlSize(r);
            if (entryId !== 0xae) {
              r.skip(entrySize);
              continue;
            }
            parseTrackEntry(bytes, r, Math.min(r.position + entrySize, tracksEnd), insp);
          }
        } else {
          r.skip(childSize);
        }
      }
      break;
    }
    const skipId = readEbmlSize(r);
    r.skip(skipId);
    if (r.overflowCount() > 0) break;
  }
  if (duration !== null) {
    insp.durationSeconds = (duration * timecodeScale) / 1e9;
  } else {
    // Live-recorded WebM/Matroska files genuinely lack a Duration element.
    warn(insp, 'no Duration element (live stream or truncated file)');
    insp.metadata['live'] = 'duration element absent — live-recorded candidate';
  }
  if (insp.streams.every((s) => s.type === 'audio') && insp.streams.length > 0) insp.kind = 'audio';
  return insp;
}

function parseTrackEntry(bytes: Uint8Array, r: ByteReader, end: number, insp: MutableInspection): void {
  let trackType = 0; // 1 video, 2 audio, 17 subtitle
  let codecId = '';
  let pixelWidth: number | undefined;
  let pixelHeight: number | undefined;
  let channels: number | undefined;
  let sampleRate: number | undefined;
  let language: string | null = null;
  let defaultDuration: number | null = null;
  let guard = 0;
  while (r.position < end && guard++ < 96) {
    const id = readEbmlId(r);
    const size = readEbmlSize(r);
    switch (id) {
      case 0x83: trackType = readEbmlUint(r, size); break;
      case 0x86: codecId = r.ascii(Math.min(size, 64)); break;
      case 0xb0: pixelWidth = readEbmlUint(r, size); break;
      case 0xba: pixelHeight = readEbmlUint(r, size); break;
      case 0x9f: channels = readEbmlUint(r, size); break;
      case 0xb5: sampleRate = readEbmlFloat(r, size); break;
      case 0x22b59c: language = r.ascii(Math.min(size, 8)); break;
      case 0x23e383: defaultDuration = readEbmlUint(r, size); break;
      default: r.skip(size); break;
    }
  }
  void bytes;
  const codecName = MATROSKA_CODEC_NAMES[codecId] ?? (codecId.length > 0 ? codecId : 'unknown');
  if (trackType === 1) {
    insp.streams.push({
      type: 'video',
      codec: codecName,
      width: pixelWidth,
      height: pixelHeight,
      language,
      extra: {
        defaultDurationNs: defaultDuration ?? 'unknown',
        fps: defaultDuration !== null && defaultDuration > 0 ? Math.round((1e9 / defaultDuration) * 1000) / 1000 : 'unknown',
      },
    });
    if (pixelWidth !== undefined && insp.width === null) insp.width = pixelWidth;
    if (pixelHeight !== undefined && insp.height === null) insp.height = pixelHeight;
  } else if (trackType === 2) {
    insp.streams.push({ type: 'audio', codec: codecName, channels, sampleRate, language, extra: { codecId } });
  } else if (trackType === 17) {
    insp.streams.push({ type: 'subtitle', codec: codecName, language, extra: {} });
  } else if (trackType !== 0) {
    insp.streams.push({ type: 'data', codec: codecName, extra: { trackType } });
  }
}

/** Matroska CodecID → friendly names (Matroska spec §7 codec ids). */
const MATROSKA_CODEC_NAMES: Readonly<Record<string, string>> = {
  'V_MPEG4/ISO/AVC': 'H.264/AVC', 'V_MPEGH/ISO/HEVC': 'H.265/HEVC', 'V_VP8': 'VP8',
  'V_VP9': 'VP9', 'V_AV1': 'AV1', 'V_MPEG1': 'MPEG-1 video', 'V_MPEG2': 'MPEG-2 video',
  'V_MS/VFW/FOURCC': 'Windows Media (VFW fourcc)', 'V_REAL/RV10': 'RealVideo 1-2',
  'V_THEORA': 'Theora', 'A_AAC': 'AAC', 'A_AC3': 'Dolby AC-3', 'A_EAC3': 'Dolby E-AC-3',
  'A_DTS': 'DTS', 'A_FLAC': 'FLAC', 'A_MPEG/L3': 'MP3', 'A_MPEG/L2': 'MP2',
  'A_OPUS': 'Opus', 'A_VORBIS': 'Vorbis', 'A_PCM/INT/LIT': 'PCM little-endian',
  'A_PCM/INT/BIG': 'PCM big-endian', 'A_REAL/14_4': 'RealAudio 1-2', 'A_TRUEHD': 'Dolby TrueHD',
  'S_TEXT/UTF8': 'SubRip-style text', 'S_TEXT/SSA': 'SSA/ASS subtitles', 'S_HDMV/PGS': 'Presentation graphic stream',
  'S_TEXT/WEBVTT': 'WebVTT subtitles',
};

/** EBML element id reader (marker bits kept; up to 4 bytes / octets). */
function readEbmlId(r: ByteReader): number {
  const first = r.u8();
  let length = 0;
  if (first === 0) return 0;
  for (let bit = 7; bit >= 0; bit--) {
    if ((first & (1 << bit)) !== 0) {
      length = 8 - bit;
      break;
    }
  }
  let id = first;
  for (let i = 1; i < length; i++) id = id * 256 + r.u8();
  return id;
}

/** EBML size vint reader (marker bit stripped; all-ones = unknown size). */
function readEbmlSize(r: ByteReader): number {
  const first = r.u8();
  if (first === 0) return 0;
  let length = 0;
  for (let bit = 7; bit >= 0; bit--) {
    if ((first & (1 << bit)) !== 0) {
      length = 8 - bit;
      break;
    }
  }
  const markerMask = (1 << (8 - length)) - 1;
  let size = first & markerMask;
  if (size === markerMask && length > 1) return Number.MAX_SAFE_INTEGER; // unknown
  for (let i = 1; i < length; i++) size = size * 256 + r.u8();
  return size;
}

function readEbmlUint(r: ByteReader, size: number): number {
  let value = 0;
  for (let i = 0; i < Math.min(size, 7); i++) value = value * 256 + r.u8();
  r.skip(Math.max(0, size - 7));
  return value;
}

function readEbmlFloat(r: ByteReader, size: number): number {
  if (size === 4) return r.f32be();
  if (size === 8) return r.f64be();
  r.skip(size); // 0-byte "none" or unsupported width
  return 0;
}

/** AVI: RIFF→AVI LIST hdrl: avih (rate/scale/frames) + strl strh/strf. */
function parseAvi(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('avi');
  insp.kind = 'video';
  const r = new ByteReader(bytes, 12); // past RIFF size + 'AVI '
  let microsPerFrame = 0;
  let totalFrames = 0;
  let width: number | null = null;
  let height: number | null = null;
  let guard = 0;
  while (r.remaining() >= 8 && guard++ < 256) {
    const id = r.ascii(4);
    const size = r.u32le();
    if (id === 'LIST') {
      const listType = r.ascii(4);
      const listEnd = Math.min(r.position + size - 4, bytes.length);
      if (listType === 'hdrl' || listType === 'strl') {
        parseAviList(bytes, r.position, listEnd, insp, (uh, tf, w, h) => {
          microsPerFrame = uh;
          totalFrames = tf;
          if (w !== null) width = w;
          if (h !== null) height = h;
        });
      }
      r.seek(listEnd + (size & 1));
    } else {
      r.skip(size + (size & 1));
    }
  }
  insp.width = width;
  insp.height = height;
  if (microsPerFrame > 0 && totalFrames > 0) {
    insp.durationSeconds = (totalFrames * microsPerFrame) / 1e6;
    insp.metadata['fps'] = String(Math.round((1e6 / microsPerFrame) * 1000) / 1000);
  } else {
    warn(insp, 'avih main header not found — duration unknown');
  }
  if (insp.streams.length === 0) warn(insp, 'no strl stream list parsed');
  return insp;
}

function parseAviList(
  bytes: Uint8Array,
  start: number,
  end: number,
  insp: MutableInspection,
  onAvih: (micros: number, frames: number, w: number | null, h: number | null) => void,
): void {
  let pos = start;
  let guard = 0;
  while (pos + 8 <= end && guard++ < 128) {
    const r = new ByteReader(bytes, pos);
    const id = r.ascii(4);
    const size = r.u32le();
    if (id === 'avih' && size >= 56 - 8) {
      const avih = new ByteReader(bytes, r.position);
      const micros = avih.u32le();
      avih.u32le(); // max bytes per second
      avih.u32le(); // padding granularity
      avih.u32le(); // flags
      const frames = avih.u32le();
      avih.u32le(); // initial frames
      avih.u32le(); // streams
      avih.u32le(); // suggested buffer
      const w = avih.u32le();
      const h = avih.u32le();
      onAvih(micros, frames, w, h);
    } else if (id === 'strh' && size >= 56 - 8) {
      const strh = new ByteReader(bytes, r.position);
      const fccType = strh.ascii(4);
      const handler = strh.ascii(4);
      strh.skip(4); // flags
      strh.u16le(); // priority
      strh.u16le(); // language
      strh.u32le(); // initial frames
      const scale = strh.u32le();
      const rate = strh.u32le();
      strh.u32le(); // start
      const length = strh.u32le();
      const extra: Record<string, string | number | boolean> =
        fccType === 'vids'
          ? { fourcc: handler.trim(), rate, scale, length }
          : { handler };
      if (scale > 0 && rate > 0 && length > 0 && fccType === 'vids') {
        extra['durationSeconds'] = (length * scale) / rate;
      }
      const stream: MediaStream =
        fccType === 'vids'
          ? { type: 'video', codec: handler.trim().length > 0 ? AVI_CODEC_NAMES[handler.trim()] ?? handler : 'DIB', extra }
          : fccType === 'auds'
            ? { type: 'audio', codec: 'AVI audio stream', extra }
            : { type: 'data', codec: fccType, extra };
      insp.streams.push(stream);
    } else if (id === 'strf') {
      // For video: BITMAPINFOHEADER; for audio: WAVEFORMATEX.
      const strf = new ByteReader(bytes, r.position);
      const biSize = strf.u32le();
      if (biSize >= 40) {
        const bw = strf.u32le();
        const bh = strf.u32le();
        strf.u16le(); // planes
        const bpp = strf.u16le();
        strf.u32le(); // compression
        const idx = [...insp.streams].reverse().findIndex((s) => s.type === 'video' && s.width === undefined);
        if (idx >= 0) {
          const realIdx = insp.streams.length - 1 - idx;
          const prev = insp.streams[realIdx];
          if (prev !== undefined && prev.type === 'video') {
            insp.streams[realIdx] = { ...prev, width: bw, height: bh, bitDepth: bpp };
          }
        }
      } else if (biSize >= 16) {
        const format = strf.u16le();
        const channels = strf.u16le();
        const sampleRate = strf.u32le();
        const idx = [...insp.streams].reverse().findIndex((s) => s.type === 'audio');
        if (idx >= 0) {
          const realIdx = insp.streams.length - 1 - idx;
          const prev = insp.streams[realIdx];
          if (prev !== undefined && prev.type === 'audio') {
            insp.streams[realIdx] = {
              ...prev,
              channels,
              sampleRate,
              codec: WAV_FORMAT_NAMES[format] ?? `format 0x${format.toString(16)}`,
            };
          }
        }
      }
    }
    pos += 8 + size + (size & 1);
  }
}

const AVI_CODEC_NAMES: Readonly<Record<string, string>> = {
  'DIB ': 'Uncompressed RGB', 'XVID': 'Xvid MPEG-4', 'DIVX': 'DivX MPEG-4',
  'DX50': 'DivX 5', 'FMP4': 'FFmpeg MPEG-4', 'H264': 'H.264/AVC',
  'MJPG': 'Motion JPEG', 'CVID': 'Cinepak', 'WMV3': 'Windows Media 9',
};

const WAV_FORMAT_NAMES: Readonly<Record<number, string>> = {
  1: 'PCM', 3: 'IEEE float', 6: 'A-law', 7: 'μ-law', 0x11: 'ADPCM', 0x55: 'MP3', 0xfffe: 'WAVE_FORMAT_EXTENSIBLE',
};

/** FLV: header flags, first audio/video tag codec, onMetaData AMF duration. */
function parseFlv(bytes: Uint8Array): MutableInspection {
  const insp = emptyInspection('flv');
  insp.kind = 'video';
  const r = new ByteReader(bytes);
  const sig = r.ascii(3);
  if (sig !== 'FLV') {
    warn(insp, 'FLV signature mismatch');
    return insp;
  }
  const version = r.u8();
  const flags = r.u8();
  const headerSize = r.u32be();
  const hasAudio = (flags & 0x04) !== 0;
  const hasVideo = (flags & 0x01) !== 0;
  insp.formatVersion = `FLV v${version}`;
  insp.container = 'flv';
  r.seek(headerSize);
  let guard = 0;
  while (r.remaining() >= 15 && guard++ < 64) {
    const tagStart = r.position;
    r.u8(); // previous tag size (except before the first — tolerated)
    const tagType = r.u8();
    const dataSize = (r.u8() << 16) | (r.u8() << 8) | r.u8();
    r.skip(4); // timestamp + extended timestamp
    r.skip(3); // stream id
    if (tagType === 18 && dataSize > 0) {
      // Script tag: minimal AMF — "onMetaData" string then ECMA array.
      const amfType = r.u8();
      if (amfType === 0x02) {
        const nameLen = r.u16be();
        const name = r.ascii(nameLen);
        if (name === 'onMetaData') {
          const nextType = r.u8();
          if (nextType === 0x08) {
            r.u32be(); // ECMA array count
            let eGuard = 0;
            while (r.remaining() > 1 && eGuard++ < 64) {
              const keyLen = r.u16be();
              if (keyLen === 0) break;
              const key = r.ascii(keyLen);
              const valueType = r.u8();
              if (valueType === 0x00) {
                const value = r.f64be();
                if (key === 'duration') insp.durationSeconds = value;
                else if (key === 'width') insp.width = Math.round(value);
                else if (key === 'height') insp.height = Math.round(value);
                else insp.metadata[key] = String(Math.round(value * 1000) / 1000);
              } else if (valueType === 0x01) {
                r.u8(); // boolean
              } else if (valueType === 0x02) {
                const len = r.u16be();
                const value = r.ascii(Math.min(len, 64));
                if (key.length > 0 && value.length > 0) insp.metadata[key] = value;
              } else if (valueType === 0x08 || valueType === 0x03 || valueType === 0x0a) {
                break; // nested object/array — stop the shallow walk
              } else {
                break;
              }
            }
          }
        }
      }
      r.seek(tagStart + 15 + dataSize);
    } else if (tagType === 8 && dataSize > 0) {
      const first = r.u8();
      const soundFormat = (first >> 4) & 0x0f;
      const soundRate = (first >> 2) & 0x03;
      const soundSize = (first >> 1) & 0x01;
      const soundType = first & 0x01;
      const flvFormats: Record<number, string> = { 0: 'Linear PCM (LE)', 1: 'ADPCM', 2: 'MP3', 7: 'G.711 A-law', 8: 'G.711 μ-law', 10: 'AAC', 11: 'Speex', 14: 'MP3 8kHz' };
      const flvRates: Record<number, number> = { 0: 5512, 1: 11025, 2: 22050, 3: 44100 };
      insp.streams.push({
        type: 'audio',
        codec: flvFormats[soundFormat] ?? `sound format ${soundFormat}`,
        sampleRate: flvRates[soundRate],
        channels: soundType === 0 ? 2 : 1,
        bitDepth: soundSize === 0 ? 8 : 16,
        extra: {},
      });
      break; // first audio tag is enough
    } else if (tagType === 9 && dataSize > 0) {
      const first = r.u8();
      const frameType = (first >> 4) & 0x0f;
      const codecId = first & 0x0f;
      const flvCodecs: Record<number, string> = { 1: 'JPEG', 2: 'Sorenson H.263', 3: 'Screen video', 4: 'On2 VP6', 5: 'On2 VP6 alpha', 6: 'Screen video v2', 7: 'AVC (H.264)' };
      insp.streams.push({
        type: 'video',
        codec: flvCodecs[codecId] ?? `video codec ${codecId}`,
        extra: { firstFrameType: frameType === 1 ? 'keyframe' : 'interframe' },
      });
      break; // first video tag is enough
    } else {
      r.seek(tagStart + 15 + dataSize);
      if (r.overflowCount() > 0) break;
    }
  }
  if (!hasVideo && hasAudio) insp.kind = 'audio';
  if (insp.durationSeconds === null) warn(insp, 'no onMetaData script tag — duration unknown (live FLV)');
  return insp;
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

/**
 * Inspect a media buffer: sniff the container magic (the optional mimeHint
 * only steers ambiguous cases), run the matching structural parser and
 * return the typed inspection. Never throws — unrecognized or truncated
 * input yields kind 'unknown' with warnings, and each parser failure is
 * contained into a partial result.
 */
export function inspectMedia(bytes: Uint8Array, mimeHint?: string): MediaInspection {
  try {
    const insp = dispatch(bytes, mimeHint ?? '');
    return freeze(insp);
  } catch {
    const fallback = emptyInspection('unknown');
    warn(fallback, 'parser containment: container walk failed');
    return freeze(fallback);
  }
}

function dispatch(bytes: Uint8Array, mimeHint: string): MutableInspection {
  const b0 = bytes[0];
  const b1 = bytes.length > 1 ? bytes[1] : 0;
  const b2 = bytes.length > 2 ? bytes[2] : 0;
  const b3 = bytes.length > 3 ? bytes[3] : 0;
  // JPEG SOI + first marker byte.
  if (b0 === 0xff && b1 === 0xd8) return parseJpeg(bytes);
  if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) return parsePng(bytes);
  if (b0 === 0x47 && b1 === 0x49 && b2 === 0x46) return parseGif(bytes); // "GIF"
  if (b0 === 0x42 && b1 === 0x4d) return parseBmp(bytes); // "BM"
  if ((b0 === 0x49 && b1 === 0x49 && (b2 === 0x2a || b2 === 0x55)) || (b0 === 0x4d && b1 === 0x4d && b2 === 0x00)) {
    if (b2 === 0x2a || b2 === 0x00) return parseTiff(bytes);
    if (b0 === 0x49 && b1 === 0x49 && b2 === 0x55) return parseTiff(bytes); // RW2
  }
  if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46) {
    // RIFF container: WEBP / WAVE / AVI
    const kind = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (kind === 'WEBP') return parseWebp(bytes);
    if (kind === 'WAVE') return parseWav(bytes);
    if (kind === 'AVI ') return parseAvi(bytes);
    const insp = emptyInspection('riff');
    warn(insp, `unhandled RIFF payload '${kind}'`);
    return insp;
  }
  if (b0 === 0x66 && b1 === 0x4c && b2 === 0x61 && b3 === 0x43) return parseFlac(bytes); // fLaC
  if (b0 === 0x4f && b1 === 0x67 && b2 === 0x67 && b3 === 0x53) return parseOgg(bytes); // OggS
  if (b0 === 0x46 && b1 === 0x4c && b2 === 0x56) return parseFlv(bytes); // FLV
  if (b0 === 0x1a && b1 === 0x45 && b2 === 0xdf && b3 === 0xa3) return parseMatroska(bytes);
  if (b0 === 0x00 && b1 === 0x00 && b2 === 0x01 && b3 === 0x00) return parseIco(bytes);
  if (b0 === 0x00 && b1 === 0x00 && b2 === 0x02 && b3 === 0x00) return parseIco(bytes); // cursor variant
  if (b0 === 0x30 && b1 === 0x26 && b2 === 0xb2 && b3 === 0x75) return parseAsf(bytes); // ASF GUID
  if (
    (b0 === 0x49 && b1 === 0x44 && b2 === 0x33) || // ID3v2
    (b0 === 0xff && (b1 & 0xe0) === 0xe0) || // frame sync
    (b0 === 0xff && b1 === 0xfb) // common MPEG1 L3 frame
  ) {
    return parseMp3(bytes);
  }
  // ISO-BMFF: offset-4 'ftyp' or offset-4 'moov' (headerless QuickTime).
  if (bytes.length > 12) {
    const fourcc = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (fourcc === 'ftyp' || fourcc === 'moov' || fourcc === 'mdat' || fourcc === 'wide' || fourcc === 'free' || fourcc === 'skip') {
      const brands = String.fromCharCode(...bytes.slice(8, 12));
      const quicktime = brands.startsWith('qt  ') || mimeHint.includes('quicktime');
      const imageBrands = ['heic', 'heix', 'heif', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1', 'avif', 'avis'];
      if (imageBrands.some((brand) => brands.startsWith(brand))) return parseHeif(bytes);
      return parseMp4(bytes, quicktime);
    }
  }
  if (b0 === 0x46 && b1 === 0x4f && b2 === 0x52 && b3 === 0x4d) {
    // IFF container: AIFF family
    const formType = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (formType === 'AIFF') return parseAiff(bytes, false);
    if (formType === 'AIFC') return parseAiff(bytes, true);
    const insp = emptyInspection('iff');
    warn(insp, `unhandled IFF form '${formType}'`);
    return insp;
  }
  // SVG text probe: <svg or <?xml + svg root within the first 2 KiB.
  if (b0 === 0x3c || b0 === 0xef || (b0 === 0x20 && mimeHint.includes('svg'))) {
    const head = decodeUtf8(bytes.slice(0, 2048));
    if (/<svg[\s>]/.test(head)) return parseSvg(head);
  }
  const unknown = emptyInspection('unknown');
  if (mimeHint.length > 0) warn(unknown, `no structural parser for mime hint '${mimeHint}'`);
  else warn(unknown, 'no media container magic recognized');
  return unknown;
}
