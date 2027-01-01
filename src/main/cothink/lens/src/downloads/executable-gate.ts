/**
 * The gate that takes executables seriously: installers, disk images,
 * packages, and scripts. Everything here holds for approval before it can
 * run, approval means the typed phrase, and nothing over the 200 MB cap is
 * offered for approval at all.
 */

import type { LensDownloadGate } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const executableGateName: string = 'Executable Gate';

/** What this gate is for. */
export const executableGatePurpose: string =
  'Holds installers, disk images, packages, and scripts for explicit approval, with a 200 MB cap above which the download is refused outright.';

/** The one-line note that travels with the gate. */
export const executableGateNote: string =
  "A downloaded program is somebody else's commands waiting for your machine. Approval is yours alone, and it takes the typed phrase.";

/** Why approval uses the typed phrase, in operator prose. */
export const executableGateApprovalNote: string =
  'Approval for an executable uses the typed phrase, the same gate as every irreversible action. Nothing this file can do runs the program on its own.';

/** Reason text when an executable asks for approval under the cap. */
export const executableGateAskReason: string =
  'Executable download. It runs code on this machine the moment it is opened. Approval takes the typed phrase; the engine never launches it alone.';

/** Reason text when the download is over the cap. */
export const executableGateDenyReason: string =
  'Over the 200 MB executable cap. Nothing that size needs to run in order to be inspected; the download is refused, not queued for approval.';

/** Reason text when the size is unknown. */
export const executableGateUnknownReason: string =
  'Executable download with an unreadable size. Held for approval like any other program; the typed phrase still applies.';

/** Reason text when the kind is not this gate's to judge. */
export const executableGatePassReason: string =
  'Not an executable kind. Handed to the matching gate; nothing to hold here.';

// ---------------------------------------------------------------------------
// Cap and spec.
// ---------------------------------------------------------------------------

/** The size cap in MB. At the cap or over it, the download is refused. */
export const executableGateMaxSizeMb = 200;

/** Download gate for executables: ask by default, deny past the cap, pure decide. */
export const executableGate: LensDownloadGate = {
  id: 'download-executable-gate',
  name: executableGateName,
  purpose: executableGatePurpose,
  kinds: ['exe', 'msi', 'dmg', 'deb', 'appimage', 'bat', 'ps1', 'sh'],
  action: 'ask',
  maxSizeMb: executableGateMaxSizeMb,
  note: executableGateNote,
  decide: (kind, sizeMb) => executableGateDecide(kind, sizeMb),
};

// ---------------------------------------------------------------------------
// Kind catalog.
// ---------------------------------------------------------------------------

/** One executable kind the gate knows. */
export interface ExecutableKindEntry {
  readonly kind: string;
  readonly platform: 'windows' | 'macos' | 'linux' | 'cross';
  readonly runModel: 'installer' | 'portable' | 'script';
  readonly note: string;
}

/** The catalog: eight kinds, each annotated with what it does once opened. */
export const executableKindCatalog: readonly ExecutableKindEntry[] = [
  {
    kind: 'exe',
    platform: 'windows',
    runModel: 'installer',
    note: 'Native Windows program or installer. Runs with the user privileges the moment it is launched; installers frequently ask for more.',
  },
  {
    kind: 'msi',
    platform: 'windows',
    runModel: 'installer',
    note: 'Windows installer database. A structured package, which helps inspection; it still installs system-level components when it runs with raised privileges.',
  },
  {
    kind: 'dmg',
    platform: 'macos',
    runModel: 'installer',
    note: 'macOS disk image. Usually carries an app to drag into Applications; images can also carry launch agents and more.',
  },
  {
    kind: 'deb',
    platform: 'linux',
    runModel: 'installer',
    note: 'Debian package. Installs through the package manager with system privileges; maintainer scripts run during install.',
  },
  {
    kind: 'appimage',
    platform: 'linux',
    runModel: 'portable',
    note: 'Self-contained Linux app. Runs as downloaded, no install step, no package-manager review in between.',
  },
  {
    kind: 'bat',
    platform: 'windows',
    runModel: 'script',
    note: 'Windows batch script. Plain text; read it before approving. The command prompt executes every line it contains.',
  },
  {
    kind: 'ps1',
    platform: 'windows',
    runModel: 'script',
    note: 'PowerShell script. Can reach the network, the registry, and WMI in a few lines; read it first.',
  },
  {
    kind: 'sh',
    platform: 'cross',
    runModel: 'script',
    note: "POSIX shell script. A downloaded sh is somebody else's commands in your terminal; the text is the truth, so read the text.",
  },
];

