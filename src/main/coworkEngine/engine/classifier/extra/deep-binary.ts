// ============================================================================
// DEEP BINARY INSPECTION — pipeline dispatch over the wave-3 parser packs
// ----------------------------------------------------------------------------
// One entry point the classification pipeline calls in its deep-analysis
// stage: dispatches by structural kind over the deep parser packs (fonts,
// executables, archives, office containers) and returns a compact, UI-safe
// summary. Every underlying parser is bounds-checked and Result-typed; this
// dispatch degrades to null on any parser miss (an unparsable font is still
// a perfectly classified font by magic — the deep view is strictly additive
// enrichment, never a classification dependency).
// ============================================================================

import type { RiskTier } from '../../shared/domainConstants';
import { inspectTtf, inspectWoff, type FontInspection } from './font-deep';
import {
  inspectPe,
  inspectElf,
  inspectMachO,
  type PeInspection,
  type ElfInspection,
  type MachOInspection,
} from './executable-deep';
import { inspectOoxml, inspectEpub, type OoxmlInspection, type EpubInspection } from './office-deep';
import { inspectZip, inspectTar, type ArchiveInventory } from './archive-internals';

// ---------------------------------------------------------------------------
// The compact report shape (mirrored by ClassificationReport.deepBinary)
// ---------------------------------------------------------------------------

export interface FontSummary {
  readonly format: string;
  readonly family: string;
  readonly subfamily: string;
  readonly version: string | null;
  readonly manufacturer: string | null;
  readonly weightName: string | null;
  readonly numGlyphs: number | null;
  readonly unitsPerEm: number | null;
  readonly vendor: string | null;
  readonly italic: boolean;
  readonly bold: boolean;
  readonly fixedPitch: boolean;
}

export interface ExecutableSummary {
  readonly format: 'pe' | 'elf' | 'macho';
  readonly arch: string;
  readonly type: string;
  readonly subsystem: string | null;
  readonly linkedLibraries: ReadonlyArray<string>;
  readonly interpreter: string | null;
  readonly security: ReadonlyArray<string>;
  readonly sections: number;
  readonly entryPoint: string | null;
  readonly overlayBytes: number | null;
}

export interface OfficeSummary {
  readonly kind: 'ooxml' | 'odf';
  readonly flavor: string;
  readonly formatLabel: string;
  readonly title: string | null;
  readonly creator: string | null;
  readonly lastModifiedBy: string | null;
  readonly application: string | null;
  readonly pageCount: number | null;
  readonly wordCount: number | null;
  readonly sheetCount: number | null;
  readonly slideCount: number | null;
  readonly macroRisk: string | null;
  readonly externalHosts: ReadonlyArray<string>;
  readonly mediaCount: number;
  readonly partCount: number;
}

export interface EpubSummary {
  readonly title: string | null;
  readonly creator: string | null;
  readonly language: string | null;
  readonly version: string | null;
  readonly spineItems: number | null;
  readonly manifestItems: number;
  readonly coverPath: string | null;
}

export interface ArchiveSummary {
  readonly format: 'zip' | 'tar';
  readonly entryCount: number;
  readonly totalUncompressed: number;
  readonly ratio: number | null;
  readonly bundleKind: string;
  readonly topLevel: ReadonlyArray<string>;
  readonly risks: ReadonlyArray<{ readonly kind: string; readonly severity: string; readonly detail: string }>;
}

export interface DeepBinaryReport {
  readonly font: FontSummary | null;
  readonly executable: ExecutableSummary | null;
  readonly office: OfficeSummary | null;
  readonly epub: EpubSummary | null;
  readonly archive: ArchiveSummary | null;
}

// ---------------------------------------------------------------------------
// Dispatch helpers
// ---------------------------------------------------------------------------

function fontSummary(f: FontInspection): FontSummary {
  return {
    format: f.format,
    family: f.names['family'] ?? f.names['preferredFamily'] ?? '',
    subfamily: f.names['subfamily'] ?? f.names['preferredSubfamily'] ?? '',
    version: f.names['version'] ?? null,
    manufacturer: f.names['manufacturer'] ?? null,
    weightName: f.weight?.name ?? null,
    numGlyphs: f.numGlyphs,
    unitsPerEm: f.unitsPerEm,
    vendor: f.vendor,
    italic: f.italic,
    bold: f.bold,
    fixedPitch: f.fixedPitch,
  };
}

function peSummary(p: PeInspection): ExecutableSummary {
  const security: string[] = [...p.dllCharacteristics];
  if (p.wxSections.length > 0) security.push(`W+X sections: ${p.wxSections.join(', ')}`);
  if (p.isDotNet) security.push('.NET assembly (CLR header present)');
  return {
    format: 'pe',
    arch: p.machine,
    type: p.isDll ? 'dynamic-link library' : p.isExecutableImage ? 'executable image' : 'object',
    subsystem: p.subsystem,
    linkedLibraries: p.imports.slice(0, 12).map((entry) => entry.name),
    interpreter: null,
    security: security.slice(0, 8),
    sections: p.sectionCount,
    entryPoint: p.entryPointRva !== null ? `rva:0x${p.entryPointRva.toString(16)}` : null,
    overlayBytes: p.overlayBytes,
  };
}

function elfSummary(e: ElfInspection): ExecutableSummary {
  const security: string[] = [];
  if (e.hasRelro) security.push('RELRO');
  if (e.nxEnabled === true) security.push('NX stack');
  else if (e.nxEnabled === false) security.push('executable stack (NX disabled)');
  if (e.isPie === true) security.push('PIE');
  else if (e.isPie === false) security.push('non-PIE');
  const interpreter = e.interpreter;
  return {
    format: 'elf',
    arch: e.machine,
    type: e.type,
    subsystem: e.osAbi,
    linkedLibraries: interpreter !== null && interpreter.length > 0 ? [interpreter] : [],
    interpreter,
    security,
    sections: e.sectionCount,
    entryPoint: e.entryPoint,
    overlayBytes: null,
  };
}

