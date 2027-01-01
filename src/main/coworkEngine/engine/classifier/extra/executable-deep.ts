// ============================================================================
// EXECUTABLE DEEP — PE / ELF / Mach-O structural introspection
// ----------------------------------------------------------------------------
// Read-only, static introspection of the three dominant executable container
// families. No execution, no emulation, no relocation — pure structure walks:
//
//   inspectPe     DOS header (MZ + e_lfanew), PE\0\0 signature, COFF header
//                 (full machine-id table, timestamp, 16 characteristics),
//                 PE32/PE32+ optional header (linker version, subsystem,
//                 DllCharacteristics ASLR/DEP posture, stack/heap sizes),
//                 all 16 data directories, bounded section walk with
//                 permission + entropy summaries and W+X detection, bounded
//                 import-descriptor walk (DLL names + function counts), CLR
//                 (.NET) detection and overlay estimation.
//   inspectElf    e_ident (class/endianness/OS ABI), e_type/e_machine tables,
//                 e_entry, program headers (segment types + rwx perms +
//                 PT_INTERP interpreter string), section headers with
//                 .shstrtab name resolution, .text/.data/.bss presence,
//                 .dynsym symbol count, GNU_RELRO / PIE / GNU_STACK NX
//                 posture, extended section numbering.
//   inspectMachO  thin images (32/64-bit, both endiannesses) and fat/universal
//                 archives; CPU type/architecture resolution, filetype table,
//                 load-command walk: LC_SEGMENT(_64) with bounded sections,
//                 LC_UUID, LC_VERSION_MIN_* / LC_BUILD_VERSION (platform +
//                 version unpacking), LC_LOAD_DYLIB families, LC_MAIN,
//                 LC_CODE_SIGNATURE.
//
// Specification references (all table values below are reproduced from the
// specs, none invented):
//   * Microsoft PE/COFF: "Portable Executable and Common Object File Format
//     Specification" (rev 11.0) + winnt.h IMAGE_FILE_MACHINE_* /
//     IMAGE_SUBSYSTEM_* / IMAGE_DLLCHARACTERISTICS_* constants.
//   * System V ABI — ELF: "Tool Interface Standard (TIS) Executable and
//     Linking Format (ELF) Specification" + the System V gABI updates that
//     added EM_RISCV / EM_LOONGARCH and extended section numbering.
//   * Mach-O: Apple cctools "Mac OS X ABI Mach-O File Format Reference" +
//     mach-o/loader.h (LC_*, CPU_TYPE_*, MH_* constants).
//
// Every walk is bounded (sections <= 96, segments <= 32, imports <= 64 DLLs,
// <= 32 names per DLL, <= 64 dylibs, <= 24 sections per Mach-O segment) and
// every parse returns Result<…> with warnings instead of throwing — the
// pipeline containment contract shared with media-metadata.ts.
// ============================================================================

import { ByteReader } from './media-metadata';
import { Errors, type DomainError } from '../../shared/wireErrors';
import { err, ok, type Result } from './types';

// ===========================================================================
// ---- Shared walk bounds ---------------------------------------------------
// ===========================================================================

/** Maximum PE/ELF section headers walked (spec allows 96 in PE). */
const MAX_SECTIONS = 96;

/** Maximum ELF program headers / Mach-O segments walked. */
const MAX_SEGMENTS = 32;

/** Maximum import-descriptor DLLs walked per PE image. */
const MAX_IMPORT_DLLS = 64;

/** Maximum imported-function names recorded per DLL. */
const MAX_IMPORT_NAMES = 32;

/** Maximum thunk entries walked per DLL (full count kept beyond the cap). */
const MAX_THUNKS = 4096;

/** Maximum Mach-O sections recorded per segment. */
const MAX_MACHO_SECTIONS = 24;

/** Maximum Mach-O dylib load commands recorded. */
const MAX_DYLIBS = 64;

/** Maximum fat architectures enumerated — also the sanity bound that rejects
 *  the 0xCAFEBABE Java-class-file collision. */
const MAX_FAT_ARCHS = 16;

/** Maximum load-command iterations (paranoia bound; cmdsize >= 8 enforced). */
const MAX_LOAD_COMMANDS = 4096;

/** Section-entropy sample size (first N bytes of each section's raw data). */
const ENTROPY_SAMPLE = 4096;

const MAX_ANNOTATIONS = 24;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Shannon entropy over a bounded slice — the same canonical formula as
 * classifier/entropy.ts, implemented locally over ByteReader slices so this
 * module stays self-contained (used for per-section entropy estimation).
 */
function sliceEntropy(bytes: Uint8Array, offset: number, length: number): number {
  const sampleLength = Math.min(length, ENTROPY_SAMPLE);
  if (sampleLength <= 0 || offset < 0 || offset + sampleLength > bytes.length) return 0;
  const sample = bytes.slice(offset, offset + sampleLength);
  const total = sample.length;
  const counts = new Uint32Array(256);
  for (let i = 0; i < total; i++) counts[sample[i]]++;
  let entropy = 0;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / total;
    entropy -= p * Math.log2(p);
  }
  return round2(entropy);
}

/** NUL-terminated ASCII string at `offset`, capped at `maxLen` bytes. */
function readCString(bytes: Uint8Array, offset: number, maxLen: number): string {
  if (offset < 0 || offset >= bytes.length) return '';
  let out = '';
  const end = Math.min(bytes.length, offset + maxLen);
  for (let i = offset; i < end; i++) {
    const b = bytes[i];
    if (b === 0) break;
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
  }
  return out;
}

// ===========================================================================
// ---- PE reference tables (Microsoft PE/COFF spec + winnt.h) ---------------
// ===========================================================================

/**
 * IMAGE_FILE_MACHINE_* — the full machine-type table from winnt.h. Values
 * are little-endian uint16 words in the COFF header. Unknown ids are
 * reported as hex.
 */
export const PE_MACHINE_NAMES: Readonly<Record<number, string>> = {
  0x0000: 'unknown',
  0x0001: 'target host',
  0x014c: 'Intel 386',
  0x0162: 'MIPS little-endian (R3000)',
  0x0166: 'MIPS little-endian (R4000)',
  0x0168: 'MIPS little-endian (R10000)',
  0x0169: 'MIPS little-endian WCE v2',
  0x01a2: 'Hitachi SH3',
  0x01a3: 'Hitachi SH3 DSP',
  0x01a4: 'Hitachi SH3E',
  0x01a6: 'Hitachi SH4',
  0x01a8: 'Hitachi SH5',
  0x01c0: 'ARM little-endian',
  0x01c2: 'Thumb (ARM NT)',
  0x01c4: 'ARMv7 (ARM NT Thumb-2)',
  0x01d3: 'AM33',
  0x01f0: 'PowerPC little-endian',
  0x01f1: 'PowerPC with floating-point support',
  0x0200: 'Intel Itanium (IA-64)',
  0x0266: 'MIPS16',
  0x0284: 'Alpha AXP 64-bit',
  0x0366: 'MIPS with FPU',
  0x0368: 'MIPS16 with FPU',
  0x0500: 'RISC-V 32-bit (experimental)', // reserved range prefix, see 0x5032
  0x0520: 'Infineon TriCore',
  0x0cef: 'CEF',
  0x0ebc: 'EFI byte code',
  0x5032: 'RISC-V 32-bit',
  0x5064: 'RISC-V 64-bit',
  0x5128: 'RISC-V 128-bit',
  0x6264: 'LOONGARCH 32-bit',
  0x7364: 'LOONGARCH 64-bit',
  0x8664: 'AMD64 (x86-64)',
  0x9041: 'Mitsubishi M32R little-endian',
  0xa64e: 'CHPE x86 (ARM64EC)',
  0xaa64: 'ARM64 (AArch64)',
};

/** COFF file characteristics — the 16 documented flag bits, in bit order. */
export const PE_CHARACTERISTIC_FLAGS: readonly { readonly bit: number; readonly name: string }[] = [
  { bit: 0x0001, name: 'RELOCS_STRIPPED' },
  { bit: 0x0002, name: 'EXECUTABLE_IMAGE' },
  { bit: 0x0004, name: 'LINE_NUMS_STRIPPED' },
  { bit: 0x0008, name: 'LOCAL_SYMS_STRIPPED' },
  { bit: 0x0010, name: 'AGGRESSIVE_WS_TRIM' },
  { bit: 0x0020, name: 'LARGE_ADDRESS_AWARE' },
  { bit: 0x0040, name: 'RESERVED (0x0040)' },
  { bit: 0x0080, name: 'BYTES_REVERSED_LO' },
  { bit: 0x0100, name: '32BIT_MACHINE' },
  { bit: 0x0200, name: 'DEBUG_STRIPPED' },
  { bit: 0x0400, name: 'REMOVABLE_RUN_FROM_SWAP' },
  { bit: 0x0800, name: 'NET_RUN_FROM_SWAP' },
  { bit: 0x1000, name: 'SYSTEM' },
  { bit: 0x2000, name: 'DLL' },
  { bit: 0x4000, name: 'UP_SYSTEM_ONLY' },
  { bit: 0x8000, name: 'BYTES_REVERSED_HI' },
];

/** IMAGE_SUBSYSTEM_* — the subsystem table (Windows subsystem id numbers). */
export const PE_SUBSYSTEM_NAMES: Readonly<Record<number, string>> = {
  0: 'unknown',
  1: 'native (device drivers and native processes)',
  2: 'Windows GUI',
  3: 'Windows console (CUI)',
  5: 'OS/2 console',
  7: 'POSIX console',
  8: 'native Windows 9x driver',
  9: 'Windows CE GUI',
  10: 'EFI application',
  11: 'EFI boot-service driver',
  12: 'EFI runtime driver',
  13: 'EFI ROM image',
  14: 'Xbox',
  16: 'Windows boot application',
};

/**
 * IMAGE_DLLCHARACTERISTICS_* — the modern hardening flags. The classifier
 * reports the ASLR/DEP posture from these bits (DYNAMIC_BASE + NX_COMPAT +
 * HIGH_ENTROPY_VA).
 */
export const PE_DLL_CHARACTERISTIC_FLAGS: readonly { readonly bit: number; readonly name: string }[] = [
  { bit: 0x0020, name: 'HIGH_ENTROPY_VA (64-bit ASLR)' },
  { bit: 0x0040, name: 'DYNAMIC_BASE (ASLR)' },
  { bit: 0x0080, name: 'FORCE_INTEGRITY' },
  { bit: 0x0100, name: 'NX_COMPAT (DEP)' },
  { bit: 0x0200, name: 'NO_ISOLATION' },
  { bit: 0x0400, name: 'NO_SEH' },
  { bit: 0x0800, name: 'NO_BIND' },
  { bit: 0x1000, name: 'APPCONTAINER' },
  { bit: 0x2000, name: 'WDM_DRIVER' },
  { bit: 0x4000, name: 'GUARD_CF (control-flow guard)' },
  { bit: 0x8000, name: 'TERMINAL_SERVER_AWARE' },
];

