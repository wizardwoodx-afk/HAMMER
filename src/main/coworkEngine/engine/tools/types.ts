/**
 * Tool layer dependency contracts — the typed tool layer (Spec §3.2 / F2).
 *
 * Every builtin tool is a pure function over {@link ToolDeps}: the engine
 * core never touches the environment directly (CONVENTIONS §1), so files,
 * processes, network, search, page reading and the model gateway all arrive
 * here as injected ports. The application shell constructs
 * one `ToolDeps` at composition time and hands it to
 * {@link ./createBuiltins.createBuiltins}.
 *
 * Two ports on this file deserve loud documentation:
 *
 * - {@link CommandPolicy} — deny-by-default is the *runtime's* job; the
 *   default policy here allows everything so the engine stays policy-free
 *   and the governance layer (F4) can override it with real rules.
 * - {@link McpServerPolicy} — same shape, applied to `mcp.<server>.*`
 *   invocations and to the server allowlist (org admins pin approved
 *   MCP servers; Spec §3.2 "controlling the tool supply chain").
 */

import type { HostFs, HostNet, HostProcess } from "../host/types";
import type { PageReaderTransport, WebSearchTransport } from "../host/web";
import type { IGateway } from "../shared/gateway";
import { ValidationError } from "../shared/errors";
import type { ToolDefinition, ToolResultMeta } from "../shared/tool";
import type { McpTransportHost } from "./mcp/jsonRpc";

// ---------------------------------------------------------------------------
// Command policy port
// ---------------------------------------------------------------------------

/**
 * Governance hook consulted before ANY process spawn (Spec §3.4 F4).
 *
 * The engine ships {@link allowAllCommands} as the default so the module
 * stays pure; the runtime overrides it with the real policy engine, which
 * checks binary allowlists, argument patterns and workspace scope. A `deny`
 * must short-circuit the spawn entirely — tools surface the reason to the
 * model verbatim so it can choose a different approach.
 */
export interface CommandPolicy {
  /**
   * Decide whether `command` (an argv array — never a shell string) may run
   * in `cwd` (absolute, already confined to the workspace).
   */
  check(command: string[], cwd: string): { ok: true } | { ok: false; reason: string };
}

/** The permissive default policy — the runtime is expected to replace it. */
export const allowAllCommands: CommandPolicy = {
  check: () => ({ ok: true }),
};

/**
 * MCP server governance: allowlist + per-call checks for `mcp.<server>.*`
 * tools (Spec §3.2: enterprise admins attach policy at the server level).
 */
export interface McpServerPolicy {
  /** May this MCP server be connected to at all? Deny → connect fails fast. */
  allowsServer(serverName: string): { ok: true } | { ok: false; reason: string };
  /** Per-invocation check for `mcp.<server>.<tool>`; deny surfaces the reason. */
  checkCall(
    serverName: string,
    toolName: string,
    args: unknown,
  ): { ok: true } | { ok: false; reason: string };
}

/** The permissive default MCP policy — runtime replaces it with org rules. */
export const allowAllMcpServers: McpServerPolicy = {
  allowsServer: () => ({ ok: true }),
  checkCall: () => ({ ok: true }),
};

// ---------------------------------------------------------------------------
// Tool dependencies
// ---------------------------------------------------------------------------

/**
 * Everything the builtin tools may touch. Optional members mean "this
 * capability was not wired in this deployment": the corresponding tools
 * still register (so the digest stays stable) but fail with an actionable
 * `transport_unavailable` error instead of crashing.
 */
export interface ToolDeps {
  /** File system port — required by the `fs.*` family. */
  fs: HostFs;
  /** Process port — required by `shell.*` and `git.*`. */
  process: HostProcess;
  /** Network port — used by `web.fetch` html mode. */
  net?: HostNet;
  /** Web search transport — used by `web.search` (ZAI `web_search` in prod). */
  search?: WebSearchTransport;
  /** Page reader transport — used by `web.fetch` reader mode. */
  pageReader?: PageReaderTransport;
  /** Model gateway — used by `llm.reason` (Spec §3.2: delegate subquestions). */
  gateway?: IGateway;
  /**
   * Interactive-process host for MCP stdio servers. `HostProcess.spawn`
   * waits for exit, which cannot serve a long-lived JSON-RPC session, so
   * the shell implements {@link McpTransportHost} with `child_process`.
   * Absent → stdio MCP servers are unavailable (HTTP servers still work).
   */
  mcpTransportHost?: McpTransportHost;
  /**
   * Injectable clock returning an ISO-8601 timestamp. Used for
   * observational metadata only — never for prompts (determinism, Spec §3.3).
   */
  clock: () => string;
  /** Monotonic milliseconds for durations; absent → duration metadata omitted. */
  monotonic?: () => number;
  /** Governance override for process spawning; default allows everything. */
  commandPolicy?: CommandPolicy;
  /** Governance override for MCP servers and `mcp.*` calls; default allows. */
  mcpPolicy?: McpServerPolicy;
}

/** Resolve the effective command policy (default: allow all). */
export function commandPolicyOf(deps: ToolDeps): CommandPolicy {
  return deps.commandPolicy ?? allowAllCommands;
}

