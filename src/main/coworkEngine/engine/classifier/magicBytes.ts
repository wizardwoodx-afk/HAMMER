/**
 * Classifier module — magic-byte detection.
 *
 * Identifies a binary format from the first bytes of a file. Every probe is
 * offset-aware (RIFF/ftyp payloads live at +8/+4) and the checks are ordered
 * most-specific-first so e.g. `PAR1` (Parquet, weak prefix) cannot shadow a
 * ZIP that happens to follow. ZIP containers are further refined by sniffing
 * the first 4 KB for `[Content_Types].xml`, `word/`, `xl/`, `ppt/`,
 * `AndroidManifest.xml` and ODF `mimetype` markers — the entries a real
 * docx/xlsx/pptx/jar/apk always leads with.
 *
 * Pure: consumes a `Uint8Array`, emits plain JSON, never throws.
 */

import { asciiAt, asciiWindow, bytesEqualAt, readU32Be } from "./bytes";
import type { FileCategory } from "./types";

/** A positive magic-byte identification. */
export interface MagicMatch {
  /** Human format name (`PNG`, `ZIP archive (Office document)`). */
  format: string;
  /** Category implied by the format. */
  category: FileCategory;
  /** MIME type. */
  mime: string;
  /** Always true — a magic match is by definition binary. */
  binary: true;
  /** Optional refinement detail (e.g. `Word (docx)`). */
  detail?: string;
}

// ---------------------------------------------------------------------------
// Container refinement
// ---------------------------------------------------------------------------

/** Window searched for ZIP/OLE payload markers. */
const CONTAINER_SNIFF_LIMIT = 4096;

/**
 * Refine a ZIP container by sniffing its leading entries. Local file names
 * are stored uncompressed right after each header, so a docx always exposes
 * `[Content_Types].xml`/`word/` within the first few KB.
 */
function refineZip(head: Uint8Array): MagicMatch {
  const window = asciiWindow(head, 0, Math.min(CONTAINER_SNIFF_LIMIT, head.length));
  if (window.includes("word/")) {
    return {
      format: "ZIP archive (Office document)",
      category: "document",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      binary: true,
      detail: "Word (docx)",
    };
  }
  if (window.includes("xl/")) {
    return {
      format: "ZIP archive (Office document)",
      category: "document",
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      binary: true,
      detail: "Excel (xlsx)",
    };
  }
  if (window.includes("ppt/")) {
    return {
      format: "ZIP archive (Office document)",
      category: "document",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      binary: true,
      detail: "PowerPoint (pptx)",
    };
  }
  if (window.includes("AndroidManifest.xml")) {
    return {
      format: "ZIP archive (Android package)",
      category: "archive",
      mime: "application/vnd.android.package-archive",
      binary: true,
      detail: "apk",
    };
  }
  if (window.includes("META-INF/MANIFEST.MF") || window.includes(".class")) {
    return {
      format: "ZIP archive (Java)",
      category: "archive",
      mime: "application/java-archive",
      binary: true,
      detail: "jar",
    };
  }
  if (window.includes("mimetype")) {
    // ODF stores the mimetype entry FIRST, uncompressed.
    if (window.includes("opendocument.text")) {
      return { format: "ZIP archive (ODF)", category: "document", mime: "application/vnd.oasis.opendocument.text", binary: true, detail: "odt" };
    }
    if (window.includes("opendocument.spreadsheet")) {
      return { format: "ZIP archive (ODF)", category: "document", mime: "application/vnd.oasis.opendocument.spreadsheet", binary: true, detail: "ods" };
    }
    if (window.includes("opendocument.presentation")) {
      return { format: "ZIP archive (ODF)", category: "document", mime: "application/vnd.oasis.opendocument.presentation", binary: true, detail: "odp" };
    }
    if (window.includes("epub")) {
      return { format: "ZIP archive (EPUB)", category: "document", mime: "application/epub+zip", binary: true, detail: "epub" };
    }
  }
  return { format: "ZIP archive", category: "archive", mime: "application/zip", binary: true };
}

/** Map an ISO-BMFF `ftyp` brand to a concrete media type. */
function refineFtyp(head: Uint8Array): MagicMatch | null {
  // Brand is a 4CC at offset 8 (after "ftyp" + minor version is at 4..8).
  const brand = asciiWindow(head, 8, 12);
  const heicBrands = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "hevm", "hevs"]);
  if (brand === "avif" || brand === "avis") {
    return { format: "AVIF image", category: "asset", mime: "image/avif", binary: true };
  }
  if (heicBrands.has(brand)) {
    return { format: "HEIC/HEIF image", category: "asset", mime: "image/heic", binary: true };
  }
  if (brand === "qt  ") {
    return { format: "QuickTime movie", category: "asset", mime: "video/quicktime", binary: true };
  }
  if (brand === "M4A " || brand === "M4B ") {
    return { format: "MPEG-4 audio", category: "asset", mime: "audio/mp4", binary: true };
  }
  if (brand.startsWith("3gp")) {
    return { format: "3GPP video", category: "asset", mime: "video/3gpp", binary: true };
  }
  return { format: "MP4 video", category: "asset", mime: "video/mp4", binary: true };
}

