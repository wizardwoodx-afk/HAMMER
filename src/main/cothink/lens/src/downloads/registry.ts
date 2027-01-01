/**
 * The three download gates with a kind-to-gate lookup, plus the download
 * ledger factory, re-exported so the family has one front door.
 */


import { executableGate } from './executable-gate';
import { documentGate } from './document-gate';
import { archiveGate } from './archive-gate';
import type { LensDownloadGate } from '../types';

/** Every download gate the family carries: executables, documents, archives. */
export const LENS_DOWNLOAD_GATES: readonly LensDownloadGate[] = [
  executableGate,
  documentGate,
  archiveGate,
];

/** Gate count, derived so the array stays the single truth. */
export const LENS_GATE_COUNT: number = LENS_DOWNLOAD_GATES.length;

/** One gate by id. Pure. */
export function gateById(id: string): LensDownloadGate | undefined {
  return LENS_DOWNLOAD_GATES.find((gate) => gate.id === id);
}

/** Normalize a file kind: lowercase, no leading dot, no query or fragment. Pure. */
function normalizeKind(kind: string): string {
  const lowered = kind.trim().toLowerCase();
  const undotted = lowered.startsWith('.') ? lowered.slice(1) : lowered;
  const cutAt = undotted.search(/[?#]/);
  return cutAt === -1 ? undotted : undotted.slice(0, cutAt);
}

/** The gate that covers one file kind, or undefined when no gate claims it. Pure. */
export function gateForKind(kind: string): LensDownloadGate | undefined {
  const normalized = normalizeKind(kind);
  return LENS_DOWNLOAD_GATES.find((gate) => gate.kinds.includes(normalized));
}

/** One line per gate: kinds covered, action, size cap, note. Pure. */
export function downloadGateLines(): readonly string[] {
  return LENS_DOWNLOAD_GATES.map((gate) => {
    return (
      gate.id +
      ' — ' + gate.name +
      '; kinds: ' + gate.kinds.join(', ') +
      '; action ' + gate.action +
      ', cap ' + String(gate.maxSizeMb) + ' MB' +
      '. ' + gate.note
    );
  });
}

export { DownloadLedger, quarantineRecord } from './download-ledger';
