/**
 * Scratchpad builtins — `notes.read`, `notes.append`, `todo.read` (Spec
 * §3.2 + §3.3 U1: externalized state keeps the context small).
 *
 * The scratchpad is the run's private workspace area
 * `.co-work/runs/<runId>/` (CONVENTIONS §9). The protocol it implements:
 *
 * - The agent writes durable intermediate state (findings, decisions,
 *   partial results) to `notes.md` INSTEAD of carrying it in conversation
 *   history — compaction can then shrink history without losing facts,
 *   because the notes file is re-readable at any time.
 * - `todo.md` is written by the PLANNER/executor (F1/F3), not by these
 *   tools; `todo.read` is the model's read-only window onto it, recited at
 *   the prompt tail every turn (Spec §3.3).
 * - Appends are DETERMINISTIC: no timestamps inside the content (Spec §3.3
 *   determinism — the same actions must produce byte-identical artifacts;
 *   wall-clock time lives in events, not in scratchpad content).
 *
 * All paths resolve inside the run scratchpad; `path` arguments are file
 * NAMES relative to that directory (confined via {@link resolveWithin}).
 */

import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "../../shared/tool";
import { clipLines } from "../../shared/text";
import { joinPath, resolveWithin } from "../pathGuard";
import { BUILTIN_TOOL_VERSION, defineTool, toolError, toolOk } from "../types";
import type { ToolDeps } from "../types";

// ---------------------------------------------------------------------------
// Scratchpad paths
// ---------------------------------------------------------------------------

/** Default scratchpad note file (relative to the run scratchpad dir). */
const DEFAULT_NOTES_FILE = "notes.md";
/** The living plan file recited at the prompt tail (Spec §3.3). */
const TODO_FILE = "todo.md";
/** Maximum bytes of a single note file read. */
const NOTES_MAX_BYTES = 120_000;
/** Maximum lines returned by note reads. */
const NOTES_MAX_LINES = 500;

/**
 * The scratchpad layout, documented as data so the protocol is inspectable
 * (the context engine and the service shell render this in onboarding):
 *
 * ```text
 * <workspaceRoot>/.co-work/runs/<runId>/
 *   notes.md   — agent-written notes (notes.read / notes.append)
 *   todo.md    — the planner/executor's living plan (todo.read)
 * ```
 */
export const SCRATCHPAD_LAYOUT: ReadonlyArray<{ file: string; writer: string; reader: string; purpose: string }> = [
  {
    file: "notes.md",
    writer: "the agent (notes.append)",
    reader: "the agent (notes.read)",
    purpose: "durable intermediate state: findings, decisions, IDs, partial results",
  },
  {
    file: "todo.md",
    writer: "planner/executor (F1)",
    reader: "the agent (todo.read) + recited at every prompt tail",
    purpose: "the living checklist; completed items stay checked off",
  },
];

/**
 * Normalize note content for a deterministic append block: trim outer
 * whitespace and collapse 3+ consecutive blank lines to one — append-heavy
 * workflows (the model retrying) otherwise grow interleaved blank gaps
 * that make the file noisy to re-read.
 */
export function normalizeNoteContent(content: string): string {
  return content
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\s+|\s+$/g, "");
}

/**
 * Resolve a run-scratchpad file. `name` is a file name (or shallow
 * relative path) inside `<workspaceRoot>/.co-work/runs/<runId>/`; the
 * result is guaranteed confined to that directory by construction AND
 * re-checked with {@link resolveWithin} (defense in depth).
 */
export function scratchpadFile(
  ctx: ToolContext,
  name: string,
): { ok: true; abs: string; display: string } | { ok: false; code: "path_escape"; message: string } {
  const root = joinPath(ctx.workspaceRoot, ".co-work/runs", ctx.runId);
  const guard = resolveWithin(root, name);
  if (!guard.ok) return { ok: false, code: "path_escape", message: guard.message };
  return { ok: true, abs: guard.abs, display: `.co-work/runs/${ctx.runId}/${name}` };
}