/**
 * The 16 data-directory names, in index order (PE/COFF spec §"Optional
 * Header Data Directories"). Directory 15 is reserved and must be zero.
 */
export const PE_DATA_DIRECTORY_NAMES: readonly string[] = [
  'export table',
  'import table',
  'resource table',
  'exception table',
  'certificate table (security)',
  'base relocation table',
  'debug',
  'architecture (copyright)',
  'global pointer',
  'TLS table',
  'load config table',
  'bound import',
  'import address table (IAT)',
  'delay import descriptor',
  'CLR runtime header (COM descriptor)',
  'reserved',
];

/**
 * Section characteristics relevant for the permission/content summary:
 * memory-protection bits (READ/WRITE/EXECUTE) plus content-type bits.
 */
export const PE_SECTION_FLAGS: readonly { readonly bit: number; readonly name: string }[] = [
  { bit: 0x00000020, name: 'contains code' },
  { bit: 0x00000040, name: 'contains initialized data' },
  { bit: 0x00000080, name: 'contains uninitialized data' },
  { bit: 0x02000000, name: 'discardable' },
  { bit: 0x10000000, name: 'shared' },
  { bit: 0x20000000, name: 'execute' },
  { bit: 0x40000000, name: 'read' },
  { bit: 0x80000000, name: 'write' },
];

// ===========================================================================
// ---- PE contracts ---------------------------------------------------------
// ===========================================================================

/** One PE data directory (RVA + size pair). */
export interface PeDataDirectory {
  readonly index: number;
  readonly name: string;
  readonly rva: number;
  readonly size: number;
}

/** One PE section with permission, content and entropy summaries. */
export interface PeSectionInfo {
  /** 8-byte name (NUL/space trimmed). */
  readonly name: string;
  readonly virtualSize: number;
  readonly virtualAddress: number;
  readonly sizeOfRawData: number;
  readonly rawDataOffset: number;
  /** Shannon entropy of the first 4 KiB of raw data (bits/byte, 0..8). */
  readonly entropy: number;
  readonly readable: boolean;
  readonly writable: boolean;
  readonly executable: boolean;
  /** Content/permission flag names ('contains code', 'discardable', ...). */
  readonly flags: readonly string[];
}

/** One imported DLL from the import-descriptor walk. */
export interface PeImportDll {
  readonly name: string;
  /** Total non-zero thunk entries (bounded by MAX_THUNKS). */
  readonly functionCount: number;
  /** First imported names (bounded, name-only — no address resolution). */
  readonly functionNames: readonly string[];
  /** True when functionNames was capped at 32 entries. */
  readonly truncated: boolean;
}

/** Full PE introspection result. */
export interface PeInspection {
  /** Machine name from PE_MACHINE_NAMES (or 'unknown (0x…)'). */
  readonly machine: string;
  readonly machineId: number;
  /** Linker timestamp as ISO-8601 UTC (null when zero/implausible). */
  readonly timestamp: string | null;
  /** Set COFF characteristics, in bit order. */
  readonly characteristics: readonly string[];
  /** Set DllCharacteristics (hardening flags). */
  readonly dllCharacteristics: readonly string[];
  readonly optionalHeaderMagic: 'PE32' | 'PE32+' | null;
  /** Linker version as 'major.minor'. */
  readonly linkerVersion: string | null;
  readonly sizeOfCode: number | null;
  readonly subsystem: string | null;
  readonly subsystemId: number | null;
  readonly isDll: boolean;
  readonly isExecutableImage: boolean;
  readonly imageBase: number | null;
  readonly entryPointRva: number | null;
  readonly stackReserve: number | null;
  readonly stackCommit: number | null;
  readonly heapReserve: number | null;
  readonly heapCommit: number | null;
  readonly dataDirectories: readonly PeDataDirectory[];
  readonly sections: readonly PeSectionInfo[];
  readonly sectionCount: number;
  readonly imports: readonly PeImportDll[];
  /** True when the CLR directory (index 14) is present — a .NET assembly. */
  readonly isDotNet: boolean;
  /** Section names that are both writable and executable. */
  readonly wxSections: readonly string[];
  /** Bytes of data appended after the last section's raw data (overlay). */
  readonly overlayBytes: number | null;
  readonly notes: readonly string[];
  readonly warnings: readonly string[];
}

/** Internal mutable builder for the PE walk. */
interface MutablePe {
  machine: string;
  machineId: number;
  timestamp: string | null;
  characteristics: string[];
  dllCharacteristics: string[];
  optionalHeaderMagic: 'PE32' | 'PE32+' | null;
  linkerVersion: string | null;
  sizeOfCode: number | null;
  subsystem: string | null;
  subsystemId: number | null;
  isDll: boolean;
  isExecutableImage: boolean;
  imageBase: number | null;
  entryPointRva: number | null;
  stackReserve: number | null;
  stackCommit: number | null;
  heapReserve: number | null;
  heapCommit: number | null;
  dataDirectories: PeDataDirectory[];
  sections: PeSectionInfo[];
  sectionCount: number;
  imports: PeImportDll[];
  isDotNet: boolean;
  wxSections: string[];
  overlayBytes: number | null;
  notes: string[];
  warnings: string[];
}

function emptyPe(): MutablePe {
  return {
    machine: 'unknown',
    machineId: 0,
    timestamp: null,
    characteristics: [],
    dllCharacteristics: [],
    optionalHeaderMagic: null,
    linkerVersion: null,
    sizeOfCode: null,
    subsystem: null,
    subsystemId: null,
    isDll: false,
    isExecutableImage: false,
    imageBase: null,
    entryPointRva: null,
    stackReserve: null,
    stackCommit: null,
    heapReserve: null,
    heapCommit: null,
    dataDirectories: [],
    sections: [],
    sectionCount: 0,
    imports: [],
    isDotNet: false,
    wxSections: [],
    overlayBytes: null,
    notes: [],
    warnings: [],
  };
}

function peWarn(pe: MutablePe, text: string): void {
  if (pe.warnings.length < MAX_ANNOTATIONS) pe.warnings.push(text);
}

function peNote(pe: MutablePe, text: string): void {
  if (pe.notes.length < MAX_ANNOTATIONS) pe.notes.push(text);
}

function freezePe(pe: MutablePe): PeInspection {
  return {
    machine: pe.machine,
    machineId: pe.machineId,
    timestamp: pe.timestamp,
    characteristics: pe.characteristics,
    dllCharacteristics: pe.dllCharacteristics,
    optionalHeaderMagic: pe.optionalHeaderMagic,
    linkerVersion: pe.linkerVersion,
    sizeOfCode: pe.sizeOfCode,
    subsystem: pe.subsystem,
    subsystemId: pe.subsystemId,
    isDll: pe.isDll,
    isExecutableImage: pe.isExecutableImage,
    imageBase: pe.imageBase,
    entryPointRva: pe.entryPointRva,
    stackReserve: pe.stackReserve,
    stackCommit: pe.stackCommit,
    heapReserve: pe.heapReserve,
    heapCommit: pe.heapCommit,
    dataDirectories: pe.dataDirectories,
    sections: pe.sections,
    sectionCount: pe.sectionCount,
    imports: pe.imports,
    isDotNet: pe.isDotNet,
    wxSections: pe.wxSections,
    overlayBytes: pe.overlayBytes,
    notes: pe.notes,
    warnings: pe.warnings,
  };
}

// ===========================================================================
// ---- PE helpers -----------------------------------------------------------
// ===========================================================================

/** Section table entry with enough data for RVA -> file-offset mapping. */
interface PeSectionPlacement {
  readonly virtualAddress: number;
  readonly virtualSize: number;
  readonly sizeOfRawData: number;
  readonly pointerToRawData: number;
}

/**
 * Translate an RVA into a file offset using the section placements. The RVA
 * must fall inside a section's virtual range AND inside its raw data (an RVA
 * that maps into .bss virtual padding has no file image — returns null).
 */
function rvaToFileOffset(sections: readonly PeSectionPlacement[], rva: number): number | null {
  if (rva === 0) return null;
  for (const section of sections) {
    const span = Math.max(section.virtualSize, section.sizeOfRawData);
    if (rva >= section.virtualAddress && rva < section.virtualAddress + span) {
      const delta = rva - section.virtualAddress;
      if (delta < section.sizeOfRawData) return section.pointerToRawData + delta;
      return null; // inside virtual-only tail (.bss-style)
    }
  }
  return null;
}

/** Decode the 8-byte section name: printable prefix up to the first NUL. */
function peSectionName(raw: Uint8Array, index: number): string {
  let name = '';
  for (const b of raw) {
    if (b === 0) break;
    name += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '';
  }
  name = name.trim();
  return name.length > 0 ? name : `section_${index}`;
}

/**
 * Walk the import directory: an array of 20-byte IMAGE_IMPORT_DESCRIPTOR
 * records (OriginalFirstThunk, TimeDateStamp, ForwarderChain, Name, First-
 * Thunk), terminated by an all-zero record. For each DLL we resolve the
 * name, then walk its thunk table (u32 for PE32, u64 for PE32+) counting
 * entries and recording the first 32 names. Name-only — no IAT binding, no
 * address resolution. Bounded: 64 DLLs, 4096 thunks each.
 */
