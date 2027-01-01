/**
 * Filesystem builtins — `fs.read`, `fs.write`, `fs.list`, `fs.stat`,
 * `fs.patch`, `fs.move` (Spec §3.2 "Built-ins to ship first").
 *
 * Every tool:
 * - takes workspace-RELATIVE paths, confined via {@link resolveWithin}
 *   before any host call (Spec §3.4: "fs.write outside the workspace root
 *   is denied" — enforcement lives here, not in the model's goodwill);
 * - validates args with zod (the schema IS the model-facing contract);
 * - returns `ok: false` RESULTS (never throws) for operational failures,
 *   with codes the model can branch on (`not_found`, `path_escape`,
 *   `patch_conflict`, …);
 * - truncates observations with an explicit pointer instead of dumping
 *   blobs into context (Spec §3.3 observation hygiene).
 *
 * Descriptions follow the ACI pattern (Spec §3.2): WHAT it does, WHEN to
 * use it, when NOT to use it, and one example invocation.
 */

import { z } from "zod";
import type { HostListEntry } from "../../host/types";
import type { ToolContext, ToolDefinition, ToolResult, ToolResultMeta } from "../../shared/tool";
import { truncateWithMarker } from "../../shared/text";
import { joinPath, resolveWithin } from "../pathGuard";
import { BUILTIN_TOOL_VERSION, defineTool, toolError, toolOk } from "../types";
import type { ToolDeps } from "../types";
import { applyPatchToContent } from "../diff/applyPatch";
import type { PatchConflict } from "../diff/applyPatch";
import { parseUnifiedDiff, targetPathOf } from "../diff/parsePatch";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Full-file read cap for fs.patch (it needs the whole file to apply hunks). */
const PATCH_MAX_BYTES = 5_000_000;

/** Measure duration through the injectable monotonic clock when present. */
function durationMeta(deps: ToolDeps, startedAt: number | undefined): ToolResultMeta | undefined {
  if (startedAt === undefined || !deps.monotonic) return undefined;
  return { durationMs: Math.max(0, deps.monotonic() - startedAt) };
}

/** Map a host fs failure to a model-facing tool error. */
function hostFsError(
  code: string,
  message: string,
): { ok: false; error: { code: string; message: string } } {
  return { ok: false, error: { code, message } };
}

/**
 * Heuristic binary-content detector: a NUL byte or a high ratio of
 * non-printable bytes in the first 8 KB means the file is not useful text
 * for the model. Reading binaries through `fs.read` wastes the observation
 * budget — better to warn and let the model pick a different approach.
 */
export function isProbablyBinary(content: string): boolean {
  const probe = content.slice(0, 8192);
  if (probe.includes("\0")) return true;
  if (probe.length === 0) return false;
  let nonPrintable = 0;
  for (const ch of probe) {
    const code = ch.charCodeAt(0);
    if (code >= 32 || code === 10 || code === 13 || code === 9) continue;
    nonPrintable++;
  }
  return nonPrintable / probe.length > 0.08;
}

// ---------------------------------------------------------------------------
// fs.read
// ---------------------------------------------------------------------------

const FsReadArgsSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(512)
    .describe(
      "Workspace-relative file path, e.g. \"src/index.ts\". Absolute paths outside the workspace are rejected.",
    ),
  maxBytes: z
    .number()
    .int()
    .min(500)
    .max(200_000)
    .default(32_000)
    .describe("Maximum bytes to read (500-200000, default 32000). Larger files are truncated with a marker."),
  offsetLine: z
    .number()
    .int()
    .min(1)
    .max(10_000_000)
    .default(1)
    .describe("1-based line to start reading from (default 1). Use with maxLines to page through long files."),
  maxLines: z
    .number()
    .int()
    .min(1)
    .max(2000)
    .default(400)
    .describe("Maximum lines to return (default 400). A marker shows how many lines were dropped."),
});
type FsReadArgs = z.infer<typeof FsReadArgsSchema>;

interface FsReadResult {
  path: string;
  content: string;
  bytes: number;
  totalLines: number;
  truncated: boolean;
}

/**
 * Build `fs.read`. The workhorse observation tool: bounded, line-windowed
 * file reads with explicit truncation pointers (Spec §3.3).
 */
