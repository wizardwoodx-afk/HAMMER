/**
 * Unified-diff parsing (the front half of the `fs.patch` engine, Spec §3.2).
 *
 * Parses GNU/git-style unified diffs into a typed structure:
 *
 * ```text
 * --- a/src/tool.ts        (oldPath)
 * +++ b/src/tool.ts        (newPath)
 * @@ -12,7 +12,9 @@        (hunk header)
 *  context line
 * -removed line
 * +added line
 * \ No newline at end of file
 * ```
 *
 * The parser validates line counts against the `@@` headers (the classic
 * corruption signal for LLM-generated diffs) and reports 1-based line
 * numbers in every error so the model can locate its own mistake and
 * retry — conflict feedback is part of the ACI contract for `fs.patch`.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One line of a hunk body. */
export interface DiffLine {
  /** Context, removed, or added. */
  type: " " | "-" | "+";
  /** The line text WITHOUT the leading marker. */
  text: string;
  /** True when this line carries a `\ No newline at end of file` marker. */
  noNewline?: boolean;
}

/** One hunk of a file's diff. */
export interface ParsedHunk {
  /** The raw `@@ … @@` header line (for conflict reports). */
  header: string;
  /** 1-based line number of the header inside the ORIGINAL diff text. */
  headerLine: number;
  /** 1-based start line in the OLD file (0 for creations). */
  oldStart: number;
  /** Number of old-file lines the hunk covers (context + removed). */
  oldCount: number;
  /** 1-based start line in the NEW file (0 for deletions). */
  newStart: number;
  /** Number of new-file lines the hunk produces (context + added). */
  newCount: number;
  /** Trailing section heading after the second `@@` (function context). */
  section?: string;
  lines: DiffLine[];
}

/** One file's diff (oldPath → newPath with hunks). */
export interface ParsedDiffFile {
  /** Old path (stripped of `a/` prefix); `/dev/null` for creations. */
  oldPath: string;
  /** New path (stripped of `b/` prefix); `/dev/null` for deletions. */
  newPath: string;
  /** True when the header block declared `new file mode`. */
  isNewFile: boolean;
  /** True when the header block declared `deleted file mode`. */
  isDeletedFile: boolean;
  /** True for a `rename from`/`rename to` header pair (no hunks). */
  isRename: boolean;
  hunks: ParsedHunk[];
}

export interface ParsePatchOk {
  ok: true;
  files: ParsedDiffFile[];
}

export interface ParsePatchError {
  ok: false;
  /** 1-based line number in the input diff where parsing failed. */
  line: number;
  message: string;
}

export type ParsePatchResult = ParsePatchOk | ParsePatchError;

// ---------------------------------------------------------------------------
// Regexes
// ---------------------------------------------------------------------------

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
const OLD_PATH_RE = /^--- (?!\/dev\/null)(?:"[^"]*"|\S+)(.*)$/;
const NEW_PATH_RE = /^\+\+\+ (?!\/dev\/null)(?:"[^"]*"|\S+)(.*)$/;
const GIT_DIFF_RE = /^diff --git (.+)$/;
const NO_NEWLINE_RE = /^\\ No newline at end of file$/;

/** Strip the `a/` or `b/` prefix git adds, and surrounding quotes. */
export function stripDiffPathPrefix(path: string): string {
  let p = path.trim();
  if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) {
    p = p.slice(1, -1);
  }
  if (p.startsWith("a/") || p.startsWith("b/")) p = p.slice(2);
  return p;
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

/**
 * Parse a unified diff into files + hunks with full validation.
 *
 * Accepted input:
 * - with or without `diff --git` / `index` prologue lines;
 * - `--- a/x` / `+++ b/x` headers, `/dev/null` for creation/deletion;
 * - multiple `@@` hunks per file; multiple files per diff;
 * - `\ No newline at end of file` markers (attached to the previous line).
 *
 * Validation (each failure includes the 1-based diff line number):
 * - every hunk's context+removed line count must equal `oldCount`;
 * - every hunk's context+added line count must equal `newCount`;
 * - hunks within a file must be ORDERED and non-overlapping in the old file
 *   (overlapping hunks would double-apply — rejected up front);
 * - hunks must not appear before a file header;
 * - body lines must start with ` `, `-`, `+` or `\`.
 *
 * @returns The parsed structure, or a positioned error.
 */
