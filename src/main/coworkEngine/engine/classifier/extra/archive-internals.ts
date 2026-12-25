// ============================================================================
// ARCHIVE INTERNALS — content inventory with per-entry analysis
// ----------------------------------------------------------------------------
// Inventory-grade parsers for the four workhorse archive families, sharing one
// ArchiveInventory contract. Where the base archive-analysis module produces a
// shallow listing, this pack classifies every entry (extension + path-segment
// heuristics), builds a directory-tree summary, an extension census, bundle
// classification (single file / project bundle / dependency dump), compression
// statistics and a security risk list (path traversal, absolute paths, double
// extensions, encrypted entries, oversized entries, zip bombs, setuid bits).
//
// Format specs implemented here (no invented values):
//   ZIP  PKWARE APPNOTE.TXT — §4.3.7 central directory, §4.3.14 EOCD,
//        §4.4.4 general purpose flags (bit 0 encryption, bit 3 data
//        descriptor), §4.4.5 compression methods.
//   TAR  POSIX.1-1988 (ustar, PAX/POSIX.1-2001 extended headers with the
//        "<len> <key>=<value>\n" record format), GNU tar extensions (long
//        name 'L'/'K', base-256 sizes, sparse 'S').
//   GZIP RFC 1952 — §2.3 header/flags, FEXTRA subfield walk, FNAME/FCOMMENT
//        NUL-terminated ISO 8859-1 strings, FHCRC = low 16 bits of the CRC32
//        of the header, ISIZE trailer (uncompressed size mod 2^32).
//   7z   7zFormat.txt (LZMA SDK) — 32-byte signature header, StartHeaderCRC,
//        NextHeaderOffset/Size relative to byte 32, property IDs 0x00-0x19,
//        7-bit LEB128 numbers, coder flags, UTF-16LE file names.
//
// All parsers are pure functions over Uint8Array, bounds-checked via the
// ByteReader from ./media-metadata, never throw, and return typed results
// (Result<T, DomainError>) with warnings/partial flags instead of failing.
// The ZIP layer reuses the typed central-directory reader from ./office-deep.
// ============================================================================

import { ByteReader } from './media-metadata';
import { readZipEntries, ZIP_COMPRESSION_METHODS } from './office-deep';
import { Errors } from '../../shared/wireErrors';
import { err, ok, type Result } from './types';

// ---------------------------------------------------------------------------
// SHARED CONTRACTS
// ---------------------------------------------------------------------------

/** Risk kinds surfaced by the inventory scanners. */
export type ArchiveRiskKind =
  | 'path-traversal'
  | 'absolute-path'
  | 'double-extension'
  | 'encrypted'
  | 'oversized-entry'
  | 'zip-bomb'
  | 'duplicate-name'
  | 'symlink-escape'
  | 'macos-junk'
  | 'sparse-file'
  | 'setuid-bit'
  | 'checksum-mismatch';

export interface ArchiveRisk {
  readonly kind: ArchiveRiskKind;
  readonly detail: string;
  readonly severity: 'info' | 'warning' | 'critical';
}

export interface TopLevelEntry {
  /** Top-level segment name, or 'dir/child' for the second level. */
  readonly name: string;
  /** 'directory' or the inferred entry kind of a top-level file. */
  readonly kind: 'directory' | EntryKind;
  /** Number of archive entries at or below this path. */
  readonly entryCount: number;
}

/**
 * What the archive appears to bundle, derived from path-segment analysis:
 *   single-file       one root file, no directories
 *   project-bundle    VCS metadata, a src/ tree or a project manifest present
 *   dependency-dump   ≥50% of file entries under node_modules/vendor/venv/…
 *   mixed             sources plus build output (dist/, build/, target/) both
 *   empty / unknown   degenerate or unclassifiable
 */
export type BundleKind = 'empty' | 'single-file' | 'project-bundle' | 'dependency-dump' | 'mixed' | 'unknown';

export interface ArchiveInventory {
  readonly format: 'zip' | 'tar' | 'gzip' | '7z';
  readonly entryCount: number;
  /** Sum of entry sizes as declared by the container headers. */
  readonly totalUncompressed: number;
  /** Sum of compressed sizes (null when the format stores none, e.g. plain tar). */
  readonly totalCompressed: number | null;
  /**
   * Expansion ratio: totalUncompressed ÷ totalCompressed (how many bytes a
   * compressed byte expands to). >100 together with >100 MiB uncompressed is
   * the classic zip-bomb signature.
   */
  readonly ratio: number | null;
  /** File-extension census over non-directory entries, e.g. { ts: 12, json: 2 }. */
  readonly extensions: Readonly<Record<string, number>>;
  /** Directory tree summary — up to two levels, capped record count. */
  readonly topLevel: ReadonlyArray<TopLevelEntry>;
  readonly bundleKind: BundleKind;
  /** Compressed bytes per compression method name. */
  readonly perMethod: Readonly<Record<string, number>>;
  readonly risks: ReadonlyArray<ArchiveRisk>;
  readonly warnings: readonly string[];
}

/** Gzip-specific header detail (RFC 1952). */
export interface GzipExtraField {
  /** Subfield identifier byte 1. */
  readonly si1: number;
  /** Subfield identifier byte 2. */
  readonly si2: number;
  readonly length: number;
  /** Printable "SI1SI2" form when both bytes are ASCII, else hex. */
  readonly label: string;
}

export interface GzipInspection {
  /** Compression method — RFC 1952 §2.3.1 defines only 8 (deflate). */
  readonly cm: number;
  readonly flg: number;
  readonly ftext: boolean;
  readonly fhcrc: boolean;
  /** True when the FHCRC field was present and matched the computed CRC. */
  readonly fhcrcValid: boolean | null;
  readonly fextra: boolean;
  readonly fname: boolean;
  readonly fcomment: boolean;
  /** Raw MTIME field (seconds since 1970, 0 = not set). */
  readonly mtimeRaw: number;
  readonly mtimeIso: string | null;
  readonly xfl: number;
  readonly xflLabel: string | null;
  readonly os: number;
  readonly osName: string;
  readonly extraFields: readonly GzipExtraField[];
  /** Original file name from FNAME (ISO 8859-1 per RFC 1952 §2.3.1). */
  readonly originalName: string | null;
  readonly comment: string | null;
  /** Offset where the deflate stream starts (end of the gzip header). */
  readonly deflateStart: number;
  readonly trailerPresent: boolean;
  /** ISIZE from the last 4 bytes: uncompressed size mod 2^32. */
  readonly isize: number | null;
  readonly warnings: readonly string[];
  /** Shared inventory projection (format 'gzip', single virtual entry). */
  readonly inventory: ArchiveInventory;
}

/** 7z-specific detail (7zFormat.txt). */
export interface SevenZipInspection {
  /** Version bytes from the signature header, e.g. '0.4'. */
  readonly version: string;
  readonly startHeaderCrc: number;
  readonly startHeaderCrcValid: boolean;
  readonly nextHeaderOffset: number;
  readonly nextHeaderSize: number;
  readonly nextHeaderCrc: number;
  readonly nextHeaderCrcValid: boolean | null;
  /** True for an archive with no next header (empty archive). */
  readonly emptyArchive: boolean;
  readonly headerKind: 'header' | 'encoded-header' | 'none' | null;
  /** Number of files from kFilesInfo; null when the walk could not reach it. */
  readonly fileCount: number | null;
  readonly directoryCount: number | null;
  /** Solid-storage folders (kFolder count) — null when unknown. */
  readonly folderCount: number | null;
  /** Codec ids seen in main-stream folders, lowercase hex ('030101' = LZMA). */
  readonly methodIds: readonly string[];
  /** Friendly names for the codec ids (raw hex kept when unmapped). */
  readonly methodNames: readonly string[];
  /** Up to 256 decoded file names (UTF-16LE from kName). */
  readonly names: readonly string[];
  /** First kMTime value converted from Windows FILETIME, when present. */
  readonly modifiedTime: string | null;
  readonly totalCompressed: number | null;
  readonly totalUncompressed: number | null;
  /** True when the walk hit a cap/bounds before consuming the whole header. */
  readonly partial: boolean;
  readonly warnings: readonly string[];
  readonly inventory: ArchiveInventory;
}

// ---------------------------------------------------------------------------
// ENTRY KIND INFERENCE — extension table + path-segment heuristics
// ---------------------------------------------------------------------------

export type EntryKind =
  | 'source'
  | 'config'
  | 'document'
  | 'image'
  | 'audio-video'
  | 'font'
  | 'data'
  | 'archive'
  | 'executable'
  | 'text'
  | 'log'
  | 'binary'
  | 'vcs-metadata'
  | 'dependency'
  | 'build-artifact'
  | 'junk'
  | 'directory'
  | 'unknown';

const EXTENSION_KINDS: Readonly<Record<string, EntryKind>> = {
  ts: 'source', tsx: 'source', js: 'source', mjs: 'source', cjs: 'source', jsx: 'source',
  py: 'source', rb: 'source', go: 'source', rs: 'source', java: 'source', kt: 'source',
  c: 'source', h: 'source', cpp: 'source', cxx: 'source', hpp: 'source', cs: 'source',
  swift: 'source', php: 'source', scala: 'source', sh: 'source', bash: 'source', zsh: 'source',
  fish: 'source', ps1: 'source', bat: 'source', sql: 'source', html: 'source', htm: 'source',
  css: 'source', scss: 'source', sass: 'source', less: 'source', vue: 'source', svelte: 'source',
  lua: 'source', pl: 'source', r: 'source', jl: 'source', dart: 'source',
  json: 'config', yaml: 'config', yml: 'config', toml: 'config', ini: 'config', cfg: 'config',
  conf: 'config', env: 'config', properties: 'config', editorconfig: 'config', gitignore: 'config',
  lock: 'config', gradle: 'config', xml: 'data',
  md: 'text', txt: 'text', rst: 'text', adoc: 'text', tex: 'text', org: 'text',
  log: 'log', out: 'log',
  pdf: 'document', doc: 'document', docx: 'document', odt: 'document', rtf: 'document',
  ppt: 'document', pptx: 'document', odp: 'document', epub: 'document', pages: 'document',
  xls: 'data', xlsx: 'data', ods: 'data', csv: 'data', tsv: 'data', parquet: 'data',
  ndjson: 'data', geojson: 'data', db: 'data', sqlite: 'data',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image',
  bmp: 'image', tiff: 'image', tif: 'image', ico: 'image', heic: 'image', avif: 'image',
  mp3: 'audio-video', wav: 'audio-video', flac: 'audio-video', ogg: 'audio-video', m4a: 'audio-video',
  mp4: 'audio-video', mkv: 'audio-video', mov: 'audio-video', avi: 'audio-video', webm: 'audio-video',
  woff: 'font', woff2: 'font', ttf: 'font', otf: 'font', eot: 'font',
  zip: 'archive', gz: 'archive', tgz: 'archive', bz2: 'archive', xz: 'archive', zst: 'archive',
  '7z': 'archive', rar: 'archive', jar: 'archive', war: 'archive', apk: 'archive', ipa: 'archive',
  exe: 'executable', dll: 'executable', so: 'executable', dylib: 'executable', msi: 'executable',
  app: 'executable', deb: 'archive', rpm: 'archive', wasm: 'executable',
  class: 'binary', pyc: 'binary', o: 'binary', obj: 'binary', a: 'binary', lib: 'binary',
  pyd: 'binary', node: 'binary', bin: 'binary', dat: 'binary', wasm_: 'binary',
};