/** Java class vs Mach-O universal binary — both start `CA FE BA BE`. */
function javaOrFatBinary(head: Uint8Array): MagicMatch {
  // Java: bytes 4..7 are the (major<<16|minor) version — modern values put a
  // plausible class-file major (45–69) in byte 7 with zero high bytes.
  // Mach-O fat: bytes 4..7 are the big-endian architecture count, tiny.
  if (head.length >= 8 && head[4] === 0 && head[5] === 0 && head[6] === 0) {
    const major = head[7] ?? 0;
    if (major >= 45 && major <= 69) {
      return { format: "Java class file", category: "binary", mime: "application/java-vm", binary: true };
    }
  }
  return { format: "Mach-O universal binary", category: "binary", mime: "application/x-mach-binary", binary: true };
}

/** PE executable: `MZ` header plus an optional `PE\0\0` check at e_lfanew. */
function peExecutable(head: Uint8Array): MagicMatch {
  const offset = readU32Be(head, 0x3c);
  if (offset > 0 && offset + 4 <= head.length && bytesEqualAt(head, offset, [0x50, 0x45, 0x00, 0x00])) {
    return { format: "PE executable", category: "binary", mime: "application/x-msdownload", binary: true };
  }
  return { format: "PE/DOS executable", category: "binary", mime: "application/x-msdownload", binary: true };
}

// ---------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------

/**
 * Detect the binary format of a file from its leading bytes.
 *
 * @param head - Raw first bytes; 16 bytes is the practical minimum, 4 KB
 *   enables ZIP container refinement.
 * @returns The most specific match, or null when no signature fits (typical
 *   for plain text, which is not this module's job).
 */
