/**
 * Builtin tool bundle factory — the composition point of the tool layer.
 *
 * `createBuiltins(deps)` builds a fresh {@link ToolRegistryImpl}, registers
 * every builtin family in DETERMINISTIC order (name-sorted within the
 * registry anyway, but registration order is also stable so logs and event
 * streams replay identically — Spec §3.3 determinism), attaches the
 * dynamic `tool.search` capability, and returns an MCP manager for the
 * shell to connect servers from `.co-work/mcp.json` when the deployment
 * wants them.
 *
 * Deterministic registration order (families, then members):
 * `classify.*`, `explore.*`, `fs.*`, `git.*`, `llm.*`, `notes.*`,
 * `shell.*`, `tool.search`, `web.*` — the registry's `list()`/`digest()`
 * present them name-sorted regardless.
 */

import type { ToolDefinition, ToolRegistry } from "../shared/tool";
import { ToolRegistryImpl, createToolSearchTool, registerAll } from "./registry";
import type { RegisterOutcome } from "../shared/tool";
import { validateToolDeps } from "./types";
import type { ToolDeps } from "./types";
import { createClassifyTools } from "./builtins/classify";
import { createExploreTools } from "./builtins/explore";
import { createFsTools } from "./builtins/fs";
import { createGitTools } from "./builtins/git";
import { createNotesTools } from "./builtins/notes";
import { createReasonTools } from "./builtins/reason";
import { createShellTools } from "./builtins/shell";
import { createWebTools } from "./builtins/web";
import { McpToolManager } from "./mcp/client";
import type { McpConnectOutcome, McpServerConfig } from "./mcp/client";

// ---------------------------------------------------------------------------
// Bundle surface
// ---------------------------------------------------------------------------

/**
 * The MCP lifecycle surface returned by {@link createBuiltins}. Thin on
 * purpose: the shell decides WHEN to connect (config discovery, user
 * approval) — the engine only provides the mechanics.
 */
export interface BuiltinMcpSurface {
  /** Connect one configured server (allowlist-checked, tools registered). */
  connect(cfg: McpServerConfig): Promise<McpConnectOutcome>;
  /** Connect every enabled server from a loaded config (best-effort). */
  connectAll(config: { servers: McpServerConfig[] }): Promise<McpConnectOutcome[]>;
  /** Disconnect one server by name (unregisters its tools). */
  disconnect(serverName: string): Promise<boolean>;
  /** Disconnect every connected server (run teardown). */
  disconnectAll(): Promise<void>;
  /** Connected servers with tool counts. */
  list(): Array<{ server: string; tools: number }>;
}

/** What `createBuiltins` returns: the registry plus the MCP surface. */
export interface BuiltinToolBundle {
  /** The registry with all builtin tools already registered. */
  registry: ToolRegistry;
  /** MCP server lifecycle (starts with zero servers connected). */
  mcp: BuiltinMcpSurface;
  /** Registration outcomes in deterministic order (audit-friendly). */
  outcomes: RegisterOutcome[];
  /** The tool count registered at creation time (without MCP servers). */
  builtinCount: number;
  /** Capability warnings from {@link validateToolDeps} (degraded modes). */
  warnings: string[];
}

/** Options for {@link createBuiltins}. */
export interface CreateBuiltinsOptions {
  /**
   * Register only these families (e.g. `["fs", "explore"]` for a
   * read-only explorer bundle). Default: all families.
   */
  families?: string[];
  /**
   * Skip these families (e.g. `["shell"]` when the deployment forbids
   * process spawning entirely). Applied after `families`.
   */
  excludeFamilies?: string[];
  /** Register the dynamic `tool.search` capability (default true). */
  includeToolSearch?: boolean;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Construct the complete builtin tool layer.
 *
 * @param deps    - Host ports + policy hooks (see {@link ToolDeps}). All
 *   fields except `fs`, `process` and `clock` are optional; tools whose
 *   transport is missing still register and fail per-call with
 *   `transport_unavailable` (stable prompt surface, Spec §3.2). Validated
 *   up front by {@link validateToolDeps}; the warnings land in
 *   `bundle.warnings` for the shell to log.
 * @param options - Family filtering (`families` allowlist,
 *   `excludeFamilies` denylist) and `includeToolSearch` for minimal
 *   bundles (e.g. a read-only explorer composition registers only
 *   `explore` + `fs.read`-adjacent families).
 * @returns The bundle — register MCP servers through `bundle.mcp` as
 *   needed; everything else is ready to serve.
 *
 * @example
 * ```ts
 * const bundle = createBuiltins(
 *   { fs, process, clock: () => new Date().toISOString() },
 *   { excludeFamilies: ["shell"] },
 * );
 * const digest = bundle.registry.digest();
 * ```
 */
export function createBuiltins(
  deps: ToolDeps,
  options: CreateBuiltinsOptions = {},
): BuiltinToolBundle {
  const warnings = validateToolDeps(deps);
  const registry = new ToolRegistryImpl();

  const allowed = new Set(options.families);
  const excluded = new Set(options.excludeFamilies ?? []);
  const familyEnabled = (family: string): boolean =>
    (allowed.size === 0 || allowed.has(family)) && !excluded.has(family);

  // Deterministic family order (see module doc). Each factory returns its
  // family's tools in stable member order; filtered-out families simply
  // contribute nothing.
  const tools: ToolDefinition<unknown, unknown>[] = [
    ...(familyEnabled("classify") ? createClassifyTools(deps) : []),
    ...(familyEnabled("explore") ? createExploreTools(deps) : []),
    ...(familyEnabled("fs") ? createFsTools(deps) : []),
    ...(familyEnabled("git") ? createGitTools(deps) : []),
    ...(familyEnabled("llm") ? createReasonTools(deps) : []),
    ...(familyEnabled("notes") ? createNotesTools(deps) : []),
    ...(familyEnabled("shell") ? createShellTools(deps) : []),
    ...(options.includeToolSearch === false ? [] : [createToolSearchTool(registry)]),
    ...(familyEnabled("web") ? createWebTools(deps) : []),
  ];

  const outcomes = registerAll(registry, tools);
  const builtinCount = registry.size();

  const manager = new McpToolManager(deps, registry);
  const mcp: BuiltinMcpSurface = {
    connect: (cfg) => manager.connect(cfg),
    connectAll: async (config) => {
      const results: McpConnectOutcome[] = [];
      for (const server of config.servers) {
        if (server.enabled === false) {
          results.push({
            ok: false,
            server: server.name,
            code: "server_disabled",
            message: `MCP server "${server.name}" is disabled in .co-work/mcp.json`,
          });
          continue;
        }
        results.push(await manager.connect(server));
      }
      return results;
    },
    disconnect: (serverName) => manager.disconnect(serverName),
    disconnectAll: () => manager.disconnectAll(),
    list: () =>
      manager.list().map(({ server, tools: toolCount }) => ({ server, tools: toolCount })),
  };

  return { registry, mcp, outcomes, builtinCount, warnings };
}

/** The names of every builtin tool, in registration order (docs/tests). */
export function builtinToolNames(): string[] {
  return [
    "classify.file",
    "classify.tree",
    "explore.query",
    "explore.tree",
    "fs.read",
    "fs.write",
    "fs.list",
    "fs.stat",
    "fs.patch",
    "fs.move",
    "git.status",
    "git.diff",
    "git.commit",
    "llm.reason",
    "notes.read",
    "notes.append",
    "todo.read",
    "shell.run",
    "shell.which",
    "tool.search",
    "web.search",
    "web.fetch",
  ];
}