function parsePeImports(
  bytes: Uint8Array,
  sections: readonly PeSectionPlacement[],
  importRva: number,
  isPlus: boolean,
  onWarning: (text: string) => void,
): PeImportDll[] {
  const dlls: PeImportDll[] = [];
  const tableOffset = rvaToFileOffset(sections, importRva);
  if (tableOffset === null) {
    onWarning(`import table RVA 0x${importRva.toString(16)} does not map into any section — imports unavailable`);
    return dlls;
  }
  for (let i = 0; i < MAX_IMPORT_DLLS; i++) {
    const descOffset = tableOffset + i * 20;
    if (descOffset + 20 > bytes.length) {
      onWarning('import descriptor table truncated');
      break;
    }
    const reader = new ByteReader(bytes, descOffset);
    const originalFirstThunk = reader.u32le();
    reader.skip(8); // TimeDateStamp, ForwarderChain (not used for the report)
    const nameRva = reader.u32le();
    const firstThunk = reader.u32le();
    if (!reader.ok()) break;
    // Terminator record: all five fields zero.
    if (originalFirstThunk === 0 && nameRva === 0 && firstThunk === 0) break;

    const nameOffset = rvaToFileOffset(sections, nameRva);
    const dllName = nameOffset !== null ? readCString(bytes, nameOffset, 256) : '';
    if (dllName.length === 0) {
      onWarning(`import descriptor ${i + 1} has an unresolvable name RVA 0x${nameRva.toString(16)}`);
      continue;
    }

    // Prefer the original (unbound) thunk table; fall back to FirstThunk.
    const thunkRva = originalFirstThunk !== 0 ? originalFirstThunk : firstThunk;
    const thunkOffset = rvaToFileOffset(sections, thunkRva);
    const names: string[] = [];
    let functionCount = 0;
    let thunkCapHit = false;
    if (thunkOffset !== null) {
      const entryWidth = isPlus ? 8 : 4;
      let pos = thunkOffset;
      for (let t = 0; t < MAX_THUNKS; t++) {
        if (pos + entryWidth > bytes.length) break;
        const entry = new ByteReader(bytes, pos);
        let value: number;
        let byOrdinal: boolean;
        if (isPlus) {
          value = entry.u64le();
          byOrdinal = value >= 9223372036854775808; // bit 63 of the u64
        } else {
          value = entry.u32le();
          byOrdinal = (value & 0x80000000) !== 0;
        }
        if (value === 0) break; // end of thunk array
        functionCount++;
        if (names.length < MAX_IMPORT_NAMES) {
          if (byOrdinal) {
            names.push(`ordinal ${value & 0xffff}`);
          } else {
            const hintOffset = rvaToFileOffset(sections, value);
            if (hintOffset !== null) {
              // IMAGE_IMPORT_BY_NAME: 2-byte hint, then the name.
              const fnName = readCString(bytes, hintOffset + 2, 64);
              if (fnName.length > 0) names.push(fnName);
            }
          }
        }
        pos += entryWidth;
      }
      thunkCapHit = functionCount >= MAX_THUNKS;
    }
    dlls.push({
      name: dllName,
      functionCount,
      functionNames: names,
      truncated: functionCount > names.length,
    });
    if (thunkCapHit) {
      onWarning(`thunk walk for '${dllName}' hit the ${MAX_THUNKS}-entry bound; count is a lower bound`);
    }
  }
  return dlls;
}

// ===========================================================================
// ---- inspectPe ------------------------------------------------------------
// ===========================================================================

/**
 * Deep-inspect a PE image (read-only, static):
 *
 *   offset 0x00  'MZ' DOS header (e_lfanew at 0x3C)
 *   e_lfanew     'PE\0\0' signature
 *   +4           COFF header (machine, sections, timestamp, characteristics)
 *   +24          optional header — PE32 (magic 0x10b) or PE32+ (magic 0x20b):
 *                linker version, entry point, image base, subsystem, the
 *                DllCharacteristics hardening word, stack/heap sizes and the
 *                16 data directories
 *   after it     section table: name, virtual size/address, raw size/offset,
 *                characteristics — with entropy + permission summaries and
 *                W+X detection
 *
 * Then the import directory is walked (bounded) and the CLR directory is
 * checked. Non-PE input is INVALID_INPUT; truncated input is a partial
 * result with warnings. Never throws.
 */
export function inspectPe(bytes: Uint8Array): Result<PeInspection, DomainError> {
  if (!(bytes instanceof Uint8Array) || bytes.length < 0x40) {
    return err(Errors.invalidInput('buffer too small for a DOS header (need >= 0x40 bytes)', 'bytes'));
  }
  if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
    return err(Errors.invalidInput('not a PE image: DOS header magic is not MZ', 'bytes'));
  }
  const pe = emptyPe();

  const header = new ByteReader(bytes);
  header.seek(0x3c);
  const lfanew = header.u32le();
  if (lfanew < 0x40 || lfanew + 24 > bytes.length) {
    return err(
      Errors.invalidInput(
        `not a PE image: e_lfanew 0x${lfanew.toString(16)} is out of bounds (file is ${bytes.length} bytes)`,
        'bytes',
      ),
    );
  }
  header.seek(lfanew);
  const signature = header.u32le();
  if (signature !== 0x00004550) {
    return err(
      Errors.invalidInput(
        `not a PE image: no PE\\0\\0 signature at e_lfanew (found 0x${signature.toString(16)})`,
        'bytes',
      ),
    );
  }

  // ---- COFF header --------------------------------------------------------
  const machineId = header.u16le();
  const numberOfSections = header.u16le();
  const timeDateStamp = header.u32le();
  header.skip(8); // PointerToSymbolTable, NumberOfSymbols (COFF symbols — unused)
  const sizeOfOptionalHeader = header.u16le();
  const characteristicsWord = header.u16le();
  if (!header.ok()) {
    return err(Errors.invalidInput('PE COFF header truncated', 'bytes'));
  }
  pe.machineId = machineId;
  pe.machine = PE_MACHINE_NAMES[machineId] ?? `unknown (0x${machineId.toString(16)})`;
  pe.isDll = (characteristicsWord & 0x2000) !== 0;
  pe.isExecutableImage = (characteristicsWord & 0x0002) !== 0;
  for (const flag of PE_CHARACTERISTIC_FLAGS) {
    if ((characteristicsWord & flag.bit) !== 0) pe.characteristics.push(flag.name);
  }
  if (timeDateStamp !== 0) {
    // Real linker timestamps are Unix seconds. Values beyond 2100 or before
    // 1970 are reported as implausible (reproducible builds sometimes store
    // a truncated hash instead of a date).
    if (timeDateStamp > 4102444800) {
      peWarn(pe, `timestamp 0x${timeDateStamp.toString(16)} is not a plausible Unix date (reproducible-build hash?)`);
    } else {
      pe.timestamp = new Date(timeDateStamp * 1000).toISOString();
    }
  }
  pe.sectionCount = numberOfSections;
  if (numberOfSections > MAX_SECTIONS) {
    peWarn(pe, `section table declares ${numberOfSections} sections; only the first ${MAX_SECTIONS} were walked`);
  }

  // ---- Optional header -----------------------------------------------------
  const optionalStart = lfanew + 24;
  let isPlus = false;
  if (sizeOfOptionalHeader >= 2 && optionalStart + 2 <= bytes.length) {
    header.seek(optionalStart);
    const magic = header.u16le();
    if (magic === 0x10b) {
      pe.optionalHeaderMagic = 'PE32';
      isPlus = false;
    } else if (magic === 0x20b) {
      pe.optionalHeaderMagic = 'PE32+';
      isPlus = true;
    } else {
      peWarn(pe, `optional-header magic 0x${magic.toString(16)} is neither PE32 (0x10b) nor PE32+ (0x20b) — ROM image?`);
    }
    if (pe.optionalHeaderMagic !== null) {
      const majorLinker = bytes[optionalStart + 2] ?? 0;
      const minorLinker = bytes[optionalStart + 3] ?? 0;
      pe.linkerVersion = `${majorLinker}.${minorLinker}`;
      const sizeOfCode = new ByteReader(bytes, optionalStart + 4).u32le();
      if (sizeOfCode > 0) pe.sizeOfCode = sizeOfCode;
      const entryRva = new ByteReader(bytes, optionalStart + 16).u32le();
      pe.entryPointRva = entryRva;
      pe.imageBase = isPlus
        ? new ByteReader(bytes, optionalStart + 24).u64le()
        : new ByteReader(bytes, optionalStart + 28).u32le();
      // Subsystem + DllCharacteristics sit at the same offsets in both
      // flavors (the difference is confined to ImageBase..stack/heap sizes).
      const subsystemWord = new ByteReader(bytes, optionalStart + 68).u16le();
      const dllCharacteristics = new ByteReader(bytes, optionalStart + 70).u16le();
      pe.subsystemId = subsystemWord;
      pe.subsystem = PE_SUBSYSTEM_NAMES[subsystemWord] ?? `unknown (${subsystemWord})`;
      for (const flag of PE_DLL_CHARACTERISTIC_FLAGS) {
        if ((dllCharacteristics & flag.bit) !== 0) pe.dllCharacteristics.push(flag.name);
      }
      pe.stackReserve = isPlus
        ? new ByteReader(bytes, optionalStart + 72).u64le()
        : new ByteReader(bytes, optionalStart + 72).u32le();
      pe.stackCommit = isPlus
        ? new ByteReader(bytes, optionalStart + 80).u64le()
        : new ByteReader(bytes, optionalStart + 76).u32le();
      pe.heapReserve = isPlus
        ? new ByteReader(bytes, optionalStart + 88).u64le()
        : new ByteReader(bytes, optionalStart + 80).u32le();
      pe.heapCommit = isPlus
        ? new ByteReader(bytes, optionalStart + 96).u64le()
        : new ByteReader(bytes, optionalStart + 84).u32le();

      // Hardening posture notes (the ASLR/DEP report).
      const dynamicBase = (dllCharacteristics & 0x0040) !== 0;
      const nxCompat = (dllCharacteristics & 0x0100) !== 0;
      const highEntropy = (dllCharacteristics & 0x0020) !== 0;
      peNote(pe, dynamicBase ? 'ASLR: DYNAMIC_BASE set' : 'ASLR: no DYNAMIC_BASE flag (fixed image base)');
      if (dynamicBase && highEntropy && isPlus) peNote(pe, 'ASLR: HIGH_ENTROPY_VA set (64-bit)');
      peNote(pe, nxCompat ? 'DEP/NX: NX_COMPAT set' : 'DEP/NX: no NX_COMPAT flag');
      if ((dllCharacteristics & 0x0400) !== 0) peNote(pe, 'SEH: NO_SEH set (no structured exceptions)');
      if ((dllCharacteristics & 0x4000) !== 0) peNote(pe, 'control-flow guard (GUARD_CF) enabled');
      if ((dllCharacteristics & 0x1000) !== 0) peNote(pe, 'app-container flag set');

      // Data directories (bounded by both the declared count and the
      // optional-header extent).
      const directoryStart = optionalStart + (isPlus ? 112 : 96);
      const declared = new ByteReader(bytes, optionalStart + (isPlus ? 108 : 92)).u32le();
      const fits = Math.max(0, Math.floor((optionalStart + sizeOfOptionalHeader - directoryStart) / 8));
      const directoryCount = Math.min(declared, 16, fits);
      if (declared > 16) {
        peWarn(pe, `NumberOfRvaAndSizes is ${declared}; only the first 16 directories are reported`);
      }
      for (let i = 0; i < directoryCount; i++) {
        const entry = new ByteReader(bytes, directoryStart + i * 8);
        const rva = entry.u32le();
        const size = entry.u32le();
        if (!entry.ok()) {
          peWarn(pe, `data directory ${i} (${PE_DATA_DIRECTORY_NAMES[i]}) truncated`);
          break;
        }
        pe.dataDirectories.push({ index: i, name: PE_DATA_DIRECTORY_NAMES[i], rva, size });
      }
    }
  } else {
    peWarn(pe, 'no optional header (COFF object file?) — subsystem and directories unavailable');
  }

  // ---- Section table -------------------------------------------------------
  const sectionTable = optionalStart + sizeOfOptionalHeader;
  const placements: PeSectionPlacement[] = [];
  const sectionLimit = Math.min(numberOfSections, MAX_SECTIONS);
  for (let i = 0; i < sectionLimit; i++) {
    const entryOffset = sectionTable + i * 40;
    if (entryOffset + 40 > bytes.length) {
      peWarn(pe, `section table truncated at entry ${i}`);
      break;
    }
    const entry = new ByteReader(bytes, entryOffset);
    const name = peSectionName(entry.bytes(8), i);
    const virtualSize = entry.u32le();
    const virtualAddress = entry.u32le();
    const sizeOfRawData = entry.u32le();
    const pointerToRawData = entry.u32le();
    // PointerToRelocations (u32), PointerToLinenumbers (u32),
    // NumberOfRelocations (u16), NumberOfLinenumbers (u16) -> 12 bytes.
    entry.skip(12);
    const characteristics = entry.u32le();
    if (!entry.ok()) {
      peWarn(pe, `section ${i} ('${name}') header truncated`);
      break;
    }
    const executable = (characteristics & 0x20000000) !== 0;
    const readable = (characteristics & 0x40000000) !== 0;
    const writable = (characteristics & 0x80000000) !== 0;
    const flags: string[] = [];
    for (const flag of PE_SECTION_FLAGS) {
      if ((characteristics & flag.bit) !== 0) flags.push(flag.name);
    }
    const hasRawData = sizeOfRawData > 0 && pointerToRawData > 0 && pointerToRawData + sizeOfRawData <= bytes.length;
    if (sizeOfRawData > 0 && !hasRawData) {
      peWarn(pe, `section '${name}' raw data (offset ${pointerToRawData}, size ${sizeOfRawData}) out of bounds — entropy skipped`);
    }
    pe.sections.push({
      name,
      virtualSize,
      virtualAddress,
      sizeOfRawData,
      rawDataOffset: pointerToRawData,
      entropy: hasRawData ? sliceEntropy(bytes, pointerToRawData, sizeOfRawData) : 0,
      readable,
      writable,
      executable,
      flags,
    });
    if (hasRawData) {
      placements.push({ virtualAddress, virtualSize, sizeOfRawData, pointerToRawData });
    }
    if (writable && executable) {
      pe.wxSections.push(name);
      peWarn(pe, `section '${name}' is both writable and executable (W+X) — unusual for hardened images`);
    }
  }

  // ---- Imports -------------------------------------------------------------
  const importDirectory = pe.dataDirectories.find((d) => d.index === 1);
  if (importDirectory && importDirectory.rva !== 0) {
    pe.imports = parsePeImports(bytes, placements, importDirectory.rva, isPlus, (text) => peWarn(pe, text));
    if (pe.imports.length > 0) {
      const total = pe.imports.reduce((sum, dll) => sum + dll.functionCount, 0);
      peNote(pe, `imports: ${pe.imports.length} DLL(s), ${total} function(s) (name-only walk)`);
    }
  }

  // ---- CLR (.NET) -----------------------------------------------------------
  const clrDirectory = pe.dataDirectories.find((d) => d.index === 14);
  if (clrDirectory && clrDirectory.rva !== 0) {
    pe.isDotNet = true;
    peNote(pe, '.NET assembly (CLR runtime header present)');
  }

  // ---- Overlay ---------------------------------------------------------------
  let rawEnd = 0;
  for (const section of pe.sections) {
    if (section.sizeOfRawData > 0) {
      rawEnd = Math.max(rawEnd, section.rawDataOffset + section.sizeOfRawData);
    }
  }
  if (rawEnd > 0 && bytes.length > rawEnd) {
    pe.overlayBytes = bytes.length - rawEnd;
    if (pe.overlayBytes > 16384) {
      peNote(pe, `overlay: ${pe.overlayBytes} bytes appended after the last section's raw data`);
    }
  }

  return ok(freezePe(pe));
}

