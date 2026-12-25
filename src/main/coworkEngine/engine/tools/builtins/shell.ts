/**
 * Shell builtins — `shell.run` and `shell.which` (Spec §3.2).
 *
 * `shell.run` is the highest-risk capability in the engine, so its guard
 * rails are structural, not advisory:
 *
 * 1. **argv-array contract** — `command` is `string[]`, never a shell
 *    string (CONVENTIONS §6). No interpolation into a shell happens, so
 *    quoting bugs and `; rm -rf` injection are structurally impossible.
 * 2. **policy-first** — {@link CommandPolicy.check} runs BEFORE any spawn;
 *    a deny returns `command_denied` with the governance reason and the
 *    process is never started.
 * 3. **cwd confinement** — `cwd` is resolved through {@link resolveWithin};
 *    commands cannot run outside the workspace.
 * 4. **bounded observation** — stdout/stderr are capped (default 48 KB)
 *    with truncation markers (Spec §3.3); durations and exit codes are
 *    reported so the model can react without re-running blind.
 * 5. **no secret injection** — the engine passes NO `env`; the host shell
 *    supplies the default environment. Secrets never flow through tool
 *    args into child processes.
 */

import { z } from "zod";
import type { SpawnRequest, SpawnResult } from "../../host/types";
import type { ToolContext, ToolDefinition, ToolResult } from "../../shared/tool";
import { stripAnsi } from "../../shared/text";
import { isAborted } from "../../shared/async";
import { resolveWithin } from "../pathGuard";
import { BUILTIN_TOOL_VERSION, commandPolicyOf, defineTool, toolError, toolOk } from "../types";
import type { ToolDeps } from "../types";

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

/** Clamp range for timeoutMs (1s .. 10min). */
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 600_000;
/** Clamp range for maxOutputBytes (1 KB .. 256 KB per stream). */
const MIN_OUTPUT_BYTES = 1_000;
const MAX_OUTPUT_BYTES = 256_000;

/**
 * Render an argv array for logs and events — shell-metacharacter-safe.
 * Each argument is quoted when it contains whitespace or quotes, so a
 * hostile argument can never smuggle structure into a displayed command
 * (the display is never re-executed, but audit logs get copy-pasted).
 */
export function formatCommandForDisplay(command: readonly string[]): string {
  return command
    .map((part) => (/^[\w./@:=+-]+$/.test(part) ? part : JSON.stringify(part)))
    .join(" ");
}

/**
 * Human-facing interpretation of an exit code for tool metadata — a short
 * hint the model can act on without parsing raw stderr.
 */
export function interpretExitCode(code: number | null, timedOut: boolean): string {
  if (timedOut) return "timed out and was killed; raise timeoutMs or run a smaller scope";
  if (code === null) return "killed by a signal before exiting";
  if (code === 0) return "success";
  if (code === 126) return "command found but not executable (permission denied)";
  if (code === 127) return "command not found; check the binary name or use shell.which";
  if (code === 130) return "interrupted (Ctrl+C equivalent)";
  if (code >= 128) return `terminated by signal ${code - 128}`;
  return `nonzero exit ${code}; read stderr for the failure reason`;
}

// ---------------------------------------------------------------------------
// shell.run
// ---------------------------------------------------------------------------

const ShellRunArgsSchema = z.object({
  command: z
    .array(z.string().min(1))
    .min(1)
    .max(64)
    .describe(
      "The command as an ARGV ARRAY, e.g. [\"bun\", \"test\", \"src/foo.test.ts\"]. " +
        "NEVER a shell string — pipes, && and redirects do not work; run separate " +
        "commands or use a script file instead.",
    ),
  cwd: z
    .string()
    .min(1)
    .max(512)
    .default(".")
    .describe("Workspace-relative working directory (default \".\", the workspace root)."),
  timeoutMs: z
    .number()
    .int()
    .min(MIN_TIMEOUT_MS)
    .max(MAX_TIMEOUT_MS)
    .default(120_000)
    .describe("Hard timeout in milliseconds (default 120000). On timeout the process is killed and timedOut=true."),
  maxOutputBytes: z
    .number()
    .int()
    .min(MIN_OUTPUT_BYTES)
    .max(MAX_OUTPUT_BYTES)
    .default(48_000)
    .describe("Maximum captured stdout/stderr bytes per stream (default 48000) before truncation markers."),
});
type ShellRunArgs = z.infer<typeof ShellRunArgsSchema>;