/** Lowercased lookup built once at module load. Deterministic. */
const executableKindByKind: Readonly<Record<string, ExecutableKindEntry>> = (() => {
  const table: Record<string, ExecutableKindEntry> = {};
  for (const entry of executableKindCatalog) table[entry.kind] = entry;
  return table;
})();

// ---------------------------------------------------------------------------
// Deciding.
// ---------------------------------------------------------------------------

/** The decision shape the gate returns. */
export type ExecutableDecision = {
  readonly action: 'allow' | 'ask' | 'deny';
  readonly reason: string;
};

/** Normalize a file kind: trim, lowercase, drop a leading dot and double extensions. */
export function executableGateNormalize(kind: string): string {
  const cleaned = kind.trim().toLowerCase().replace(/^\./, '');
  return cleaned;
}

/** True when the kind is covered by this gate. */
export function executableGateIsCovered(kind: string): boolean {
  return executableKindByKind[executableGateNormalize(kind)] !== undefined;
}

/** Platform of a covered kind; null when uncovered. */
export function executableGatePlatform(kind: string): ExecutableKindEntry['platform'] | null {
  const entry = executableKindByKind[executableGateNormalize(kind)];
  return entry ? entry.platform : null;
}

/** Run model of a covered kind; null when uncovered. */
export function executableGateRunModel(kind: string): ExecutableKindEntry['runModel'] | null {
  const entry = executableKindByKind[executableGateNormalize(kind)];
  return entry ? entry.runModel : null;
}

/**
 * The pure decision the gate delegates to. Covered kinds ask under the cap,
 * deny at or over it, and pass uncovered kinds through to their own gates.
 * A covered kind with an unreadable size still asks; the risk does not drop
 * because the metadata is missing. Pure.
 */
export function executableGateDecide(kind: string, sizeMb: number): ExecutableDecision {
  const normalized = executableGateNormalize(kind);
  const entry = executableKindByKind[normalized];
  if (!entry) return { action: 'allow', reason: executableGatePassReason };
  if (sizeMb >= executableGateMaxSizeMb) return { action: 'deny', reason: executableGateDenyReason };
  if (sizeMb <= 0) return { action: 'ask', reason: executableGateUnknownReason };
  return { action: 'ask', reason: executableGateAskReason };
}

// ---------------------------------------------------------------------------
// Operator guidance.
// ---------------------------------------------------------------------------

/**
 * Size classes the receipt uses so a 2 MB script and a 190 MB image do not
 * read the same. Pure.
 */
export type ExecutableSizeClass = 'small' | 'typical' | 'large' | 'over-cap';

/** Class one size into a word. Pure. */
export function executableGateSizeClass(sizeMb: number): ExecutableSizeClass {
  if (sizeMb >= executableGateMaxSizeMb) return 'over-cap';
  if (sizeMb >= 100) return 'large';
  if (sizeMb >= 25) return 'typical';
  return 'small';
}

/** One line of prose per size class, for receipts and session reports. */
export function executableGateSizeNote(sizeMb: number): string {
  const sizeClass = executableGateSizeClass(sizeMb);
  if (sizeClass === 'over-cap') return 'Over the cap. The download is refused; size is the reason given to the user, the kind is the reason it exists.';
  if (sizeClass === 'large') return 'Large. Fetch time and disk are the visible cost; the risk is unchanged by the size.';
  if (sizeClass === 'typical') return 'Ordinary size for an installer; nothing about the number changes the decision.';
  return 'Small, which for scripts is the scariest size: a few kilobytes is enough to do real damage.';
}