/** Path segments that mark version-control metadata trees. */
const VCS_SEGMENTS = new Set(['.git', '.svn', '.hg', '.bzr', '.cvs', '.gitignore']);
/** Path segments that mark third-party dependency trees. */
const DEPENDENCY_SEGMENTS = new Set([
  'node_modules', 'vendor', 'site-packages', '.venv', 'venv', '__pypackages__',
  'bower_components', 'Godeps', 'packages', 'Pods',
]);
/** Path segments that mark build output trees. */
const BUILD_SEGMENTS = new Set([
  'dist', 'build', 'out', 'target', '.next', '.nuxt', '__pycache__', '.cache',
  'coverage', '.turbo', '.parcel-cache',
]);
/** Path segments that hint at project source trees. */
const SOURCE_SEGMENTS = new Set(['src', 'lib', 'app', 'source', 'test', 'tests', 'spec', 'specs', 'internal', 'cmd']);
/** macOS / Windows resource-fork junk. */
const JUNK_BASENAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '._.DS_Store']);

/** Project manifests at the archive root — the project-bundle signal. */
const PROJECT_MARKER_BASENAMES = new Set([
  'package.json', 'tsconfig.json', 'jsconfig.json', 'cargo.toml', 'go.mod', 'go.sum',
  'pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'gemfile', 'rerun.txt',
  'composer.json', 'pom.xml', 'makefile', 'cmakelists.txt', 'build.gradle', 'build.sbt',
  'deno.json', 'mix.exs', 'dockerfile', 'containerfile', 'docker-compose.yml', 'readme.md',
]);

/** Extensions that make an entry executable when set as the LAST extension. */
const EXECUTABLE_EXTENSIONS = new Set([
  'exe', 'scr', 'bat', 'cmd', 'com', 'pif', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh',
  'ps1', 'psm1', 'lnk', 'dll', 'msi', 'apk', 'jar', 'sh', 'elf', 'so', 'dylib', 'wasm',
]);

/** Document/media extensions whose appearance before an executable one is a lure. */
const LURE_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'jpg', 'jpeg',
  'png', 'gif', 'zip', 'rar', '7z', 'mp3', 'mp4', 'md',
]);

/** Entries larger than this are flagged as oversized (100 MiB). */
const OVERSIZED_ENTRY_BYTES = 100 * 1024 * 1024;
/** Zip-bomb signature: expansion ratio above this … */
const ZIP_BOMB_RATIO = 100;
/** … together with more than this many uncompressed bytes (100 MiB). */
const ZIP_BOMB_TOTAL_BYTES = 100 * 1024 * 1024;
/** Tar walk entry cap — the walk stops and notes the truncation. */
const MAX_TAR_ENTRIES = 5000;
/** Caps for the tree summary. */
const TREE_LEVEL1_CAP = 24;
const TREE_LEVEL2_CAP = 24;
/** Cap for warning-channel noise. */
const MAX_WARNINGS = 16;

function extensionOf(name: string): string | null {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return null;
  return base.slice(dot + 1).toLowerCase();
}

function segmentsOf(name: string): string[] {
  return name.split('/').filter((s) => s.length > 0 && s !== '.');
}

/**
 * Infer an entry's kind. Path segments win over extensions (a .js inside
 * node_modules/ is a dependency, not first-party source); the extension
 * table covers the file-type signal; source/build segments break remaining
 * ties. Mode-based executability (tar) is layered on by the caller.
 */
function inferEntryKind(name: string, isDirectory: boolean): EntryKind {
  if (isDirectory) return 'directory';
  const segments = segmentsOf(name);
  const base = segments.length > 0 ? segments[segments.length - 1] : name;
  if (JUNK_BASENAMES.has(base) || base.startsWith('._') || base === '__MACOSX') return 'junk';
  for (const segment of segments) {
    if (segment === '__MACOSX') return 'junk';
    if (VCS_SEGMENTS.has(segment)) return 'vcs-metadata';
    if (DEPENDENCY_SEGMENTS.has(segment)) return 'dependency';
  }
  const ext = extensionOf(name);
  const byExtension = ext !== null ? EXTENSION_KINDS[ext] : undefined;
  const inBuildTree = segments.some((s) => BUILD_SEGMENTS.has(s));
  if (inBuildTree && (byExtension === 'source' || byExtension === 'config' || byExtension === undefined)) {
    return 'build-artifact';
  }
  if (byExtension !== undefined) return byExtension;
  if (segments.some((s) => SOURCE_SEGMENTS.has(s))) return 'source';
  return 'unknown';
}

// ---------------------------------------------------------------------------
// NORMALIZED ENTRY MODEL + SHARED INVENTORY BUILDER (zip + tar)
// ---------------------------------------------------------------------------

interface InventoryEntry {
  readonly name: string;
  /** Declared uncompressed size (0 for directories/links). */
  readonly size: number;
  readonly compressedSize: number | null;
  readonly isDirectory: boolean;
  readonly isSymlink: boolean;
  /** Unix permission bits when the format carries them (tar always, zip rarely). */
  readonly mode: number | null;
}

interface BundleSignals {
  readonly vcsEntries: number;
  readonly dependencyEntries: number;
  readonly sourceEntries: number;
  readonly buildEntries: number;
  readonly projectMarker: boolean;
}

function classifyBundle(
  fileCount: number,
  dirCount: number,
  signals: BundleSignals,
  topLevelFiles: number,
): BundleKind {
  if (fileCount === 0 && dirCount === 0) return 'empty';
  if (fileCount === 1 && dirCount === 0) return 'single-file';
  if (fileCount > 0 && signals.dependencyEntries / fileCount >= 0.5) return 'dependency-dump';
  if (signals.vcsEntries > 0 || signals.projectMarker || signals.sourceEntries >= 3) return 'project-bundle';
  if (signals.buildEntries > 0 && (signals.sourceEntries > 0 || topLevelFiles > 1)) return 'mixed';
  if (dirCount > 0 && fileCount === 0) return 'empty'; // directories only — nothing to extract
  return 'unknown';
}

/** Build the two-level tree summary from classified entries. */
function buildTopLevelSummary(entries: ReadonlyArray<InventoryEntry>): TopLevelEntry[] {
  const level1 = new Map<string, { count: number; isDir: boolean; kind: EntryKind | null }>();
  const level2 = new Map<string, { count: number; isDir: boolean }>();
  for (const entry of entries) {
    const segments = segmentsOf(entry.name);
    if (segments.length === 0) continue;
    const top = segments[0];
    const one = level1.get(top);
    if (one === undefined) {
      level1.set(top, {
        count: 1,
        isDir: segments.length > 1 || entry.isDirectory,
        kind: segments.length === 1 && !entry.isDirectory ? inferEntryKind(entry.name, false) : null,
      });
    } else {
      one.count += 1;
      if (segments.length > 1) one.isDir = true;
    }
    if (segments.length >= 2) {
      const key = `${top}/${segments[1]}`;
      const two = level2.get(key);
      if (two === undefined) level2.set(key, { count: 1, isDir: segments.length > 2 });
      else two.count += 1;
    }
  }
  const out: TopLevelEntry[] = [];
  const topNames = [...level1.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, TREE_LEVEL1_CAP)
    .map(([name]) => name);
  for (const name of topNames) {
    const info = level1.get(name);
    if (info === undefined) continue;
    out.push({
      name,
      kind: info.isDir ? 'directory' : (info.kind ?? 'unknown'),
      entryCount: info.count,
    });
    if (out.length >= TREE_LEVEL1_CAP + TREE_LEVEL2_CAP) break;
    // Second level only for directories that made the cap.
    const children = [...level2.entries()]
      .filter(([key]) => key.startsWith(`${name}/`))
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 4);
    for (const [key, child] of children) {
      if (out.length >= TREE_LEVEL1_CAP + TREE_LEVEL2_CAP) break;
      out.push({
        name: key,
        kind: child.isDir ? 'directory' : 'unknown',
        entryCount: child.count,
      });
    }
  }
  return out;
}