export function createFsReadTool(deps: ToolDeps): ToolDefinition<FsReadArgs, FsReadResult> {
  return defineTool({
    name: "fs.read",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Reads a text file from the workspace and returns a bounded slice of it.",
      "Use it to inspect source files, configs, notes and any file you need before",
      "editing or referencing it — never guess file contents. Use offsetLine/maxLines",
      "to page through long files instead of raising maxBytes; the result tells you",
      "the total line count and marks truncation with a pointer. Do NOT use it for",
      "binary files (images, PDFs, databases) or to dump whole directories — use",
      "fs.list to discover files first. Example:",
      'fs.read({"path": "src/index.ts", "offsetLine": 1, "maxLines": 80})',
    ].join(" "),
    resultDoc:
      "{path, content, bytes, totalLines, truncated} — content is the requested line window; when truncated, an explicit `[… N more lines (full: fs.read <path> full)]` marker ends the content",
    riskLevel: "low",
    readOnly: true,
    schema: FsReadArgsSchema,
    execute: async (args: FsReadArgs, ctx: ToolContext): Promise<ToolResult<FsReadResult>> => {
      const started = deps.monotonic?.();
      const guard = resolveWithin(ctx.workspaceRoot, args.path);
      if (!guard.ok) return toolError("path_escape", guard.message, { path: args.path });

      const read = await deps.fs.readFile(guard.abs, { maxBytes: args.maxBytes });
      if (!read.ok) {
        return hostFsError(
          read.code === "ENOENT" ? "not_found" : "read_failed",
          `Could not read "${args.path}": ${read.message}`,
        );
      }

      const allLines = read.content.split("\n");
      const totalLines = allLines.length;
      const from = args.offsetLine - 1;
      const window = allLines.slice(from, from + args.maxLines);
      const droppedLines = totalLines - from - window.length;
      const content =
        droppedLines > 0
          ? `${window.join("\n")}\n[… ${droppedLines} more lines (full: fs.read ${args.path} full)]`
          : window.join("\n");
      const byteTruncated = read.bytes >= args.maxBytes;
      const clipped = byteTruncated
        ? truncateWithMarker(content, args.maxBytes, `fs.read ${args.path} full`)
        : { text: content, clipped: false };

      return toolOk(
        {
          path: args.path,
          content: clipped.text,
          bytes: read.bytes,
          totalLines,
          truncated: clipped.clipped || droppedLines > 0,
        },
        {
          ...durationMeta(deps, started),
          bytesRead: read.bytes,
          truncated: clipped.clipped || droppedLines > 0,
          ...(isProbablyBinary(read.content) && read.bytes > 0
            ? { binaryWarning: "content looks binary — a text read may be useless; consider another approach" }
            : {}),
        },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// fs.write
// ---------------------------------------------------------------------------

const FsWriteArgsSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(512)
    .describe("Workspace-relative file path to write, e.g. \"src/new-file.ts\". Existing files are overwritten."),
  content: z.string().min(1).max(2_000_000).describe("The full file content to write (required, cannot be empty)."),
  createDirs: z
    .boolean()
    .default(true)
    .describe("Create missing parent directories (default true). Set false to require the directory to exist."),
});
type FsWriteArgs = z.infer<typeof FsWriteArgsSchema>;

interface FsWriteResult {
  path: string;
  bytes: number;
}

/**
 * Build `fs.write`. Overwrites by design — surgical edits belong to
 * `fs.patch`; full-file materialization belongs here.
 */
export function createFsWriteTool(deps: ToolDeps): ToolDefinition<FsWriteArgs, FsWriteResult> {
  return defineTool({
    name: "fs.write",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Writes a file with the given full content, overwriting it if it exists.",
      "Use it to create new files or replace a file's entire content when you already",
      "know the complete target text. For surgical edits to an existing file prefer",
      "fs.patch (smaller, safer, conflict-checked); for full rewrites where you have",
      "read the file first, fs.write is correct. Parent directories are created by",
      "default. Do NOT write secrets or credentials — content is recorded in the run",
      "audit log. Example:",
      'fs.write({"path": "src/util/slug.ts", "content": "export const slug = …\\n"})',
    ].join(" "),
    resultDoc: "{path, bytes} — the workspace-relative path written and the byte count",
    riskLevel: "medium",
    readOnly: false,
    schema: FsWriteArgsSchema,
    execute: async (args: FsWriteArgs, ctx: ToolContext): Promise<ToolResult<FsWriteResult>> => {
      const started = deps.monotonic?.();
      const guard = resolveWithin(ctx.workspaceRoot, args.path);
      if (!guard.ok) return toolError("path_escape", guard.message, { path: args.path });

      if (args.createDirs) {
        const dir = dirnameOf(guard.abs);
        if (dir !== "") {
          const mk = await deps.fs.mkdir(dir, { recursive: true });
          if (!mk.ok && mk.code !== "EEXIST") {
            return hostFsError("mkdir_failed", `Could not create directory for "${args.path}": ${mk.message}`);
          }
        }
      }
      const wrote = await deps.fs.writeFile(guard.abs, args.content, { createDirs: args.createDirs });
      if (!wrote.ok) {
        return hostFsError("write_failed", `Could not write "${args.path}": ${wrote.message}`);
      }
      return toolOk(
        { path: args.path, bytes: wrote.bytes },
        { ...durationMeta(deps, started), bytesWritten: wrote.bytes },
      );
    },
  });
}

/** dirname over an absolute path using the pure pathGuard primitives. */
function dirnameOf(abs: string): string {
  const segs = abs.split("/").filter(Boolean);
  segs.pop();
  return segs.length === 0 ? "" : `/${segs.join("/")}`;
}

// ---------------------------------------------------------------------------
// fs.list
// ---------------------------------------------------------------------------

const FsListArgsSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(512)
    .default(".")
    .describe("Workspace-relative directory to list (default \".\", the workspace root)."),
  depth: z
    .number()
    .int()
    .min(1)
    .max(6)
    .default(2)
    .describe("Directory depth to walk (1-6, default 2). Depth 1 lists only the immediate children."),
  maxEntries: z
    .number()
    .int()
    .min(1)
    .max(2000)
    .default(200)
    .describe("Maximum entries to return (default 200); truncated=true signals more exist."),
});
type FsListArgs = z.infer<typeof FsListArgsSchema>;

