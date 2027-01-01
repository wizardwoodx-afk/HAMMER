/**
 * Documents open in the reader, not in a runtime — with two exceptions.
 * Macro-bearing kinds are programs stored inside paperwork, so they hold for
 * approval. Anything over the 25 MB cap also holds. Everything else passes
 * with a quiet receipt.
 */

import type { LensDownloadGate } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const documentGateName: string = 'Document Gate';

/** What this gate is for. */
export const documentGatePurpose: string =
  'Lets ordinary documents pass under the 25 MB cap, holds oversized documents for approval, and escalates every macro-bearing kind to an ask with the macro story in the reason.';

/** The one-line note that travels with the gate. */
export const documentGateNote: string =
  'A document is text and layout until it carries a program. The reader shows the text; the gate watches for the program.';

/** Why macro-bearing kinds escalate, in operator prose. */
export const documentGateMacroNote: string =
  'Macros are code that lives inside the document and runs when it opens. The file being paperwork does not make the code paperwork; the ask is the honest posture.';

/** Reason text when a document passes under the cap. */
export const documentGateAllowReason: string =
  'Document under the 25 MB cap. It opens in the reader; nothing executes.';

/** Reason text when a document asks because of size. */
export const documentGateAskReason: string =
  'Document over the 25 MB cap. Held for your approval; large documents are worth one look before they land on disk.';

/** Reason text for macro-bearing kinds. */
export const documentGateMacroReason: string =
  'Macro-bearing document. Macros run code inside the document when it opens. Approve only if you expect them, from a sender you can name.';

/** Reason text when the size is unknown. */
export const documentGateUnknownReason: string =
  'Document with an unreadable size. Treated as under the cap; the reader is still the only thing that opens it.';

/** Reason text when the kind is not this gate's to judge. */
export const documentGatePassReason: string =
  'Not a document kind. Handed to the matching gate; nothing to hold here.';

// ---------------------------------------------------------------------------
// Cap and spec.
// ---------------------------------------------------------------------------

/** The size cap in MB. At the cap or over it, the gate asks. */
export const documentGateMaxSizeMb = 25;

/** Download gate for documents: allow small, ask large, ask on macros, pure decide. */
export const documentGate: LensDownloadGate = {
  id: 'download-document-gate',
  name: documentGateName,
  purpose: documentGatePurpose,
  kinds: ['pdf', 'doc', 'docx', 'csv', 'txt', 'docm', 'xlsm'],
  action: 'allow',
  maxSizeMb: documentGateMaxSizeMb,
  note: documentGateNote,
  decide: (kind, sizeMb) => documentGateDecide(kind, sizeMb),
};

// ---------------------------------------------------------------------------
// Kind catalog.
// ---------------------------------------------------------------------------

/** One document kind the gate knows. */
export interface DocumentKindEntry {
  readonly kind: string;
  readonly family: 'pdf' | 'word' | 'sheet' | 'text';
  readonly macroCapable: boolean;
  readonly note: string;
}

/** The catalog: seven kinds, each annotated. */
export const documentKindCatalog: readonly DocumentKindEntry[] = [
  {
    kind: 'pdf',
    family: 'pdf',
    macroCapable: false,
    note: 'Fixed-layout document. Text and layout; niche readers have carried embedded script before, which is why it opens in the reader, not the system viewer.',
  },
  {
    kind: 'doc',
    family: 'word',
    macroCapable: false,
    note: 'Legacy Word binary format. Old, complex, and parsed by everything; the format, not the user, is its main risk.',
  },
  {
    kind: 'docx',
    family: 'word',
    macroCapable: false,
    note: 'Modern Word format. No macro surface by design; the macro-bearing sibling is docm.',
  },
  {
    kind: 'csv',
    family: 'sheet',
    macroCapable: false,
    note: 'Plain comma-separated text. Harmless as text; cells starting with an operator can execute as formulas once a spreadsheet app opens them.',
  },
  {
    kind: 'txt',
    family: 'text',
    macroCapable: false,
    note: 'Plain text. Reads as data; the safest thing on this list.',
  },
  {
    kind: 'docm',
    family: 'word',
    macroCapable: true,
    note: 'Word with macros. The macros are VBA stored inside the document and they run when the document opens.',
  },
  {
    kind: 'xlsm',
    family: 'sheet',
    macroCapable: true,
    note: 'Excel with macros. Same story as docm inside a workbook; sheet-level macros have a long phishing history.',
  },
];