export function parseUnifiedDiff(diffText: string): ParsePatchResult {
  const rawLines = diffText.length === 0 ? [] : diffText.split("\n");
  // Drop a single trailing empty artifact from a final newline — but keep
  // interior empties (they are context lines with empty text).
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();

  const files: ParsedDiffFile[] = [];
  let current: ParsedDiffFile | null = null;
  let currentHunk: ParsedHunk | null = null;

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const raw = rawLines[i] ?? "";

    // --- file-level markers --------------------------------------------------
    if (raw.startsWith("diff --git ")) {
      current = newFileFromGitHeader(raw, files);
      currentHunk = null;
      if (!files.includes(current)) files.push(current);
      continue;
    }
    if (
      raw.startsWith("index ") ||
      raw.startsWith("similarity index") ||
      raw.startsWith("old mode") ||
      raw.startsWith("new mode") ||
      raw.startsWith("copy from") ||
      raw.startsWith("copy to") ||
      raw.startsWith("Binary files") ||
      raw.startsWith("GIT binary patch") ||
      raw.startsWith("deleted file mode") ||
      raw.startsWith("new file mode")
    ) {
      if (current) {
        if (raw.startsWith("new file mode")) current.isNewFile = true;
        if (raw.startsWith("deleted file mode")) current.isDeletedFile = true;
      }
      continue;
    }
    // `rename from <old>` / `rename to <new>` carry the paths directly.
    if (raw.startsWith("rename from ")) {
      const target = ensureFile(current, files);
      current = target;
      currentHunk = null;
      target.isRename = true;
      target.oldPath = stripDiffPathPrefix(raw.slice("rename from ".length));
      continue;
    }
    if (raw.startsWith("rename to ")) {
      const target = ensureFile(current, files);
      current = target;
      currentHunk = null;
      target.isRename = true;
      target.newPath = stripDiffPathPrefix(raw.slice("rename to ".length));
      continue;
    }
    if (raw.startsWith("--- ")) {
      const target = ensureFile(current, files);
      current = target;
      currentHunk = null;
      if (OLD_PATH_RE.test(raw)) {
        current.oldPath = stripDiffPathPrefix(raw.slice(4));
      } else {
        current.oldPath = "/dev/null"; // `--- /dev/null` → creation
      }
      continue;
    }
    if (raw.startsWith("+++ ")) {
      const target = ensureFile(current, files);
      current = target;
      currentHunk = null;
      if (NEW_PATH_RE.test(raw)) {
        current.newPath = stripDiffPathPrefix(raw.slice(4));
      } else {
        current.newPath = "/dev/null"; // `+++ /dev/null` → deletion
      }
      continue;
    }

    // --- hunk header ----------------------------------------------------------
    const hunkMatch = HUNK_HEADER_RE.exec(raw);
    if (hunkMatch) {
      if (!current) {
        return {
          ok: false,
          line: lineNo,
          message: `Hunk header appears before any ---/+++ file header (line ${lineNo})`,
        };
      }
      const oldStart = Number(hunkMatch[1]);
      const oldCount = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]);
      const newStart = Number(hunkMatch[3]);
      const newCount = hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]);
      const section = (hunkMatch[5] ?? "").trim();
      currentHunk = {
        header: raw,
        headerLine: lineNo,
        oldStart,
        oldCount,
        newStart,
        newCount,
        section: section === "" ? undefined : section,
        lines: [],
      };
      current.hunks.push(currentHunk);
      continue;
    }

    // --- hunk body -------------------------------------------------------------
    if (raw === "\\" || NO_NEWLINE_RE.test(raw)) {
      if (currentHunk && currentHunk.lines.length > 0) {
        const last = currentHunk.lines[currentHunk.lines.length - 1];
        if (last) last.noNewline = true;
      }
      continue;
    }
    if (raw.startsWith(" ") || raw === "" || raw.startsWith("+") || raw.startsWith("-")) {
      if (!currentHunk) {
        return {
          ok: false,
          line: lineNo,
          message: `Diff body line "${clip(raw)}" appears before any @@ hunk header (line ${lineNo})`,
        };
      }
      // An empty line inside a hunk body is a context line with empty text
      // (diff(1) renders it as a single space, but be tolerant).
      const type: DiffLine["type"] = raw === "" ? " " : (raw[0] as DiffLine["type"]);
      if (type !== " " && type !== "-" && type !== "+") {
        return {
          ok: false,
          line: lineNo,
          message: `Malformed diff body line ${lineNo}: expected leading " ", "-" or "+", got "${clip(raw)}"`,
        };
      }
      currentHunk.lines.push({ type, text: raw === "" ? "" : raw.slice(1) });
      continue;
    }

    return {
      ok: false,
      line: lineNo,
      message: `Unrecognized diff line ${lineNo}: "${clip(raw)}"`,
    };
  }

  // --- post-validation: header counts must match body counts -----------------
  for (const file of files) {
    let previousHunk: ParsedHunk | null = null;
    for (const hunk of file.hunks) {
      const oldLines = hunk.lines.filter((l) => l.type === " " || l.type === "-").length;
      const newLines = hunk.lines.filter((l) => l.type === " " || l.type === "+").length;
      if (oldLines !== hunk.oldCount || newLines !== hunk.newCount) {
        return {
          ok: false,
          line: hunk.headerLine,
          message:
            `Hunk header at diff line ${hunk.headerLine} ("${hunk.header}") does not match its body: ` +
            `header declares ${hunk.oldCount} old / ${hunk.newCount} new lines, ` +
            `body contains ${oldLines} old / ${newLines} new lines. ` +
            `Count the context (space), removed (-) and added (+) lines and fix the @@ header.`,
        };
      }
      // Ordering + overlap validation: hunks must walk FORWARD through the
      // old file without sharing old-file lines.
      if (previousHunk !== null) {
        const prevEnd = previousHunk.oldStart + previousHunk.oldCount;
        if (hunk.oldStart < prevEnd) {
          return {
            ok: false,
            line: hunk.headerLine,
            message:
              `Hunk at diff line ${hunk.headerLine} starts at old line ${hunk.oldStart} but the ` +
              `previous hunk already covers up to line ${prevEnd} — hunks must be ordered and ` +
              `non-overlapping. Regenerate the diff from the CURRENT file content instead of ` +
              `merging hunks from different revisions.`,
          };
        }
      }
      previousHunk = hunk;
    }
    if (file.hunks.length === 0 && file.oldPath === "" && file.newPath === "" && !file.isRename) {
      return {
        ok: false,
        line: 1,
        message: "Diff contains a file header with no hunks, no paths and no rename markers",
      };
    }
  }

  if (files.length === 0) {
    return { ok: false, line: 1, message: "No diff content found — expected at least one ---/+++ pair or hunk" };
  }
  return { ok: true, files };
}