interface FsListEntryResult {
  path: string;
  kind: "file" | "dir" | "symlink" | "other";
  bytes: number;
}

interface FsListResult {
  path: string;
  entries: FsListEntryResult[];
  truncated: boolean;
}

/**
 * Build `fs.list`. Bounded recursive directory walk with per-file sizes —
 * the discovery tool the model uses before `fs.read`.
 */
export function createFsListTool(deps: ToolDeps): ToolDefinition<FsListArgs, FsListResult> {
  return defineTool({
    name: "fs.list",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Lists files and directories under a workspace path, up to a bounded depth,",
      "with byte sizes for files. Use it to discover what exists before reading or",
      "editing — cheap, read-only, and it keeps you from guessing paths. For a",
      "compact visual overview use explore.tree instead; for content search use",
      "explore.query. Note: node_modules and .git ARE listed (no hiding) — raise",
      "depth only when you really need to, results are capped at maxEntries.",
      'Example: fs.list({"path": "src", "depth": 2, "maxEntries": 100})',
    ].join(" "),
    resultDoc:
      "{path, entries: [{path, kind, bytes}], truncated} — paths are workspace-relative, sorted; kind is file|dir|symlink|other",
    riskLevel: "low",
    readOnly: true,
    schema: FsListArgsSchema,
    execute: async (args: FsListArgs, ctx: ToolContext): Promise<ToolResult<FsListResult>> => {
      const started = deps.monotonic?.();
      const guard = resolveWithin(ctx.workspaceRoot, args.path);
      if (!guard.ok) return toolError("path_escape", guard.message, { path: args.path });

      const entries: FsListEntryResult[] = [];
      let truncated = false;

      const walk = async (dirAbs: string, rel: string, depth: number): Promise<void> => {
        if (truncated) return;
        let listing: HostListEntry[];
        try {
          listing = await deps.fs.list(dirAbs);
        } catch (e) {
          // Defensive: some host adapters throw instead of returning [].
          ctx.log.warn("fs.list host error", { path: rel, error: String(e) });
          return;
        }
        const sorted = [...listing].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const entry of sorted) {
          if (entries.length >= args.maxEntries) {
            truncated = true;
            return;
          }
          const childRel = rel === "." || rel === "" ? entry.name : `${rel}/${entry.name}`;
          let bytes = 0;
          if (entry.kind === "file") {
            const stat = await deps.fs.stat(joinPath(dirAbs, entry.name));
            bytes = stat?.bytes ?? 0;
          }
          entries.push({ path: childRel, kind: entry.kind, bytes });
          if (entry.kind === "dir" && depth < args.depth) {
            await walk(joinPath(dirAbs, entry.name), childRel, depth + 1);
          }
        }
      };

      const stat = await deps.fs.stat(guard.abs);
      if (stat === null) {
        return toolError("not_found", `Directory not found: "${args.path}"`, { path: args.path });
      }
      if (stat.kind !== "dir") {
        return toolError("not_a_directory", `"${args.path}" is a ${stat.kind}, not a directory`, { path: args.path });
      }

      await walk(guard.abs, args.path === "." ? "" : args.path.replace(/^\.\//, ""), 1);
      return toolOk(
        { path: args.path, entries, truncated },
        { ...durationMeta(deps, started), bytesRead: entries.length, truncated },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// fs.stat
// ---------------------------------------------------------------------------

const FsStatArgsSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(512)
    .describe("Workspace-relative path to inspect (file or directory)."),
});
type FsStatArgs = z.infer<typeof FsStatArgsSchema>;

interface FsStatResult {
  path: string;
  kind: "file" | "dir" | "symlink" | "other";
  bytes: number;
  modifiedAt: string;
}

/**
 * Build `fs.stat`. Existence + metadata probe without reading content.
 */
export function createFsStatTool(deps: ToolDeps): ToolDefinition<FsStatArgs, FsStatResult> {
  return defineTool({
    name: "fs.stat",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Returns metadata for one path: kind (file/dir/symlink/other), size in bytes",
      "and last-modified time. Use it to check existence or size BEFORE reading",
      "(cheap probe), or to verify a write/move happened. It never returns content —",
      "use fs.read for that. Example: fs.stat({\"path\": \"package.json\"})",
    ].join(" "),
    resultDoc:
      "{path, kind, bytes, modifiedAt} — modifiedAt is an ISO-8601 timestamp; ok:false code \"not_found\" when the path does not exist",
    riskLevel: "low",
    readOnly: true,
    schema: FsStatArgsSchema,
    execute: async (args: FsStatArgs, ctx: ToolContext): Promise<ToolResult<FsStatResult>> => {
      const started = deps.monotonic?.();
      const guard = resolveWithin(ctx.workspaceRoot, args.path);
      if (!guard.ok) return toolError("path_escape", guard.message, { path: args.path });

      const stat = await deps.fs.stat(guard.abs);
      if (stat === null) {
        return toolError("not_found", `Path not found: "${args.path}"`, { path: args.path });
      }
      return toolOk(
        {
          path: args.path,
          kind: stat.kind,
          bytes: stat.bytes,
          modifiedAt: stat.modifiedAt,
        },
        durationMeta(deps, started),
      );
    },
  });
}

// ---------------------------------------------------------------------------
// fs.patch
// ---------------------------------------------------------------------------

const FsPatchArgsSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(512)
    .describe(
      "Workspace-relative file to patch. Must match the diff's ---/+++ header paths (or their basename).",
    ),
  diff: z
    .string()
    .min(8)
    .max(500_000)
    .describe(
      "Unified diff text for THIS file only (one ---/+++ pair, one or more @@ hunks). " +
        "Generate it from content you actually read — stale context conflicts.",
    ),
  fuzz: z
    .number()
    .int()
    .min(0)
    .max(2)
    .default(1)
    .describe(
      "Match tolerance 0-2 (default 1): 0 requires exact context lines; higher values accept small differences. " +
        "Prefer 0 or 1; use 2 only for diffs reconstructed from memory.",
    ),
});
type FsPatchArgs = z.infer<typeof FsPatchArgsSchema>;

