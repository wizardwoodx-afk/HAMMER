/**
 * Containers get one quiet privilege: they pass under the 100 MB cap. The
 * price is the quarantine-on-open rule (nothing unpacks until the user
 * extracts it) and an entry scanner that says what the container is hiding
 * before anyone opens it.
 */

import type { LensDownloadGate } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const archiveGateName: string = 'Archive Gate';

/** What this gate is for. */
export const archiveGatePurpose: string =
  'Passes archives under the 100 MB cap with a quarantine-on-open receipt, holds oversized or unreadable-size archives for approval, and scans entry lists for stowaways before anything extracts.';

/** The one-line note that travels with the gate. */
export const archiveGateNote: string =
  'An archive is a room full of boxes. The gate does not open the boxes; it lists what the labels claim and holds the room until you extract.';

/** The quarantine-on-open rule, in operator prose. */
export const archiveGateQuarantineNote: string =
  'Archives open in quarantine. Extracting is a separate, user-owned action; the engine never unpacks a container on its own.';

/** Reason text when an archive passes under the cap. */
export const archiveGateAllowReason: string =
  'Archive under the 100 MB cap. Allowed; it opens in quarantine and nothing unpacks until you extract it.';

/** Reason text when an archive asks because of size. */
export const archiveGateAskReason: string =
  'Archive over the 100 MB cap. Big archives hide big things; approve after a look at the entry list, not before.';

/** Reason text when the size is unknown. */
export const archiveGateUnknownReason: string =
  'Archive with an unreadable size. Held for approval; unknown size is unknown payload.';

/** Reason text when the kind is not this gate's to judge. */
export const archiveGatePassReason: string =
  'Not an archive kind. Handed to the matching gate; nothing to hold here.';

// ---------------------------------------------------------------------------
// Cap and spec.
// ---------------------------------------------------------------------------

/** The size cap in MB. At the cap or over it, the gate asks. */
export const archiveGateMaxSizeMb = 100;

/** Download gate for archives: allow small, ask large, pure decide. */
export const archiveGate: LensDownloadGate = {
  id: 'download-archive-gate',
  name: archiveGateName,
  purpose: archiveGatePurpose,
  kinds: ['zip', 'tar', 'gz', '7z'],
  action: 'allow',
  maxSizeMb: archiveGateMaxSizeMb,
  note: archiveGateNote,
  decide: (kind, sizeMb) => archiveGateDecide(kind, sizeMb),
};

// ---------------------------------------------------------------------------
// Kind catalog.
// ---------------------------------------------------------------------------

/** One archive kind the gate knows. */
export interface ArchiveKindEntry {
  readonly kind: string;
  readonly family: 'container' | 'stream';
  readonly note: string;
}

/** The catalog: four kinds, each annotated. */
export const archiveKindCatalog: readonly ArchiveKindEntry[] = [
  {
    kind: 'zip',
    family: 'container',
    note: 'Zip container. Carries many entries; the entry list is where surprises hide. Windows Explorer and every OS opens it, which is why it is the delivery vehicle of choice.',
  },
  {
    kind: 'tar',
    family: 'container',
    note: 'Tape archive. Uncompressed bundle; entries are visible and plain. Risky mostly when it wraps executables.',
  },
  {
    kind: 'gz',
    family: 'stream',
    note: 'Gzip stream. Usually one payload, often a .tar.gz under a two-extension alias; the inner name is a claim, not a fact.',
  },
  {
    kind: '7z',
    family: 'container',
    note: '7-zip container. High compression ratios; nested archives unpack one level at a time and encrypted entries resist listing.',
  },
];

/** Lowercased lookup built once at module load. Deterministic. */
const archiveKindByKind: Readonly<Record<string, ArchiveKindEntry>> = (() => {
  const table: Record<string, ArchiveKindEntry> = {};
  for (const entry of archiveKindCatalog) table[entry.kind] = entry;
  return table;
})();

// ---------------------------------------------------------------------------
// Deciding.
// ---------------------------------------------------------------------------