/** Name-based risk detection shared by the zip and tar scanners. */
function detectNameRisks(entries: ReadonlyArray<InventoryEntry>): ArchiveRisk[] {
  const risks: ArchiveRisk[] = [];
  const traversal: string[] = [];
  const absolute: string[] = [];
  const doubleExt: string[] = [];
  const oversized: string[] = [];
  const macJunk: string[] = [];
  const setuid: string[] = [];
  for (const entry of entries) {
    const normalized = entry.name.replace(/\\/g, '/');
    const base = normalized.slice(normalized.lastIndexOf('/') + 1);
    // Path traversal: any '..' segment.
    if (segmentsOf(normalized).includes('..') || normalized.startsWith('../') || normalized === '..') {
      if (traversal.length < 5) traversal.push(entry.name);
    }
    // Absolute paths (POSIX root or Windows drive/UNC).
    if (
      normalized.startsWith('/') ||
      /^[a-zA-Z]:[\\/]/.test(normalized) ||
      normalized.startsWith('\\\\')
    ) {
      if (absolute.length < 5) absolute.push(entry.name);
    }
    // Double extension: <lure>.<executable> — classic malware naming.
    const parts = base.split('.');
    if (parts.length >= 3) {
      const ext = parts[parts.length - 1].toLowerCase();
      const lure = parts[parts.length - 2].toLowerCase();
      if (EXECUTABLE_EXTENSIONS.has(ext) && LURE_EXTENSIONS.has(lure)) {
        if (doubleExt.length < 5) doubleExt.push(entry.name);
      }
    }
    if (!entry.isDirectory && entry.size > OVERSIZED_ENTRY_BYTES) {
      if (oversized.length < 5) oversized.push(entry.name);
    }
    if (normalized.startsWith('__MACOSX/') || base.startsWith('._') || base === '.DS_Store') {
      if (macJunk.length < 3) macJunk.push(entry.name);
    }
    if (entry.mode !== null && (entry.mode & 0o6000) !== 0) {
      if (setuid.length < 3) setuid.push(entry.name);
    }
  }
  if (traversal.length > 0) {
    risks.push({
      kind: 'path-traversal',
      detail: `entries with '..' segments (would escape the extraction root): ${traversal.join(', ')}${traversal.length >= 5 ? ' …' : ''}`,
      severity: 'critical',
    });
  }
  if (absolute.length > 0) {
    risks.push({
      kind: 'absolute-path',
      detail: `absolute entry paths (e.g. /etc/… or C:\\…): ${absolute.join(', ')}${absolute.length >= 5 ? ' …' : ''}`,
      severity: 'warning',
    });
  }
  if (doubleExt.length > 0) {
    risks.push({
      kind: 'double-extension',
      detail: `document/media name masked with an executable extension: ${doubleExt.join(', ')}${doubleExt.length >= 5 ? ' …' : ''}`,
      severity: 'critical',
    });
  }
  if (oversized.length > 0) {
    risks.push({
      kind: 'oversized-entry',
      detail: `entries larger than ${OVERSIZED_ENTRY_BYTES >> 20} MiB: ${oversized.join(', ')}${oversized.length >= 5 ? ' …' : ''}`,
      severity: 'warning',
    });
  }
  if (macJunk.length > 0) {
    risks.push({
      kind: 'macos-junk',
      detail: `${macJunk.length >= 3 ? '≥3' : String(macJunk.length)} __MACOSX/resource-fork junk entries (safe to drop on extract)`,
      severity: 'info',
    });
  }
  if (setuid.length > 0) {
    risks.push({
      kind: 'setuid-bit',
      detail: `setuid/setgid permission bits present: ${setuid.join(', ')}${setuid.length >= 3 ? ' …' : ''}`,
      severity: 'warning',
    });
  }
  return risks;
}

interface InventoryBuildResult {
  readonly inventory: ArchiveInventory;
  readonly fileCount: number;
}

/**
 * Assemble the shared ArchiveInventory from normalized entries. `extraRisks`
 * carries format-specific findings (zip encryption, bombs, duplicates);
 * `perMethod` the per-method byte accounting (tar passes none).
 */
function buildInventory(
  format: 'zip' | 'tar',
  entries: ReadonlyArray<InventoryEntry>,
  totalCompressed: number | null,
  perMethod: Record<string, number>,
  extraRisks: ReadonlyArray<ArchiveRisk>,
  warnings: string[],
): InventoryBuildResult {
  const extensions: Record<string, number> = {};
  let fileCount = 0;
  let dirCount = 0;
  let totalUncompressed = 0;
  let vcsEntries = 0;
  let dependencyEntries = 0;
  let sourceEntries = 0;
  let buildEntries = 0;
  let topLevelFiles = 0;
  let projectMarker = false;
  for (const entry of entries) {
    const kind = inferEntryKind(entry.name, entry.isDirectory);
    if (entry.isDirectory) dirCount += 1;
    else fileCount += 1;
    if (!entry.isDirectory) {
      totalUncompressed += entry.size;
      const ext = extensionOf(entry.name);
      if (ext !== null) extensions[ext] = (extensions[ext] ?? 0) + 1;
    }
    if (kind === 'vcs-metadata') vcsEntries += 1;
    else if (kind === 'dependency') dependencyEntries += 1;
    else if (kind === 'source') sourceEntries += 1;
    else if (kind === 'build-artifact') buildEntries += 1;
    const segments = segmentsOf(entry.name);
    if (segments.length === 1 && !entry.isDirectory) topLevelFiles += 1;
    if (segments.length === 1 && PROJECT_MARKER_BASENAMES.has(segments[0].toLowerCase())) {
      projectMarker = true;
    }
  }
  const bundleKind = classifyBundle(fileCount, dirCount, {
    vcsEntries,
    dependencyEntries,
    sourceEntries,
    buildEntries,
    projectMarker,
  }, topLevelFiles);
  const ratio =
    totalCompressed !== null && totalCompressed > 0 && totalUncompressed > 0
      ? Math.round((totalUncompressed / totalCompressed) * 10000) / 10000
      : null;
  const risks = [...detectNameRisks(entries), ...extraRisks];
  const inventory: ArchiveInventory = {
    format,
    entryCount: entries.length,
    totalUncompressed,
    totalCompressed,
    ratio,
    extensions,
    topLevel: buildTopLevelSummary(entries),
    bundleKind,
    perMethod,
    risks,
    warnings: warnings.slice(0, MAX_WARNINGS),
  };
  return { inventory, fileCount };
}

function pushWarning(warnings: string[], note: string): void {
  if (warnings.length < MAX_WARNINGS) warnings.push(note);
}

// ---------------------------------------------------------------------------
// CRC-32 (IEEE 802.3 reflected polynomial 0xEDB88320) — used for the gzip
// FHCRC check (RFC 1952: CRC16 is the low half of the header's CRC32) and for
// 7z header verification (StartHeaderCRC / NextHeaderCRC).
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// ZIP INVENTORY — reuses the typed central-directory reader from office-deep
// ---------------------------------------------------------------------------

/**
 * Inventory a ZIP container. Per-entry analysis: extension census, tree
 * summary, bundle classification, per-method compressed bytes, duplicate
 * names, encryption (flags bit 0 / method 99), oversized entries and the
 * zip-bomb heuristic (expansion ratio > 100× with > 100 MiB uncompressed).
 */
export function inspectZip(bytes: Uint8Array): Result<ArchiveInventory> {
  const zip = readZipEntries(bytes);
  if (!zip.ok) return zip;
  const entries = zip.value.entries;
  const warnings: string[] = [];
  if (zip.value.truncated) {
    pushWarning(warnings, `central directory truncated at the sanity cap — inventory covers the first ${entries.length} entries`);
  }
  if (zip.value.comment.length > 0) {
    pushWarning(warnings, `archive comment: "${zip.value.comment.slice(0, 80)}"`);
  }

  const inventoryEntries: InventoryEntry[] = [];
  const perMethod: Record<string, number> = {};
  const seenNames = new Set<string>();
  const duplicateNames: string[] = [];
  const encryptedNames: string[] = [];
  let totalCompressed = 0;

  for (const entry of entries) {
    const methodName = ZIP_COMPRESSION_METHODS[entry.method] ?? `method-${entry.method}`;
    if (!entry.isDirectory) {
      perMethod[methodName] = (perMethod[methodName] ?? 0) + entry.compressedSize;
      totalCompressed += entry.compressedSize;
    }
    // General purpose bit 0 = encrypted (APPNOTE §4.4.4); method 99 = WinZip AES.
    if ((entry.flags & 0x01) !== 0 || entry.method === 99) {
      if (encryptedNames.length < 5) encryptedNames.push(entry.name);
    }
    if (seenNames.has(entry.name)) {
      if (duplicateNames.length < 5) duplicateNames.push(entry.name);
    } else {
      seenNames.add(entry.name);
    }
    inventoryEntries.push({
      name: entry.name,
      size: entry.uncompressedSize,
      compressedSize: entry.compressedSize,
      isDirectory: entry.isDirectory,
      isSymlink: false, // zip unix symlink bits live in external attrs, not carried by ZipEntryView
      mode: null,
    });
  }

  const extraRisks: ArchiveRisk[] = [];
  if (encryptedNames.length > 0) {
    extraRisks.push({
      kind: 'encrypted',
      detail: `${encryptedNames.length >= 5 ? '≥5' : String(encryptedNames.length)} encrypted entries (general purpose bit 0 / AES): ${encryptedNames.join(', ')}${encryptedNames.length >= 5 ? ' …' : ''}`,
      severity: 'warning',
    });
  }
  if (duplicateNames.length > 0) {
    extraRisks.push({
      kind: 'duplicate-name',
      detail: `duplicate central-directory names (later entries overwrite on extract): ${duplicateNames.join(', ')}${duplicateNames.length >= 5 ? ' …' : ''}`,
      severity: 'warning',
    });
  }
  let totalUncompressed = 0;
  for (const entry of inventoryEntries) totalUncompressed += entry.isDirectory ? 0 : entry.size;
  if (
    totalCompressed > 0 &&
    totalUncompressed > ZIP_BOMB_TOTAL_BYTES &&
    totalUncompressed / totalCompressed > ZIP_BOMB_RATIO
  ) {
    extraRisks.push({
      kind: 'zip-bomb',
      detail: `expansion ratio ${Math.round((totalUncompressed / totalCompressed) * 10) / 10}× with ${(totalUncompressed / (1024 * 1024)).toFixed(1)} MiB declared uncompressed — classic bomb signature, extraction must stream with caps`,
      severity: 'critical',
    });
  }

  const { inventory } = buildInventory('zip', inventoryEntries, totalCompressed, perMethod, extraRisks, warnings);
  return ok(inventory);
}

// ---------------------------------------------------------------------------
// TAR — 512-byte header walk (POSIX ustar, pax, GNU extensions)
// ---------------------------------------------------------------------------
// Header layout (POSIX.1-1988 / ustar, offsets in bytes):
//     0   name[100]        100 mode[8]         108 uid[8]      116 gid[8]
//   124   size[12]         136 mtime[12]       148 chksum[8]   156 typeflag[1]
//   157   linkname[100]    257 magic[6]        263 version[2]  265 uname[32]
//   297   gname[32]        329 devmajor[8]     337 devminor[8] 345 prefix[155]
// Numeric fields are octal ASCII with NUL/space padding; GNU tar writes
// base-256 binary instead when the high bit of the first byte is set.
// ---------------------------------------------------------------------------

const TAR_BLOCK_SIZE = 512;
const TAR_DATA_CAP = 64 * 1024; // cap on pax/GNU long-name record payloads we read

