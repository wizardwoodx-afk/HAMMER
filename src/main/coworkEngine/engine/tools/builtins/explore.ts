/**
 * Read-only explorer tools — `explore.query` and `explore.tree`
 * (Spec §3.2: "subagent benefits without subagents").
 *
 * Cognition's case against multi-agents: parallel writers with partial
 * context make conflicting decisions. Work's sub-agents show the
 * value of scoped read-only exploration. These two tools are the
 * resolution — they fan out over the workspace and return a CONDENSED
 * report; nothing is written, nothing holds hidden state, and the full
 * scan evidence stays out of the main context (only the conclusion comes
 * back, per Spec §3.3 observation hygiene).
 *
 * `explore.query` is a mini-ripgrep: bounded walk (depth ≤ 6, heavy
 * directories skipped), bounded per-file reads (≤ 64 KB), regex or
 * token-scored matching, and top-match excerpts with configurable context
 * lines. `explore.tree` renders a compact ASCII tree for orientation.
 */

import { z } from "zod";
import type { HostListEntry } from "../../host/types";
import type { ToolContext, ToolDefinition, ToolResult } from "../../shared/tool";
import { numberLines, oneLineDigest } from "../../shared/text";
import { tokenize } from "../../shared/embeddings";
import { joinPath, resolveWithin } from "../pathGuard";
import { BUILTIN_TOOL_VERSION, defineTool, toolError, toolOk } from "../types";
import type { ToolDeps } from "../types";

// ---------------------------------------------------------------------------
// Walk constants
// ---------------------------------------------------------------------------

/** Directories never entered — pure noise for code search. */
const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  ".co-work",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "coverage",
  "vendor",
  "target",
  "__pycache__",
  ".venv",
]);

/** Maximum directory depth for the bounded walk. */
const MAX_WALK_DEPTH = 6;
/** Maximum bytes read per candidate file. */
const MAX_FILE_BYTES = 64 * 1024;
/** Hard cap on files examined per query (pathological monorepos). */
const MAX_SCAN_FILES = 2000;

// ---------------------------------------------------------------------------
// Glob matching (local, dependency-free)
// ---------------------------------------------------------------------------

/**
 * Match a workspace-relative path against ONE glob pattern.
 *
 * Supported syntax (the subset the default TypeScript/JavaScript/JSON/Markdown
 * globs and user patterns need):
 * - double-star — any number of path segments (including none);
 * - single-star — any characters except the separator within one segment;
 * - `?` — one character except the separator;
 * - `{a,b}` — brace alternatives (expanded one level);
 * - a pattern with NO leading double-star segment matches from the root
 *   only — prefix it with a double-star segment to match at any depth.
 */
export function matchGlob(pattern: string, path: string): boolean {
  for (const expanded of expandBraces(pattern)) {
    if (matchSegments(expanded.split("/"), path.split("/"))) return true;
  }
  return false;
}

/** Expand the outermost `{a,b,c}` group into alternatives (one level). */
function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf("{");
  if (open === -1) return [pattern];
  const close = pattern.indexOf("}", open);
  if (close === -1) return [pattern];
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  const body = pattern.slice(open + 1, close);
  return body.split(",").flatMap((alt) => expandBraces(head + alt.trim() + tail));
}

/** Match path segments against pattern segments. */
function matchSegments(patSegs: string[], pathSegs: string[]): boolean {
  if (patSegs.length === 0) return pathSegs.length === 0;
  const pat = patSegs[0]!;
  if (pat === "**") {
    // `**` consumes zero or more segments; try all splits (greedy first).
    for (let skip = 0; skip <= pathSegs.length; skip++) {
      if (matchSegments(patSegs.slice(1), pathSegs.slice(skip))) return true;
    }
    return false;
  }
  if (pathSegs.length === 0) return false;
  if (!matchSegment(pat, pathSegs[0]!)) return false;
  return matchSegments(patSegs.slice(1), pathSegs.slice(1));
}

/** Match ONE segment (`*`, `?`, literals). */
function matchSegment(pattern: string, segment: string): boolean {
  return matchGlobRegex(segmentToRegex(pattern), segment);
}