export function detectMagicBytes(head: Uint8Array): MagicMatch | null {
  if (head.length < 4) return null;

  // --- Images (strongest, fixed offsets) ---
  if (bytesEqualAt(head, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { format: "PNG image", category: "asset", mime: "image/png", binary: true };
  }
  if (bytesEqualAt(head, 0, [0xff, 0xd8, 0xff])) {
    return { format: "JPEG image", category: "asset", mime: "image/jpeg", binary: true };
  }
  if (asciiAt(head, 0, "GIF87a") || asciiAt(head, 0, "GIF89a")) {
    return { format: "GIF image", category: "asset", mime: "image/gif", binary: true };
  }
  if (asciiAt(head, 0, "BM") && head.length >= 6) {
    return { format: "BMP image", category: "asset", mime: "image/bmp", binary: true };
  }
  if (bytesEqualAt(head, 0, [0x00, 0x00, 0x01, 0x00])) {
    return { format: "Windows icon", category: "asset", mime: "image/vnd.microsoft.icon", binary: true };
  }
  if (bytesEqualAt(head, 0, [0x00, 0x00, 0x02, 0x00])) {
    return { format: "Windows cursor", category: "asset", mime: "image/x-icon", binary: true };
  }
  if (bytesEqualAt(head, 0, [0x49, 0x49, 0x2a, 0x00]) || bytesEqualAt(head, 0, [0x4d, 0x4d, 0x00, 0x2a])) {
    return { format: "TIFF image", category: "asset", mime: "image/tiff", binary: true };
  }

  // --- RIFF containers (type at +8) ---
  if (asciiAt(head, 0, "RIFF") && head.length >= 12) {
    if (asciiAt(head, 8, "WEBP")) return { format: "WebP image", category: "asset", mime: "image/webp", binary: true };
    if (asciiAt(head, 8, "WAVE")) return { format: "WAV audio", category: "asset", mime: "audio/wav", binary: true };
    if (asciiAt(head, 8, "AVI ")) return { format: "AVI video", category: "asset", mime: "video/x-msvideo", binary: true };
    return { format: "RIFF container", category: "asset", mime: "application/octet-stream", binary: true };
  }

  // --- ISO-BMFF (`ftyp` at +4) ---
  if (asciiAt(head, 4, "ftyp") && head.length >= 12) {
    return refineFtyp(head);
  }

  // --- Documents ---
  if (asciiAt(head, 0, "%PDF")) {
    return { format: "PDF document", category: "document", mime: "application/pdf", binary: true };
  }
  if (bytesEqualAt(head, 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return { format: "Legacy Office (OLE2)", category: "document", mime: "application/x-ole-storage", binary: true };
  }

  // --- Archives / compressed ---
  if (
    bytesEqualAt(head, 0, [0x50, 0x4b, 0x03, 0x04]) ||
    bytesEqualAt(head, 0, [0x50, 0x4b, 0x05, 0x06]) ||
    bytesEqualAt(head, 0, [0x50, 0x4b, 0x07, 0x08])
  ) {
    return refineZip(head);
  }
  if (bytesEqualAt(head, 0, [0x1f, 0x8b])) {
    return { format: "gzip archive", category: "archive", mime: "application/gzip", binary: true };
  }
  if (asciiAt(head, 0, "BZh")) {
    return { format: "bzip2 archive", category: "archive", mime: "application/x-bzip2", binary: true };
  }
  if (bytesEqualAt(head, 0, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) {
    return { format: "XZ archive", category: "archive", mime: "application/x-xz", binary: true };
  }
  if (asciiAt(head, 0, "7z\xbc\xaf'\x1c")) {
    return { format: "7-Zip archive", category: "archive", mime: "application/x-7z-compressed", binary: true };
  }
  if (asciiAt(head, 0, "Rar!\x1a\x07")) {
    return { format: "RAR archive", category: "archive", mime: "application/vnd.rar", binary: true };
  }
  if (bytesEqualAt(head, 0, [0x28, 0xb5, 0x2f, 0xfd])) {
    return { format: "Zstandard archive", category: "archive", mime: "application/zstd", binary: true };
  }
  if (bytesEqualAt(head, 0, [0x04, 0x22, 0x4d, 0x18])) {
    return { format: "LZ4 archive", category: "archive", mime: "application/x-lz4", binary: true };
  }
  if (asciiAt(head, 257, "ustar")) {
    return { format: "tar archive", category: "archive", mime: "application/x-tar", binary: true };
  }

  // --- Executables & VM bytecode ---
  if (bytesEqualAt(head, 0, [0x7f, 0x45, 0x4c, 0x46])) {
    return { format: "ELF executable", category: "binary", mime: "application/x-elf", binary: true };
  }
  if (
    bytesEqualAt(head, 0, [0xfe, 0xed, 0xfa, 0xce]) ||
    bytesEqualAt(head, 0, [0xfe, 0xed, 0xfa, 0xcf]) ||
    bytesEqualAt(head, 0, [0xce, 0xfa, 0xed, 0xfe]) ||
    bytesEqualAt(head, 0, [0xcf, 0xfa, 0xed, 0xfe])
  ) {
    return { format: "Mach-O binary", category: "binary", mime: "application/x-mach-binary", binary: true };
  }
  if (bytesEqualAt(head, 0, [0xca, 0xfe, 0xba, 0xbe])) {
    return javaOrFatBinary(head);
  }
  if (asciiAt(head, 0, "MZ")) {
    return peExecutable(head);
  }
  if (bytesEqualAt(head, 0, [0x00, 0x61, 0x73, 0x6d])) {
    return { format: "WebAssembly module", category: "binary", mime: "application/wasm", binary: true };
  }
  if (bytesEqualAt(head, 0, [0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00])) {
    return { format: "Windows shortcut", category: "binary", mime: "application/x-ms-shortcut", binary: true };
  }

  // --- Databases ---
  if (asciiAt(head, 0, "SQLite format 3")) {
    return { format: "SQLite database", category: "data", mime: "application/x-sqlite3", binary: true };
  }
  if (asciiAt(head, 0, "PAR1")) {
    return { format: "Parquet column store", category: "data", mime: "application/x-parquet", binary: true };
  }
  if (
    head.length >= 4 &&
    (head[0] === 0x03 || head[0] === 0x30 || head[0] === 0x31 || head[0] === 0x32 || head[0] === 0xf5 || head[0] === 0xfb) &&
    (head[1] ?? 0) <= 99 && (head[2] ?? 0) <= 99 && (head[3] ?? 0) <= 99 &&
    (head[1] ?? 1) !== 0 // dBase III: version byte + last-update YYMMDD
  ) {
    return { format: "dBase database", category: "data", mime: "application/x-dbf", binary: true };
  }

  // --- Audio (raw containers) ---
  if (asciiAt(head, 0, "ID3")) {
    return { format: "MP3 audio (ID3)", category: "asset", mime: "audio/mpeg", binary: true };
  }
  if (asciiAt(head, 0, "OggS")) {
    return { format: "Ogg container", category: "asset", mime: "audio/ogg", binary: true };
  }
  if (asciiAt(head, 0, "fLaC")) {
    return { format: "FLAC audio", category: "asset", mime: "audio/flac", binary: true };
  }
  if (
    head.length >= 2 &&
    head[0] === 0xff &&
    (head[1]! & 0xe0) === 0xe0 &&
    // MPEG audio version bits must not be reserved (01) and layer != 00.
    ((head[1]! >> 3) & 0x03) !== 0x01 &&
    ((head[1]! >> 1) & 0x03) !== 0x00
  ) {
    return { format: "MP3 audio", category: "asset", mime: "audio/mpeg", binary: true };
  }

  return null;
}