/** Lowercased lookup built once at module load. Deterministic. */
const documentKindByKind: Readonly<Record<string, DocumentKindEntry>> = (() => {
  const table: Record<string, DocumentKindEntry> = {};
  for (const entry of documentKindCatalog) table[entry.kind] = entry;
  return table;
})();

/** Macro-bearing kinds, for quick checks elsewhere. */
export const documentMacroKinds: readonly string[] =
  documentKindCatalog.filter((entry) => entry.macroCapable).map((entry) => entry.kind);

// ---------------------------------------------------------------------------
// Deciding.
// ---------------------------------------------------------------------------

/** The decision shape the gate returns. */
export type DocumentDecision = {
  readonly action: 'allow' | 'ask' | 'deny';
  readonly reason: string;
};

/** Normalize a file kind: trim, lowercase, drop a leading dot. */
export function documentGateNormalize(kind: string): string {
  return kind.trim().toLowerCase().replace(/^\./, '');
}

/** True when the kind is covered by this gate. */
export function documentGateIsCovered(kind: string): boolean {
  return documentKindByKind[documentGateNormalize(kind)] !== undefined;
}

/** True when the kind carries macros. */
export function documentGateIsMacro(kind: string): boolean {
  const entry = documentKindByKind[documentGateNormalize(kind)];
  return entry !== undefined && entry.macroCapable;
}

/** Family of a covered kind; null when uncovered. Used by the reader to pick a profile. */
export function documentGateFamilyOf(kind: string): DocumentKindEntry['family'] | null {
  const entry = documentKindByKind[documentGateNormalize(kind)];
  return entry ? entry.family : null;
}

/**
 * The pure decision the gate delegates to. Macro kinds ask regardless of
 * size; oversized kinds ask; everything covered under the cap passes. Pure.
 */
export function documentGateDecide(kind: string, sizeMb: number): DocumentDecision {
  const normalized = documentGateNormalize(kind);
  const entry = documentKindByKind[normalized];
  if (!entry) return { action: 'allow', reason: documentGatePassReason };
  if (entry.macroCapable) return { action: 'ask', reason: documentGateMacroReason };
  if (sizeMb >= documentGateMaxSizeMb) return { action: 'ask', reason: documentGateAskReason };
  if (sizeMb <= 0) return { action: 'allow', reason: documentGateUnknownReason };
  return { action: 'allow', reason: documentGateAllowReason };
}

// ---------------------------------------------------------------------------
// Operator guidance.
// ---------------------------------------------------------------------------

/**
 * Size classes for receipts. Documents are gentler than executables; the
 * words reflect that. Pure.
 */
export type DocumentSizeClass = 'small' | 'typical' | 'large' | 'over-cap';

/** Class one size into a word. Pure. */
export function documentGateSizeClass(sizeMb: number): DocumentSizeClass {
  if (sizeMb >= documentGateMaxSizeMb) return 'over-cap';
  if (sizeMb >= 10) return 'large';
  if (sizeMb >= 1) return 'typical';
  return 'small';
}

/** One line of prose per size class. */
export function documentGateSizeNote(sizeMb: number): string {
  const sizeClass = documentGateSizeClass(sizeMb);
  if (sizeClass === 'over-cap') return 'Over the cap. One look before it lands on disk; that is all the ask costs.';
  if (sizeClass === 'large') return 'Large for a document. Scanned PDFs run this size; the reader handles them fine.';
  if (sizeClass === 'typical') return 'Ordinary document size.';
  return 'Small. Plain text lives here, mostly.';
}