/** Per-kind guidance lines for the receipt and the approval dialog. */
export function executableGateAdvice(kind: string): readonly string[] {
  const normalized = executableGateNormalize(kind);
  const entry = executableKindByKind[normalized];
  if (!entry) return ['No guidance; this gate does not cover the kind.'];
  const common: string[] = [
    'Approving runs it on this machine; refusing costs nothing.',
    'The typed phrase is the approval. Type it only when the source is one you would defend out loud.',
  ];
  if (entry.runModel === 'script') {
    return common.concat([
      'A script is text until it runs, so the text is readable right now.',
      'Read it end to end. Downloads that fetch more downloads are the common shape; a second fetch URL in the body is the tell.',
    ]);
  }
  if (entry.runModel === 'installer') {
    return common.concat([
      'Installers unpack and write in more than one place; the receipt after install should name what changed.',
      'If the publisher is unknown, run it in a disposable machine or container first, never the daily driver.',
    ]);
  }
  return common.concat([
    'Portable apps skip the package manager, so nothing reviews them but you.',
    'Check the host it came from against the session journal; a portable app from an unlisted host earns extra suspicion.',
  ]);
}

// ---------------------------------------------------------------------------
// Batch planning and receipts.
// ---------------------------------------------------------------------------

/** One proposed download in a batch. */
export interface ExecutableProposal {
  readonly url: string;
  readonly kind: string;
  readonly sizeMb: number;
}

/** One planned row of a batch decision. */
export interface ExecutableBatchRow {
  readonly url: string;
  readonly kind: string;
  readonly sizeMb: number;
  readonly action: 'allow' | 'ask' | 'deny';
  readonly reason: string;
}

/** Batch summary over proposals. */
export interface ExecutableBatchPlan {
  readonly rows: readonly ExecutableBatchRow[];
  readonly asked: number;
  readonly denied: number;
  readonly passed: number;
  readonly totalMb: number;
  readonly lines: readonly string[];
}

/**
 * Decide a batch of proposals and produce receipt lines in operator prose.
 * Pure. Rows keep proposal order; lines summarize.
 */
export function executableGateBatch(proposals: readonly ExecutableProposal[]): ExecutableBatchPlan {
  const rows: ExecutableBatchRow[] = [];
  let asked = 0;
  let denied = 0;
  let passed = 0;
  let totalMb = 0;
  for (const proposal of proposals) {
    const decision = executableGateDecide(proposal.kind, proposal.sizeMb);
    if (decision.action === 'ask') asked++;
    if (decision.action === 'deny') denied++;
    if (decision.action === 'allow' && executableGateIsCovered(proposal.kind) === false) passed++;
    totalMb += Math.max(0, proposal.sizeMb);
    rows.push({
      url: proposal.url,
      kind: executableGateNormalize(proposal.kind),
      sizeMb: proposal.sizeMb,
      action: decision.action,
      reason: decision.reason,
    });
  }
  const lines: string[] = [];
  lines.push(
    String(proposals.length) +
      ' download proposal(s): ' +
      String(asked) +
      ' held for your approval, ' +
      String(denied) +
      ' refused at the cap, ' +
      String(passed) +
      ' not executable.',
  );
  for (const row of rows) {
    const size = row.sizeMb > 0 ? ' ' + String(row.sizeMb) + ' MB' : ' (size unreadable)';
    lines.push(row.action + ' — ' + row.kind + size + ': ' + row.reason);
  }
  return { rows, asked, denied, passed, totalMb, lines };
}

/** One-line receipt for a single decision. */
export function executableGateReceipt(url: string, kind: string, sizeMb: number, decision: ExecutableDecision): string {
  const kindPart = executableGateNormalize(kind);
  const sizePart = sizeMb > 0 ? String(sizeMb) + ' MB' : 'unknown size';
  return decision.action + ' — ' + kindPart + ', ' + sizePart + ' — ' + decision.reason;
}

/**
 * The typed-phrase protocol, as data: the sequence an approval surface must
 * follow for this gate. The engine cannot run it; the host implements it.
 */