/** Field as a latin-1 string cut at the first NUL (tar strings are byte-oriented). */
function tarFieldString(bytes: Uint8Array, offset: number, length: number): string {
  if (offset < 0 || offset + length > bytes.length) return '';
  let out = '';
  for (let i = 0; i < length; i++) {
    const b = bytes[offset + i];
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out;
}

interface TarNumeric {
  readonly value: number | null;
  readonly huge: boolean;
  readonly malformed: boolean;
}

/**
 * Parse one numeric header field: octal ASCII (the POSIX form) or GNU
 * base-256 (first byte high bit set — the remaining bits are a big-endian
 * binary number covering the whole field).
 */
function parseTarNumeric(field: Uint8Array): TarNumeric {
  if (field.length === 0) return { value: null, huge: false, malformed: true };
  if ((field[0] & 0x80) !== 0) {
    // GNU base-256: bit 7 of byte 0 is the marker, bit 6 a sign flag (unused
    // for sizes); the low 7 bits of byte 0 plus the remaining bytes are the value.
    let value = field[0] & 0x7f;
    for (let i = 1; i < field.length; i++) {
      if (value > Number.MAX_SAFE_INTEGER / 256) return { value: null, huge: true, malformed: false };
      value = value * 256 + field[i];
    }
    if (value > Number.MAX_SAFE_INTEGER) return { value: null, huge: true, malformed: false };
    return { value, huge: false, malformed: false };
  }
  let text = '';
  for (let i = 0; i < field.length; i++) {
    const b = field[i];
    if (b === 0 || b === 0x20) break; // NUL or space terminator
    text += String.fromCharCode(b);
  }
  if (text.length === 0) return { value: 0, huge: false, malformed: false };
  if (!/^[0-7]+$/.test(text)) return { value: null, huge: false, malformed: true };
  return { value: parseInt(text, 8), huge: false, malformed: false };
}

/**
 * Header checksum verification: the stored chksum is the sum of all 512
 * header bytes with the chksum field (148..156) replaced by ASCII spaces,
 * written in octal. Old tars computed it over signed chars, so both sums
 * are accepted (warn on signed-only matches).
 */
function tarChecksums(header: Uint8Array): { readonly unsigned: number; readonly signed: number } {
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
    const b = i >= 148 && i < 156 ? 0x20 : header[i];
    unsigned += b;
    signed += b < 128 ? b : b - 256;
  }
  return { unsigned, signed };
}

/**
 * Parse pax extended-header records (POSIX.1-2001): each record is
 * "<length> <key>=<value>\n" where length counts the whole record including
 * the length digits, the space, the body and the trailing newline.
 */
function parsePaxRecords(data: string): Map<string, string> {
  const records = new Map<string, string>();
  let pos = 0;
  while (pos < data.length) {
    const spaceIndex = data.indexOf(' ', pos);
    if (spaceIndex < 0) break;
    const lengthText = data.slice(pos, spaceIndex);
    if (!/^[0-9]+$/.test(lengthText)) break;
    const recordLength = Number(lengthText);
    if (recordLength <= spaceIndex - pos + 1 || pos + recordLength > data.length) break;
    const body = data.slice(spaceIndex + 1, pos + recordLength);
    const equals = body.indexOf('=');
    if (equals > 0) {
      let value = body.slice(equals + 1);
      if (value.endsWith('\n')) value = value.slice(0, -1);
      records.set(body.slice(0, equals), value);
    }
    pos += recordLength;
  }
  return records;
}

/**
 * Inventory a tar archive: header walk at 512-byte strides with octal and
 * GNU base-256 numeric parsing, checksum verification (warn but continue on
 * mismatch), ustar prefix composition, GNU long names ('L'/'K'), pax 'x'/'g'
 * headers with path overrides, sparse-file ('S') warnings, symlink/hardlink
 * classification (including escape analysis) and the shared per-entry
 * inventory. The walk stops at 5000 entries or at the first block that is
 * neither a plausible header nor the all-NUL end marker.
 */
export function inspectTar(bytes: Uint8Array): Result<ArchiveInventory> {
  if (bytes.length < TAR_BLOCK_SIZE) {
    return err(Errors.invalidInput(`buffer too small for a tar header (${bytes.length} bytes, need ${TAR_BLOCK_SIZE})`));
  }
  const warnings: string[] = [];
  const inventoryEntries: InventoryEntry[] = [];
  let pos = 0;
  let pendingLongName: string | null = null;
  let pendingLongLink: string | null = null;
  let pendingPaxPath: string | null = null;
  const globalPax = new Map<string, string>();
  let checksumMismatches = 0;
  let sparseCount = 0;
  let symlinkEscapes = 0;
  let magicStyleSeen: 'ustar-posix' | 'ustar-gnu' | 'v7' | null = null;
  let usedPax = false;
  let usedGnuLongName = false;
  let capTruncated = false;
  let guard = 0;

  while (pos + TAR_BLOCK_SIZE <= bytes.length && guard < 100000) {
    guard += 1;
    const header = bytes.subarray(pos, pos + TAR_BLOCK_SIZE);
    // Two all-NUL blocks terminate the archive (POSIX); one is tolerated.
    let allNul = true;
    for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
      if (header[i] !== 0) {
        allNul = false;
        break;
      }
    }
    if (allNul) break;

    const magic = tarFieldString(header, 257, 6);
    const storedChksum = parseTarNumeric(header.subarray(148, 156));
    const sums = tarChecksums(header);
    const checksumOk =
      storedChksum.value !== null &&
      (storedChksum.value === sums.unsigned || storedChksum.value === sums.signed);
    // POSIX ustar writes magic "ustar\0" + version "00"; GNU tar writes magic
    // "ustar " + version " \0". Old v7 headers carry no magic at all — for
    // those the checksum is the only validity signal.
    const isUstarPosix = magic === 'ustar' && header[262] === 0;
    const isUstarGnu = magic === 'ustar ';
    const isUstar = isUstarPosix || isUstarGnu;
    if (!isUstar && !checksumOk) {
      // Neither ustar magic nor a valid checksum — treat as garbage, stop.
      pushWarning(warnings, `header at offset ${pos} has no ustar magic and a bad checksum — stopping the walk`);
      break;
    }
    if (!checksumOk) {
      checksumMismatches += 1;
    }
    if (magicStyleSeen === null) {
      if (isUstarPosix) magicStyleSeen = 'ustar-posix';
      else if (isUstarGnu) magicStyleSeen = 'ustar-gnu';
      else magicStyleSeen = 'v7';
    }

    const typeflag = String.fromCharCode(header[156] === 0 ? 0x30 : header[156]);
    const sizeField = parseTarNumeric(header.subarray(124, 136));
    if (sizeField.malformed || sizeField.value === null) {
      pushWarning(warnings, `malformed size field at offset ${pos} — stopping the walk`);
      break;
    }
    if (sizeField.huge) {
      pushWarning(warnings, `size field at offset ${pos} exceeds 2^53 (GNU base-256) — stopping the walk`);
      break;
    }
    const size = sizeField.value;
    const modeField = parseTarNumeric(header.subarray(100, 108));
    const mode = modeField.value;
    const dataStart = pos + TAR_BLOCK_SIZE;
    const paddedSize = size % TAR_BLOCK_SIZE === 0 ? size : size + (TAR_BLOCK_SIZE - (size % TAR_BLOCK_SIZE));

    // ---- meta records: their payload describes the NEXT real entry --------
    if (typeflag === 'L' || typeflag === 'K') {
      const len = Math.min(size, TAR_DATA_CAP);
      if (dataStart + len <= bytes.length) {
        const raw = tarFieldString(bytes, dataStart, len);
        if (typeflag === 'L') pendingLongName = raw;
        else pendingLongLink = raw;
      }
      usedGnuLongName = true;
      pos = dataStart + paddedSize;
      continue;
    }
    if (typeflag === 'x' || typeflag === 'g') {
      const len = Math.min(size, TAR_DATA_CAP);
      if (dataStart + len <= bytes.length) {
        const records = parsePaxRecords(tarFieldString(bytes, dataStart, len));
        if (typeflag === 'x') {
          const path = records.get('path');
          if (path !== undefined) pendingPaxPath = path;
          const linkpath = records.get('linkpath');
          if (linkpath !== undefined) pendingLongLink = linkpath;
          usedPax = true;
        } else {
          for (const [key, value] of records) {
            if (!globalPax.has(key)) globalPax.set(key, value);
          }
          usedPax = true;
        }
      }
      pos = dataStart + paddedSize;
      continue;
    }

    // ---- real entry --------------------------------------------------------
    let name = tarFieldString(header, 0, 100);
    const prefix = tarFieldString(header, 345, 155);
    if (prefix.length > 0 && isUstarPosix) name = `${prefix}/${name}`;
    if (pendingLongName !== null) {
      name = pendingLongName;
      pendingLongName = null;
    }
    if (pendingPaxPath !== null) {
      name = pendingPaxPath;
      pendingPaxPath = null;
    }
    const globalPath = globalPax.get('path');
    if (globalPath !== undefined && pendingPaxPath === null && name.length === 0) name = globalPath;

    if (name.length > 0) {
      if (inventoryEntries.length >= MAX_TAR_ENTRIES) {
        capTruncated = true;
        break;
      }
      const isDir = typeflag === '5' || name.endsWith('/');
      const isSymlink = typeflag === '2';
      const isHardlink = typeflag === '1';
      const isFile = typeflag === '0' || typeflag === '\0' || typeflag === '7';
      let linkTarget: string | null = null;
      if (isSymlink || isHardlink) {
        linkTarget = tarFieldString(header, 157, 257);
        if (pendingLongLink !== null) {
          linkTarget = pendingLongLink;
          pendingLongLink = null;
        }
      }
      if (pendingLongLink !== null) pendingLongLink = null;
      if (typeflag === 'S') {
        sparseCount += 1;
      }
      // Symlink escape: target resolves outside the archive root.
      if (isSymlink && linkTarget !== null && linkTarget.startsWith('/')) {
        symlinkEscapes += 1;
      } else if (isSymlink && linkTarget !== null && linkTarget.startsWith('../')) {
        // A ../ target is only an escape when the link itself sits at root
        // depth; approximate honestly and flag all ../ targets.
        symlinkEscapes += 1;
      }
      if (isFile || isDir || isSymlink || isHardlink || typeflag === 'S') {
        inventoryEntries.push({
          name,
          size: isFile || typeflag === 'S' ? size : 0,
          compressedSize: null, // tar stores no compressed sizes
          isDirectory: isDir,
          isSymlink,
          mode,
        });
      } else {
        // Devices ('3'/'4'), FIFOs ('6'), volume headers ('V'), vendor flags.
        inventoryEntries.push({
          name,
          size: 0,
          compressedSize: null,
          isDirectory: false,
          isSymlink: false,
          mode,
        });
      }
    }
    pos = dataStart + paddedSize;
  }

  if (checksumMismatches > 0) {
    pushWarning(warnings, `${checksumMismatches} header checksum mismatches (walk continued per the analysis contract)`);
  }
  if (sparseCount > 0) {
    pushWarning(warnings, `${sparseCount} GNU sparse entries (typeflag 'S') — stored size is the padded on-disk size, not the logical file size`);
  }
  if (symlinkEscapes > 0) {
    pushWarning(warnings, `${symlinkEscapes} symlinks target paths outside the archive root`);
  }
  if (capTruncated) {
    pushWarning(warnings, `entry cap reached (${MAX_TAR_ENTRIES}) — inventory covers the archive prefix only`);
  }
  if (magicStyleSeen !== null) {
    const style =
      magicStyleSeen === 'ustar-posix' ? 'POSIX ustar' : magicStyleSeen === 'ustar-gnu' ? 'GNU tar' : 'old-style v7';
    const extras: string[] = [];
    if (usedPax) extras.push('pax extended headers');
    if (usedGnuLongName) extras.push('GNU long names');
    pushWarning(
      warnings,
      `header format: ${style}${extras.length > 0 ? ` + ${extras.join(' + ')}` : ''}`,
    );
  }

  // Tar carries no compression — sizes are exact; risks are name-based plus
  // the symlink-escape finding collected above.
  const extraRisks: ArchiveRisk[] = [];
  if (symlinkEscapes > 0) {
    extraRisks.push({
      kind: 'symlink-escape',
      detail: `${symlinkEscapes} symlink targets point outside the archive root (absolute or ../ paths)`,
      severity: 'warning',
    });
  }
  const { inventory } = buildInventory('tar', inventoryEntries, null, {}, extraRisks, warnings);
  return ok(inventory);
}

