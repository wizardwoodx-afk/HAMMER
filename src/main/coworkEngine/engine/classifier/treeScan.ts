/**
 * Classifier module — tree scanning over the Host fs port.
 *
 * `classifyTree` walks a workspace subtree through `HostFs` ONLY (never the
 * real fs — CONVENTIONS §1), classifies every file it can read, and folds
 * the results into a deterministic {@link TreeReport}.
 *
 * Walk contract:
 * - BFS with an explicit queue; per directory, entries sort dirs-first then
 *   name-asc, so traversal order is byte-stable across machines;
 * - IGNORED directories (node_modules, .git, dist, build, …) are never
 *   entered and are recorded once each in `report.ignored`;
 * - per-file reads are capped at `maxFileBytes`; head bytes are re-derived
 *   from the host's decoded text via pure UTF-8 re-encoding (the Host port
 *   has no raw-byte read — see bytes.ts);
 * - unreadable files never abort the scan: the failure becomes a signal;
 * - an optional AbortSignal is checked between files; abort throws
 *   {@link AbortError} after the report-so-far is discarded (the caller
 *   decides whether to retry).
 */

import { AbortError } from "../shared/errors";
import type { HostFs } from "../host/types";
import { utf8Encode } from "./bytes";
import { classifyFile } from "./classify";
import type {
  CategoryCount,
  ClassifyTreeOptions,
  FileClassification,
  SensitivityLevel,
  TreeFinding,
  TreeReport,
  TreeTotals,
} from "./types";
import { severityRank } from "./sensitivityCore";

/** Directories never entered — heavy, generated, or pure noise. */
export const IGNORED_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "out",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  ".cache",
  ".mypy_cache",
  ".pytest_cache",
  "target",
  ".DS_Store",
  ".turbo",
]);

/** Default option values. */
export const DEFAULT_MAX_ENTRIES = 2000;
export const DEFAULT_MAX_DEPTH = 12;
export const DEFAULT_MAX_FILE_BYTES = 262144;

/** Bytes of the head re-derived from the decoded text (magic probing window). */
const HEAD_DERIVE_LIMIT = 4096;