/** Ensure the run scratchpad directory (and a note file's parent) exists. */
async function ensureScratchDir(
  deps: ToolDeps,
  ctx: ToolContext,
  fileAbs?: string,
): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  const root = joinPath(ctx.workspaceRoot, ".co-work/runs", ctx.runId);
  const mkdir = await deps.fs.mkdir(root, { recursive: true });
  if (!mkdir.ok && mkdir.code !== "EEXIST") {
    return { ok: false, code: "mkdir_failed", message: `Could not create run scratchpad: ${mkdir.message}` };
  }
  if (fileAbs !== undefined) {
    // Create the note file's parent directory when it sits in a subfolder.
    const parent = fileAbs.slice(0, fileAbs.lastIndexOf("/"));
    if (parent.startsWith(root) && parent !== root) {
      const mk = await deps.fs.mkdir(parent, { recursive: true });
      if (!mk.ok && mk.code !== "EEXIST") {
        return { ok: false, code: "mkdir_failed", message: `Could not create scratchpad subdirectory: ${mk.message}` };
      }
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// notes.read
// ---------------------------------------------------------------------------

const NotesReadArgsSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[\w.-]+(\/[\w.-]+)*$/, "path must be a simple relative file name inside the scratchpad")
    .default(DEFAULT_NOTES_FILE)
    .describe("Scratchpad file to read (default \"notes.md\"). Must stay inside this run's scratchpad."),
});
type NotesReadArgs = z.infer<typeof NotesReadArgsSchema>;

interface NotesReadResult {
  path: string;
  content: string;
  exists: boolean;
  truncated: boolean;
}

/**
 * Build `notes.read` — read back previously externalized state.
 */