// ===========================================================================
// ---- ELF reference tables (System V ABI / gABI) ----------------------------
// ===========================================================================

/** EI_OSABI byte values (ELF header identification). */
export const ELF_OSABI_NAMES: Readonly<Record<number, string>> = {
  0: 'System V',
  1: 'HP-UX',
  2: 'NetBSD',
  3: 'Linux (GNU)',
  4: 'GNU/Hurd',
  5: '86Open',
  6: 'Solaris',
  7: 'AIX',
  8: 'IRIX',
  9: 'FreeBSD',
  10: 'Tru64 UNIX',
  11: 'Novell Modesto',
  12: 'OpenBSD',
  13: 'OpenVMS',
  14: 'NonStop Kernel',
  15: 'AROS',
  16: 'FenixOS',
  17: 'Nuxi CloudABI',
  64: 'bare-metal embedded',
};

/** e_type values. */
export const ELF_TYPE_NAMES: Readonly<Record<number, string>> = {
  0: 'none (ET_NONE)',
  1: 'relocatable object (ET_REL)',
  2: 'executable (ET_EXEC)',
  3: 'shared object / position-independent (ET_DYN)',
  4: 'core dump (ET_CORE)',
};

/**
 * e_machine values — the common gABI assignments (EM_*). Includes the
 * task-relevant quartet: 0x03 i386, 0x28 (40) ARM, 0x3e (62) x86-64,
 * 0xb7 (183) AArch64, 0xf3 (243) RISC-V.
 */
export const ELF_MACHINE_NAMES: Readonly<Record<number, string>> = {
  0: 'no machine',
  1: 'AT&T WE 32100',
  2: 'SPARC',
  3: 'Intel 80386 (i386)',
  4: 'Motorola 68000 (m68k)',
  5: 'Motorola 88000',
  6: 'Intel MCU (IAMCU)',
  7: 'Intel 80860',
  8: 'MIPS',
  9: 'IBM System/370',
  10: 'MIPS RS3 little-endian',
  15: 'Hewlett-Packard PA-RISC',
  18: 'SPARC 32+',
  20: 'PowerPC',
  21: 'PowerPC64',
  22: 'IBM S390',
  23: 'IBM SPU',
  40: 'ARM',
  42: 'Renesas SuperH',
  43: 'SPARC v9',
  50: 'Intel IA-64 (Itanium)',
  62: 'AMD x86-64',
  183: 'AArch64 (ARM 64-bit)',
  243: 'RISC-V',
  247: 'Linux BPF',
  252: 'C-SKY',
};

/** Program-header segment types (PT_*), including the GNU extensions. */
export const ELF_SEGMENT_TYPES: Readonly<Record<number, string>> = {
  0: 'PT_NULL',
  1: 'PT_LOAD',
  2: 'PT_DYNAMIC',
  3: 'PT_INTERP',
  4: 'PT_NOTE',
  5: 'PT_SHLIB',
  6: 'PT_PHDR',
  7: 'PT_TLS',
  0x6474e550: 'PT_GNU_EH_FRAME',
  0x6474e551: 'PT_GNU_STACK',
  0x6474e552: 'PT_GNU_RELRO',
  0x6474e553: 'PT_GNU_PROPERTY',
};

/** Section-header types worth naming in reports (SHT_*). */
export const ELF_SECTION_TYPE_NAMES: Readonly<Record<number, string>> = {
  0: 'SHT_NULL',
  1: 'SHT_PROGBITS',
  2: 'SHT_SYMTAB',
  3: 'SHT_STRTAB',
  4: 'SHT_RELA',
  5: 'SHT_HASH',
  6: 'SHT_DYNAMIC',
  7: 'SHT_NOTE',
  8: 'SHT_NOBITS',
  9: 'SHT_REL',
  11: 'SHT_DYNSYM',
  14: 'SHT_INIT_ARRAY',
  15: 'SHT_FINI_ARRAY',
  0x6ffffff6: 'SHT_GNU_HASH',
  0x6ffffffd: 'SHT_GNU_verdef',
  0x6ffffffe: 'SHT_GNU_verneed',
  0x6fffffff: 'SHT_GNU_versym',
};

/** Section flag bits (sh_flags) used for the flag summary. */
export const ELF_SECTION_FLAG_NAMES: readonly { readonly bit: number; readonly name: string }[] = [
  { bit: 0x1, name: 'WRITE' },
  { bit: 0x2, name: 'ALLOC' },
  { bit: 0x4, name: 'EXEC' },
  { bit: 0x10, name: 'MERGE' },
  { bit: 0x20, name: 'STRINGS' },
  { bit: 0x40, name: 'INFO_LINK' },
  { bit: 0x80, name: 'LINK_ORDER' },
  { bit: 0x100, name: 'OS_NONCONFORMING' },
  { bit: 0x200, name: 'GROUP' },
  { bit: 0x400, name: 'TLS' },
  { bit: 0x800, name: 'COMPRESSED' },
];

// ===========================================================================
// ---- ELF contracts ----------------------------------------------------------
// ===========================================================================

/** One ELF program-header segment. */
export interface ElfSegmentInfo {
  readonly type: string;
  readonly typeId: number;
  readonly offset: number;
  readonly virtualAddress: number;
  readonly fileSize: number;
  readonly memorySize: number;
  readonly readable: boolean;
  readonly writable: boolean;
  readonly executable: boolean;
}

/** One ELF section-header entry. */
export interface ElfSectionInfo {
  readonly name: string;
  readonly type: string;
  readonly flags: readonly string[];
  readonly address: number;
  readonly offset: number;
  readonly size: number;
  readonly link: number;
  readonly entrySize: number;
}

/** Full ELF introspection result. */
export interface ElfInspection {
  readonly class: 'ELF32' | 'ELF64' | null;
  readonly endian: 'little' | 'big' | null;
  readonly osAbi: string;
  readonly abiVersion: number;
  readonly type: string;
  readonly typeId: number;
  readonly machine: string;
  readonly machineId: number;
  /** Entry point as 0x-hex. */
  readonly entryPoint: string | null;
  readonly segments: readonly ElfSegmentInfo[];
  readonly segmentCount: number;
  /** Dynamic-linker path from PT_INTERP. */
  readonly interpreter: string | null;
  readonly sections: readonly ElfSectionInfo[];
  readonly sectionCount: number;
  /** e.g. '.text: 4096 bytes' presence notes for key sections. */
  readonly sectionNotes: readonly string[];
  /** Dynamic symbol count from .dynsym (sh_size / sh_entsize). */
  readonly dynamicSymbolCount: number | null;
  readonly hasRelro: boolean;
  readonly isPie: boolean | null;
  /** null when no PT_GNU_STACK header exists; true = NX enforced. */
  readonly nxEnabled: boolean | null;
  readonly notes: readonly string[];
  readonly warnings: readonly string[];
}

interface MutableElf {
  class: 'ELF32' | 'ELF64' | null;
  endian: 'little' | 'big' | null;
  osAbi: string;
  abiVersion: number;
  type: string;
  typeId: number;
  machine: string;
  machineId: number;
  entryPoint: string | null;
  segments: ElfSegmentInfo[];
  segmentCount: number;
  interpreter: string | null;
  sections: ElfSectionInfo[];
  sectionCount: number;
  sectionNotes: string[];
  dynamicSymbolCount: number | null;
  hasRelro: boolean;
  isPie: boolean | null;
  nxEnabled: boolean | null;
  notes: string[];
  warnings: string[];
}