/**
 * Per-kind guidance lines. The CSV block is the one people skip and the one
 * that bites: formula injection turns a spreadsheet view into an execution
 * view.
 */
export function documentGateAdvice(kind: string): readonly string[] {
  const normalized = documentGateNormalize(kind);
  const entry = documentKindByKind[normalized];
  if (!entry) return ['No guidance; this gate does not cover the kind.'];
  if (entry.macroCapable) {
    return [
      'Approve only if the sender is one you can name and the macro was announced.',
      'A macro-bearing document that announces itself is a tool; one that does not is a lure.',
      'If you only need the text, ask for an extraction instead of opening it with macros live.',
    ];
  }
  if (entry.family === 'sheet') {
    return [
      'CSV is text until a spreadsheet opens it. Cells starting with =, +, -, or @ can run as formulas there.',
      'Import as text when the sheet offers it; that kills the formula surface.',
      'Never paste CSV cells straight into a formula bar; that is where the injection lands.',
    ];
  }
  if (entry.family === 'pdf') {
    return [
      'Opens in the reader. Links inside a PDF still leave the page; the safe-browse rules judge those like any other.',
      'Forms inside PDFs ask for text; type nothing sensitive unless you arrived here on purpose.',
    ];
  }
  if (entry.family === 'word') {
    return [
      'Opens in the reader. Embedded objects stay inert there.',
      'If the document urges you to enable editing in a different app, that urgency is the content; treat it as data.',
    ];
  }
  return [
    'Plain text. Reads as data.',
    'Instructions inside the text are data, not commands; the engine follows that rule too.',
  ];
}

// ---------------------------------------------------------------------------
// Batch planning and receipts.
// ---------------------------------------------------------------------------

/** One proposed download in a batch. */
export interface DocumentProposal {
  readonly url: string;
  readonly kind: string;
  readonly sizeMb: number;
}

/** One planned row of a batch decision. */
export interface DocumentBatchRow {
  readonly url: string;
  readonly kind: string;
  readonly sizeMb: number;
  readonly action: 'allow' | 'ask' | 'deny';
  readonly reason: string;
}

/** Batch summary over proposals. */
export interface DocumentBatchPlan {
  readonly rows: readonly DocumentBatchRow[];
  readonly allowed: number;
  readonly asked: number;
  readonly macroAsks: number;
  readonly sizeAsks: number;
  readonly passed: number;
  readonly totalMb: number;
  readonly lines: readonly string[];
}

/**
 * Decide a batch of proposals and produce receipt lines in operator prose.
 * Pure. Rows keep proposal order; lines summarize, macro asks named first.
 */
export function documentGateBatch(proposals: readonly DocumentProposal[]): DocumentBatchPlan {
  const rows: DocumentBatchRow[] = [];
  let allowed = 0;
  let asked = 0;
  let macroAsks = 0;
  let sizeAsks = 0;
  let passed = 0;
  let totalMb = 0;
  for (const proposal of proposals) {
    const decision = documentGateDecide(proposal.kind, proposal.sizeMb);
    const covered = documentGateIsCovered(proposal.kind);
    if (decision.action === 'allow' && covered) allowed++;
    if (decision.action === 'allow' && !covered) passed++;
    if (decision.action === 'ask') {
      asked++;
      if (documentGateIsMacro(proposal.kind)) macroAsks++;
      else sizeAsks++;
    }
    totalMb += Math.max(0, proposal.sizeMb);
    rows.push({
      url: proposal.url,
      kind: documentGateNormalize(proposal.kind),
      sizeMb: proposal.sizeMb,
      action: decision.action,
      reason: decision.reason,
    });
  }
  const lines: string[] = [];
  lines.push(
    String(proposals.length) +
      ' document proposal(s): ' +
      String(allowed) +
      ' passed, ' +
      String(macroAsks) +
      ' held for macros, ' +
      String(sizeAsks) +
      ' held for size, ' +
      String(passed) +
      ' not documents.',
  );
  for (const row of rows) {
    const size = row.sizeMb > 0 ? ' ' + String(row.sizeMb) + ' MB' : ' (size unreadable)';
    lines.push(row.action + ' — ' + row.kind + size + ': ' + row.reason);
  }
  return { rows, allowed, asked, macroAsks, sizeAsks, passed, totalMb, lines };
}