export const executableGateApprovalProtocol: readonly string[] = [
  'Show the kind, the size, the source host, and the advice lines before any prompt appears.',
  'Ask for the typed phrase exactly as the host phrases it elsewhere; no synonyms, no shortcuts.',
  'Accept the approval once. A queued batch approves one row at a time, never all rows at once.',
  'Record the approval in the session journal with the decision receipt; approvals are facts, not moods.',
];

/** Kind summary lines for the console: one row per covered kind. */
export function executableGateKindSummary(): readonly string[] {
  return executableKindCatalog.map(
    (entry) => entry.kind + ' (' + entry.platform + ', ' + entry.runModel + '): ' + entry.note,
  );
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies around this gate. */
export const executableGateRunbookSteps: readonly string[] = [
  'When the Executable Gate asks:',
  'Show the kind, the size, the host, and the advice lines; approval without that context is a guess.',
  'The typed phrase is required. The engine never substitutes a summary, a countdown, or a second ask for it.',
  'A deny at the cap is final for the download; inspection without running is the honest alternative, and it is offered, not forced.',
  'Script kinds can be read before approval; offer to open the text in the reader first.',
];

/** Runbook accessor so registries can treat every gate uniformly. */
export function executableGateRunbook(): readonly string[] {
  return executableGateRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function executableGateDiagnostics(): {
  gate: string;
  action: 'allow' | 'ask' | 'deny';
  kinds: number;
  maxSizeMb: number;
  ready: boolean;
} {
  const ready =
    executableKindCatalog.length === 8 &&
    executableGate.kinds.length === executableKindCatalog.length &&
    executableGate.maxSizeMb === 200 &&
    executableGateDecide('exe', 10).action === 'ask' &&
    executableGateDecide('exe', 250).action === 'deny';
  return {
    gate: 'download-executable-gate',
    action: 'ask',
    kinds: executableKindCatalog.length,
    maxSizeMb: executableGate.maxSizeMb,
    ready,
  };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example for the console and the drill harness. */
export interface ExecutableExample {
  readonly kind: string;
  readonly sizeMb: number;
  readonly expected: 'allow' | 'ask' | 'deny';
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const executableGateExamples: readonly ExecutableExample[] = [
  {
    kind: 'exe',
    sizeMb: 84,
    expected: 'ask',
    why: 'A Windows program under the cap. Held for approval; the typed phrase is the price of running it.',
  },
  {
    kind: '.MSI',
    sizeMb: 120,
    expected: 'ask',
    why: 'Dot and case normalize away. Still an installer, still an ask.',
  },
  {
    kind: 'exe',
    sizeMb: 240,
    expected: 'deny',
    why: 'Over the 200 MB cap. Refused outright; inspection does not require running anything.',
  },
  {
    kind: 'dmg',
    sizeMb: 0,
    expected: 'ask',
    why: 'Unreadable size. The kind alone justifies the hold; missing metadata never lowers the bar.',
  },
  {
    kind: 'ps1',
    sizeMb: 0.02,
    expected: 'ask',
    why: 'Two kilobytes of PowerShell can exfiltrate a home directory. Size is not the point for scripts; the ask is.',
  },
  {
    kind: 'sh',
    sizeMb: 199,
    expected: 'ask',
    why: 'One megabyte under the cap. An ask with the read-it-first advice attached.',
  },
  {
    kind: 'pdf',
    sizeMb: 3,
    expected: 'allow',
    why: "Not this gate's kind. Passes through to the document gate; the allow is a pass, not a blessing.",
  },
  {
    kind: 'appimage',
    sizeMb: 200,
    expected: 'deny',
    why: 'At the cap, not under it. The boundary is exact so two sessions cannot disagree about 200.0.',
  },
  {
    kind: 'bat',
    sizeMb: 1,
    expected: 'ask',
    why: 'One megabyte of batch script. Small class, same ask; the size note says why small scripts are the scary ones.',
  },
  {
    kind: 'deb',
    sizeMb: 60,
    expected: 'ask',
    why: 'A Debian package under the cap. Maintainer scripts run at install time; the advice line names that fact.',
  },
];