function emptyElf(): MutableElf {
  return {
    class: null,
    endian: null,
    osAbi: 'System V',
    abiVersion: 0,
    type: 'unknown',
    typeId: -1,
    machine: 'unknown',
    machineId: 0,
    entryPoint: null,
    segments: [],
    segmentCount: 0,
    interpreter: null,
    sections: [],
    sectionCount: 0,
    sectionNotes: [],
    dynamicSymbolCount: null,
    hasRelro: false,
    isPie: null,
    nxEnabled: null,
    notes: [],
    warnings: [],
  };
}

function elfWarn(elf: MutableElf, text: string): void {
  if (elf.warnings.length < MAX_ANNOTATIONS) elf.warnings.push(text);
}

function elfNote(elf: MutableElf, text: string): void {
  if (elf.notes.length < MAX_ANNOTATIONS) elf.notes.push(text);
}

/** Endianness-adaptive field reader over fixed offsets (bounds-checked). */
class ElfFieldReader {
  private readonly view: DataView;
  private bad = false;

  constructor(private readonly bytes: Uint8Array, private readonly le: boolean) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  ok(): boolean {
    return !this.bad;
  }

  private guard(offset: number, width: number): boolean {
    if (offset < 0 || offset + width > this.bytes.length) {
      this.bad = true;
      return false;
    }
    return true;
  }

  u16(offset: number): number {
    if (!this.guard(offset, 2)) return 0;
    return this.view.getUint16(offset, this.le);
  }

  u32(offset: number): number {
    if (!this.guard(offset, 4)) return 0;
    return this.view.getUint32(offset, this.le);
  }

  /** 64-bit field as a JS number (safe: ELF addresses are < 2^53). */
  u64(offset: number): number {
    if (!this.guard(offset, 8)) return 0;
    if (this.le) {
      const lo = this.view.getUint32(offset, true);
      const hi = this.view.getUint32(offset + 4, true);
      return hi * 4294967296 + lo;
    }
    const hi = this.view.getUint32(offset, false);
    const lo = this.view.getUint32(offset + 4, false);
    return hi * 4294967296 + lo;
  }
}

// ===========================================================================
// ---- inspectElf -------------------------------------------------------------
// ===========================================================================

/**
 * Deep-inspect an ELF image (System V ABI layout):
 *
 *   e_ident[16]  magic, EI_CLASS (1=32-bit, 2=64-bit), EI_DATA (1=LE, 2=BE),
 *                EI_VERSION, EI_OSABI, EI_ABIVERSION
 *   then (endianness-aware) e_type, e_machine, e_version, e_entry, e_phoff,
 *   e_shoff, e_flags, e_ehsize, e_phentsize, e_phnum, e_shentsize, e_shnum,
 *   e_shstrndx — followed by program headers and section headers.
 *
 * Extended section numbering (e_shnum == 0 with the real count in section
 * zero's sh_size; e_shstrndx == SHN_XINDEX with the real index in section
 * zero's sh_link) is honored per the gABI. The walk reports the interpreter
 * string, per-segment rwx permissions, key-section presence, .dynsym count,
 * GNU_RELRO presence, the PIE-vs-shared-library distinction (ET_DYN with
 * PT_INTERP is a PIE executable; without PT_INTERP it is a shared library)
 * and the GNU_STACK NX posture. Non-ELF input is INVALID_INPUT. Never
 * throws; truncation degrades to partial results.
 */
export function inspectElf(bytes: Uint8Array): Result<ElfInspection, DomainError> {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) {
    return err(Errors.invalidInput('buffer too small for an ELF identification array (need >= 16 bytes)', 'bytes'));
  }
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
    return err(Errors.invalidInput('not an ELF image: missing \\x7fELF magic', 'bytes'));
  }
  const elf = emptyElf();

  const eiClass = bytes[4];
  const eiData = bytes[5];
  if (eiClass === 1) elf.class = 'ELF32';
  else if (eiClass === 2) elf.class = 'ELF64';
  else elfWarn(elf, `EI_CLASS ${eiClass} is neither 1 (ELF32) nor 2 (ELF64)`);
  if (eiData === 1) elf.endian = 'little';
  else if (eiData === 2) elf.endian = 'big';
  else elfWarn(elf, `EI_DATA ${eiData} is neither 1 (LE) nor 2 (BE)`);
  if (elf.endian === null) {
    // Without endianness nothing downstream can be trusted.
    return ok(freezeElf(elf));
  }
  const osabi = bytes[7];
  elf.osAbi = ELF_OSABI_NAMES[osabi] ?? `unknown (${osabi})`;
  elf.abiVersion = bytes[8];

  const is64 = elf.class === 'ELF64';
  const reader = new ElfFieldReader(bytes, elf.endian === 'little');

  // ---- Ehdr fields after e_ident -------------------------------------------
  const base = 16;
  const eType = reader.u16(base);
  const eMachine = reader.u16(base + 2);
  const eEntry = is64 ? reader.u64(base + 8) : reader.u32(base + 8);
  const ePhoff = is64 ? reader.u64(base + 16) : reader.u32(base + 16);
  const eShoff = is64 ? reader.u64(base + 24) : reader.u32(base + 24);
  const eEhsize = reader.u16(base + 36);
  const ePhentsize = reader.u16(base + 38);
  const ePhnum = reader.u16(base + 40);
  const eShentsize = reader.u16(base + 42);
  const eShnum = reader.u16(base + 44);
  const eShstrndx = reader.u16(base + 46);
  if (!reader.ok()) {
    return err(Errors.invalidInput('ELF header truncated', 'bytes'));
  }
  elf.typeId = eType;
  elf.type = ELF_TYPE_NAMES[eType] ?? `unknown (0x${eType.toString(16)})`;
  elf.machineId = eMachine;
  elf.machine = ELF_MACHINE_NAMES[eMachine] ?? `unknown (0x${eMachine.toString(16)})`;
  elf.entryPoint = `0x${eEntry.toString(16)}`;
  if (eEhsize < (is64 ? 64 : 52)) {
    elfWarn(elf, `e_ehsize ${eEhsize} is smaller than the spec minimum (${is64 ? 64 : 52})`);
  }

  // ---- Program headers -------------------------------------------------------
  const phdrSpecSize = is64 ? 56 : 32;
  const phdrEntrySize = Math.max(ePhentsize, phdrSpecSize);
  if (ePhentsize !== 0 && ePhentsize < phdrSpecSize) {
    elfWarn(elf, `e_phentsize ${ePhentsize} below the spec size ${phdrSpecSize} — using the spec stride`);
  }
  elf.segmentCount = ePhnum;
  const phnumBounded = Math.min(ePhnum, MAX_SEGMENTS);
  if (ePhnum > MAX_SEGMENTS) {
    elfWarn(elf, `program header table has ${ePhnum} entries; only the first ${MAX_SEGMENTS} were walked`);
  }
  let sawGnuStack = false;
  let gnuStackExec = false;
  for (let i = 0; i < phnumBounded; i++) {
    const ph = ePhoff + i * phdrEntrySize;
    const pType = reader.u32(ph);
    const flagsOffset = is64 ? ph + 4 : ph + 24;
    const pFlags = reader.u32(flagsOffset);
    const offsetField = is64 ? ph + 8 : ph + 4;
    const pOffset = is64 ? reader.u64(ph + 8) : reader.u32(ph + 4);
    const pVaddr = is64 ? reader.u64(ph + 16) : reader.u32(ph + 8);
    const pFilesz = is64 ? reader.u64(ph + 32) : reader.u32(ph + 16);
    const pMemsz = is64 ? reader.u64(ph + 40) : reader.u32(ph + 20);
    if (!reader.ok()) {
      elfWarn(elf, `program header ${i} truncated`);
      break;
    }
    void offsetField; // (layout documented; reads use the explicit offsets)
    const typeName =
      ELF_SEGMENT_TYPES[pType] ??
      (pType >= 0x70000000 ? `processor-specific (0x${pType.toString(16)})` : `unknown (0x${pType.toString(16)})`);
    elf.segments.push({
      type: typeName,
      typeId: pType,
      offset: pOffset,
      virtualAddress: pVaddr,
      fileSize: pFilesz,
      memorySize: pMemsz,
      readable: (pFlags & 0x4) !== 0,
      writable: (pFlags & 0x2) !== 0,
      executable: (pFlags & 0x1) !== 0,
    });
    if (pType === 3 && pOffset > 0 && pOffset < bytes.length) {
      // PT_INTERP: the dynamic-linker path, NUL-terminated at p_offset.
      elf.interpreter = readCString(bytes, pOffset, 256);
    }
    if (pType === 0x6474e551) {
      sawGnuStack = true;
      gnuStackExec = (pFlags & 0x1) !== 0;
    }
    if (pType === 0x6474e552) {
      elf.hasRelro = true;
    }
  }
  if (sawGnuStack) {
    elf.nxEnabled = !gnuStackExec;
    if (gnuStackExec) {
      elfWarn(elf, 'PT_GNU_STACK is executable — NX disabled (legacy or deliberately executable stack)');
    } else {
      elfNote(elf, 'NX: PT_GNU_STACK is non-executable');
    }
  }
  if (elf.hasRelro) {
    elfNote(elf, 'GNU_RELRO present (read-only relocations after relocation)');
  }

  // ---- PIE vs shared library --------------------------------------------------
  if (eType === 3) {
    const hasInterp = elf.segments.some((s) => s.typeId === 3);
    elf.isPie = hasInterp;
    elfNote(
      elf,
      hasInterp
        ? 'ET_DYN with PT_INTERP — position-independent executable (PIE)'
        : 'ET_DYN without PT_INTERP — shared library (dlopen-able), not an executable',
    );
  } else if (eType === 2) {
    elf.isPie = false;
  }

  // ---- Section headers ----------------------------------------------------------
  if (eShoff === 0) {
    elfNote(elf, 'no section header table (stripped or core-style image)');
  } else {
    const shdrSpecSize = is64 ? 64 : 40;
    const shdrEntrySize = Math.max(eShentsize, shdrSpecSize);
    if (eShentsize !== 0 && eShentsize < shdrSpecSize) {
      elfWarn(elf, `e_shentsize ${eShentsize} below the spec size ${shdrSpecSize} — using the spec stride`);
    }
    // Extended section numbering: real counts live in section header 0.
    let shnum = eShnum;
    let shstrndx = eShstrndx;
    if ((eShnum === 0 || eShstrndx === 0xffff) && eShoff + shdrSpecSize <= bytes.length) {
      const zeroSize = is64 ? reader.u64(eShoff + 32) : reader.u32(eShoff + 20);
      const zeroLink = reader.u32(is64 ? eShoff + 40 : eShoff + 24);
      if (eShnum === 0 && zeroSize > 0) {
        shnum = zeroSize;
        elfNote(elf, `extended section numbering: e_shnum is really ${shnum} (from section 0 sh_size)`);
      }
      if (eShstrndx === 0xffff && zeroLink > 0) {
        shstrndx = zeroLink;
        elfNote(elf, `extended section numbering: e_shstrndx is really ${shstrndx} (from section 0 sh_link)`);
      }
    }
    elf.sectionCount = shnum;
    const shnumBounded = Math.min(shnum, MAX_SECTIONS);
    if (shnum > MAX_SECTIONS) {
      elfWarn(elf, `section header table has ${shnum} entries; only the first ${MAX_SECTIONS} were walked`);
    }

    // First pass: collect raw headers; find .shstrtab via shstrndx.
    interface RawSection {
      nameOffset: number;
      type: number;
      flags: number;
      address: number;
      offset: number;
      size: number;
      link: number;
      entrySize: number;
    }
    const rawSections: RawSection[] = [];
    for (let i = 0; i < shnumBounded; i++) {
      const sh = eShoff + i * shdrEntrySize;
      const nameOffset = reader.u32(sh);
      const type = reader.u32(sh + 4);
      const flags = is64 ? reader.u64(sh + 8) : reader.u32(sh + 8);
      const address = is64 ? reader.u64(sh + 16) : reader.u32(sh + 16);
      const offset = is64 ? reader.u64(sh + 24) : reader.u32(sh + 24);
      const size = is64 ? reader.u64(sh + 32) : reader.u32(sh + 32);
      const link = reader.u32(is64 ? sh + 40 : sh + 24);
      const entrySize = is64 ? reader.u64(sh + 56) : reader.u32(sh + 36);
      if (!reader.ok()) {
        elfWarn(elf, `section header ${i} truncated`);
        break;
      }
      rawSections.push({ nameOffset, type, flags, address, offset, size, link, entrySize });
    }

    // Resolve the section-name string table.
    let shstrtabOffset = -1;
    if (shstrndx > 0 && shstrndx < rawSections.length) {
      const strtab = rawSections[shstrndx];
      shstrtabOffset = strtab.offset;
    } else if (shstrndx !== 0) {
      elfWarn(elf, `e_shstrndx ${shstrndx} is out of range — section names unavailable`);
    }

    for (const raw of rawSections) {
      const name =
        shstrtabOffset >= 0 && shstrtabOffset + raw.nameOffset < bytes.length
          ? readCString(bytes, shstrtabOffset + raw.nameOffset, 32)
          : '';
      const flagNames: string[] = [];
      for (const flag of ELF_SECTION_FLAG_NAMES) {
        if ((raw.flags & flag.bit) !== 0) flagNames.push(flag.name);
      }
      elf.sections.push({
        name,
        type: ELF_SECTION_TYPE_NAMES[raw.type] ?? `type 0x${raw.type.toString(16)}`,
        flags: flagNames,
        address: raw.address,
        offset: raw.offset,
        size: raw.size,
        link: raw.link,
        entrySize: raw.entrySize,
      });
    }

    // Key-section presence + sizes.
    const KEY_SECTIONS: readonly string[] = ['.text', '.data', '.bss', '.init_array', '.fini_array'];
    for (const key of KEY_SECTIONS) {
      const found = elf.sections.find((s) => s.name === key);
      if (found) elf.sectionNotes.push(`.${key.slice(1)}: ${found.size} bytes`);
    }
    // Dynamic symbol count from .dynsym (SHT_DYNSYM): sh_size / sh_entsize.
    const dynsym = elf.sections.find((s) => s.type === 'SHT_DYNSYM');
    if (dynsym) {
      if (dynsym.entrySize > 0) {
        elf.dynamicSymbolCount = Math.floor(dynsym.size / dynsym.entrySize);
        const linkName = dynsym.link < elf.sections.length ? elf.sections[dynsym.link].name : `section ${dynsym.link}`;
        elfNote(elf, `.dynsym: ${elf.dynamicSymbolCount} dynamic symbol(s) (linked string table: ${linkName || '?'})`);
      } else {
        elfWarn(elf, '.dynsym has sh_entsize 0 — dynamic symbol count unavailable');
      }
    }
  }

  return ok(freezeElf(elf));
}

