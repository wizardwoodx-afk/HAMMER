// ============================================================================
// CLASSIFIER EXTRA PACKS — deep detection barrel
// ----------------------------------------------------------------------------
// Three reference-grade detection packs that extend the base classification
// pipeline without touching it (additive imports only):
//
//   signatures-deep   90+ binary format magic signatures beyond the base
//                     registry — fonts, scientific/engineering, CAD & 3D,
//                     GIS, database & columnar, disk images & system, firmware
//                     & ROM, ebooks & document containers (spec-cited).
//
//   text-probes       60+ content probes that classify TEXT beyond extension
//                     matching — config/manifests (package.json, terraform,
//                     k8s, CI pipelines), data interchange (NDJSON, CSV
//                     dialect sniffing, vCard, iCal, SPARQL), docs (LaTeX,
//                     RST, org-mode, notebooks) and log formats (syslog,
//                     CLF, CEF, GELF, logfmt).
//
//   media-metadata    full container structure inspection — JPEG segment &
//                     EXIF IFD walkers, PNG/WEBP/GIF/BMP/TIFF headers, MP3
//                     frame + ID3v2 parsing (real bitrate tables), FLAC
//                     STREAMINFO bitfields, MP4/MOV box walkers, MKV/EBML,
//                     AVI stream headers, FLV AMF metadata — all
//                     bounds-checked via the exported ByteReader.
//
// The pipeline (src/lib/engine/classifier/pipeline.ts) merges DEEP_SIGNATURES
// into its magic scan stage and consults runTextProbes/inspectMedia at the
// deep-analysis stage. These modules are pure (no DB, no I/O) and stay
// importable from any runtime context.
// ============================================================================

export {
  DEEP_SIGNATURES,
  DEEP_SIGNATURE_COUNT,
  deepSignatureById,
  matchDeepSignatures,
  isBinaryStl,
  detectIfcStep,
  isMbtiles,
  isXps,
} from './signatures-deep';

export {
  TEXT_PROBES,
  TEXT_PROBE_REGISTRY,
  TEXT_PROBE_COUNT,
  runTextProbes,
  sniffCsvDialect,
} from './text-probes';
export type {
  TextProbeHit,
  TextProbeResult,
  TextProbeFn,
  TextProbeFamily,
  TextProbeSpec,
  TextProbeMeta,
  CsvDialect,
} from './text-probes';

export {
  ByteReader,
  inspectMedia,
  JPEG_MARKERS,
  MP3_BITRATES,
  MP3_SAMPLE_RATES,
  MP3_CHANNEL_MODES,
  TIFF_TAG_NAMES,
} from './media-metadata';
export type { MediaStream, MediaInspection } from './media-metadata';


// ---------------------------------------------------------------------------
// Deep binary packs — fonts, executables, shared utilities.
// Appended additively; nothing above this line is modified.
// ---------------------------------------------------------------------------

export {
  inspectTtf,
  inspectWoff,
  decodeFixed16x16,
  macEpochToDate,
  NAME_ID_TABLE,
  WEIGHT_CLASS_NAMES,
  WIDTH_CLASS_NAMES,
  PANOSE_FAMILY_KINDS,
  SFNT_FLAVORS,
} from './font-deep';
export type { FontInspection, WoffInspection, WoffTableEntry, SfntTableEntry } from './font-deep';

export {
  inspectPe,
  inspectElf,
  inspectMachO,
  PE_MACHINE_NAMES,
  PE_CHARACTERISTIC_FLAGS,
  PE_SUBSYSTEM_NAMES,
  PE_DLL_CHARACTERISTIC_FLAGS,
  PE_DATA_DIRECTORY_NAMES,
  PE_SECTION_FLAGS,
  ELF_OSABI_NAMES,
  ELF_TYPE_NAMES,
  ELF_MACHINE_NAMES,
  ELF_SEGMENT_TYPES,
  ELF_SECTION_TYPE_NAMES,
  ELF_SECTION_FLAG_NAMES,
  MACHO_CPU_TYPES,
  MACHO_LOAD_COMMAND_NAMES,
  MACHO_FILETYPE_NAMES,
  MACHO_PLATFORM_NAMES,
  MACHO_HEADER_FLAGS,
} from './executable-deep';
export type {
  PeInspection,
  PeDataDirectory,
  PeSectionInfo,
  PeImportDll,
  ElfInspection,
  ElfSegmentInfo,
  ElfSectionInfo,
  MachOInspection,
  MachOSegmentInfo,
  MachOSectionInfo,
  MachODylib,
} from './executable-deep';

export {
  shannonEntropy,
  byteHistogram,
  detectStrings,
  hexdump,
  findPattern,
  anomalyFlags,
  parseHexAscii,
} from './binary-utils';
export type {
  StringSighting,
  DetectStringsOptions,
  AnomalyFlag,
} from './binary-utils';


// ---------------------------------------------------------------------------
// Office + archive internals pack — compound document parts and
// archive content inventories. Appended additively; nothing above is modified.
// ---------------------------------------------------------------------------

export {
  readZipEntries,
  inspectOoxml,
  inspectEpub,
  ZIP_COMPRESSION_METHODS,
} from './office-deep';
export type {
  ZipEntryView,
  OoxmlInspection,
  OoxmlCoreProps,
  OoxmlAppProps,
  OdfDetails,
  ExternalRelation,
  EpubInspection,
} from './office-deep';

export {
  inspectZip,
  inspectTar,
  inspectGzip,
  inspectSevenZip,
  GZIP_OS_NAMES,
  GZIP_XFL_LABELS,
  SEVEN_ZIP_PROPERTY_IDS,
  SEVEN_ZIP_CODEC_NAMES,
} from './archive-internals';
export type {
  ArchiveInventory,
  ArchiveRisk,
  ArchiveRiskKind,
  TopLevelEntry,
  BundleKind,
  EntryKind,
  GzipInspection,
  GzipExtraField,
  SevenZipInspection,
} from './archive-internals';