// ---------------------------------------------------------------------------
// GZIP — RFC 1952 header walk (the deflate member itself is NOT inflated)
// ----------------------------------------------------------------------------
// Why no decompression: a streaming inflate of arbitrary member data is out
// of scope for the inventory contract (memory-bounded metadata extraction
// only). The header — magic, CM, FLG bits, MTIME, XFL, OS, FEXTRA
// subfields, FNAME, FCOMMENT, FHCRC — plus the ISIZE trailer give the full
// header-level picture, including verification of the header CRC16 (the
// low 16 bits of the CRC32 over all header bytes before the CRC16 field).
// Note: a .gz file may concatenate several members; the ISIZE at the very
// end belongs to the LAST member — without inflating, member boundaries
// cannot be located, so single-member assumption is documented here.
// ---------------------------------------------------------------------------

/** RFC 1952 §2.3.1.2 OS byte table (the only 13 defined values + unknown). */
export const GZIP_OS_NAMES: Readonly<Record<number, string>> = {
  0: 'FAT / MS-DOS',
  1: 'Amiga',
  2: 'VMS',
  3: 'Unix',
  4: 'VM/CMS',
  5: 'Atari TOS',
  6: 'HPFS (NT)',
  7: 'Macintosh (classic, CR line breaks)',
  8: 'Z-System',
  9: 'CP/M',
  10: 'TOPS-20',
  11: 'NTFS (NT)',
  12: 'QDOS',
  13: 'Acorn RISCOS',
  255: 'unknown',
};

/** RFC 1952 §2.3.1.1 XFL values. */
export const GZIP_XFL_LABELS: Readonly<Record<number, string>> = {
  2: 'maximum compression (slowest algorithm)',
  4: 'fastest algorithm',
};

/** FLG bit assignments (RFC 1952 §2.3.1.1). */
const FTEXT = 0x01;
const FHCRC = 0x02;
const FEXTRA = 0x04;
const FNAME = 0x08;
const FCOMMENT = 0x10;

function gzipLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/** NUL-terminated ISO 8859-1 string with a length cap; null when unterminated. */
function readNullTerminated(r: ByteReader, cap: number): { text: string; terminated: boolean } {
  const collected: number[] = [];
  while (r.remaining() > 0 && collected.length < cap) {
    const b = r.u8();
    if (b === 0) return { text: gzipLatin1(new Uint8Array(collected)), terminated: true };
    collected.push(b);
  }
  return { text: gzipLatin1(new Uint8Array(collected)), terminated: false };
}

/**
 * Inspect a gzip header. Errors only for structural impossibilities (bad
 * magic, CM ≠ 8, truncated); everything else lands in warnings. The
 * returned GzipInspection embeds the shared ArchiveInventory projection.
 */
export function inspectGzip(bytes: Uint8Array): Result<GzipInspection> {
  if (bytes.length < 10) {
    return err(Errors.invalidInput(`buffer too small for a gzip header (${bytes.length} bytes, need 10)`));
  }
  const warnings: string[] = [];
  const r = new ByteReader(bytes);
  const id1 = r.u8();
  const id2 = r.u8();
  if (id1 !== 0x1f || id2 !== 0x8b) {
    return err(Errors.invalidInput(`magic ${id1.toString(16)} ${id2.toString(16)} is not the gzip ID1/ID2 (1f 8b, RFC 1952 §2.3.1)`));
  }
  const cm = r.u8();
  if (cm !== 8) {
    return err(Errors.invalidInput(`CM=${cm} — RFC 1952 §2.3.1 defines only CM=8 (deflate)`));
  }
  const flg = r.u8();
  const mtimeRaw = r.u32le();
  const xfl = r.u8();
  const os = r.u8();

  const extraFields: GzipExtraField[] = [];
  if ((flg & FEXTRA) !== 0) {
    const xlen = r.u16le();
    let consumed = 0;
    while (consumed + 4 <= xlen && r.remaining() >= 4) {
      const si1 = r.u8();
      const si2 = r.u8();
      const len = r.u16le();
      consumed += 4;
      const bounded = Math.min(len, r.remaining(), 65535);
      r.skip(bounded);
      consumed += len;
      const printable =
        si1 >= 0x20 && si1 < 0x7f && si2 >= 0x20 && si2 < 0x7f
          ? `${String.fromCharCode(si1)}${String.fromCharCode(si2)}`
          : `${si1.toString(16).padStart(2, '0')}${si2.toString(16).padStart(2, '0')}`;
      extraFields.push({ si1, si2, length: len, label: printable });
      if (consumed >= xlen) break;
      if (r.remaining() === 0) {
        pushWarning(warnings, 'FEXTRA subfield walk ran past the end of the buffer');
        break;
      }
    }
    if (consumed < xlen && r.remaining() > 0) {
      r.skip(Math.min(xlen - consumed, r.remaining()));
      pushWarning(warnings, `FEXTRA length (${xlen}) exceeded the subfield data actually present`);
    }
  }

  let originalName: string | null = null;
  if ((flg & FNAME) !== 0) {
    const result = readNullTerminated(r, 4096);
    originalName = result.text.length > 0 ? result.text : null;
    if (!result.terminated) pushWarning(warnings, 'FNAME string is not NUL-terminated before the buffer end');
  }

  let comment: string | null = null;
  if ((flg & FCOMMENT) !== 0) {
    const result = readNullTerminated(r, 4096);
    comment = result.text.length > 0 ? result.text : null;
    if (!result.terminated) pushWarning(warnings, 'FCOMMENT string is not NUL-terminated before the buffer end');
  }

  let fhcrcValid: boolean | null = null;
  if ((flg & FHCRC) !== 0) {
    const crc16 = r.u16le();
    // CRC16 is the low 16 bits of the CRC32 over all header bytes up to but
    // not including the CRC16 field itself (RFC 1952 §2.3.1.2).
    fhcrcValid = (crc32(bytes.subarray(0, r.position - 2)) & 0xffff) === crc16;
    if (!fhcrcValid) pushWarning(warnings, 'FHCRC header CRC16 mismatch — header is corrupt or modified');
  }

  const deflateStart = r.position;
  if (deflateStart >= bytes.length) {
    pushWarning(warnings, 'no deflate payload after the header');
  }

  // ISIZE trailer — the last 4 bytes hold the uncompressed size mod 2^32 of
  // the final member (multi-member files cannot be split without inflating).
  const trailerPresent = bytes.length >= deflateStart + 8;
  let isize: number | null = null;
  if (trailerPresent) {
    const t = new ByteReader(bytes, bytes.length - 4);
    isize = t.u32le();
  } else {
    pushWarning(warnings, 'trailer (CRC32 + ISIZE) missing or incomplete');
  }

  const mtimeIso =
    mtimeRaw > 0 && mtimeRaw * 1000 <= 8640000000000000
      ? new Date(mtimeRaw * 1000).toISOString()
      : null;

  const totalCompressed = bytes.length;
  const ratio = isize !== null && isize > 0 ? Math.round((isize / totalCompressed) * 10000) / 10000 : null;
  const perMethod: Record<string, number> = {};
  perMethod.deflate = Math.max(bytes.length - deflateStart - (trailerPresent ? 8 : 0), 0);

  const inventory: ArchiveInventory = {
    format: 'gzip',
    entryCount: 1,
    totalUncompressed: isize ?? 0,
    totalCompressed,
    ratio,
    extensions: originalName !== null
      ? { [(originalName.split('.').pop() ?? '').toLowerCase()]: 1 }
      : {},
    topLevel: [],
    bundleKind: 'single-file',
    perMethod,
    risks:
      isize !== null && isize > ZIP_BOMB_TOTAL_BYTES && ratio !== null && ratio > ZIP_BOMB_RATIO
        ? [{
            kind: 'zip-bomb',
            detail: `declared expansion ratio ${ratio}× with ${(isize / (1024 * 1024)).toFixed(1)} MiB uncompressed — decompress with streaming caps only`,
            severity: 'critical',
          }]
        : [],
    warnings,
  };

  return ok({
    cm,
    flg,
    ftext: (flg & FTEXT) !== 0,
    fhcrc: (flg & FHCRC) !== 0,
    fhcrcValid,
    fextra: (flg & FEXTRA) !== 0,
    fname: (flg & FNAME) !== 0,
    fcomment: (flg & FCOMMENT) !== 0,
    mtimeRaw,
    mtimeIso,
    xfl,
    xflLabel: GZIP_XFL_LABELS[xfl] ?? null,
    os,
    osName: GZIP_OS_NAMES[os] ?? `unknown (${os})`,
    extraFields,
    originalName,
    comment,
    deflateStart,
    trailerPresent,
    isize,
    warnings,
    inventory,
  });
}