interface FsPatchResult {
  path: string;
  appliedHunks: number;
  conflicts: PatchConflict[];
  bytes: number;
  created: boolean;
  deleted: boolean;
}

/**
 * Build `fs.patch` — the surgical edit tool. Atomic semantics: the new
 * content is computed fully in memory and written ONLY when every hunk
 * applies; any conflict means zero writes and structured feedback.
 */
export function createFsPatchTool(deps: ToolDeps): ToolDefinition<FsPatchArgs, FsPatchResult> {
  return defineTool({
    name: "fs.patch",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Applies a unified diff to one workspace file — the preferred way to EDIT",
      "existing files. Reads the file, matches each @@ hunk's context (exact or",
      "fuzzy per `fuzz`), and writes the result only when ALL hunks apply",
      "(all-or-nothing: a conflict means zero changes). On conflict it returns",
      "per-hunk reasons (expected vs actual line) so you can re-read and retry.",
      "Use it for targeted edits; use fs.write to replace a whole file; never use",
      "shell.run sed/awk for edits. Example:",
      'fs.patch({"path": "src/util.ts", "diff": "--- a/src/util.ts\\n+++ b/src/util.ts\\n@@ -10,2 +10,3 @@\\n context\\n-old line\\n+new line\\n+added line\\n", "fuzz": 0})',
    ].join(" "),
    resultDoc:
      "{path, appliedHunks, conflicts, bytes, created, deleted} — conflicts is [] on success; on failure (code \"patch_conflict\") NOTHING was written and conflicts lists {hunkHeader, reason} per failing hunk",
    riskLevel: "medium",
    readOnly: false,
    schema: FsPatchArgsSchema,
    execute: async (args: FsPatchArgs, ctx: ToolContext): Promise<ToolResult<FsPatchResult>> => {
      const started = deps.monotonic?.();
      const guard = resolveWithin(ctx.workspaceRoot, args.path);
      if (!guard.ok) return toolError("path_escape", guard.message, { path: args.path });

      // 1. Parse the diff (positioned errors for malformed input).
      const parsed = parseUnifiedDiff(args.diff);
      if (!parsed.ok) {
        return toolError("patch_malformed", `Diff could not be parsed: ${parsed.message}`, {
          line: parsed.line,
        });
      }
      if (parsed.files.length > 1) {
        return toolError(
          "patch_multi_file",
          "The diff contains more than one file; apply patches one file at a time (fs.patch takes a single `path`)",
          { files: parsed.files.map((f) => targetPathOf(f)).filter(Boolean) },
        );
      }
      const file = parsed.files[0]!;
      const diffPath = targetPathOf(file);
      if (diffPath !== "" && !pathsReferToSameFile(diffPath, args.path)) {
        return toolError(
          "patch_path_mismatch",
          `The diff targets "${diffPath}" but \`path\` is "${args.path}"; they must refer to the same file`,
          { diffPath, path: args.path },
        );
      }

      // 2. Read current content (missing file is fine only for creations).
      const exists = await deps.fs.exists(guard.abs);
      const read = exists
        ? await deps.fs.readFile(guard.abs, { maxBytes: PATCH_MAX_BYTES })
        : { ok: true as const, content: "", bytes: 0 };
      if (!read.ok) {
        return hostFsError("read_failed", `Could not read "${args.path}" before patching: ${read.message}`);
      }
      if (!exists && file.hunks.some((h) => h.oldCount > 0)) {
        return toolError(
          "not_found",
          `"${args.path}" does not exist; a creation diff must contain only additions (@@ -0,0 +1,N @@)`,
          { path: args.path },
        );
      }

      // 3. Apply all-or-nothing.
      const applied = applyPatchToContent(read.content, file, { fuzz: args.fuzz });
      if (!applied.ok) {
        return toolError("patch_conflict", `${applied.conflicts.length} hunk(s) failed to apply; no changes were written`, {
          path: args.path,
          conflicts: applied.conflicts,
        });
      }

      // 4. Write (or remove) only on total success.
      if (applied.deleted) {
        const rm = await deps.fs.rm(guard.abs);
        if (!rm.ok) {
          return hostFsError("delete_failed", `Patch deletes the file but removal failed: ${rm.message}`);
        }
        return toolOk(
          {
            path: args.path,
            appliedHunks: applied.appliedHunks,
            conflicts: [],
            bytes: 0,
            created: false,
            deleted: true,
          },
          durationMeta(deps, started),
        );
      }
      const write = await deps.fs.writeFile(guard.abs, applied.content, { createDirs: true });
      if (!write.ok) {
        return hostFsError("write_failed", `Patch applied but writing "${args.path}" failed: ${write.message}`);
      }
      return toolOk(
        {
          path: args.path,
          appliedHunks: applied.appliedHunks,
          conflicts: [],
          bytes: write.bytes,
          created: !exists,
          deleted: false,
        },
        { ...durationMeta(deps, started), bytesWritten: write.bytes },
      );
    },
  });
}