function freezeElf(elf: MutableElf): ElfInspection {
  return {
    class: elf.class,
    endian: elf.endian,
    osAbi: elf.osAbi,
    abiVersion: elf.abiVersion,
    type: elf.type,
    typeId: elf.typeId,
    machine: elf.machine,
    machineId: elf.machineId,
    entryPoint: elf.entryPoint,
    segments: elf.segments,
    segmentCount: elf.segmentCount,
    interpreter: elf.interpreter,
    sections: elf.sections,
    sectionCount: elf.sectionCount,
    sectionNotes: elf.sectionNotes,
    dynamicSymbolCount: elf.dynamicSymbolCount,
    hasRelro: elf.hasRelro,
    isPie: elf.isPie,
    nxEnabled: elf.nxEnabled,
    notes: elf.notes,
    warnings: elf.warnings,
  };
}

// ===========================================================================
// ---- Mach-O reference tables (Apple mach-o/loader.h) ------------------------
// ===========================================================================

/** CPU_TYPE_* values (cputype field; the ABI64 bit 0x01000000 marks 64-bit). */
export const MACHO_CPU_TYPES: Readonly<Record<number, string>> = {
  1: 'VAX',
  6: 'MC680x0',
  7: 'x86',
  10: 'MC98000',
  11: 'HP-PA',
  12: 'ARM',
  13: 'MC88000',
  14: 'SPARC',
  15: 'I860',
  18: 'PowerPC',
  0x01000007: 'x86_64',
  0x0100000c: 'ARM64',
  0x01000012: 'PowerPC64',
};

/** Load-command names (mach-o/loader.h LC_* constants). */
export const MACHO_LOAD_COMMAND_NAMES: Readonly<Record<number, string>> = {
  0x01: 'LC_SEGMENT',
  0x02: 'LC_SYMTAB',
  0x03: 'LC_SYMSEG',
  0x04: 'LC_THREAD',
  0x05: 'LC_UNIXTHREAD',
  0x08: 'LC_LOADFVMLIB',
  0x09: 'LC_IDFVMLIB',
  0x0a: 'LC_IDENT',
  0x0b: 'LC_FVMFILE',
  0x0c: 'LC_LOAD_DYLIB',
  0x0d: 'LC_ID_DYLIB',
  0x0e: 'LC_LOAD_DYLINKER',
  0x0f: 'LC_ID_DYLINKER',
  0x10: 'LC_PREBOUND_DYLIB',
  0x11: 'LC_ROUTINES',
  0x12: 'LC_SUB_FRAMEWORK',
  0x13: 'LC_SUB_UMBRELLA',
  0x14: 'LC_SUB_CLIENT',
  0x15: 'LC_SUB_LIBRARY',
  0x16: 'LC_TWOLEVEL_HINTS',
  0x17: 'LC_PREBIND_CKSUM',
  0x18: 'LC_LOAD_WEAK_DYLIB',
  0x19: 'LC_SEGMENT_64',
  0x1a: 'LC_ROUTINES_64',
  0x1b: 'LC_UUID',
  0x1c: 'LC_RPATH',
  0x1d: 'LC_CODE_SIGNATURE',
  0x1e: 'LC_SEGMENT_SPLIT_INFO',
  0x1f: 'LC_REEXPORT_DYLIB',
  0x20: 'LC_LAZY_LOAD_DYLIB',
  0x21: 'LC_ENCRYPTION_INFO',
  0x22: 'LC_DYLD_INFO',
  0x23: 'LC_DYLD_INFO_ONLY',
  0x24: 'LC_VERSION_MIN_MACOSX',
  0x25: 'LC_VERSION_MIN_IPHONEOS',
  0x26: 'LC_FUNCTION_STARTS',
  0x27: 'LC_DYLD_ENVIRONMENT',
  0x28: 'LC_MAIN',
  0x29: 'LC_DATA_IN_CODE',
  0x2a: 'LC_SOURCE_VERSION',
  0x2b: 'LC_DYLIB_CODE_SIGN_DRS',
  0x2c: 'LC_ENCRYPTION_INFO_64',
  0x2d: 'LC_LINKER_OPTION',
  0x2e: 'LC_LINKER_OPTIMIZATION_HINT',
  0x2f: 'LC_VERSION_MIN_TVOS',
  0x30: 'LC_VERSION_MIN_WATCHOS',
  0x31: 'LC_NOTE',
  0x32: 'LC_BUILD_VERSION',
  0x33: 'LC_DYLD_EXPORTS_TRIE',
  0x34: 'LC_DYLD_CHAINED_FIXUPS',
};

/** MH_* filetype values. */
export const MACHO_FILETYPE_NAMES: Readonly<Record<number, string>> = {
  1: 'relocatable object (MH_OBJECT)',
  2: 'executable (MH_EXECUTE)',
  3: 'fixed VM shared library (MH_FVMLIB)',
  4: 'core dump (MH_CORE)',
  5: 'preloaded executable (MH_PRELOAD)',
  6: 'dynamically linked shared library (MH_DYLIB)',
  7: 'dynamic linker (MH_DYLINKER)',
  8: 'dynamically linked bundle (MH_BUNDLE)',
  9: 'shared library stub (MH_DYLIB_STUB)',
  10: 'debug companion (MH_DSYM)',
  11: 'kernel extension (MH_KEXT_BUNDLE)',
  12: 'fileset (MH_FILESET)',
  13: 'GPU executable (MH_GPU_EXECUTE)',
  14: 'GPU dylib (MH_GPU_DYLIB)',
};

/** LC_BUILD_VERSION platform values (mach-o/loader.h PLATFORM_*). */
export const MACHO_PLATFORM_NAMES: Readonly<Record<number, string>> = {
  1: 'macOS',
  2: 'iOS',
  3: 'tvOS',
  4: 'watchOS',
  5: 'bridgeOS',
  6: 'Mac Catalyst',
  7: 'iOS Simulator',
  8: 'tvOS Simulator',
  9: 'watchOS Simulator',
  10: 'DriverKit',
  11: 'visionOS',
};

/** MH_* header flag bits worth reporting (security-relevant subset). */
export const MACHO_HEADER_FLAGS: readonly { readonly bit: number; readonly name: string }[] = [
  { bit: 0x1, name: 'MH_NOUNDEFS' },
  { bit: 0x4, name: 'MH_DYLDLINK' },
  { bit: 0x80, name: 'MH_TWOLEVEL' },
  { bit: 0x100, name: 'MH_NO_REEXPORTED_DYLIBS' },
  { bit: 0x200000, name: 'MH_PIE' },
  { bit: 0x800000, name: 'MH_HAS_TLV_DESCRIPTORS' },
  { bit: 0x1000000, name: 'MH_NO_HEAP_EXECUTION' },
  { bit: 0x2000000, name: 'MH_APP_EXTENSION_SAFE' },
];

/** The CPU_ARCH_ABI64 bit that distinguishes 64-bit CPU types. */
const CPU_ARCH_ABI64 = 0x01000000;