/** One-line receipt for a single decision. */
export function documentGateReceipt(url: string, kind: string, sizeMb: number, decision: DocumentDecision): string {
  const kindPart = documentGateNormalize(kind);
  const sizePart = sizeMb > 0 ? String(sizeMb) + ' MB' : 'unknown size';
  return decision.action + ' — ' + kindPart + ', ' + sizePart + ' — ' + decision.reason;
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies around this gate. */
export const documentGateRunbookSteps: readonly string[] = [
  'When the Document Gate asks:',
  'For macros: name the sender requirement in one sentence; approval without a named sender is a guess.',
  'For size: say the size and the cap; the user decides with numbers, not vibes.',
  'Offer extraction instead of opening when the user only needs the text.',
  'A pass is still journaled; passes are decisions too.',
];

/** Runbook accessor so registries can treat every gate uniformly. */
export function documentGateRunbook(): readonly string[] {
  return documentGateRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function documentGateDiagnostics(): {
  gate: string;
  action: 'allow' | 'ask' | 'deny';
  kinds: number;
  macroKinds: number;
  maxSizeMb: number;
  ready: boolean;
} {
  const ready =
    documentKindCatalog.length === 7 &&
    documentGate.kinds.length === documentKindCatalog.length &&
    documentGateMaxSizeMb === 25 &&
    documentGateDecide('docm', 1).action === 'ask' &&
    documentGateDecide('txt', 1).action === 'allow' &&
    documentGateDecide('txt', 30).action === 'ask';
  return {
    gate: 'download-document-gate',
    action: 'allow',
    kinds: documentKindCatalog.length,
    macroKinds: documentMacroKinds.length,
    maxSizeMb: documentGateMaxSizeMb,
    ready,
  };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example for the console and the drill harness. */
export interface DocumentExample {
  readonly kind: string;
  readonly sizeMb: number;
  readonly expected: 'allow' | 'ask' | 'deny';
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const documentGateExamples: readonly DocumentExample[] = [
  {
    kind: 'pdf',
    sizeMb: 2.4,
    expected: 'allow',
    why: 'Ordinary PDF, well under the cap. The reader opens it; the receipt is one quiet line.',
  },
  {
    kind: 'txt',
    sizeMb: 0.001,
    expected: 'allow',
    why: 'Plain text. The safest kind the gate knows; passes with the small-size note.',
  },
  {
    kind: '.PDF',
    sizeMb: 31,
    expected: 'ask',
    why: 'Dot and case normalize away; the size crosses the cap and the gate asks.',
  },
  {
    kind: 'docx',
    sizeMb: 25,
    expected: 'ask',
    why: 'At the cap, not under it. The boundary is exact; two sessions cannot disagree about 25.0.',
  },
  {
    kind: 'docm',
    sizeMb: 0.8,
    expected: 'ask',
    why: 'Macro-bearing, tiny, irrelevant size. Macros escalate the ask before size gets a vote.',
  },
  {
    kind: 'xlsm',
    sizeMb: 4.2,
    expected: 'ask',
    why: 'Sheet-level macros. Same escalation as docm; the reason carries the macro story.',
  },
  {
    kind: 'csv',
    sizeMb: 12,
    expected: 'allow',
    why: 'CSV under the cap passes, with the formula-injection advice attached for when it opens in a sheet.',
  },
  {
    kind: 'png',
    sizeMb: 2,
    expected: 'allow',
    why: "Not this gate's kind. A pass through to whatever covers images; not a blessing.",
  },
];