/** Loose same-file check: exact, or matching basenames when the diff lacks directories. */
function pathsReferToSameFile(diffPath: string, argPath: string): boolean {
  const norm = (p: string): string => p.replace(/^\.\//, "").replace(/\\/g, "/").replace(/\/+/g, "/");
  if (norm(diffPath) === norm(argPath)) return true;
  const a = norm(argPath).split("/");
  const b = norm(diffPath).split("/");
  // Basename match suffices — models frequently emit `a/util.ts` vs `src/util.ts`.
  return a[a.length - 1] === b[b.length - 1];
}

// ---------------------------------------------------------------------------
// fs.move
// ---------------------------------------------------------------------------

const FsMoveArgsSchema = z.object({
  from: z
    .string()
    .min(1)
    .max(512)
    .describe("Workspace-relative source path (file or directory) to move/rename."),
  to: z
    .string()
    .min(1)
    .max(512)
    .describe("Workspace-relative destination path. Overwriting an existing destination is refused."),
});
type FsMoveArgs = z.infer<typeof FsMoveArgsSchema>;

interface FsMoveResult {
  from: string;
  to: string;
}

/**
 * Build `fs.move` — rename within the workspace. Both endpoints confined.
 */
export function createFsMoveTool(deps: ToolDeps): ToolDefinition<FsMoveArgs, FsMoveResult> {
  return defineTool({
    name: "fs.move",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Moves or renames a file or directory within the workspace. Use it to",
      "reorganize files (e.g. \"old-name.ts\" → \"new-name.ts\") or relocate generated",
      "artifacts. Both `from` and `to` must stay inside the workspace; moving onto an",
      "existing destination is refused (delete or move it first). For copying, use",
      "fs.read + fs.write. Example:",
      'fs.move({"from": "src/old.ts", "to": "src/new.ts"})',
    ].join(" "),
    resultDoc: "{from, to} — the workspace-relative paths; ok:false code \"exists\" when the destination exists",
    riskLevel: "medium",
    readOnly: false,
    schema: FsMoveArgsSchema,
    execute: async (args: FsMoveArgs, ctx: ToolContext): Promise<ToolResult<FsMoveResult>> => {
      const started = deps.monotonic?.();
      const fromGuard = resolveWithin(ctx.workspaceRoot, args.from);
      if (!fromGuard.ok) return toolError("path_escape", fromGuard.message, { path: args.from });
      const toGuard = resolveWithin(ctx.workspaceRoot, args.to);
      if (!toGuard.ok) return toolError("path_escape", toGuard.message, { path: args.to });

      if (!(await deps.fs.exists(fromGuard.abs))) {
        return toolError("not_found", `Source not found: "${args.from}"`, { path: args.from });
      }
      if (await deps.fs.exists(toGuard.abs)) {
        return toolError("exists", `Destination already exists: "${args.to}" (refusing to overwrite)`, {
          path: args.to,
        });
      }
      // Ensure the destination's parent directory exists.
      const toDir = dirnameOf(toGuard.abs);
      if (toDir !== "") {
        const mk = await deps.fs.mkdir(toDir, { recursive: true });
        if (!mk.ok && mk.code !== "EEXIST") {
          return hostFsError("mkdir_failed", `Could not create destination directory: ${mk.message}`);
        }
      }
      const moved = await deps.fs.rename(fromGuard.abs, toGuard.abs);
      if (!moved.ok) {
        return hostFsError("move_failed", `Could not move "${args.from}" to "${args.to}": ${moved.message}`);
      }
      return toolOk({ from: args.from, to: args.to }, durationMeta(deps, started));
    },
  });
}

// ---------------------------------------------------------------------------
// Family factory
// ---------------------------------------------------------------------------

/**
 * Create the complete `fs.*` family in deterministic registration order.
 * The executor and permission gate see these as ordinary ToolDefinitions;
 * nothing here is fs-tool-specific beyond the names.
 */
export function createFsTools(deps: ToolDeps): ToolDefinition<unknown, unknown>[] {
  return [
    createFsReadTool(deps),
    createFsWriteTool(deps),
    createFsListTool(deps),
    createFsStatTool(deps),
    createFsPatchTool(deps),
    createFsMoveTool(deps),
  ];
}