function segmentToRegex(pattern: string): RegExp {
  let out = "^";
  for (const ch of pattern) {
    if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$");
}

function matchGlobRegex(re: RegExp, s: string): boolean {
  return re.test(s);
}

/** True when the path matches ANY of the glob patterns. */
function matchesAnyGlob(patterns: string[], path: string): boolean {
  return patterns.some((p) => matchGlob(p, path));
}

// ---------------------------------------------------------------------------
// Workspace walk
// ---------------------------------------------------------------------------

interface WalkedFile {
  /** Absolute path (for reading). */
  abs: string;
  /** Workspace-relative path (for matching + reporting). */
  rel: string;
  bytes: number;
}

/**
 * Bounded recursive walk collecting candidate FILES under `rootRel`,
 * skipping heavy directories and depth > 6. Sorted for determinism.
 */
async function walkFiles(
  fs: ToolDeps["fs"],
  rootAbs: string,
  rootRel: string,
  globs: string[],
  limit: number,
): Promise<{ files: WalkedFile[]; truncated: boolean }> {
  const files: WalkedFile[] = [];
  let truncated = false;

  const walk = async (dirAbs: string, rel: string, depth: number): Promise<void> => {
    if (truncated || depth > MAX_WALK_DEPTH) return;
    let entries: HostListEntry[];
    try {
      entries = await fs.list(dirAbs);
    } catch {
      return; // unreadable directory — skip silently-but-bounded
    }
    const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of sorted) {
      if (files.length >= limit) {
        truncated = true;
        return;
      }
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.kind === "dir") {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        await walk(joinPath(dirAbs, entry.name), childRel, depth + 1);
      } else if (entry.kind === "file") {
        if (globs.length > 0 && !matchesAnyGlob(globs, childRel)) continue;
        const stat = await fs.stat(joinPath(dirAbs, entry.name));
        files.push({ abs: joinPath(dirAbs, entry.name), rel: childRel, bytes: stat?.bytes ?? 0 });
      }
    }
  };

  await walk(rootAbs, rootRel === "." ? "" : rootRel.replace(/^\.\//, ""), 1);
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, truncated };
}

// ---------------------------------------------------------------------------
// explore.query
// ---------------------------------------------------------------------------

const ExploreQueryArgsSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(400)
    .describe(
      "What to find, in natural language or identifiers, e.g. \"retry backoff logic\" or " +
        "\"parseUnifiedDiff\". Tokens are scored against every candidate file's lines.",
    ),
  pattern: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Optional regex matched per LINE (JS syntax, e.g. \"TODO\\(F2\\)\"). When present it " +
        "replaces token scoring as the primary matcher.",
    ),
  globs: z
    .array(z.string().min(1).max(200))
    .min(1)
    .max(8)
    .default(["**/*.{ts,tsx,js,json,md}"])
    .describe("Which files to scan, as globs (default TypeScript/JavaScript/JSON/Markdown)."),
  maxFiles: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(60)
    .describe("Maximum FILES to report matches from (default 60); truncated=true signals more matched."),
  contextLines: z
    .number()
    .int()
    .min(0)
    .max(5)
    .default(2)
    .describe("Context lines around each match excerpt (default 2 → up to 5-line excerpts)."),
});
type ExploreQueryArgs = z.infer<typeof ExploreQueryArgsSchema>;

interface ExploreMatch {
  path: string;
  /** 1-based line where the best match starts. */
  lineStart: number;
  /** Excerpt around the best match (≤ contextLines*2+1 lines). */
  excerpt: string;
  /** Match score — higher is better; comparable within one query only. */
  score: number;
  /** Number of matching lines in the file. */
  matchCount: number;
}

interface ExploreQueryResult {
  query: string;
  matches: ExploreMatch[];
  /** Files actually read during the scan. */
  filesScanned: number;
  truncated: boolean;
}

/**
 * Build `explore.query` — the read-only code/workspace search fan-out.
 */