export function createNotesReadTool(deps: ToolDeps): ToolDefinition<NotesReadArgs, NotesReadResult> {
  return defineTool({
    name: "notes.read",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Reads a file from THIS run's private scratchpad (default notes.md). Use it to",
      "recover state you externalized earlier — findings, decisions, partial results",
      "— after compaction shrank the conversation, or when re-checking what you",
      "already concluded. A missing file is NOT an error (exists=false, empty",
      "content). Only this run's scratchpad is readable; workspace files need",
      "fs.read. Example: notes.read({\"path\": \"notes.md\"})",
    ].join(" "),
    resultDoc:
      "{path, content, exists, truncated} — exists=false means the note file has not been written yet; content is line-clipped with a marker",
    riskLevel: "low",
    readOnly: true,
    schema: NotesReadArgsSchema,
    execute: async (args: NotesReadArgs, ctx: ToolContext): Promise<ToolResult<NotesReadResult>> => {
      const file = scratchpadFile(ctx, args.path);
      if (!file.ok) return toolError("path_escape", file.message, { path: args.path });

      const exists = await deps.fs.exists(file.abs);
      if (!exists) {
        return toolOk({ path: args.path, content: "", exists: false, truncated: false });
      }
      const read = await deps.fs.readFile(file.abs, { maxBytes: NOTES_MAX_BYTES });
      if (!read.ok) {
        return toolError("read_failed", `Could not read scratchpad file: ${read.message}`, { path: args.path });
      }
      const clipped = clipLines(read.content, NOTES_MAX_LINES, `notes.read ${args.path} full`);
      return toolOk(
        {
          path: args.path,
          content: clipped.text,
          exists: true,
          truncated: clipped.clipped || read.bytes >= NOTES_MAX_BYTES,
        },
        { bytesRead: read.bytes, truncated: clipped.clipped },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// notes.append
// ---------------------------------------------------------------------------

const NotesAppendArgsSchema = z.object({
  content: z
    .string()
    .min(1)
    .max(50_000)
    .describe("The note text to append. Write complete, self-contained facts — future-you reads this without conversation context."),
  section: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[\w -]+$/, "section must be a short label (letters, digits, spaces, dashes)")
    .optional()
    .describe("Optional section header for the appended block, e.g. \"Findings\" or \"Decision: DB schema\"."),
  path: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[\w.-]+(\/[\w.-]+)*$/, "path must be a simple relative file name inside the scratchpad")
    .default(DEFAULT_NOTES_FILE)
    .describe("Scratchpad file to append to (default \"notes.md\")."),
});
type NotesAppendArgs = z.infer<typeof NotesAppendArgsSchema>;

interface NotesAppendResult {
  path: string;
  bytesAppended: number;
  created: boolean;
}

/**
 * Build `notes.append` — the write side of the scratchpad protocol.
 * The appended block is deterministic: `## <section>` header (or `## Note`),
 * the content, a blank separator — never a timestamp.
 */
export function createNotesAppendTool(deps: ToolDeps): ToolDefinition<NotesAppendArgs, NotesAppendResult> {
  return defineTool({
    name: "notes.append",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Appends a note block to this run's scratchpad file (default notes.md). Use it",
      "to externalize state the moment you produce it: key findings, decisions and",
      "their reasons, IDs and file paths you will need later, partial results too",
      "large for context. Blocks are appended with a section header you name; the",
      "content is DETERMINISTIC (no timestamps). Read it back with notes.read. Do",
      "NOT store secrets here — scratchpad content is part of the run's audit",
      "artifacts. Example:",
      'notes.append({"section": "Findings", "content": "The registry rejects duplicate names at equal versions."})',
    ].join(" "),
    resultDoc:
      "{path, bytesAppended, created} — created=true when the file did not exist before this append",
    riskLevel: "low",
    readOnly: false,
    schema: NotesAppendArgsSchema,
    execute: async (args: NotesAppendArgs, ctx: ToolContext): Promise<ToolResult<NotesAppendResult>> => {
      const file = scratchpadFile(ctx, args.path);
      if (!file.ok) return toolError("path_escape", file.message, { path: args.path });

      const dirReady = await ensureScratchDir(deps, ctx, file.abs);
      if (!dirReady.ok) return toolError(dirReady.code, dirReady.message);

      const existed = await deps.fs.exists(file.abs);
      // WHY: section defaults to a plain "Note" header so every block has
      // a stable, greppable boundary even when the caller omits it. The
      // block is deterministic: header, normalized content, blank line.
      const header = args.section ?? "Note";
      const block = `## ${header}\n${normalizeNoteContent(args.content)}\n\n`;
      const appended = await deps.fs.appendFile(file.abs, block);
      if (!appended.ok) {
        return toolError("append_failed", `Could not append to scratchpad file: ${appended.message}`, {
          path: args.path,
        });
      }
      return toolOk(
        { path: args.path, bytesAppended: block.length, created: !existed },
        { bytesWritten: block.length },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// todo.read
// ---------------------------------------------------------------------------

const TodoReadArgsSchema = z.object({});
type TodoReadArgs = z.infer<typeof TodoReadArgsSchema>;

interface TodoReadResult {
  content: string;
  exists: boolean;
  truncated: boolean;
}

/**
 * Build `todo.read` — read-only window onto the run's living plan file.
 * Written by the planner/executor; recited at the prompt tail every turn
 * by the context engine (Spec §3.3), but the model may pull it on demand
 * when it wants the authoritative current checklist.
 */
export function createTodoReadTool(deps: ToolDeps): ToolDefinition<TodoReadArgs, TodoReadResult> {
  return defineTool({
    name: "todo.read",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Reads this run's todo.md — the living plan file with steps and their",
      "statuses, maintained by the planner/executor. Use it when you need the",
      "authoritative current checklist (it is also recited at the end of every",
      "prompt, so usually you do NOT need this call — avoid it when the plan is",
      "already visible). A missing file returns exists=false. You cannot write",
      "todo.md with these tools; that is the planner's job. Example: todo.read({})",
    ].join(" "),
    resultDoc:
      "{content, exists, truncated} — the markdown checklist; exists=false when the planner has not written it yet",
    riskLevel: "low",
    readOnly: true,
    schema: TodoReadArgsSchema,
    execute: async (_args: TodoReadArgs, ctx: ToolContext): Promise<ToolResult<TodoReadResult>> => {
      const file = scratchpadFile(ctx, TODO_FILE);
      if (!file.ok) return toolError("path_escape", file.message);

      const exists = await deps.fs.exists(file.abs);
      if (!exists) {
        return toolOk({ content: "", exists: false, truncated: false });
      }
      const read = await deps.fs.readFile(file.abs, { maxBytes: NOTES_MAX_BYTES });
      if (!read.ok) {
        return toolError("read_failed", `Could not read todo.md: ${read.message}`);
      }
      const clipped = clipLines(read.content, NOTES_MAX_LINES, "todo.read full");
      return toolOk(
        { content: clipped.text, exists: true, truncated: clipped.clipped },
        { bytesRead: read.bytes, truncated: clipped.clipped },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// Family factory
// ---------------------------------------------------------------------------

/**
 * Create the scratchpad family. The resultDoc of the family as a whole
 * teaches the protocol (externalize early, re-read after compaction).
 */
export function createNotesTools(deps: ToolDeps): ToolDefinition<unknown, unknown>[] {
  return [createNotesReadTool(deps), createNotesAppendTool(deps), createTodoReadTool(deps)];
}