function machoSummary(m: MachOInspection): ExecutableSummary {
  const security: string[] = [];
  if (m.hasCodeSignature) security.push('code signature');
  if (m.pie === true) security.push('PIE');
  const arch = m.isFat ? `fat (${m.architectures.slice(0, 4).join(', ')})` : (m.architecture ?? m.cpuType ?? 'unknown');
  return {
    format: 'macho',
    arch,
    type: m.fileType ?? 'unknown',
    subsystem: m.platform,
    linkedLibraries: m.dylibs.slice(0, 12).map((dylib) => dylib.name),
    interpreter: null,
    security,
    sections: m.segments.reduce((sum, segment) => sum + segment.sections.length, 0),
    entryPoint: m.entryOffset !== null ? `offset:0x${m.entryOffset.toString(16)}` : null,
    overlayBytes: null,
  };
}

function officeSummary(o: OoxmlInspection): OfficeSummary {
  return {
    kind: o.kind,
    flavor: o.flavor ?? 'unknown',
    formatLabel: o.formatLabel,
    title: o.coreProps.title,
    creator: o.coreProps.creator,
    lastModifiedBy: o.coreProps.lastModifiedBy,
    application: o.appProps.application,
    pageCount: o.appProps.pages,
    wordCount: o.appProps.words,
    sheetCount: o.sheetCount,
    slideCount: o.slideCount,
    macroRisk: o.macroRisk,
    externalHosts: o.externalHosts,
    mediaCount: o.mediaCount,
    partCount: o.partCount,
  };
}

function epubSummary(e: EpubInspection): EpubSummary {
  return {
    title: e.title,
    creator: e.creator,
    language: e.language,
    version: e.version,
    spineItems: e.spineItemCount,
    manifestItems: e.manifestItemCount,
    coverPath: e.coverPath,
  };
}

function archiveSummary(inv: ArchiveInventory): ArchiveSummary {
  return {
    format: inv.format === 'tar' ? 'tar' : 'zip',
    entryCount: inv.entryCount,
    totalUncompressed: inv.totalUncompressed,
    ratio: inv.ratio,
    bundleKind: inv.bundleKind,
    topLevel: inv.topLevel.slice(0, 10).map((entry) => entry.name),
    risks: inv.risks.slice(0, 6).map((risk) => ({ kind: risk.kind, severity: risk.severity, detail: risk.detail })),
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Max bytes handed to the deep parsers (they walk headers, not payloads). */
const DEEP_PARSE_MAX_BYTES = 64 * 1024 * 1024;

export interface DeepDispatchInput {
  readonly bytes: Uint8Array;
  readonly structuralKind: string;
  readonly mime: string;
  readonly extension: string;
}

/**
 * Dispatch deep inspection by structural kind. Returns null when nothing
 * applicable was parsed (plain text, unknown binary, or a parser rejection —
 * all of which are normal outcomes, never failures of the classification).
 */
export function inspectDeepBinary(input: DeepDispatchInput): DeepBinaryReport | null {
  const { bytes, structuralKind, mime, extension } = input;
  if (bytes.length > DEEP_PARSE_MAX_BYTES) return null;

  let font: FontSummary | null = null;
  let executable: ExecutableSummary | null = null;
  let office: OfficeSummary | null = null;
  let epub: EpubSummary | null = null;
  let archive: ArchiveSummary | null = null;

  if (structuralKind === 'font') {
    const woff = inspectWoff(bytes);
    if (woff.ok) {
      font = fontSummary(woff.value);
    } else {
      const ttf = inspectTtf(bytes);
      if (ttf.ok) font = fontSummary(ttf.value);
    }
  }

  if (structuralKind === 'executable') {
    const elf = inspectElf(bytes);
    if (elf.ok) {
      executable = elfSummary(elf.value);
    } else {
      const macho = inspectMachO(bytes);
      if (macho.ok) {
        executable = machoSummary(macho.value);
      } else {
        const pe = inspectPe(bytes);
        if (pe.ok) executable = peSummary(pe.value);
      }
    }
  }

  if (structuralKind === 'archive') {
    // EPUB is a zip whose first entry is mimetype → application/epub+zip.
    if (mime.includes('epub') || extension === 'epub') {
      const e = inspectEpub(bytes);
      if (e.ok) epub = epubSummary(e.value);
    } else if (extension === 'tar' || mime.includes('x-tar') || mime.includes('gnu-tar')) {
      const t = inspectTar(bytes);
      if (t.ok) archive = archiveSummary(t.value);
    } else {
      const z = inspectZip(bytes);
      if (z.ok) archive = archiveSummary(z.value);
    }
  }

  if (structuralKind === 'document') {
    // OOXML/ODF zip containers; the office parser handles both branches.
    const o = inspectOoxml(bytes);
    if (o.ok) office = officeSummary(o.value);
  }

  if (font === null && executable === null && office === null && epub === null && archive === null) {
    return null;
  }
  return { font, executable, office, epub, archive };
}

/** Risk-tier mapping for archive findings (zip bombs and traversal → tier 3). */
export function archiveRiskTier(archive: ArchiveSummary): RiskTier {
  for (const risk of archive.risks) {
    if (risk.severity === 'critical') return 3;
  }
  for (const risk of archive.risks) {
    if (risk.severity === 'warning') return 2;
  }
  return 0;
}