export function createExploreQueryTool(deps: ToolDeps): ToolDefinition<ExploreQueryArgs, ExploreQueryResult> {
  return defineTool({
    name: "explore.query",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Scans workspace files (bounded, read-only) for a query or regex and returns a",
      "condensed report: per-file best excerpt with line numbers, score and match",
      "count. Use it to LOCATE things — where a function lives, who uses an API,",
      "where a config is read — instead of reading files one by one. Prefer `pattern`",
      "(regex) for exact strings/identifiers and plain `query` for topical search.",
      "It never writes and skips node_modules/.git/dist by design. For reading a",
      "specific file use fs.read; for the web use web.search. Example:",
      'explore.query({"query": "tool registry version check", "globs": ["**/*.ts"]})',
    ].join(" "),
    resultDoc:
      "{query, matches: [{path, lineStart, excerpt, score, matchCount}], filesScanned, truncated} — matches are ranked by score; excerpts are line-numbered (≤ contextLines*2+1 lines) so you can fs.read the exact offset next",
    riskLevel: "low",
    readOnly: true,
    schema: ExploreQueryArgsSchema,
    execute: async (args: ExploreQueryArgs, ctx: ToolContext): Promise<ToolResult<ExploreQueryResult>> => {
      const started = deps.monotonic?.();
      const guard = resolveWithin(ctx.workspaceRoot, ".");
      if (!guard.ok) return toolError("path_escape", guard.message);

      // Compile the regex up front — bad patterns fail fast with position info.
      let regex: RegExp | null = null;
      if (args.pattern !== undefined) {
        try {
          regex = new RegExp(args.pattern);
        } catch (e) {
          return toolError(
            "invalid_regex",
            `pattern is not a valid regex: ${e instanceof Error ? e.message : String(e)}`,
            { pattern: args.pattern },
          );
        }
      }

      const queryTokens = tokenize(args.query);
      if (!regex && queryTokens.length === 0) {
        return toolError(
          "empty_query",
          "The query produced no searchable tokens; use meaningful words or provide `pattern`.",
          { query: args.query },
        );
      }

      const { files } = await walkFiles(deps.fs, guard.abs, ".", args.globs, MAX_SCAN_FILES);
      const matches: ExploreMatch[] = [];
      let filesScanned = 0;
      let truncated = false;

      for (const file of files) {
        if (filesScanned >= MAX_SCAN_FILES) break;
        if (file.bytes > 4 * MAX_FILE_BYTES) continue; // skip huge files outright
        const read = await deps.fs.readFile(file.abs, { maxBytes: MAX_FILE_BYTES });
        filesScanned++;
        if (!read.ok) continue;
        const lines = read.content.split("\n");

        // Path-level affinity: query tokens appearing in the FILE PATH boost
        // the file's score — searching "registry" should rank registry.ts
        // above a file that merely mentions the word once.
        const pathTokens = new Set(tokenize(file.rel));
        let pathBoost = 0;
        for (const token of queryTokens) {
          if (pathTokens.has(token)) pathBoost += 1;
        }

        // Score every line; keep the best line + count.
        let bestLine = -1;
        let bestScore = 0;
        let matchCount = 0;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i] ?? "";
          const lineScore = regex
            ? regex.test(line)
              ? 10
              : 0
            : scoreLineByTokens(line, queryTokens);
          if (lineScore > 0) {
            matchCount++;
            if (lineScore > bestScore) {
              bestScore = lineScore;
              bestLine = i;
            }
          }
          if (regex) regex.lastIndex = 0; // defensive: no /g flag used, but stay safe
        }
        if (bestLine === -1) continue;

        const from = Math.max(0, bestLine - args.contextLines);
        const to = Math.min(lines.length, bestLine + args.contextLines + 1);
        // Observation hygiene: minified/generated lines can be thousands of
        // characters — clip each excerpt line so one match cannot blow the
        // report budget (Spec §3.3).
        const clippedSlice = lines
          .slice(from, to)
          .map((l) => (l.length > 240 ? oneLineDigest(l, 240) : l));
        // Numbered excerpt: line numbers let the model cite `fs.read` with
        // offsetLine directly from the report (no re-search round trip).
        const excerpt = numberLines(clippedSlice.join("\n"), from + 1);
        if (matches.length >= args.maxFiles) {
          truncated = true;
          break;
        }
        matches.push({
          path: file.rel,
          lineStart: from + 1,
          excerpt,
          score: Math.round((bestScore + pathBoost) * 10) / 10,
          matchCount,
        });
      }

      matches.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      return toolOk(
        { query: args.query, matches, filesScanned, truncated },
        {
          ...durationMeta(deps, started),
          bytesRead: filesScanned,
          matchCount: matches.length,
          truncated,
        },
      );
    },
  });
}

/** Token-overlap score for one line (0 when no query token occurs). */
function scoreLineByTokens(line: string, queryTokens: string[]): number {
  if (queryTokens.length === 0) return 0;
  const lineTokens = new Set(tokenize(line));
  if (lineTokens.size === 0) return 0;
  let hits = 0;
  for (const token of queryTokens) {
    if (lineTokens.has(token)) hits += 2;
    else if (token.length >= 4 && [...lineTokens].some((t) => t.includes(token))) hits += 1;
  }
  return hits;
}

function durationMeta(deps: ToolDeps, startedAt: number | undefined): { durationMs?: number } {
  if (startedAt === undefined || !deps.monotonic) return {};
  return { durationMs: Math.max(0, deps.monotonic() - startedAt) };
}

// ---------------------------------------------------------------------------
// explore.tree
// ---------------------------------------------------------------------------

const ExploreTreeArgsSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(512)
    .default(".")
    .describe("Workspace-relative directory to render (default \".\", the root)."),
  depth: z
    .number()
    .int()
    .min(1)
    .max(4)
    .default(2)
    .describe("Directory depth to render (1-4, default 2)."),
  maxEntries: z
    .number()
    .int()
    .min(10)
    .max(1000)
    .default(200)
    .describe("Maximum entries to render (default 200); truncated=true when cut short."),
});
type ExploreTreeArgs = z.infer<typeof ExploreTreeArgsSchema>;

interface ExploreTreeResult {
  path: string;
  /** ASCII tree rendering (box-drawing characters, sorted dirs-first). */
  tree: string;
  entries: number;
  truncated: boolean;
}