/** The CPU_SUBTYPE_MASK (capability bits above the pure subtype). */
const CPU_SUBTYPE_MASK = 0xff000000;

/**
 * Resolve (cputype, cpusubtype) to the conventional architecture label used
 * by `lipo -info` / fat headers: i386, x86_64, x86_64h, armv6/v7, arm64,
 * arm64e, ppc, ppc64. Subtype specifics beyond these well-known pairs are
 * reported as the raw subtype in hex rather than guessed.
 */
function machOArchitectureName(cpuType: number, cpuSubtype: number): string {
  const subtype = cpuSubtype & ~CPU_SUBTYPE_MASK;
  if (cpuType === 7) return subtype === 3 ? 'i486' : subtype >= 8 ? `i386 (subtype ${subtype})` : 'i386';
  if (cpuType === (7 | CPU_ARCH_ABI64)) return subtype === 3 ? 'x86_64h (Haswell)' : 'x86_64';
  if (cpuType === 12) return subtype > 0 ? `armv${subtype}` : 'arm';
  if (cpuType === (12 | CPU_ARCH_ABI64)) return subtype === 2 ? 'arm64e' : 'arm64';
  if (cpuType === 18) return 'ppc';
  if (cpuType === (18 | CPU_ARCH_ABI64)) return 'ppc64';
  const base = MACHO_CPU_TYPES[cpuType];
  return base !== undefined ? `${base.toLowerCase()} (subtype 0x${subtype.toString(16)})` : `unknown (cputype 0x${cpuType.toString(16)})`;
}

/**
 * Decode a 24-bit-packed version word (used by both the dylib version fields
 * and the LC_VERSION_MIN_* / LC_BUILD_VERSION commands): major in bits
 * 16..31, minor in bits 8..15, patch in bits 0..7.
 */
function decodePackedVersion(version: number): string {
  return `${(version >>> 16) & 0xffff}.${(version >>> 8) & 0xff}.${version & 0xff}`;
}

// ===========================================================================
// ---- Mach-O contracts ---------------------------------------------------------
// ===========================================================================

/** One section inside a Mach-O segment. */
export interface MachOSectionInfo {
  readonly name: string;
  readonly segment: string;
  readonly address: number;
  readonly size: number;
}

/** One LC_SEGMENT / LC_SEGMENT_64 command. */
export interface MachOSegmentInfo {
  readonly name: string;
  readonly vmAddress: number;
  readonly vmSize: number;
  readonly fileOffset: number;
  readonly fileSize: number;
  /** Maximum runtime protections (r/w/x as initprot). */
  readonly initProtection: string;
  readonly sections: readonly MachOSectionInfo[];
}

/** One dylib load command (LC_LOAD_DYLIB family). */
export interface MachODylib {
  readonly kind: 'load' | 'weak' | 'reexport' | 'id';
  readonly name: string;
  readonly compatibilityVersion: string | null;
  readonly currentVersion: string | null;
}

/** Full Mach-O introspection result (thin image or fat archive). */
export interface MachOInspection {
  /** Magic name: MH_MAGIC, MH_CIGAM, MH_MAGIC_64, MH_CIGAM_64, FAT_MAGIC… */
  readonly magic: string;
  readonly isFat: boolean;
  /** Fat archives: number of architectures; thin images: null. */
  readonly fatArchCount: number | null;
  /** Fat archives: architecture labels per slice. */
  readonly architectures: readonly string[];
  /** Thin image fields (first slice for fat archives); null when unreadable. */
  readonly cpuType: string | null;
  readonly cpuSubtype: number | null;
  readonly architecture: string | null;
  readonly fileType: string | null;
  readonly fileTypeId: number | null;
  readonly ncmds: number | null;
  readonly headerFlags: readonly string[];
  readonly pie: boolean | null;
  readonly segments: readonly MachOSegmentInfo[];
  readonly uuid: string | null;
  readonly platform: string | null;
  readonly minOs: string | null;
  readonly sdkVersion: string | null;
  readonly dylibs: readonly MachODylib[];
  readonly entryOffset: number | null;
  readonly hasCodeSignature: boolean;
  readonly notes: readonly string[];
  readonly warnings: readonly string[];
}

interface MutableMachO {
  magic: string;
  isFat: boolean;
  fatArchCount: number | null;
  architectures: string[];
  cpuType: string | null;
  cpuSubtype: number | null;
  architecture: string | null;
  fileType: string | null;
  fileTypeId: number | null;
  ncmds: number | null;
  headerFlags: string[];
  pie: boolean | null;
  segments: MachOSegmentInfo[];
  uuid: string | null;
  platform: string | null;
  minOs: string | null;
  sdkVersion: string | null;
  dylibs: MachODylib[];
  entryOffset: number | null;
  hasCodeSignature: boolean;
  notes: string[];
  warnings: string[];
}

function emptyMachO(): MutableMachO {
  return {
    magic: 'unknown',
    isFat: false,
    fatArchCount: null,
    architectures: [],
    cpuType: null,
    cpuSubtype: null,
    architecture: null,
    fileType: null,
    fileTypeId: null,
    ncmds: null,
    headerFlags: [],
    pie: null,
    segments: [],
    uuid: null,
    platform: null,
    minOs: null,
    sdkVersion: null,
    dylibs: [],
    entryOffset: null,
    hasCodeSignature: false,
    notes: [],
    warnings: [],
  };
}

function moWarn(mo: MutableMachO, text: string): void {
  if (mo.warnings.length < MAX_ANNOTATIONS) mo.warnings.push(text);
}

function moNote(mo: MutableMachO, text: string): void {
  if (mo.notes.length < MAX_ANNOTATIONS) mo.notes.push(text);
}

// ===========================================================================
// ---- Mach-O thin-image walk -----------------------------------------------------
// ===========================================================================

/**
 * Walk a thin (single-architecture) Mach-O image. `le` selects the field
 * endianness (the magic word tells us which), `is64` the 32/64-bit header
 * and LC_SEGMENT_64 layout. Load commands are walked with the cmdsize >= 8
 * invariant enforced; every command is bounds-checked before its payload.
 */