/** The decision shape the gate returns. */
export type ArchiveDecision = {
  readonly action: 'allow' | 'ask' | 'deny';
  readonly reason: string;
};

/** Normalize a file kind: trim, lowercase, drop a leading dot. */
export function archiveGateNormalize(kind: string): string {
  return kind.trim().toLowerCase().replace(/^\./, '');
}

/** True when the kind is covered by this gate. */
export function archiveGateIsCovered(kind: string): boolean {
  return archiveKindByKind[archiveGateNormalize(kind)] !== undefined;
}

/** Container versus stream for a covered kind; null when uncovered. */
export function archiveGateFamilyOf(kind: string): ArchiveKindEntry['family'] | null {
  const entry = archiveKindByKind[archiveGateNormalize(kind)];
  return entry ? entry.family : null;
}

/**
 * The pure decision the gate delegates to. Under the cap the archive passes
 * with the quarantine-on-open receipt; at or over the cap it asks; an
 * unreadable size asks; uncovered kinds pass through. Pure.
 */
export function archiveGateDecide(kind: string, sizeMb: number): ArchiveDecision {
  const normalized = archiveGateNormalize(kind);
  const entry = archiveKindByKind[normalized];
  if (!entry) return { action: 'allow', reason: archiveGatePassReason };
  if (sizeMb >= archiveGateMaxSizeMb) return { action: 'ask', reason: archiveGateAskReason };
  if (sizeMb <= 0) return { action: 'ask', reason: archiveGateUnknownReason };
  return { action: 'allow', reason: archiveGateAllowReason };
}

// ---------------------------------------------------------------------------
// Entry scanning.
// ---------------------------------------------------------------------------

/** One finding inside an archive entry list. */
export interface ArchiveEntryFinding {
  readonly entry: string;
  readonly kind: 'nested-archive' | 'executable' | 'traversal' | 'hidden';
  readonly note: string;
}

/** Entry extensions the scanner reads as archives, one level deeper than the gate. */
export const archiveEntryArchiveSuffixes: readonly string[] = ['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar'];

/** Entry extensions the scanner reads as executables or scripts. */
export const archiveEntryExecutableSuffixes: readonly string[] = ['exe', 'msi', 'dmg', 'deb', 'appimage', 'bat', 'ps1', 'sh', 'scr', 'vbs'];

/** The scan result for one entry list. */
export interface ArchiveEntryScan {
  readonly findings: readonly ArchiveEntryFinding[];
  readonly nestedArchives: number;
  readonly executables: number;
  readonly traversal: boolean;
  /** True when the list is safe to extract as-is; traversal makes it false outright. */
  readonly safeToExtract: boolean;
  readonly lines: readonly string[];
}

/** Suffix of an entry name, without the dot, lowercased. */
function archiveEntrySuffix(entry: string): string {
  const base = entry.toLowerCase().replace(/\\/g, '/').split('/').pop() ?? entry;
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1) : '';
}

/**
 * Scan one archive entry list before extraction. Traversal (.., absolute
 * paths, drive letters) is the finding that blocks extraction outright;
 * executables and nested archives are named so extraction is an informed
 * act. Hidden entries (dotfiles, metadata folders) get a quiet note. Pure.
 */