/**
 * Build `explore.tree` — compact visual orientation for the model.
 */
export function createExploreTreeTool(deps: ToolDeps): ToolDefinition<ExploreTreeArgs, ExploreTreeResult> {
  return defineTool({
    name: "explore.tree",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Renders a directory tree (ASCII, depth- and entry-bounded) so you can see the",
      "workspace layout at a glance. Use it once at the start of a task for",
      "orientation, or when fs.list output is too flat to reason about. Directories",
      "sort before files; skipped heavy dirs (node_modules, .git, dist, build,",
      ".co-work, coverage…) render as `name/ (skipped)` so the layout stays honest.",
      "For content search use explore.query; for sizes use fs.list. Example:",
      'explore.tree({"path": "src", "depth": 3})',
    ].join(" "),
    resultDoc:
      "{path, tree, entries, truncated} — tree is a plain-text rendering with ├──/└── connectors; entries counts rendered nodes",
    riskLevel: "low",
    readOnly: true,
    schema: ExploreTreeArgsSchema,
    execute: async (args: ExploreTreeArgs, ctx: ToolContext): Promise<ToolResult<ExploreTreeResult>> => {
      const started = deps.monotonic?.();
      const guard = resolveWithin(ctx.workspaceRoot, args.path);
      if (!guard.ok) return toolError("path_escape", guard.message, { path: args.path });

      const stat = await deps.fs.stat(guard.abs);
      if (stat === null) {
        return toolError("not_found", `Directory not found: "${args.path}"`, { path: args.path });
      }
      if (stat.kind !== "dir") {
        return toolError("not_a_directory", `"${args.path}" is a ${stat.kind}, not a directory`, { path: args.path });
      }

      const lines: string[] = [];
      let entries = 0;
      let truncated = false;

      const render = async (dirAbs: string, prefix: string, depth: number): Promise<void> => {
        if (truncated) return;
        let listing: HostListEntry[];
        try {
          listing = await deps.fs.list(dirAbs);
        } catch {
          return;
        }
        const dirs = listing.filter((e) => e.kind === "dir" && !SKIPPED_DIRS.has(e.name)).sort(byName);
        const skippedDirs = listing.filter((e) => e.kind === "dir" && SKIPPED_DIRS.has(e.name)).sort(byName);
        const files = listing.filter((e) => e.kind === "file").sort(byName);
        const rows: Array<{ name: string; kind: "dir" | "file" | "skipped" }> = [
          ...dirs.map((e) => ({ name: e.name, kind: "dir" as const })),
          ...skippedDirs.map((e) => ({ name: e.name, kind: "skipped" as const })),
          ...files.map((e) => ({ name: e.name, kind: "file" as const })),
        ];

        for (let i = 0; i < rows.length; i++) {
          if (entries >= args.maxEntries) {
            truncated = true;
            lines.push(`${prefix}… (truncated at ${args.maxEntries} entries)`);
            return;
          }
          const row = rows[i]!;
          const isLast = i === rows.length - 1;
          const connector = isLast ? "└── " : "├── ";
          entries++;
          if (row.kind === "file") {
            lines.push(`${prefix}${connector}${row.name}`);
          } else if (row.kind === "skipped") {
            lines.push(`${prefix}${connector}${row.name}/ (skipped)`);
          } else {
            lines.push(`${prefix}${connector}${row.name}/`);
            if (depth < args.depth) {
              await render(joinPath(dirAbs, row.name), `${prefix}${isLast ? "    " : "│   "}`, depth + 1);
            } else {
              // At the depth limit, summarize instead of a bare ellipsis:
              // the child count tells the model whether descending is worth
              // another call with a deeper path.
              let childCount: number;
              try {
                childCount = (await deps.fs.list(joinPath(dirAbs, row.name))).length;
              } catch {
                childCount = 0;
              }
              lines.push(
                `${prefix}${isLast ? "    " : "│   "}… ${childCount} entr${childCount === 1 ? "y" : "ies"} (raise depth or path into it)`,
              );
            }
          }
        }
      };

      const rootLabel = args.path === "." ? "." : args.path.replace(/^\.\//, "");
      lines.push(`${rootLabel}/`);
      await render(guard.abs, "", 1);
      return toolOk(
        { path: args.path, tree: lines.join("\n"), entries, truncated },
        { ...durationMeta(deps, started), truncated },
      );
    },
  });
}

function byName(a: HostListEntry, b: HostListEntry): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Family factory
// ---------------------------------------------------------------------------

/** Create the complete `explore.*` family in deterministic order. */
export function createExploreTools(deps: ToolDeps): ToolDefinition<unknown, unknown>[] {
  return [createExploreQueryTool(deps), createExploreTreeTool(deps)];
}