/** Create the file record from a `diff --git a/x b/y` line. */
function newFileFromGitHeader(raw: string, files: ParsedDiffFile[]): ParsedDiffFile {
  const m = GIT_DIFF_RE.exec(raw);
  const file: ParsedDiffFile = {
    oldPath: "",
    newPath: "",
    isNewFile: false,
    isDeletedFile: false,
    isRename: false,
    hunks: [],
  };
  if (m) {
    // `diff --git a/src/x.ts b/src/x.ts` — parse both sides.
    const rest = m[1] ?? "";
    const quoted = /^"([^"]+)" ("[^"]+")$/.exec(rest);
    if (quoted) {
      file.oldPath = stripDiffPathPrefix(quoted[1]!);
      file.newPath = stripDiffPathPrefix(quoted[2]!.replace(/^"|"$/g, ""));
    } else {
      const parts = rest.split(" ");
      if (parts.length >= 2) {
        file.oldPath = stripDiffPathPrefix(parts[0] ?? "");
        file.newPath = stripDiffPathPrefix(parts[parts.length - 1] ?? "");
      }
    }
  }
  // If a previous file entry exists with the same paths and no hunks
  // (header-only), merge instead of appending a duplicate.
  const prev = files[files.length - 1];
  if (prev && prev.hunks.length === 0 && prev.oldPath === file.oldPath && prev.newPath === file.newPath) {
    return prev;
  }
  return file;
}

/** Ensure a current file exists when ---/+++ arrives without `diff --git`. */
function ensureFile(current: ParsedDiffFile | null, files: ParsedDiffFile[]): ParsedDiffFile {
  if (current) return current;
  const file: ParsedDiffFile = {
    oldPath: "",
    newPath: "",
    isNewFile: false,
    isDeletedFile: false,
    isRename: false,
    hunks: [],
  };
  files.push(file);
  return file;
}

/** Clip a raw line for error messages. */
function clip(s: string, max = 60): string {
  const collapsed = s.replace(/\s+/g, " ").trim();
  return collapsed.length <= max ? collapsed : `${collapsed.slice(0, max - 1)}…`;
}

// ---------------------------------------------------------------------------
// Convenience accessors
// ---------------------------------------------------------------------------

/**
 * The effective target path of a parsed file: the new path unless it is
 * `/dev/null` (deletion), then the old path. Empty when headers carried no
 * usable path (the caller supplies the path explicitly in that case).
 */
export function targetPathOf(file: ParsedDiffFile): string {
  if (file.newPath && file.newPath !== "/dev/null") return file.newPath;
  if (file.oldPath && file.oldPath !== "/dev/null") return file.oldPath;
  return "";
}

/** True when the parsed file represents a file creation. */
export function isCreation(file: ParsedDiffFile): boolean {
  if (file.isNewFile || file.oldPath === "/dev/null") return true;
  return file.hunks.length === 1 && (file.hunks[0]?.oldCount ?? 1) === 0;
}

/** True when the parsed file represents a full deletion. */
export function isDeletion(file: ParsedDiffFile): boolean {
  if (file.isDeletedFile || file.newPath === "/dev/null") return true;
  return file.hunks.every((h) => h.newCount === 0) && file.hunks.length > 0;
}