/** Resolve the effective MCP policy (default: allow all). */
export function mcpPolicyOf(deps: ToolDeps): McpServerPolicy {
  return deps.mcpPolicy ?? allowAllMcpServers;
}

// ---------------------------------------------------------------------------
// Result helpers shared by every builtin
// ---------------------------------------------------------------------------

/**
 * Build the `ok: false` branch of a {@link ToolResult}. Expected operational
 * failures are values, not throws (CONVENTIONS §4) — tools hand the model a
 * structured, user-actionable error so it can replan.
 *
 * @example
 * ```ts
 * return toolError("not_found", `File not found: ${path}`, { path });
 * ```
 */
export function toolError(
  code: string,
  message: string,
  details?: Record<string, unknown>,
): { ok: false; error: { code: string; message: string; details?: Record<string, unknown> } } {
  return details === undefined
    ? { ok: false, error: { code, message } }
    : { ok: false, error: { code, message, details } };
}

/**
 * Build the `ok: true` branch with optional observational metadata.
 * Metadata fields must never contain secrets (Spec §3.3 observation hygiene).
 */
export function toolOk<R>(
  result: R,
  meta?: ToolResultMeta,
): { ok: true; result: R; meta?: ToolResultMeta } {
  return meta === undefined ? { ok: true, result } : { ok: true, result, meta };
}

/**
 * Human-friendly byte size for logs and prompts (e.g. `12.4 KB`).
 * Deterministic — safe for digests.
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Version shared by all first-generation builtin tools. */
export const BUILTIN_TOOL_VERSION = "1.0.0";

// ---------------------------------------------------------------------------
// Composition-time validation & timing helpers
// ---------------------------------------------------------------------------

/**
 * Validate a {@link ToolDeps} at the composition boundary — a missing
 * REQUIRED port would otherwise surface much later as a confusing
 * per-tool failure. Optional ports (net, search, pageReader, gateway,
 * mcpTransportHost) are reported as warnings so the shell can log what
 * degraded capability set it produced.
 *
 * @returns The list of warnings (empty when everything required is wired).
 * @throws {ValidationError} when a required port (fs, process, clock) is missing.
 */
export function validateToolDeps(deps: ToolDeps): string[] {
  const missingRequired: string[] = [];
  if (!deps.fs) missingRequired.push("fs");
  if (!deps.process) missingRequired.push("process");
  if (typeof deps.clock !== "function") missingRequired.push("clock");
  if (missingRequired.length > 0) {
    throw new ValidationError(
      "tools.missing_deps",
      `ToolDeps is missing required ports: ${missingRequired.join(", ")}`,
      { missing: missingRequired },
    );
  }
  const warnings: string[] = [];
  if (!deps.net) warnings.push("net: web.fetch html mode unavailable");
  if (!deps.search) warnings.push("search: web.search unavailable");
  if (!deps.pageReader) warnings.push("pageReader: web.fetch reader mode unavailable (html fallback only)");
  if (!deps.gateway) warnings.push("gateway: llm.reason unavailable");
  if (!deps.mcpTransportHost) warnings.push("mcpTransportHost: stdio MCP servers unavailable (HTTP only)");
  if (!deps.commandPolicy) warnings.push("commandPolicy: default allow-all policy active (governance should override)");
  if (!deps.mcpPolicy) warnings.push("mcpPolicy: default allow-all MCP policy active (governance should override)");
  if (!deps.monotonic) warnings.push("monotonic: duration metadata omitted from tool results");
  return warnings;
}

/**
 * A running stopwatch over the injectable monotonic clock; `stop()` returns
 * elapsed ms or `undefined` when no clock is wired (durations are metadata,
 * never load-bearing). Used by every builtin that reports `durationMs`.
 */
export interface Stopwatch {
  /** Milliseconds since creation, or undefined without a monotonic clock. */
  stop(): number | undefined;
}

/** Start a stopwatch from the deps' monotonic clock. */
export function stopwatch(deps: ToolDeps): Stopwatch {
  const started = deps.monotonic?.();
  return {
    stop(): number | undefined {
      if (started === undefined || !deps.monotonic) return undefined;
      return Math.max(0, deps.monotonic() - started);
    },
  };
}

// ---------------------------------------------------------------------------
// Tool factory helper
// ---------------------------------------------------------------------------

/**
 * Identity-with-validation helper used by the builtin factories: it keeps a
 * concrete {@link ToolDefinition}'s generic parameters intact (registration
 * widens via `asTool` only at the last moment) while asserting the minimal
 * ACI hygiene rules every tool must satisfy — a name, a model-facing
 * description and a result document (Spec §3.2: descriptions are written
 * for the model; a missing one is a programmer error, so it throws).
 *
 * @param tool - The finished tool definition.
 * @returns The same definition, unchanged.
 * @throws {ValidationError} when name/description/resultDoc are missing.
 */
export function defineTool<A, R>(tool: ToolDefinition<A, R>): ToolDefinition<A, R> {
  if (!tool.name || !tool.description || !tool.resultDoc) {
    throw new ValidationError(
      "tools.invalid_definition",
      `Tool definition is incomplete: ${tool.name ?? "<unnamed>"}`,
      { name: tool.name ?? null },
    );
  }
  return tool;
}
