/**
 * Git builtins — `git.status`, `git.diff`, `git.commit` (Spec §3.2).
 *
 * All spawns flow through {@link runGuardedCommand} (shell.ts) so every git
 * invocation passes the command policy, stays cwd-confined to the workspace
 * and gets bounded output — git plumbing is still `shell.run`-grade risk.
 *
 * Parsing is DEFENSIVE by design: porcelain formats are stable, but hooks,
 * templates and locales can pollute `git commit` output, so every parser
 * here (a) never throws, (b) degrades to raw output fields the model can
 * read, and (c) reports what it could NOT parse.
 *
 * Renames in `git status --porcelain` use `R  old -> new`; quoted paths
 * (C-style, when paths contain spaces/unicode) are unquoted with a minimal
 * unescaper — full C-string decoding is out of scope and documented.
 */

import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "../../shared/tool";
import { truncateWithMarker } from "../../shared/text";
import { BUILTIN_TOOL_VERSION, defineTool, toolError, toolOk } from "../types";
import type { ToolDeps } from "../types";
import { runGuardedCommand } from "./shell";

// ---------------------------------------------------------------------------
// Shared arg schemas
// ---------------------------------------------------------------------------

const GitCwdSchema = z
  .string()
  .min(1)
  .max(512)
  .default(".")
  .describe("Workspace-relative directory of the git repository (default \".\").");

// ---------------------------------------------------------------------------
// git.status
// ---------------------------------------------------------------------------

const GitStatusArgsSchema = z.object({
  cwd: GitCwdSchema,
});
type GitStatusArgs = z.infer<typeof GitStatusArgsSchema>;

interface GitStatusEntry {
  /** Path as git reports it (rename targets are the NEW path). */
  path: string;
  /** For renames: the old path. */
  fromPath?: string;
  /** Index status letter (M, A, D, R, C, U, ?, !). */
  x: string;
  /** Worktree status letter. */
  y: string;
}

interface GitStatusResult {
  branch: string;
  /** Remote tracking branch, e.g. "origin/main" (when git reports one). */
  upstream?: string;
  ahead?: number;
  behind?: number;
  entries: GitStatusEntry[];
  /** True when the index and worktree are clean. */
  clean: boolean;
  detached: boolean;
}

/** Parse `## branch...upstream [ahead A, behind B]` from porcelain -b. */
export function parseBranchHeader(line: string): {
  branch: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
  detached: boolean;
} {
  const body = line.replace(/^##\s+/, "");
  // Fresh repository: `## No commits yet on main`.
  const unborn = /^No commits yet on (\S+)/.exec(body);
  if (unborn) {
    return { branch: unborn[1]!, detached: false };
  }
  if (body.startsWith("HEAD (no branch)")) {
    return { branch: "(detached)", detached: true };
  }
  const m = /^(\S+?)(?:\.\.\.(\S+))?(?:\s+\[([^\]]+)\])?$/.exec(body);
  if (!m) return { branch: body.trim(), detached: false };
  const aheadBehind = m[3];
  let ahead: number | undefined;
  let behind: number | undefined;
  if (aheadBehind) {
    const aheadMatch = /ahead (\d+)/.exec(aheadBehind);
    const behindMatch = /behind (\d+)/.exec(aheadBehind);
    if (aheadMatch) ahead = Number(aheadMatch[1]);
    if (behindMatch) behind = Number(behindMatch[1]);
    // Diverged: `gone` remotes and other odd states degrade to numbers-only.
  }
  return { branch: m[1]!, upstream: m[2], ahead, behind, detached: false };
}

/**
 * Human-readable expansion of a porcelain status letter pair — included in
 * tool metadata so the model can interpret `x`/`y` without memorizing the
 * porcelain table (ACI: results teach the interface).
 */
export function describeStatusLetters(x: string, y: string): string {
  const single = (code: string): string => {
    switch (code) {
      case "M": return "modified";
      case "A": return "added";
      case "D": return "deleted";
      case "R": return "renamed";
      case "C": return "copied";
      case "U": return "unmerged (conflict)";
      case "?": return "untracked";
      case "!": return "ignored";
      default: return `status ${code}`;
    }
  };
  if (x === "?") return "untracked";
  if (x === "!") return "ignored";
  if (x === y) return single(x);
  return `index ${single(x)}, worktree ${single(y)}`;
}