export function archiveGateEntryScan(entries: readonly string[]): ArchiveEntryScan {
  const findings: ArchiveEntryFinding[] = [];
  let nestedArchives = 0;
  let executables = 0;
  let traversal = false;
  for (const entry of entries) {
    const normalized = entry.replace(/\\/g, '/');
    const suffix = archiveEntrySuffix(normalized);
    if (
      normalized.includes('..') ||
      normalized.startsWith('/') ||
      /^[a-zA-Z]:\//.test(normalized)
    ) {
      traversal = true;
      findings.push({
        entry,
        kind: 'traversal',
        note: 'Escapes the extraction folder. This is the classic zip-slip shape; the scanner blocks extraction on sight.',
      });
      continue;
    }
    if (archiveEntryArchiveSuffixes.includes(suffix)) {
      nestedArchives++;
      findings.push({
        entry,
        kind: 'nested-archive',
        note: 'An archive inside the archive. Extract it into quarantine too; nesting is one level at a time.',
      });
      continue;
    }
    if (archiveEntryExecutableSuffixes.includes(suffix)) {
      executables++;
      findings.push({
        entry,
        kind: 'executable',
        note: 'An executable rides inside the container. It runs nothing on extract; it runs everything on double-click. The executable gate takes it from here.',
      });
      continue;
    }
    const segment = normalized.split('/')[0];
    if (segment.startsWith('.') || segment === '__MACOSX') {
      findings.push({
        entry,
        kind: 'hidden',
        note: 'Hidden or metadata entry; usually noise, occasionally a place to stash a second file.',
      });
    }
  }
  const lines: string[] = [];
  lines.push(
    String(entries.length) +
      ' entries listed: ' +
      String(nestedArchives) +
      ' nested archive(s), ' +
      String(executables) +
      ' executable(s), ' +
      (traversal ? 'path traversal present — extraction blocked' : 'no path traversal'),
  );
  for (const finding of findings.slice(0, 8)) {
    lines.push(finding.kind + ' — ' + finding.entry + ': ' + finding.note);
  }
  if (findings.length > 8) lines.push('… and ' + String(findings.length - 8) + ' more finding(s).');
  return { findings, nestedArchives, executables, traversal, safeToExtract: !traversal, lines };
}

// ---------------------------------------------------------------------------
// Batch planning and receipts.
// ---------------------------------------------------------------------------

/** One proposed download in a batch. */
export interface ArchiveProposal {
  readonly url: string;
  readonly kind: string;
  readonly sizeMb: number;
  /** Entry names, when the listing is available before approval. */
  readonly entries?: readonly string[];
}

/** One planned row of a batch decision. */
export interface ArchiveBatchRow {
  readonly url: string;
  readonly kind: string;
  readonly sizeMb: number;
  readonly action: 'allow' | 'ask' | 'deny';
  readonly reason: string;
  readonly scan: ArchiveEntryScan | null;
}

/** Batch summary over proposals. */
export interface ArchiveBatchPlan {
  readonly rows: readonly ArchiveBatchRow[];
  readonly allowed: number;
  readonly asked: number;
  readonly scanned: number;
  readonly traversalBlocked: number;
  readonly passed: number;
  readonly totalMb: number;
  readonly lines: readonly string[];
}

/**
 * Decide a batch of proposals. When an entry list is supplied, the scan
 * lines ride with the row so the approval shows what the labels claim.
 * Pure.
 */
export function archiveGateBatch(proposals: readonly ArchiveProposal[]): ArchiveBatchPlan {
  const rows: ArchiveBatchRow[] = [];
  let allowed = 0;
  let asked = 0;
  let scanned = 0;
  let traversalBlocked = 0;
  let passed = 0;
  let totalMb = 0;
  for (const proposal of proposals) {
    const decision = archiveGateDecide(proposal.kind, proposal.sizeMb);
    const covered = archiveGateIsCovered(proposal.kind);
    const scan = proposal.entries && proposal.entries.length > 0 ? archiveGateEntryScan(proposal.entries) : null;
    if (scan) scanned++;
    if (scan && !scan.safeToExtract) traversalBlocked++;
    if (decision.action === 'allow' && covered) allowed++;
    if (decision.action === 'allow' && !covered) passed++;
    if (decision.action === 'ask') asked++;
    totalMb += Math.max(0, proposal.sizeMb);
    rows.push({
      url: proposal.url,
      kind: archiveGateNormalize(proposal.kind),
      sizeMb: proposal.sizeMb,
      action: decision.action,
      reason: decision.reason,
      scan,
    });
  }
  const lines: string[] = [];
  lines.push(
    String(proposals.length) +
      ' archive proposal(s): ' +
      String(allowed) +
      ' passed, ' +
      String(asked) +
      ' held, ' +
      String(scanned) +
      ' entry list(s) scanned, ' +
      String(traversalBlocked) +
      ' with traversal present.',
  );
  for (const row of rows) {
    const size = row.sizeMb > 0 ? ' ' + String(row.sizeMb) + ' MB' : ' (size unreadable)';
    lines.push(row.action + ' — ' + row.kind + size + ': ' + row.reason);
    if (row.scan) lines.push(...row.scan.lines);
  }
  return { rows, allowed, asked, scanned, traversalBlocked, passed, totalMb, lines };
}