interface ShellRunResult {
  /** The argv as executed (echoed for the audit trail). */
  command: string[];
  cwd: string;
  /** Process exit code; null when killed by signal. */
  code: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

/**
 * Build `shell.run`. The result envelope distinguishes three outcomes the
 * model must not conflate:
 * - `ok:false, command_denied` — governance said no; pick another approach;
 * - `ok:false, spawn_failed` — the binary could not start (usually not
 *   installed or not on PATH);
 * - `ok:true` with `code !== 0` — the command RAN and failed; read stderr.
 */
export function createShellRunTool(deps: ToolDeps): ToolDefinition<ShellRunArgs, ShellRunResult> {
  return defineTool({
    name: "shell.run",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Runs a command in the workspace and captures stdout, stderr, exit code and",
      "duration. The command MUST be an argv array like [\"bun\", \"test\"] — there is no",
      "shell, so pipes/&&/redirects/globs do not expand. Use it for builds, tests,",
      "linters, package managers and git plumbing not covered by the git.* tools.",
      "Check the exit code: code 0 with output is success; nonzero means the command",
      "ran but failed (read stderr); ok:false command_denied means governance blocked",
      "it — do not retry the same command, choose another approach. Long-running",
      "watchers and interactive programs are killed at timeoutMs. Example:",
      'shell.run({"command": ["bun", "test"], "cwd": ".", "timeoutMs": 180000})',
    ].join(" "),
    resultDoc:
      "{command, cwd, code, stdout, stderr, durationMs, timedOut} — code is the exit code (null when killed by signal); stdout/stderr are truncated to maxOutputBytes with markers; a nonzero code still returns ok:true (the command ran)",
    riskLevel: "high",
    readOnly: false,
    schema: ShellRunArgsSchema,
    execute: async (args: ShellRunArgs, ctx: ToolContext): Promise<ToolResult<ShellRunResult>> => {
      if (isAborted(ctx.signal)) {
        return toolError("aborted", "Run was cancelled before the command started");
      }

      // 1. Confinement of the working directory.
      const cwdGuard = resolveWithin(ctx.workspaceRoot, args.cwd);
      if (!cwdGuard.ok) return toolError("path_escape", cwdGuard.message, { cwd: args.cwd });

      // 2. Policy FIRST — no spawn on deny, reason surfaced verbatim.
      const policy = commandPolicyOf(deps);
      const decision = policy.check(args.command, cwdGuard.abs);
      if (!decision.ok) {
        return toolError("command_denied", `Command not allowed by policy: ${decision.reason}`, {
          command: args.command,
          cwd: args.cwd,
          reason: decision.reason,
        });
      }

      // 3. Spawn with every bound applied.
      const req: SpawnRequest = {
        command: args.command,
        cwd: cwdGuard.abs,
        // WHY: no `env` here — the host injects its default environment.
        // The engine never adds secrets to child processes (Spec §3.4).
        timeoutMs: args.timeoutMs,
        maxOutputBytes: args.maxOutputBytes,
        signal: ctx.signal,
      };
      const spawned = await deps.process.spawn(req);
      if (!spawned.ok) {
        return toolError(
          "spawn_failed",
          `Could not start ${JSON.stringify(args.command[0] ?? "")}: ${spawned.message}. ` +
            "Is the binary installed and on PATH? Use shell.which to check.",
          { command: args.command },
        );
      }

      const result: SpawnResult = spawned.result;
      return toolOk(
        {
          command: args.command,
          cwd: args.cwd,
          code: result.code,
          stdout: stripAnsi(result.stdout),
          stderr: stripAnsi(result.stderr),
          durationMs: result.durationMs,
          timedOut: result.timedOut,
        },
        {
          durationMs: result.durationMs,
          truncated: result.stdout.length >= args.maxOutputBytes || result.stderr.length >= args.maxOutputBytes,
          exitCode: result.code ?? null,
          timedOut: result.timedOut,
          exitHint: interpretExitCode(result.code, result.timedOut),
          displayCommand: formatCommandForDisplay(args.command),
        },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// shell.which
// ---------------------------------------------------------------------------

/**
 * Binaries the engine knows about — a static allowlist reference, not a
 * PATH probe (the engine cannot scan PATH without spawning, and a spawn
 * would make this tool non-read-only). The list covers the binaries the
 * builtin tools and common workspaces actually use.
 */
const KNOWN_BINARIES: ReadonlySet<string> = new Set([
  // languages & runtimes
  "node", "bun", "deno", "npm", "pnpm", "yarn", "python", "python3", "pip", "pip3",
  "uv", "ruby", "gem", "php", "perl", "lua", "java", "javac", "go", "rustc", "cargo",
  "dotnet",
  // build & test
  "make", "cmake", "ninja", "gradle", "mvn", "tsc", "vitest", "jest", "pytest", "ruff",
  "eslint", "prettier", "biome", "tsx",
  // vcs
  "git", "gh", "hg", "svn",
  // text & data
  "rg", "ripgrep", "grep", "sed", "awk", "jq", "yq", "find", "fd", "fzf", "sort",
  "uniq", "head", "tail", "wc", "tr", "cut", "diff", "patch", "tar", "gzip", "zip",
  "unzip", "xz",
  // network (fetchers only — engines stay in the host net port)
  "curl", "wget", "ssh", "scp", "rsync",
  // containers & infra
  "docker", "podman", "kubectl", "helm", "terraform", "ansible",
  // system
  "ls", "cat", "echo", "mkdir", "cp", "mv", "rm", "ln", "touch", "chmod", "env",
  "which", "whoami", "uname", "date", "sleep", "true", "false",
]);

const ShellWhichArgsSchema = z.object({
  binary: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, "binary must be a plain executable name, no paths or arguments")
    .describe("Executable name to check, e.g. \"bun\" or \"ripgrep\" — no paths, no arguments."),
});
type ShellWhichArgs = z.infer<typeof ShellWhichArgsSchema>;

interface ShellWhichResult {
  binary: string;
  /** True when the binary is in the engine's known-binaries catalog. */
  found: boolean;
  /** True when the command policy allows executing it. */
  allowed: boolean;
  /** Policy denial reason when `allowed` is false. */
  reason?: string;
}

/**
 * Build `shell.which` — a read-only pre-flight check so the model can
 * avoid `spawn_failed` round-trips on binaries that are not available or
 * not permitted.
 */
export function createShellWhichTool(deps: ToolDeps): ToolDefinition<ShellWhichArgs, ShellWhichResult> {
  return defineTool({
    name: "shell.which",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Checks whether an executable is known to the engine AND allowed by policy,",
      "without running anything. Use it before shell.run when you are unsure a binary",
      "exists (e.g. after proposing \"ripgrep\" on an unknown machine). Note: `found`",
      "reflects the engine's known-binaries catalog, not a live PATH scan — a false",
      "negative is still worth one shell.run attempt. Example:",
      'shell.which({"binary": "bun"})',
    ].join(" "),
    resultDoc:
      "{binary, found, allowed, reason?} — found: in the known catalog; allowed: policy permits execution; reason: why policy denied it",
    riskLevel: "low",
    readOnly: true,
    schema: ShellWhichArgsSchema,
    execute: async (args: ShellWhichArgs, ctx: ToolContext): Promise<ToolResult<ShellWhichResult>> => {
      const found = KNOWN_BINARIES.has(args.binary);
      const policy = commandPolicyOf(deps);
      const decision = policy.check([args.binary], ctx.workspaceRoot);
      if (!decision.ok) {
        return toolOk({ binary: args.binary, found, allowed: false, reason: decision.reason });
      }
      return toolOk({ binary: args.binary, found, allowed: true });
    },
  });
}

// ---------------------------------------------------------------------------
// Family factory
// ---------------------------------------------------------------------------

/** Create the complete `shell.*` family in deterministic order. */
export function createShellTools(deps: ToolDeps): ToolDefinition<unknown, unknown>[] {
  return [createShellRunTool(deps), createShellWhichTool(deps)];
}

// ---------------------------------------------------------------------------
// Shared spawn helper for other families (git.*) — policy + confinement in one place
// ---------------------------------------------------------------------------

/**
 * Run one command under the same guard rails as `shell.run` (policy first,
 * confined cwd, bounded output). Used by the git builtins so every spawn
 * in the engine passes through exactly one policy choke point.
 *
 * @returns A discriminated result the caller maps to its tool shape.
 */
export async function runGuardedCommand(
  deps: ToolDeps,
  ctx: ToolContext,
  command: string[],
  options?: { cwd?: string; timeoutMs?: number; maxOutputBytes?: number },
): Promise<
  | { ok: true; result: SpawnResult; cwdAbs: string }
  | { ok: false; code: "command_denied" | "spawn_failed" | "path_escape" | "aborted"; message: string; details?: Record<string, unknown> }
> {
  const cwdRel = options?.cwd ?? ".";
  if (isAborted(ctx.signal)) {
    return { ok: false, code: "aborted", message: "Run was cancelled before the command started" };
  }
  const cwdGuard = resolveWithin(ctx.workspaceRoot, cwdRel);
  if (!cwdGuard.ok) {
    return { ok: false, code: "path_escape", message: cwdGuard.message, details: { cwd: cwdRel } };
  }
  const decision = commandPolicyOf(deps).check(command, cwdGuard.abs);
  if (!decision.ok) {
    return {
      ok: false,
      code: "command_denied",
      message: `Command not allowed by policy: ${decision.reason}`,
      details: { command, cwd: cwdRel, reason: decision.reason },
    };
  }
  const spawned = await deps.process.spawn({
    command,
    cwd: cwdGuard.abs,
    timeoutMs: options?.timeoutMs ?? 120_000,
    maxOutputBytes: options?.maxOutputBytes ?? 48_000,
    signal: ctx.signal,
  });
  if (!spawned.ok) {
    return {
      ok: false,
      code: "spawn_failed",
      message: `Could not start ${JSON.stringify(command[0] ?? "")}: ${spawned.message}`,
      details: { command },
    };
  }
  return { ok: true, result: spawned.result, cwdAbs: cwdGuard.abs };
}