/** Minimal C-style unquote for porcelain paths (`"a\\b\"c"` → `a\b"c`). */
function unquotePath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) return raw;
  const inner = raw.slice(1, -1);
  return inner
    .replace(/\\([0"\\abfnrtv])/g, (_all, ch: string) => {
      switch (ch) {
        case '"': return '"';
        case "\\": return "\\";
        case "0": return "\0";
        case "a": return "\x07";
        case "b": return "\b";
        case "f": return "\f";
        case "n": return "\n";
        case "r": return "\r";
        case "t": return "\t";
        case "v": return "\v";
        default: return ch;
      }
    })
    .replace(/\\([0-7]{3})/g, (_all, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

/** Parse one `XY path` porcelain line into an entry (null when unparseable). */
function parseStatusLine(line: string): GitStatusEntry | null {
  if (line.length < 4) return null;
  const x = line[0] ?? "?";
  const y = line[1] ?? "?";
  const rest = line.slice(3);
  const renameMatch = /^(\S.*) -> (.+)$/.exec(rest);
  if (renameMatch && (x === "R" || x === "C")) {
    return {
      path: unquotePath(renameMatch[2]!),
      fromPath: unquotePath(renameMatch[1]!),
      x,
      y,
    };
  }
  return { path: unquotePath(rest), x, y };
}

/**
 * Build `git.status` — the cheap first look at repository state.
 */
export function createGitStatusTool(deps: ToolDeps): ToolDefinition<GitStatusArgs, GitStatusResult> {
  return defineTool({
    name: "git.status",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Returns the repository's working-tree state: current branch, upstream",
      "tracking (ahead/behind), and every modified/staged/untracked path with its",
      "index (x) and worktree (y) status letters. Use it BEFORE any edit to know the",
      "starting state, and after edits to verify what changed — it is cheap and",
      "read-only. Do NOT parse raw `git status` via shell.run; this tool gives you a",
      "typed, compact view. Example: git.status({\"cwd\": \".\"})",
    ].join(" "),
    resultDoc:
      "{branch, upstream?, ahead?, behind?, entries: [{path, fromPath?, x, y}], clean, detached} — x/y are porcelain letters (M=modified, A=added, D=deleted, R=renamed, ?=untracked)",
    riskLevel: "low",
    readOnly: true,
    schema: GitStatusArgsSchema,
    execute: async (args: GitStatusArgs, ctx: ToolContext): Promise<ToolResult<GitStatusResult>> => {
      const run = await runGuardedCommand(deps, ctx, ["git", "status", "--porcelain=v1", "-b"], {
        cwd: args.cwd,
        timeoutMs: 30_000,
      });
      if (!run.ok) return toolError(run.code, run.message, run.details);
      if (run.result.code !== 0) {
        return toolError(
          "git_failed",
          `git status failed (exit ${run.result.code}): ${run.result.stderr.slice(0, 500) || "(no stderr)"}`,
          { cwd: args.cwd },
        );
      }

      const lines = run.result.stdout.split("\n").filter((l) => l.trim().length > 0);
      let header: ReturnType<typeof parseBranchHeader> = { branch: "(unknown)", detached: false };
      const entries: GitStatusEntry[] = [];
      const letterSummary = new Map<string, number>();
      let parseWarnings = 0;
      for (const line of lines) {
        if (line.startsWith("##")) {
          header = parseBranchHeader(line);
          continue;
        }
        const entry = parseStatusLine(line);
        if (entry) {
          entries.push(entry);
          const key = describeStatusLetters(entry.x, entry.y);
          letterSummary.set(key, (letterSummary.get(key) ?? 0) + 1);
        } else parseWarnings++;
      }
      return toolOk(
        {
          branch: header.branch,
          upstream: header.upstream,
          ahead: header.ahead,
          behind: header.behind,
          entries,
          clean: entries.length === 0,
          detached: header.detached,
        },
        {
          durationMs: run.result.durationMs,
          statusSummary: [...letterSummary.entries()]
            .map(([label, count]) => `${count} ${label}`)
            .sort()
            .join(", ") || "clean",
          unparsedLines: parseWarnings > 0 ? parseWarnings : undefined,
        },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// git.diff
// ---------------------------------------------------------------------------

const GitDiffArgsSchema = z.object({
  cwd: GitCwdSchema,
  staged: z
    .boolean()
    .default(false)
    .describe("True to diff the STAGED (index) changes vs HEAD; false (default) for unstaged worktree changes."),
});
type GitDiffArgs = z.infer<typeof GitDiffArgsSchema>;

interface GitDiffFileStat {
  path: string;
  additions: number;
  deletions: number;
  /** True for binary files (git reports no line counts). */
  binary: boolean;
}

interface GitDiffResult {
  files: GitDiffFileStat[];
  /** Total patch size in characters (cheap "how big is this change" signal). */
  patchChars: number;
  /** First slice of the unified diff for direct inspection. */
  patch: string;
  truncated: boolean;
}

/** Parse `git diff --numstat` output: `adds\tDels\tpath` (binary: `-\t-\tpath`). */
function parseNumstatLine(line: string): GitDiffFileStat | null {
  const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
  if (!m) return null;
  const adds = m[1]!;
  const dels = m[2]!;
  const binary = adds === "-" || dels === "-";
  return {
    path: unquotePath(m[3]!),
    additions: binary ? 0 : Number(adds),
    deletions: binary ? 0 : Number(dels),
    binary,
  };
}

/**
 * Build `git.diff` — per-file change stats plus a bounded patch preview.
 */
export function createGitDiffTool(deps: ToolDeps): ToolDefinition<GitDiffArgs, GitDiffResult> {
  return defineTool({
    name: "git.diff",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Returns the current changes as (a) per-file statistics (additions/deletions,",
      "binary flags) from `git diff --numstat` and (b) a bounded unified-diff preview",
      "you can read directly. Use it to review work before committing, or to build a",
      "fs.patch diff on top of real current content. Set staged=true to inspect what",
      "is already in the index. The patch preview is truncated (default ~8000 chars);",
      "read the involved files with fs.read when you need more. Example:",
      'git.diff({"cwd": ".", "staged": false})',
    ].join(" "),
    resultDoc:
      "{files: [{path, additions, deletions, binary}], patchChars, patch, truncated} — patch is a preview slice of the unified diff",
    riskLevel: "low",
    readOnly: true,
    schema: GitDiffArgsSchema,
    execute: async (args: GitDiffArgs, ctx: ToolContext): Promise<ToolResult<GitDiffResult>> => {
      const flag = args.staged ? "--staged" : [];
      const statsRun = await runGuardedCommand(
        deps,
        ctx,
        ["git", "diff", "--numstat", ...flag],
        { cwd: args.cwd, timeoutMs: 30_000 },
      );
      if (!statsRun.ok) return toolError(statsRun.code, statsRun.message, statsRun.details);
      if (statsRun.result.code !== 0) {
        return toolError(
          "git_failed",
          `git diff --numstat failed (exit ${statsRun.result.code}): ${statsRun.result.stderr.slice(0, 500) || "(no stderr)"}`,
          { cwd: args.cwd },
        );
      }

      const patchRun = await runGuardedCommand(
        deps,
        ctx,
        ["git", "diff", "--no-color", ...flag],
        { cwd: args.cwd, timeoutMs: 60_000, maxOutputBytes: 200_000 },
      );
      // WHY: the patch preview is best-effort — stats already tell the story
      // if the second call fails, so degrade instead of failing the tool.
      const patchText = patchRun.ok && patchRun.result.code === 0 ? patchRun.result.stdout : "";
      const patchFailedNote =
        !patchRun.ok || patchRun.result.code !== 0
          ? " (patch preview unavailable — inspect files with fs.read)"
          : "";

      const files: GitDiffFileStat[] = [];
      let unparsed = 0;
      for (const line of statsRun.result.stdout.split("\n")) {
        if (line.trim() === "") continue;
        const stat = parseNumstatLine(line);
        if (stat) files.push(stat);
        else unparsed++;
      }
      const clipped = truncateWithMarker(patchText, 8_000, "git.diff larger preview");
      return toolOk(
        {
          files,
          patchChars: patchText.length,
          patch: clipped.text + (patchFailedNote ? `\n${patchFailedNote}` : ""),
          truncated: clipped.clipped,
        },
        {
          durationMs: statsRun.result.durationMs,
          unparsedLines: unparsed > 0 ? unparsed : undefined,
          truncated: clipped.clipped,
        },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// git.commit
// ---------------------------------------------------------------------------

const GitCommitArgsSchema = z.object({
  cwd: GitCwdSchema,
  message: z
    .string()
    .min(1)
    .max(2000)
    .describe(
      "Commit message. First line is the subject (imperative mood, <=72 chars recommended); " +
        "a blank line then the body is supported.",
    ),
  addAll: z
    .boolean()
    .default(false)
    .describe(
      "True to run `git add -A` before committing (stages all changes INCLUDING untracked files). " +
        "False (default) commits only what is already staged.",
    ),
});
type GitCommitArgs = z.infer<typeof GitCommitArgsSchema>;

interface GitCommitResult {
  /** Commit SHA (short) when parseable, else the first output line. */
  commit: string;
  /** Files included in the commit (from diff-tree; may be empty when parsing fails). */
  filesCommitted: string[];
  /** Raw first lines of git output — the fallback evidence. */
  output: string;
}

/** Extract the new commit's SHA from porcelain-ish commit output. */
export function extractCommitSha(output: string, branchHeader: string | undefined): string | null {
  // `git commit -m` classic: "[main e3f1a2b] subject" (root commits carry the
  // same shape: "[main (root-commit) e3f1a2b]").
  const bracket = /\[[^\]\s]+[^\]]*?([0-9a-f]{7,40})\]/.exec(output);
  if (bracket) return bracket[1]!;
  // Detached HEAD: "HEAD detached at e3f1a2b"
  const detached = /HEAD detached at ([0-9a-f]{7,40})/.exec(output);
  if (detached) return detached[1]!;
  // `--porcelain`-style output: a bare SHA on its own line.
  const porcelain = /^([0-9a-f]{40})$/m.exec(output.trim());
  if (porcelain) return porcelain[1]!;
  // Last resort: a caller-supplied branch header that IS a sha (defensive).
  if (branchHeader && /^[0-9a-f]{7,40}$/.test(branchHeader.trim())) return branchHeader.trim();
  return null;
}

/**
 * Build `git.commit` — stage (optional) + commit + report. The highest-risk
 * git tool: it mutates repository history, so it is `riskLevel: "high"`
 * and never readOnly. The message is passed as a SINGLE argv element —
 * no shell interpolation, no message-injection surface.
 */
export function createGitCommitTool(deps: ToolDeps): ToolDefinition<GitCommitArgs, GitCommitResult> {
  return defineTool({
    name: "git.commit",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Creates a git commit. With addAll=true it first stages everything",
      "(`git add -A`, including new files); otherwise it commits only already-staged",
      "changes. Use it when a coherent unit of work is complete and checks pass;",
      "commit small, focused changes rather than one giant commit. The message is",
      "passed safely as one argument — no shell escaping needed. Do NOT amend or",
      "rewrite pushed history with it; use plain git via shell.run only when the",
      "user explicitly asks. Example:",
      'git.commit({"message": "Add slug helper with tests", "addAll": true})',
    ].join(" "),
    resultDoc:
      "{commit, filesCommitted, output} — commit is the new SHA (or first output line when parsing fails); filesCommitted lists the paths in the commit",
    riskLevel: "high",
    readOnly: false,
    schema: GitCommitArgsSchema,
    execute: async (args: GitCommitArgs, ctx: ToolContext): Promise<ToolResult<GitCommitResult>> => {
      // 1. Optional staging pass — its own policy check, its own error.
      if (args.addAll) {
        const addRun = await runGuardedCommand(deps, ctx, ["git", "add", "-A"], {
          cwd: args.cwd,
          timeoutMs: 60_000,
        });
        if (!addRun.ok) return toolError(addRun.code, addRun.message, addRun.details);
        if (addRun.result.code !== 0) {
          return toolError(
            "git_add_failed",
            `git add -A failed (exit ${addRun.result.code}): ${addRun.result.stderr.slice(0, 500) || "(no stderr)"}`,
            { cwd: args.cwd },
          );
        }
      }

      // 2. Commit — message as a single argv element (no interpolation).
      const commitRun = await runGuardedCommand(
        deps,
        ctx,
        ["git", "commit", "-m", args.message],
        { cwd: args.cwd, timeoutMs: 60_000 },
      );
      if (!commitRun.ok) return toolError(commitRun.code, commitRun.message, commitRun.details);
      if (commitRun.result.code !== 0) {
        const stderr = commitRun.result.stderr;
        const nothingToCommit = /nothing to commit|no changes added to commit/i.test(stderr);
        return toolError(
          nothingToCommit ? "nothing_to_commit" : "git_commit_failed",
          nothingToCommit
            ? "Nothing to commit: the index has no staged changes (use addAll=true or stage files first)."
            : `git commit failed (exit ${commitRun.result.code}): ${stderr.slice(0, 500) || "(no stderr)"}`,
          { cwd: args.cwd, stdout: commitRun.result.stdout.slice(0, 400) },
        );
      }

      // 3. Report — SHA from output, files from diff-tree (best-effort).
      const output = commitRun.result.stdout.trim() || commitRun.result.stderr.trim();
      const sha = extractCommitSha(output, undefined);
      const filesCommitted: string[] = [];
      if (sha) {
        const treeRun = await runGuardedCommand(
          deps,
          ctx,
          ["git", "diff-tree", "--no-commit-id", "--name-only", "-r", sha],
          { cwd: args.cwd, timeoutMs: 30_000 },
        );
        if (treeRun.ok && treeRun.result.code === 0) {
          for (const line of treeRun.result.stdout.split("\n")) {
            const p = line.trim();
            if (p !== "") filesCommitted.push(unquotePath(p));
          }
        }
      }

      return toolOk(
        {
          commit: sha ?? output.split("\n")[0] ?? "(commit created)",
          filesCommitted,
          output: output.split("\n").slice(0, 5).join("\n"),
        },
        { durationMs: commitRun.result.durationMs },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// Family factory
// ---------------------------------------------------------------------------

/** Create the complete `git.*` family in deterministic order. */
export function createGitTools(deps: ToolDeps): ToolDefinition<unknown, unknown>[] {
  return [createGitStatusTool(deps), createGitDiffTool(deps), createGitCommitTool(deps)];
}