/** One queued directory to list. */
interface QueueItem {
  /** Absolute path for the host fs port. */
  abs: string;
  /** Path relative to the scan root (display + classification). */
  rel: string;
  /** Depth (root children are depth 1). */
  depth: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Join an absolute directory with a child name using `/`. */
function joinAbs(dir: string, name: string): string {
  return dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;
}

/** Join a relative path with a child name. */
function joinRel(dir: string, name: string): string {
  return dir === "" ? name : `${dir}/${name}`;
}

/** Build a sorted count table (count desc, then name asc). */
function tally(counts: Map<string, CategoryCount>): CategoryCount[] {
  return [...counts.values()].sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
}

// ---------------------------------------------------------------------------
// Tree scan
// ---------------------------------------------------------------------------

/**
 * Walk a subtree via the Host fs port and classify every file.
 *
 * @param host - The Host fs port (see `engine/src/host/types.ts`).
 * @param opts - Scan options; `root` is required.
 * @returns The deterministic tree report.
 * @throws {AbortError} when `opts.signal` fires mid-scan.
 */
export async function classifyTree(host: HostFs, opts: ClassifyTreeOptions): Promise<TreeReport> {
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const includeHidden = opts.includeHidden ?? true;
  const signal = opts.signal;

  const files: FileClassification[] = [];
  const findings: TreeFinding[] = [];
  const ignoredSeen = new Set<string>();
  const byCategory = new Map<string, CategoryCount>();
  const byLanguage = new Map<string, CategoryCount>();
  const bySensitivity: Record<SensitivityLevel, number> = {
    clean: 0,
    low: 0,
    medium: 0,
    high: 0,
    critical: 0,
  };
  const totals: TreeTotals = { files: 0, directories: 0, bytes: 0, textFiles: 0, binaryFiles: 0 };
  let truncated = false;

  const queue: QueueItem[] = [{ abs: opts.root, rel: "", depth: 0 }];

  while (queue.length > 0) {
    if (signal?.aborted) throw new AbortError("Tree scan aborted");
    const item = queue.shift()!;
    let entries;
    try {
      entries = await host.list(item.abs);
    } catch {
      // Unreadable directory — bounded skip (mirrors explore.ts behavior).
      continue;
    }
    totals.directories++;
    // Dirs first, then files, both name-asc — deterministic traversal.
    const sorted = [...entries].sort((a, b) => {
      const aDir = a.kind === "dir" ? 0 : 1;
      const bDir = b.kind === "dir" ? 0 : 1;
      return aDir - bDir || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    });

    for (const entry of sorted) {
      if (signal?.aborted) throw new AbortError("Tree scan aborted");
      if (!includeHidden && entry.name.startsWith(".")) continue;

      if (entry.kind === "dir") {
        if (IGNORED_DIRECTORIES.has(entry.name)) {
          ignoredSeen.add(entry.name);
          continue;
        }
        if (item.depth + 1 <= maxDepth) {
          queue.push({ abs: joinAbs(item.abs, entry.name), rel: joinRel(item.rel, entry.name), depth: item.depth + 1 });
        }
        continue;
      }
      if (entry.kind !== "file") continue; // symlinks/other: never followed
      if (files.length >= maxEntries) {
        truncated = true;
        break;
      }

      const rel = joinRel(item.rel, entry.name);
      const abs = joinAbs(item.abs, entry.name);

      // Size via stat (falls back to 0 — the read still bounds effort).
      let byteSize: number;
      try {
        const stat = await host.stat(abs);
        byteSize = stat?.bytes ?? 0;
      } catch {
        byteSize = 0;
      }

      // Read head text (bounded). Binary hosts still return a (lossy) string;
      // the NUL/control heuristics mark them binary regardless.
      let text: string | undefined;
      let headBytes: Uint8Array | undefined;
      let readNote: string | undefined;
      try {
        const read = await host.readFile(abs, { maxBytes: Math.min(Math.max(byteSize, 1), maxFileBytes) });
        if (read.ok) {
          text = read.content;
          headBytes = utf8Encode(read.content, HEAD_DERIVE_LIMIT);
        } else {
          readNote = `read failed (${read.code})`;
        }
      } catch {
        readNote = "read failed (threw)";
      }

      const classification = classifyFile({
        name: entry.name,
        relativePath: rel,
        byteSize,
        headBytes,
        text,
      });
      if (readNote !== undefined) {
        classification.signals.splice(1, 0, readNote); // after the catalog line
      }

      files.push(classification);
      totals.files++;
      totals.bytes += byteSize;
      if (classification.textBinary === "text") totals.textFiles++;
      else if (classification.textBinary === "binary") totals.binaryFiles++;

      const cat = byCategory.get(classification.category) ?? { name: classification.category, count: 0, bytes: 0 };
      cat.count++;
      cat.bytes += byteSize;
      byCategory.set(classification.category, cat);

      const langKey = classification.language ?? "(none)";
      const lang = byLanguage.get(langKey) ?? { name: langKey, count: 0, bytes: 0 };
      lang.count++;
      lang.bytes += byteSize;
      byLanguage.set(langKey, lang);

      bySensitivity[classification.sensitivity.level]++;

      for (const finding of classification.sensitivity.findings) {
        findings.push({ path: rel, finding });
      }
    }
    if (truncated) break;
  }

  // Deterministic orderings.
  findings.sort(
    (a, b) =>
      severityRank(b.finding.severity) - severityRank(a.finding.severity) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      (a.finding.detectorId < b.finding.detectorId ? -1 : 1),
  );
  files.sort((a, b) => b.riskScore - a.riskScore || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return {
    root: opts.root,
    totals,
    byCategory: tally(byCategory),
    byLanguage: tally(byLanguage),
    bySensitivity,
    findings,
    files,
    truncated,
    ignored: [...ignoredSeen].sort(),
  };
}