// ---------------------------------------------------------------------------
// 7Z — signature header + bounded next-header property walk (7zFormat.txt)
// ----------------------------------------------------------------------------
// Signature header (32 bytes):
//   0..6   '7z' BC AF 27 1C
//   6..8   version (major.minor; 0.4 is current, 0.3/0.2 historical)
//   8..12  StartHeaderCRC (CRC32 of bytes 12..32)
//   12..20 NextHeaderOffset (relative to byte 32)
//   20..28 NextHeaderSize
//   28..32 NextHeaderCRC (CRC32 of the next header bytes)
// The next header is a property tree. Property IDs (7zFormat.txt):
//   0x00 kEnd                0x01 kHeader            0x02 kArchiveProperties
//   0x03 kAdditionalStreamsInfo  0x04 kMainStreamsInfo  0x05 kFilesInfo
//   0x06 kPackInfo           0x07 kUnpackInfo        0x08 kSubStreamsInfo
//   0x09 kSize               0x0a kCRC               0x0b kFolder
//   0x0c kCodersUnpackSize   0x0d kNumUnpackStream   0x0e kEmptyStream
//   0x0f kEmptyFile          0x10 kAnti             0x11 kName
//   0x12 kCTime              0x13 kATime            0x14 kMTime
//   0x15 kWinAttributes      0x16 kComment          0x17 kEncodedHeader
//   0x18 kStartPos           0x19 kDummy
// Numbers are 7-bit LEB128 varints. The walk is depth-capped and node-capped;
// anything it cannot fully consume is reported honestly as partial.
// ---------------------------------------------------------------------------

const SEVEN_ZIP_SIGNATURE = '7z\xBC\xAF\x27\x1C';

/** Property IDs as defined by 7zFormat.txt (exported for reference use). */
export const SEVEN_ZIP_PROPERTY_IDS: Readonly<Record<number, string>> = {
  0x00: 'kEnd',
  0x01: 'kHeader',
  0x02: 'kArchiveProperties',
  0x03: 'kAdditionalStreamsInfo',
  0x04: 'kMainStreamsInfo',
  0x05: 'kFilesInfo',
  0x06: 'kPackInfo',
  0x07: 'kUnpackInfo',
  0x08: 'kSubStreamsInfo',
  0x09: 'kSize',
  0x0a: 'kCRC',
  0x0b: 'kFolder',
  0x0c: 'kCodersUnpackSize',
  0x0d: 'kNumUnpackStream',
  0x0e: 'kEmptyStream',
  0x0f: 'kEmptyFile',
  0x10: 'kAnti',
  0x11: 'kName',
  0x12: 'kCTime',
  0x13: 'kATime',
  0x14: 'kMTime',
  0x15: 'kWinAttributes',
  0x16: 'kComment',
  0x17: 'kEncodedHeader',
  0x18: 'kStartPos',
  0x19: 'kDummy',
};

/** Codec class ids (byte strings, hex keys) — LZMA SDK method registry. */
export const SEVEN_ZIP_CODEC_NAMES: Readonly<Record<string, string>> = {
  '00': 'Copy',
  '03': 'Delta',
  '030101': 'LZMA',
  '03010101': 'LZMA2',
  '03030103': 'BCJ (x86)',
  '03030104': 'BCJ (IA64)',
  '03030105': 'BCJ (ARM)',
  '03030107': 'BCJ (ARM Thumb)',
  '03030108': 'BCJ (SPARC)',
  '0303011a': 'BCJ (PowerPC)',
  '0303011b': 'BCJ2',
  '030401': 'PPMd',
  '040108': 'Deflate',
  '040202': 'BZip2',
  '04f71101': 'Zstandard',
  '06f10701': 'AES-256 + SHA-256',
};

const K_END = 0x00;
const K_HEADER = 0x01;
const K_ARCHIVE_PROPERTIES = 0x02;
const K_ADDITIONAL_STREAMS_INFO = 0x03;
const K_MAIN_STREAMS_INFO = 0x04;
const K_FILES_INFO = 0x05;
const K_PACK_INFO = 0x06;
const K_UNPACK_INFO = 0x07;
const K_SUB_STREAMS_INFO = 0x08;
const K_SIZE = 0x09;
const K_CRC = 0x0a;
const K_FOLDER = 0x0b;
const K_CODERS_UNPACK_SIZE = 0x0c;
const K_NUM_UNPACK_STREAM = 0x0d;
const K_EMPTY_STREAM = 0x0e;
const K_EMPTY_FILE = 0x0f;
const K_ANTI = 0x10;
const K_NAME = 0x11;
const K_MTIME = 0x14;
const K_WIN_ATTRIBUTES = 0x15;
const K_ENCODED_HEADER = 0x17;

/** Hard caps for the bounded walk. */
const SEVEN_ZIP_MAX_NODES = 4096;
const SEVEN_ZIP_MAX_NAMES = 256;
const SEVEN_ZIP_MAX_FOLDERS = 4096;

/** 7-bit LEB128 varint (first byte's high bit = "more bytes follow"). */
function readSevenZipNumber(r: ByteReader): number | null {
  if (r.remaining() < 1) return null;
  let value = 0;
  let shift = 0;
  for (let i = 0; i < 10; i++) {
    if (r.remaining() < 1) return null;
    const b = r.u8();
    value += (b & 0x7f) * Math.pow(2, shift);
    if ((b & 0x80) === 0) return value;
    shift += 7;
  }
  return null; // > 63 bits — not a legal 7z number
}