function inspectThinMachO(
  bytes: Uint8Array,
  mo: MutableMachO,
  le: boolean,
  is64: boolean,
  headerOffset: number,
): void {
  const headerSize = is64 ? 32 : 28;
  if (headerOffset + headerSize > bytes.length) {
    moWarn(mo, 'Mach-O header truncated');
    return;
  }
  const header = new ByteReader(bytes, headerOffset + 4);
  const cpuType = le ? header.u32le() : header.u32be();
  const cpuSubtype = le ? header.u32le() : header.u32be();
  const fileType = le ? header.u32le() : header.u32be();
  const ncmds = le ? header.u32le() : header.u32be();
  const sizeofcmds = le ? header.u32le() : header.u32be();
  const flags = le ? header.u32le() : header.u32be();
  if (!header.ok()) {
    moWarn(mo, 'Mach-O header body truncated');
    return;
  }
  mo.cpuType = MACHO_CPU_TYPES[cpuType] ?? `unknown (0x${cpuType.toString(16)})`;
  mo.cpuSubtype = cpuSubtype;
  mo.architecture = machOArchitectureName(cpuType, cpuSubtype);
  mo.fileTypeId = fileType;
  mo.fileType = MACHO_FILETYPE_NAMES[fileType] ?? `unknown (${fileType})`;
  mo.ncmds = ncmds;
  for (const flag of MACHO_HEADER_FLAGS) {
    if ((flags & flag.bit) !== 0) mo.headerFlags.push(flag.name);
  }
  mo.pie = (flags & 0x200000) !== 0; // MH_PIE
  if (mo.pie) moNote(mo, 'MH_PIE set — position-independent executable');
  if ((flags & 0x1000000) !== 0) moNote(mo, 'MH_NO_HEAP_EXECUTION set');

  const u32 = (reader: ByteReader): number => (le ? reader.u32le() : reader.u32be());
  const u64 = (reader: ByteReader): number => (le ? reader.u64le() : reader.u64be());

  // ---- Load commands --------------------------------------------------------
  let pos = headerOffset + headerSize;
  const end = Math.min(bytes.length, pos + Math.max(sizeofcmds, 0));
  const boundedNcmds = Math.min(ncmds, MAX_LOAD_COMMANDS);
  if (ncmds > MAX_LOAD_COMMANDS) {
    moWarn(mo, `ncmds is ${ncmds}; only the first ${MAX_LOAD_COMMANDS} were walked`);
  }
  for (let i = 0; i < boundedNcmds; i++) {
    if (pos + 8 > end) {
      moWarn(mo, `load command ${i} truncated (commands exceed sizeofcmds region)`);
      break;
    }
    const cmd = new ByteReader(bytes, pos);
    const cmdId = u32(cmd);
    const cmdsize = u32(cmd);
    if (cmdsize < 8 || pos + cmdsize > bytes.length) {
      moWarn(
        mo,
        `load command ${i} (${MACHO_LOAD_COMMAND_NAMES[cmdId & 0x7fffffff] ?? `0x${cmdId.toString(16)}`}) has invalid size ${cmdsize} — walk stopped`,
      );
      break;
    }

    // LC_SEGMENT / LC_SEGMENT_64 — segment + bounded section list.
    if (cmdId === 0x1 || cmdId === 0x19) {
      const segment64 = cmdId === 0x19;
      const name = cleanMachName(cmd.bytes(16));
      const vmAddress = segment64 ? u64(cmd) : u32(cmd);
      const vmSize = segment64 ? u64(cmd) : u32(cmd);
      const fileOffset = segment64 ? u64(cmd) : u32(cmd);
      const fileSize = segment64 ? u64(cmd) : u32(cmd);
      u32(cmd); // maxprot
      const initprot = u32(cmd);
      const nsects = u32(cmd);
      u32(cmd); // flags
      const sections: MachOSectionInfo[] = [];
      const sectionSize = segment64 ? 80 : 68;
      const boundedNsects = Math.min(nsects, MAX_MACHO_SECTIONS);
      if (nsects > MAX_MACHO_SECTIONS) {
        moWarn(mo, `segment '${name}' declares ${nsects} sections; only the first ${MAX_MACHO_SECTIONS} were recorded`);
      }
      for (let s = 0; s < boundedNsects; s++) {
        const secStart = cmd.position + s * sectionSize;
        if (secStart + sectionSize > pos + cmdsize || secStart + sectionSize > bytes.length) {
          moWarn(mo, `segment '${name}' section ${s} out of bounds`);
          break;
        }
        const sec = new ByteReader(bytes, secStart);
        const sectname = cleanMachName(sec.bytes(16));
        const segname = cleanMachName(sec.bytes(16));
        const addr = segment64 ? u64(sec) : u32(sec);
        const size = segment64 ? u64(sec) : u32(sec);
        sections.push({ name: sectname, segment: segname, address: addr, size });
      }
      if (mo.segments.length < MAX_SEGMENTS) {
        mo.segments.push({
          name,
          vmAddress,
          vmSize,
          fileOffset,
          fileSize,
          initProtection: protectionString(initprot),
          sections,
        });
      } else if (mo.segments.length === MAX_SEGMENTS) {
        moWarn(mo, `more than ${MAX_SEGMENTS} segments — remaining segments not recorded`);
      }
    } else if (cmdId === 0x1b) {
      // LC_UUID: 16 bytes formatted 8-4-4-4-12.
      const raw = cmd.bytes(16);
      if (raw.length === 16) {
        const hex: string[] = [];
        for (const b of raw) hex.push(b.toString(16).padStart(2, '0'));
        mo.uuid = `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
      }
    } else if (cmdId === 0x24 || cmdId === 0x25 || cmdId === 0x2f || cmdId === 0x30) {
      // LC_VERSION_MIN_MACOSX / IPHONEOS / TVOS / WATCHOS: version + sdk.
      const version = u32(cmd);
      const sdk = u32(cmd);
      mo.minOs = decodePackedVersion(version);
      mo.sdkVersion = decodePackedVersion(sdk);
      mo.platform =
        cmdId === 0x24 ? 'macOS' : cmdId === 0x25 ? 'iOS' : cmdId === 0x2f ? 'tvOS' : 'watchOS';
    } else if (cmdId === 0x32) {
      // LC_BUILD_VERSION: platform, minos, sdk, ntools.
      const platform = u32(cmd);
      const minos = u32(cmd);
      const sdk = u32(cmd);
      u32(cmd); // ntools
      mo.platform = MACHO_PLATFORM_NAMES[platform] ?? `unknown (${platform})`;
      mo.minOs = decodePackedVersion(minos);
      mo.sdkVersion = decodePackedVersion(sdk);
    } else if (cmdId === 0x0c || cmdId === 0x0d || cmdId === 0x80000018 || cmdId === 0x8000001f) {
      // LC_LOAD_DYLIB / LC_ID_DYLIB / LC_LOAD_WEAK_DYLIB / LC_REEXPORT_DYLIB.
      const nameOffset = u32(cmd); // lc_str offset relative to command start
      u32(cmd); // timestamp
      const currentVersion = u32(cmd);
      const compatibilityVersion = u32(cmd);
      const name =
        nameOffset >= 8 && pos + nameOffset < bytes.length
          ? readCString(bytes, pos + nameOffset, 256)
          : '';
      if (name.length === 0) {
        moWarn(mo, `dylib command at ${i} has an unresolvable name offset ${nameOffset}`);
      } else if (mo.dylibs.length < MAX_DYLIBS) {
        mo.dylibs.push({
          kind: cmdId === 0x0c ? 'load' : cmdId === 0x0d ? 'id' : cmdId === 0x80000018 ? 'weak' : 'reexport',
          name,
          compatibilityVersion: decodePackedVersion(compatibilityVersion),
          currentVersion: decodePackedVersion(currentVersion),
        });
      } else if (mo.dylibs.length === MAX_DYLIBS) {
        moWarn(mo, `more than ${MAX_DYLIBS} dylib commands — remaining dylibs not recorded`);
      }
    } else if (cmdId === 0x80000028) {
      // LC_MAIN: entryoff + stacksize (64-bit fields).
      mo.entryOffset = u64(cmd);
    } else if (cmdId === 0x1d) {
      // LC_CODE_SIGNATURE: dataoff + datasize.
      mo.hasCodeSignature = true;
    }

    pos += cmdsize;
  }
}

/** Render Mach protection bits (r/w/x) as 'r-x' style text. */
function protectionString(prot: number): string {
  return `${(prot & 0x4) !== 0 ? 'r' : '-'}${(prot & 0x2) !== 0 ? 'w' : '-'}${(prot & 0x1) !== 0 ? 'x' : '-'}`;
}

/** Clean a 16-byte fixed name field (NUL/space padding trimmed). */
function cleanMachName(raw: Uint8Array): string {
  let out = '';
  for (const b of raw) {
    if (b === 0) break;
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '';
  }
  return out.trim();
}

// ===========================================================================
// ---- inspectMachO -------------------------------------------------------------
// ===========================================================================

/**
 * Deep-inspect a Mach-O image: a thin 32/64-bit image in either byte order
 * or a fat (universal) archive. Magic values are read as big-endian words:
 *
 *   0xFEEDFACE  MH_MAGIC     32-bit, big-endian fields
 *   0xCEFAEDFE  MH_CIGAM     32-bit, little-endian fields (the common x86 /
 *                           arm64 layout: file bytes CE FA ED FE)
 *   0xFEEDFACF  MH_MAGIC_64  64-bit, big-endian fields
 *   0xCFFAEDFE  MH_CIGAM_64  64-bit, little-endian fields
 *   0xCAFEBABE  FAT_MAGIC    fat archive, big-endian fields
 *   0xBEBAFECA  FAT_CIGAM    fat archive, little-endian fields
 *
 * Note the documented 0xCAFEBABE collision with Java class files: a fat
 * header's nfat_arch must be a small, sane count; when it is not, we report
 * the possible Java-class ambiguity instead of walking garbage. For fat
 * archives every slice's cputype/cpusubtype/offset/size is enumerated and
 * the first slice is deep-walked. Non-Mach-O input is INVALID_INPUT.
 */
export function inspectMachO(bytes: Uint8Array): Result<MachOInspection, DomainError> {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8) {
    return err(Errors.invalidInput('buffer too small for a Mach-O header (need >= 8 bytes)', 'bytes'));
  }
  const magic = new ByteReader(bytes).u32be();
  const mo = emptyMachO();

  if (magic === 0xfeedface || magic === 0xcefaedfe || magic === 0xfeedfacf || magic === 0xcffaedfe) {
    mo.magic =
      magic === 0xfeedface
        ? 'MH_MAGIC'
        : magic === 0xcefaedfe
          ? 'MH_CIGAM'
          : magic === 0xfeedfacf
            ? 'MH_MAGIC_64'
            : 'MH_CIGAM_64';
    inspectThinMachO(
      bytes,
      mo,
      magic === 0xcefaedfe || magic === 0xcffaedfe, // little-endian fields
      magic === 0xfeedfacf || magic === 0xcffaedfe, // 64-bit
      0,
    );
    if (mo.segments.length > 0) {
      const sectionTotal = mo.segments.reduce((sum, seg) => sum + seg.sections.length, 0);
      moNote(mo, `${mo.segments.length} segment(s), ${sectionTotal} section(s) recorded`);
    }
    if (mo.dylibs.length > 0) {
      moNote(mo, `links against ${mo.dylibs.length} dynamic library command(s)`);
    }
    return ok(freezeMachO(mo));
  }

  if (magic === 0xcafebabe || magic === 0xbebafeca) {
    mo.magic = magic === 0xcafebabe ? 'FAT_MAGIC' : 'FAT_CIGAM';
    mo.isFat = true;
    const le = magic === 0xbebafeca;
    const reader = new ByteReader(bytes, 4);
    const nfatArch = le ? reader.u32le() : reader.u32be();
    if (nfatArch === 0 || nfatArch > MAX_FAT_ARCHS) {
      // The famous Java-class-file collision: 0xCAFEBABE + a "minor version"
      // that is not a sane architecture count. Java majors run 45..67, which
      // all exceed any believable fat slice count; report the ambiguity.
      return err(
        Errors.invalidInput(
          `0xCAFEBABE with nfat_arch=${nfatArch} is not a sane fat Mach-O header (likely a Java class file — the magics collide)`,
          'bytes',
        ),
      );
    }
    mo.fatArchCount = nfatArch;
    const bounded = Math.min(nfatArch, MAX_FAT_ARCHS);
    let firstOffset = -1;
    let firstSize = 0;
    for (let i = 0; i < bounded; i++) {
      const arch = new ByteReader(bytes, 8 + i * 20);
      const cpuType = le ? arch.u32le() : arch.u32be();
      const cpuSubtype = le ? arch.u32le() : arch.u32be();
      const offset = le ? arch.u32le() : arch.u32be();
      const size = le ? arch.u32le() : arch.u32be();
      const align = le ? arch.u32le() : arch.u32be();
      if (!arch.ok()) {
        moWarn(mo, `fat_arch ${i} truncated`);
        break;
      }
      const archName = machOArchitectureName(cpuType, cpuSubtype);
      mo.architectures.push(archName);
      moNote(
        mo,
        `slice ${i + 1}: ${archName} (${MACHO_CPU_TYPES[cpuType] ?? `cputype 0x${cpuType.toString(16)}`}), offset ${offset}, size ${size}, align 2^${align}`,
      );
      if (i === 0) {
        firstOffset = offset;
        firstSize = size;
      }
    }
    // Deep-walk the first slice (bounded by its declared size).
    if (firstOffset > 0 && firstOffset < bytes.length) {
      const sliceEnd = Math.min(bytes.length, firstOffset + firstSize);
      const slice = bytes.subarray(firstOffset, sliceEnd);
      const sliceMagic = new ByteReader(slice).u32be();
      if (
        sliceMagic === 0xfeedface ||
        sliceMagic === 0xcefaedfe ||
        sliceMagic === 0xfeedfacf ||
        sliceMagic === 0xcffaedfe
      ) {
        inspectThinMachO(
          slice,
          mo,
          sliceMagic === 0xcefaedfe || sliceMagic === 0xcffaedfe,
          sliceMagic === 0xfeedfacf || sliceMagic === 0xcffaedfe,
          0,
        );
      } else {
        moWarn(mo, `first fat slice at ${firstOffset} is not a thin Mach-O image`);
      }
    } else if (firstOffset === -1) {
      moWarn(mo, 'no fat slices were enumerated — first slice not inspected');
    } else {
      moWarn(mo, `first fat slice offset ${firstOffset} is out of bounds`);
    }
    return ok(freezeMachO(mo));
  }

  return err(
    Errors.invalidInput(`not a Mach-O image: magic 0x${magic.toString(16)}`, 'bytes'),
  );
}

function freezeMachO(mo: MutableMachO): MachOInspection {
  return {
    magic: mo.magic,
    isFat: mo.isFat,
    fatArchCount: mo.fatArchCount,
    architectures: mo.architectures,
    cpuType: mo.cpuType,
    cpuSubtype: mo.cpuSubtype,
    architecture: mo.architecture,
    fileType: mo.fileType,
    fileTypeId: mo.fileTypeId,
    ncmds: mo.ncmds,
    headerFlags: mo.headerFlags,
    pie: mo.pie,
    segments: mo.segments,
    uuid: mo.uuid,
    platform: mo.platform,
    minOs: mo.minOs,
    sdkVersion: mo.sdkVersion,
    dylibs: mo.dylibs,
    entryOffset: mo.entryOffset,
    hasCodeSignature: mo.hasCodeSignature,
    notes: mo.notes,
    warnings: mo.warnings,
  };
}