/** One-line receipt for a single decision. */
export function archiveGateReceipt(url: string, kind: string, sizeMb: number, decision: ArchiveDecision): string {
  const kindPart = archiveGateNormalize(kind);
  const sizePart = sizeMb > 0 ? String(sizeMb) + ' MB' : 'unknown size';
  return decision.action + ' — ' + kindPart + ', ' + sizePart + ' — ' + decision.reason;
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies around this gate. */
export const archiveGateRunbookSteps: readonly string[] = [
  'When the Archive Gate asks:',
  'Show the size and the cap; then show the entry list if the listing is available.',
  'Traversal in the entry list is a stop, not a note; nothing extracts until the container is re-listed from a trusted tool.',
  'Nested archives extract into quarantine too; one level at a time, every time.',
  'Executables inside an allowed archive fall under the executable gate when they leave it; say so once and move on.',
];

/** Runbook accessor so registries can treat every gate uniformly. */
export function archiveGateRunbook(): readonly string[] {
  return archiveGateRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function archiveGateDiagnostics(): {
  gate: string;
  action: 'allow' | 'ask' | 'deny';
  kinds: number;
  maxSizeMb: number;
  scannerSuffixes: number;
  ready: boolean;
} {
  const ready =
    archiveKindCatalog.length === 4 &&
    archiveGate.kinds.length === archiveKindCatalog.length &&
    archiveGateMaxSizeMb === 100 &&
    archiveEntryExecutableSuffixes.includes('ps1') &&
    archiveEntryArchiveSuffixes.includes('rar');
  return {
    gate: 'download-archive-gate',
    action: 'allow',
    kinds: archiveKindCatalog.length,
    maxSizeMb: archiveGateMaxSizeMb,
    scannerSuffixes: archiveEntryArchiveSuffixes.length + archiveEntryExecutableSuffixes.length,
    ready,
  };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example for the console and the drill harness. */
export interface ArchiveExample {
  readonly kind: string;
  readonly sizeMb: number;
  readonly entries?: readonly string[];
  readonly expected: 'allow' | 'ask' | 'deny';
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const archiveGateExamples: readonly ArchiveExample[] = [
  {
    kind: 'zip',
    sizeMb: 12,
    expected: 'allow',
    why: 'Ordinary container under the cap. Passes with the quarantine-on-open receipt; extraction stays a user action.',
  },
  {
    kind: 'tar',
    sizeMb: 64,
    expected: 'allow',
    why: 'Uncompressed bundle, well under the cap. Entries are plain and listed.',
  },
  {
    kind: '.ZIP',
    sizeMb: 130,
    expected: 'ask',
    why: 'Dot and case normalize away; the size crosses the cap and the gate asks.',
  },
  {
    kind: '7z',
    sizeMb: 100,
    expected: 'ask',
    why: 'At the cap, not under it. The boundary is exact so two sessions cannot disagree about 100.0.',
  },
  {
    kind: 'gz',
    sizeMb: 0,
    expected: 'ask',
    why: 'Unreadable size. Unknown size is unknown payload; the gate asks.',
  },
  {
    kind: 'zip',
    sizeMb: 8,
    entries: ['docs/readme.txt', 'setup.exe', 'data/payload.zip'],
    expected: 'allow',
    why: 'Passes the cap, and the scan names the stowaways: one executable, one nested archive. Extraction is informed now.',
  },
  {
    kind: 'tar',
    sizeMb: 5,
    entries: ['../../.ssh/authorized_keys'],
    expected: 'allow',
    why: 'Traversal finding. The download itself passes the cap; extraction is blocked by the scanner, which is the point of the entry list.',
  },
  {
    kind: 'pdf',
    sizeMb: 9,
    expected: 'allow',
    why: "Not this gate's kind. A pass through to the document gate; not a blessing.",
  },
];