function hexOf(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

/** Bit vector read: bit i lives in byte i>>3, LSB first. */
function readBitVector(r: ByteReader, count: number): boolean[] | null {
  const byteCount = (count + 7) >> 3;
  if (r.remaining() < byteCount) return null;
  const raw = r.bytes(byteCount);
  const bits: boolean[] = [];
  for (let i = 0; i < count; i++) bits.push(((raw[i >> 3] >> (i & 7)) & 1) === 1);
  return bits;
}

function popcount(bits: ReadonlyArray<boolean>): number {
  let n = 0;
  for (const bit of bits) if (bit) n += 1;
  return n;
}

/** Digest (CRC) section: allAreDefined byte, optional bit vector, u32 per defined item. */
function skipSevenZipDigests(r: ByteReader, count: number): boolean {
  if (r.remaining() < 1) return false;
  const allAreDefined = r.u8();
  if (allAreDefined === 0) {
    const bits = readBitVector(r, count);
    if (bits === null) return false;
    const defined = popcount(bits);
    if (r.remaining() < defined * 4) return false;
    r.skip(defined * 4);
    return true;
  }
  if (r.remaining() < count * 4) return false;
  r.skip(count * 4);
  return true;
}

interface SevenZipCoder {
  readonly idHex: string;
  readonly numInStreams: number;
  readonly numOutStreams: number;
}

/** One solid-storage folder (7z kFolder). Mutation is walk bookkeeping only. */
interface SevenZipFolder {
  readonly coders: readonly SevenZipCoder[];
  readonly numBindPairs: number;
  /** Unpack size of the folder's final output stream (unbound out stream). */
  unpackSize: number | null;
  /** Number of substreams (files) stored in this folder, when known. */
  numUnpackStreams: number | null;
  /** Number of out streams consumed by bind pairs. */
  boundOutCount: number;
  /** Per-out-stream sizes from kCodersUnpackSize (diagnostic). */
  allOutSizes: number[];
}

interface SevenZipStreams {
  readonly packPos: number | null;
  readonly packSizes: readonly number[];
  readonly folders: readonly SevenZipFolder[];
}

/** Walk budget — every structural step pays one node; exhaustion → partial. */
interface WalkBudget {
  nodes: number;
  exhausted: boolean;
}

function budgetNode(budget: WalkBudget): boolean {
  budget.nodes -= 1;
  if (budget.nodes < 0) {
    budget.exhausted = true;
    return false;
  }
  return true;
}

/** kPackInfo: packPos, numPackStreams, [kSize packSizes], [kCRC], kEnd. */
function parseSevenZipPackInfo(r: ByteReader, budget: WalkBudget): { packPos: number | null; packSizes: number[] } | null {
  const packPos = readSevenZipNumber(r);
  const numPackStreams = readSevenZipNumber(r);
  if (packPos === null || numPackStreams === null) return null;
  if (numPackStreams > SEVEN_ZIP_MAX_FOLDERS) return null;
  const packSizes: number[] = [];
  for (;;) {
    if (!budgetNode(budget)) return null;
    if (r.remaining() < 1) return null;
    const id = r.u8();
    if (id === K_END) break;
    if (id === K_SIZE) {
      for (let i = 0; i < numPackStreams; i++) {
        const size = readSevenZipNumber(r);
        if (size === null) return null;
        packSizes.push(size);
      }
    } else if (id === K_CRC) {
      if (!skipSevenZipDigests(r, numPackStreams)) return null;
    } else {
      return null; // unknown section — cannot resync safely
    }
  }
  return { packPos, packSizes };
}

/**
 * kUnpackInfo: kFolder, numFolders, external flag, folders (coders, bind
 * pairs, packed indices), then kCodersUnpackSize sizes for every out stream
 * of every folder, optional kCRC, kEnd. The folder's unpack size is the size
 * of its unbound (final) output stream.
 */
function parseSevenZipUnpackInfo(r: ByteReader, budget: WalkBudget): SevenZipFolder[] | null {
  if (r.remaining() < 1 || r.u8() !== K_FOLDER) return null;
  const numFolders = readSevenZipNumber(r);
  if (numFolders === null || numFolders > SEVEN_ZIP_MAX_FOLDERS) return null;
  const external = r.u8();
  if (external !== 0) {
    readSevenZipNumber(r); // external data-stream index — cannot follow inline
    return [];
  }
  const folders: SevenZipFolder[] = [];
  for (let f = 0; f < numFolders; f++) {
    if (!budgetNode(budget)) return null;
    const numCoders = readSevenZipNumber(r);
    if (numCoders === null || numCoders > 64) return null;
    const coders: SevenZipCoder[] = [];
    for (let c = 0; c < numCoders; c++) {
      if (r.remaining() < 1) return null;
      const flags = r.u8();
      let idSize = flags & 0x0f;
      if (idSize === 0x0f) {
        const realSize = readSevenZipNumber(r);
        if (realSize === null || realSize > 64) return null;
        idSize = realSize;
      }
      if (r.remaining() < idSize) return null;
      const idBytes = r.bytes(idSize);
      let numInStreams = 1;
      let numOutStreams = 1;
      if ((flags & 0x10) !== 0) {
        // Complex coder: stream counts follow as varints.
        const inStreams = readSevenZipNumber(r);
        const outStreams = readSevenZipNumber(r);
        if (inStreams === null || outStreams === null) return null;
        numInStreams = inStreams;
        numOutStreams = outStreams;
      }
      if ((flags & 0x20) !== 0) {
        // Coder properties (e.g. LZMA lc/lp/pb, dictionary size).
        const propsSize = readSevenZipNumber(r);
        if (propsSize === null || propsSize > 4096 || r.remaining() < propsSize) return null;
        r.skip(propsSize);
      }
      coders.push({ idHex: hexOf(idBytes), numInStreams, numOutStreams });
    }
    let totalInStreams = 0;
    let totalOutStreams = 0;
    for (const coder of coders) {
      totalInStreams += coder.numInStreams;
      totalOutStreams += coder.numOutStreams;
    }
    const numBindPairs = readSevenZipNumber(r);
    if (numBindPairs === null || numBindPairs > totalInStreams || numBindPairs > totalOutStreams) return null;
    const boundOuts = new Set<number>();
    for (let b = 0; b < numBindPairs; b++) {
      const inIndex = readSevenZipNumber(r);
      const outIndex = readSevenZipNumber(r);
      if (inIndex === null || outIndex === null || outIndex >= totalOutStreams) return null;
      boundOuts.add(outIndex);
    }
    const numPackedStreams = totalInStreams - numBindPairs;
    if (numPackedStreams < 0) return null;
    // A single packed stream has an implicit index of 0; otherwise the
    // indices are stored explicitly.
    if (numPackedStreams !== 1) {
      for (let p = 0; p < numPackedStreams; p++) {
        if (readSevenZipNumber(r) === null) return null;
      }
    }
    folders.push({
      coders,
      numBindPairs,
      unpackSize: null,
      numUnpackStreams: null,
      boundOutCount: boundOuts.size,
      allOutSizes: [],
    });
  }
  // kCodersUnpackSize: one varint per out stream per folder, in order.
  if (r.remaining() < 1 || r.u8() !== K_CODERS_UNPACK_SIZE) return null;
  for (const folder of folders) {
    let totalOutStreams = 0;
    for (const coder of folder.coders) totalOutStreams += coder.numOutStreams;
    const sizes: number[] = [];
    for (let s = 0; s < totalOutStreams; s++) {
      const size = readSevenZipNumber(r);
      if (size === null) return null;
      sizes.push(size);
    }
    // Final output = the out stream not consumed by a bind pair. For simple
    // folders (the overwhelmingly common case) that is sizes[0].
    const finalIndex = Math.min(folder.boundOutCount, sizes.length - 1);
    folder.unpackSize = sizes[finalIndex] ?? null;
    folder.allOutSizes = sizes;
  }
  for (;;) {
    if (!budgetNode(budget)) return null;
    if (r.remaining() < 1) return null;
    const id = r.u8();
    if (id === K_END) break;
    if (id === K_CRC) {
      if (!skipSevenZipDigests(r, folders.length)) return null;
    } else {
      return null;
    }
  }
  return folders;
}

/**
 * kSubStreamsInfo: [kNumUnpackStream per-folder counts] [kSize sizes] [kCRC]
 * kEnd. For folders with n > 1 substreams, n-1 sizes are stored and the last
 * is folder unpack size minus their sum; n == 1 means the folder's whole
 * unpack size is the single substream.
 */
function parseSevenZipSubStreamsInfo(r: ByteReader, folders: SevenZipFolder[], budget: WalkBudget): boolean {
  for (;;) {
    if (!budgetNode(budget)) return false;
    if (r.remaining() < 1) return false;
    const id = r.u8();
    if (id === K_END) break;
    if (id === K_NUM_UNPACK_STREAM) {
      for (const folder of folders) {
        const n = readSevenZipNumber(r);
        if (n === null) return false;
        folder.numUnpackStreams = n;
      }
    } else if (id === K_SIZE) {
      for (const folder of folders) {
        const n = folder.numUnpackStreams ?? 1;
        if (n <= 1) continue;
        for (let i = 0; i < n - 1; i++) {
          if (readSevenZipNumber(r) === null) return false;
        }
      }
    } else if (id === K_CRC) {
      let totalSubStreams = 0;
      for (const folder of folders) totalSubStreams += folder.numUnpackStreams ?? 1;
      if (!skipSevenZipDigests(r, totalSubStreams)) return false;
    } else {
      return false;
    }
  }
  return true;
}

/** StreamsInfo ::= [kPackInfo] [kUnpackInfo] [kSubStreamsInfo]. */
function parseSevenZipStreamsInfo(r: ByteReader, budget: WalkBudget): SevenZipStreams | null {
  let packPos: number | null = null;
  let packSizes: number[] = [];
  let folders: SevenZipFolder[] = [];
  for (;;) {
    if (!budgetNode(budget)) return null;
    if (r.remaining() < 1) return null;
    const id = r.u8();
    if (id === K_END) break;
    if (id === K_PACK_INFO) {
      const parsed = parseSevenZipPackInfo(r, budget);
      if (parsed === null) return null;
      packPos = parsed.packPos;
      packSizes = parsed.packSizes;
    } else if (id === K_UNPACK_INFO) {
      const parsed = parseSevenZipUnpackInfo(r, budget);
      if (parsed === null) return null;
      folders = parsed;
    } else if (id === K_SUB_STREAMS_INFO) {
      if (!parseSevenZipSubStreamsInfo(r, folders, budget)) return null;
    } else {
      return null;
    }
  }
  return { packPos, packSizes, folders };
}

/** UTF-16LE NUL-terminated string (7z kName encoding). */
function readSevenZipUtf16String(r: ByteReader, maxUnits: number): string | null {
  let out = '';
  for (let i = 0; i < maxUnits; i++) {
    if (r.remaining() < 2) return null;
    const unit = r.u16le();
    if (unit === 0) return out;
    out += String.fromCharCode(unit);
  }
  return out;
}

/** kFilesInfo: numFiles then {propertyType size data}* kEnd. */
function parseSevenZipFilesInfo(
  r: ByteReader,
  budget: WalkBudget,
  collected: {
    fileCount: number | null;
    directoryCount: number | null;
    names: string[];
    modifiedTime: string | null;
    partial: boolean;
  },
): boolean {
  const numFiles = readSevenZipNumber(r);
  if (numFiles === null || numFiles > 1_000_000) return false;
  collected.fileCount = numFiles;
  let emptyStreamBits: boolean[] | null = null;
  let emptyFileBits: boolean[] | null = null;
  for (;;) {
    if (!budgetNode(budget)) return false;
    if (r.remaining() < 1) return false;
    const propType = r.u8();
    if (propType === K_END) break;
    const size = readSevenZipNumber(r);
    if (size === null) return false;
    const end = r.position + size;
    if (end > r.length) {
      collected.partial = true;
      return false;
    }
    const remaining = size;
    if (propType === K_EMPTY_STREAM) {
      emptyStreamBits = readBitVector(r, numFiles);
      if (emptyStreamBits === null) {
        collected.partial = true;
        return false;
      }
    } else if (propType === K_EMPTY_FILE) {
      const count = emptyStreamBits !== null ? popcount(emptyStreamBits) : numFiles;
      emptyFileBits = readBitVector(r, count);
      if (emptyFileBits === null) {
        collected.partial = true;
        return false;
      }
    } else if (propType === K_ANTI) {
      const count = emptyStreamBits !== null ? popcount(emptyStreamBits) : numFiles;
      if (readBitVector(r, count) === null) {
        collected.partial = true;
        return false;
      }
    } else if (propType === K_NAME) {
      const external = r.u8();
      if (external !== 0) {
        readSevenZipNumber(r); // external data-stream index
      } else {
        for (let i = 0; i < numFiles && r.position < end; i++) {
          const name = readSevenZipUtf16String(r, 1024);
          if (name === null) break;
          if (collected.names.length < SEVEN_ZIP_MAX_NAMES) collected.names.push(name);
        }
      }
    } else if (propType === K_MTIME) {
      // Time property: flags byte (bit 0 = all defined, bit 1 = external);
      // when not all defined a bit vector precedes the 8-byte FILETIMEs.
      if (remaining >= 1) {
        const flags = r.u8();
        const allDefined = (flags & 0x01) !== 0;
        const external = (flags & 0x02) !== 0;
        if (!allDefined && external) {
          readSevenZipNumber(r);
        } else if (!allDefined) {
          if (readBitVector(r, numFiles) === null) {
            collected.partial = true;
            return false;
          }
        }
        if (r.remaining() >= 8) {
          const filetime = r.u64le();
          if (collected.modifiedTime === null) collected.modifiedTime = filetimeToIso(filetime);
        }
      }
    } else if (propType === K_WIN_ATTRIBUTES) {
      if (remaining >= 1) {
        const flags = r.u8();
        if ((flags & 0x01) === 0 && (flags & 0x02) === 0) {
          if (readBitVector(r, numFiles) === null) {
            collected.partial = true;
            return false;
          }
        }
      }
    }
    // Always resynchronize to the property boundary — sizes are authoritative.
    r.seek(end);
  }
  // Directories = emptyStream && !emptyFile (7z stores dirs as empty files).
  if (emptyStreamBits !== null) {
    let dirs = 0;
    let idx = 0;
    for (let i = 0; i < numFiles; i++) {
      if (emptyStreamBits[i] === true) {
        const isEmptyFile = emptyFileBits !== null && emptyFileBits[idx] === true;
        if (!isEmptyFile) dirs += 1;
        idx += 1;
      }
    }
    collected.directoryCount = dirs;
  }
  return true;
}

/** Windows FILETIME (100 ns since 1601-01-01 UTC) → ISO 8601. */
function filetimeToIso(filetime: number): string | null {
  if (filetime <= 0 || filetime > 2650467743999000000) return null;
  const ms = filetime / 10000 - 11644473600000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Inspect a 7z archive. Verifies both signature-header CRCs, then walks the
 * next-header property tree as far as pack streams and file names: folder
 * coders (method ids + names), pack sizes, unpack sizes, substream counts,
 * file count, directory count and up to 256 UTF-16LE names. kEncodedHeader
 * archives whose single coder is Copy are decoded inline; LZMA/LZMA2-encoded
 * headers are reported as partial with the codec named. Bounded by node caps
 * and buffer bounds — never throws, never loops unbounded.
 */
export function inspectSevenZip(bytes: Uint8Array): Result<SevenZipInspection> {
  if (bytes.length < 32) {
    return err(Errors.invalidInput(`buffer too small for a 7z signature header (${bytes.length} bytes, need 32)`));
  }
  const r = new ByteReader(bytes);
  const signature = r.ascii(6);
  if (signature !== SEVEN_ZIP_SIGNATURE) {
    return err(Errors.invalidInput('signature mismatch — not a 7z archive (expected 37 7A BC AF 27 1C)'));
  }
  const versionMajor = r.u8();
  const versionMinor = r.u8();
  const startHeaderCrc = r.u32le();
  const nextHeaderOffset = r.u64le();
  const nextHeaderSize = r.u64le();
  const nextHeaderCrc = r.u32le();
  const warnings: string[] = [];

  // StartHeaderCRC covers the 20 bytes at 12..32 (offset+size+CRC).
  const startHeaderCrcValid = crc32(bytes.subarray(12, 32)) === startHeaderCrc;
  if (!startHeaderCrcValid) pushWarning(warnings, 'StartHeaderCRC mismatch — signature header is corrupt');

  const emptyArchive = nextHeaderOffset === 0 && nextHeaderSize === 0;
  const base: SevenZipInspection = {
    version: `${versionMajor}.${versionMinor}`,
    startHeaderCrc,
    startHeaderCrcValid,
    nextHeaderOffset,
    nextHeaderSize,
    nextHeaderCrc,
    nextHeaderCrcValid: null,
    emptyArchive,
    headerKind: emptyArchive ? 'none' : null,
    fileCount: null,
    directoryCount: null,
    folderCount: null,
    methodIds: [],
    methodNames: [],
    names: [],
    modifiedTime: null,
    totalCompressed: null,
    totalUncompressed: null,
    partial: false,
    warnings,
    inventory: {
      format: '7z',
      entryCount: 0,
      totalUncompressed: 0,
      totalCompressed: null,
      ratio: null,
      extensions: {},
      topLevel: [],
      bundleKind: 'unknown',
      perMethod: {},
      risks: [],
      warnings,
    },
  };
  if (emptyArchive) {
    pushWarning(warnings, 'archive has no next header (empty archive)');
    return ok(base);
  }

  // NextHeaderOffset is relative to the end of the signature header (byte 32).
  const nhStart = 32 + nextHeaderOffset;
  if (nhStart < 0 || nhStart + nextHeaderSize > bytes.length || nextHeaderSize > 64 * 1024 * 1024) {
    pushWarning(warnings, 'next header lies outside the buffer — header-level analysis only');
    return ok({ ...base, partial: true });
  }
  const nextHeader = bytes.slice(nhStart, nhStart + nextHeaderSize);
  const nextHeaderCrcValid = crc32(nextHeader) === nextHeaderCrc;
  if (!nextHeaderCrcValid) pushWarning(warnings, 'NextHeaderCRC mismatch — header bytes are corrupt, walk results may be garbage');

  const budget: WalkBudget = { nodes: SEVEN_ZIP_MAX_NODES, exhausted: false };
  const collected: {
    fileCount: number | null;
    directoryCount: number | null;
    names: string[];
    modifiedTime: string | null;
    partial: boolean;
  } = { fileCount: null, directoryCount: null, names: [], modifiedTime: null, partial: false };

  let headerKind: SevenZipInspection['headerKind'];
  let mainStreams: SevenZipStreams | null;

  // ---- first-level dispatch: kHeader vs kEncodedHeader --------------------
  const hr = new ByteReader(nextHeader);
  const rootId = hr.u8();
  if (rootId === K_ENCODED_HEADER) {
    headerKind = 'encoded-header';
    const encodedHeaderStreams = parseSevenZipStreamsInfo(hr, budget);
    if (encodedHeaderStreams === null) {
      pushWarning(warnings, 'kEncodedHeader streams could not be parsed — partial');
      return ok({ ...base, headerKind, nextHeaderCrcValid, partial: true });
    }
    // Copy-coded single-folder encoded headers decode inline.
    const folders = encodedHeaderStreams.folders;
    const packPos = encodedHeaderStreams.packPos ?? 0;
    const packSize = encodedHeaderStreams.packSizes[0] ?? 0;
    if (
      folders.length === 1 &&
      folders[0].coders.length === 1 &&
      folders[0].coders[0].idHex === '00' &&
      packPos + packSize <= bytes.length
    ) {
      const decoded = bytes.subarray(32 + packPos, 32 + packPos + packSize);
      const dr = new ByteReader(decoded);
      if (dr.u8() !== K_HEADER) {
        pushWarning(warnings, 'copy-decoded header does not start with kHeader — partial');
        return ok({ ...base, headerKind, nextHeaderCrcValid, partial: true });
      }
      const inner = walkSevenZipHeaderBody(dr, budget, collected, warnings);
      mainStreams = inner;
      if (budget.exhausted) pushWarning(warnings, 'walk budget exhausted inside the decoded header — partial');
    } else {
      const methods = folders.flatMap((f) => f.coders.map((c) => c.idHex));
      const named = methods.map((id) => SEVEN_ZIP_CODEC_NAMES[id] ?? `codec ${id}`);
      pushWarning(
        warnings,
        `next header is ${named.length > 0 ? named.join(' + ') : 'codec'}-encoded — file enumeration requires decoding the header stream`,
      );
      return ok({
        ...base,
        headerKind,
        nextHeaderCrcValid,
        methodIds: methods,
        methodNames: named,
        folderCount: folders.length,
        totalCompressed: encodedHeaderStreams.packSizes.reduce((a, b) => a + b, 0),
        partial: true,
      });
    }
  } else if (rootId === K_HEADER) {
    headerKind = 'header';
    mainStreams = walkSevenZipHeaderBody(hr, budget, collected, warnings);
    if (budget.exhausted) pushWarning(warnings, 'walk budget exhausted — results are partial');
  } else {
    pushWarning(warnings, `unexpected next-header root property 0x${rootId.toString(16)} — not parsed`);
    return ok({ ...base, headerKind: null, nextHeaderCrcValid, partial: true });
  }

  // ---- aggregate -----------------------------------------------------------
  const folders = mainStreams?.folders ?? [];
  const methodIds: string[] = [];
  for (const folder of folders) {
    for (const coder of folder.coders) {
      if (!methodIds.includes(coder.idHex)) methodIds.push(coder.idHex);
    }
  }
  const methodNames = methodIds.map((id) => SEVEN_ZIP_CODEC_NAMES[id] ?? `codec ${id}`);
  let totalCompressed: number | null = null;
  if (mainStreams !== null) {
    totalCompressed = mainStreams.packSizes.reduce((a, b) => a + b, 0);
  }
  let totalUncompressed: number | null = null;
  if (folders.length > 0) {
    totalUncompressed = 0;
    for (const folder of folders) {
      // A folder's unpack size is the total of its substreams: for n == 1 the
      // single substream spans the whole folder; for n > 1 the kSize sizes
      // are a partition of the same total (n-1 stored + one implied).
      totalUncompressed += folder.unpackSize ?? 0;
    }
  }
  const encrypted = methodIds.includes('06f10701');
  const fileCount = collected.fileCount;
  const inventory: ArchiveInventory = {
    format: '7z',
    entryCount: fileCount ?? 0,
    totalUncompressed: totalUncompressed ?? 0,
    totalCompressed,
    ratio:
      totalCompressed !== null && totalCompressed > 0 && totalUncompressed !== null && totalUncompressed > 0
        ? Math.round((totalUncompressed / totalCompressed) * 10000) / 10000
        : null,
    extensions: {},
    topLevel: [],
    bundleKind: 'unknown',
    perMethod: {},
    risks: encrypted
      ? [{ kind: 'encrypted', detail: 'AES-256 codec (06f10701) present — archive contains encrypted streams', severity: 'warning' }]
      : [],
    warnings,
  };
  return ok({
    ...base,
    headerKind,
    nextHeaderCrcValid,
    fileCount,
    directoryCount: collected.directoryCount,
    folderCount: folders.length > 0 ? folders.length : null,
    methodIds,
    methodNames,
    names: collected.names,
    modifiedTime: collected.modifiedTime,
    totalCompressed,
    totalUncompressed,
    // A null mainStreams is legitimate (stream-less archives with only empty
    // files); partial only when a bounded walk or a parse actually gave up.
    partial: collected.partial || budget.exhausted,
    warnings,
    inventory,
  });
}

/**
 * Body of a kHeader: [kArchiveProperties] [kAdditionalStreamsInfo]
 * [kMainStreamsInfo] [kFilesInfo] — returns the main streams summary when
 * present.
 */
function walkSevenZipHeaderBody(
  r: ByteReader,
  budget: WalkBudget,
  collected: {
    fileCount: number | null;
    directoryCount: number | null;
    names: string[];
    modifiedTime: string | null;
    partial: boolean;
  },
  warnings: string[],
): SevenZipStreams | null {
  let mainStreams: SevenZipStreams | null = null;
  for (;;) {
    if (!budgetNode(budget)) return mainStreams;
    if (r.remaining() < 1) break;
    const id = r.u8();
    if (id === K_END) break;
    if (id === K_ARCHIVE_PROPERTIES) {
      // {propertyType size data}* kEnd
      for (;;) {
        if (!budgetNode(budget)) return mainStreams;
        if (r.remaining() < 1) break;
        const propType = r.u8();
        if (propType === K_END) break;
        const size = readSevenZipNumber(r);
        if (size === null || r.remaining() < size) {
          collected.partial = true;
          return mainStreams;
        }
        r.skip(size);
      }
    } else if (id === K_ADDITIONAL_STREAMS_INFO) {
      const streams = parseSevenZipStreamsInfo(r, budget);
      if (streams === null) {
        collected.partial = true;
        return mainStreams;
      }
    } else if (id === K_MAIN_STREAMS_INFO) {
      const streams = parseSevenZipStreamsInfo(r, budget);
      if (streams === null) {
        collected.partial = true;
        return mainStreams;
      }
      mainStreams = streams;
    } else if (id === K_FILES_INFO) {
      if (!parseSevenZipFilesInfo(r, budget, collected)) {
        collected.partial = true;
        return mainStreams;
      }
    } else {
      pushWarning(warnings, `unknown header property 0x${id.toString(16)} — stopping the walk`);
      collected.partial = true;
      return mainStreams;
    }
  }
  return mainStreams;
}
