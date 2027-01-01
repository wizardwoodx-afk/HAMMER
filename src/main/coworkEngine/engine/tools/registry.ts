/**
 * The concrete tool registry (Spec §3.2 / F2).
 *
 * Implements the {@link ToolRegistry} port from `shared/tool.ts`:
 * version-aware registration, exact-or-compatible version lookup for plan
 * validation, compact digests for the planner prompt, and dynamic search
 * over the catalog (the harness "dynamic registry" pattern — the model
 * searches by task and only matching schemas enter the turn).
 *
 * Determinism rules (CONVENTIONS §4):
 * - `list()`, `digest()` and `toPromptBlock` iterate in NAME order;
 * - `search()` ties break by name, never by insertion order;
 * - arg shapes are derived from zod on demand and memoized in a WeakMap,
 *   so identical schemas always render identical digests.
 */

import { z } from "zod";
import { tokenize } from "../shared/embeddings";
import type {
  RegisterOutcome,
  ToolDefinition,
  ToolDigestEntry,
  ToolRegistry,
} from "../shared/tool";
import { asTool } from "../shared/tool";
import { ValidationError } from "../shared/errors";
import { oneLineDigest } from "../shared/text";
import {
  argShapeToJsonSchema,
  exampleInvocation,
  formatExampleInvocation,
  summarizeArgShape,
  zodToArgShape,
} from "./argShape";
import type { ArgShape } from "./argShape";
import { compareSemver, compatibleVersion, parseSemver } from "./semver";

// ---------------------------------------------------------------------------
// Name validation
// ---------------------------------------------------------------------------

/**
 * Tool names are `family.action` (CONVENTIONS §3): lowercase family, one or
 * more dot-separated action segments which may carry camelCase (MCP tool
 * names arrive from the wild) and `-`/`_`. Length-capped so `mcp.` prefixes
 * plus long server tool names cannot produce unbounded prompt lines.
 */
const TOOL_NAME_RE = /^[a-z][a-z0-9_-]*(\.[a-zA-Z0-9][a-zA-Z0-9_-]*)+$/;
const MAX_TOOL_NAME_LENGTH = 96;

/** Validate a tool name; throws for programmer errors (bad definitions). */
function assertValidToolName(name: string): void {
  if (typeof name !== "string" || name.length === 0) {
    throw new ValidationError("tools.invalid_name", "Tool name must be a non-empty string", { name });
  }
  if (name.length > MAX_TOOL_NAME_LENGTH) {
    throw new ValidationError(
      "tools.invalid_name",
      `Tool name exceeds ${MAX_TOOL_NAME_LENGTH} characters: "${name.slice(0, 32)}…"`,
      { name },
    );
  }
  if (!TOOL_NAME_RE.test(name)) {
    throw new ValidationError(
      "tools.invalid_name",
      `Tool name "${name}" must be family.action (lowercase family, e.g. "fs.read", "mcp.github.create_issue")`,
      { name },
    );
  }
}

// ---------------------------------------------------------------------------
// Arg-shape memoization
// ---------------------------------------------------------------------------

const shapeCache = new WeakMap<object, ArgShape>();

/** Derive (and memoize) the arg shape of a tool's zod schema. */
function shapeOf(tool: ToolDefinition<unknown, unknown>): ArgShape {
  const cached = shapeCache.get(tool.schema as object);
  if (cached) return cached;
  const shape = zodToArgShape(tool.schema);
  shapeCache.set(tool.schema as object, shape);
  return shape;
}

// ---------------------------------------------------------------------------
// Registry change events (observability)
// ---------------------------------------------------------------------------

/** A catalog mutation, surfaced through {@link ToolRegistryImpl.onChange}. */
export interface RegistryChange {
  kind: "registered" | "replaced" | "unregistered";
  name: string;
  version: string;
  /** For `replaced`: the version that was superseded. */
  previous?: string;
}

// ---------------------------------------------------------------------------
// Registry implementation
// ---------------------------------------------------------------------------

/**
 * The in-memory registry. One instance per engine composition; safe to
 * share across runs (tools are stateless over {@link ToolDeps}).
 *
 * Version policy on duplicate names (Spec §3.2 "Versioning"):
 * - new tool, no clash → `registered`;
 * - same name with a STRICTLY HIGHER version → `replaced` (hot upgrade —
 *   MCP servers reconnecting, skills re-registering);
 * - same or lower version → `rejected` with a reason — silently swapping
 *   an equal version would change behavior under a plan that pinned it,
 *   and downgrades are never automatic.
 */
export class ToolRegistryImpl implements ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition<unknown, unknown>>();
  /**
   * Version history per tool name (spec §3.2: "the registry keeps a version
   * map"). The NEWEST version is the active one in `tools`; older versions
   * stay here so `getVersion` can serve exact pins against superseded
   * contracts (a plan pinned `1.2.0` keeps executing against `1.2.0` even
   * after `1.3.0` registers — until a major bump retires it).
   */
  private readonly history = new Map<string, ToolDefinition<unknown, unknown>[]>();
  /** Optional change listeners (observability wiring; never throws into callers). */
  private readonly listeners: Array<(change: RegistryChange) => void> = [];

  /** Observe registrations/unregistrations (e.g. for tool.catalog_changed events). */
  onChange(listener: (change: RegistryChange) => void): void {
    this.listeners.push(listener);
  }

  private emit(change: RegistryChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch {
        // Listeners must never break the registry; the sink logs its own errors.
      }
    }
  }

  /** Register a tool; see class doc for the duplicate-version policy. */
  register(tool: ToolDefinition<unknown, unknown>): RegisterOutcome {
    assertValidToolName(tool.name);
    if (!parseSemver(tool.version)) {
      throw new ValidationError(
        "tools.invalid_version",
        `Tool "${tool.name}" has invalid semver "${tool.version}"`,
        { name: tool.name, version: tool.version },
      );
    }
    if (typeof tool.execute !== "function") {
      throw new ValidationError(
        "tools.invalid_definition",
        `Tool "${tool.name}" is missing its execute handler`,
        { name: tool.name },
      );
    }

    const existing = this.tools.get(tool.name);
    if (!existing) {
      this.tools.set(tool.name, tool);
      this.history.set(tool.name, [tool]);
      this.emit({ kind: "registered", name: tool.name, version: tool.version });
      return { kind: "registered", previous: null };
    }

    const cmp = compareSemver(tool.version, existing.version);
    if (cmp > 0) {
      const retiredMajor = parseSemver(existing.version)?.major;
      const newMajor = parseSemver(tool.version)?.major;
      const list = this.history.get(tool.name) ?? [];
      if (retiredMajor !== undefined && newMajor !== undefined && retiredMajor !== newMajor) {
        // Major bump retires older versions of the contract: plans pinned to
        // the old major must fail validation loudly instead of silently
        // executing against an incompatible schema (spec §3.2 versioning).
        this.history.set(tool.name, [tool]);
      } else {
        list.push(tool);
        this.history.set(tool.name, list);
      }
      this.tools.set(tool.name, tool);
      this.emit({ kind: "replaced", name: tool.name, version: tool.version, previous: existing.version });
      return { kind: "replaced", previous: { name: existing.name, version: existing.version } };
    }
    if (cmp === 0) {
      return {
        kind: "rejected",
        reason: `tool ${tool.name}@${tool.version} already registered at the same version; bump the version to replace it`,
      };
    }
    return {
      kind: "rejected",
      reason: `tool ${tool.name}@${tool.version} is older than the registered ${existing.version}; downgrades are rejected`,
    };
  }

  /** Remove a tool by exact name (its history goes with it); returns whether anything was removed. */
  unregister(name: string): boolean {
    const removed = this.tools.delete(name);
    this.history.delete(name);
    if (removed) this.emit({ kind: "unregistered", name, version: "" });
    return removed;
  }

  /** Remove every tool whose name starts with `prefix` (e.g. `mcp.github.`); returns the count. */
  unregisterPrefix(prefix: string): number {
    const victims: string[] = [];
    for (const name of this.tools.keys()) {
      if (name.startsWith(prefix)) victims.push(name);
    }
    for (const name of victims) this.unregister(name);
    return victims.length;
  }

  /** Exact-name lookup of the registered (newest) version. */
  get(name: string): ToolDefinition<unknown, unknown> | undefined {
    return this.tools.get(name);
  }

  /** All versions ever registered under a name (newest last), for validation UIs. */
  versions(name: string): string[] {
    return (this.history.get(name) ?? []).map((t) => t.version);
  }

  /**
   * Version-pinned lookup for plan validation: `version` may be an exact
   * pin, a range (`^1.2.0`, `~1.2`, `>=1.0.0`, `*`) or a bare version —
   * resolved by {@link compatibleVersion} semantics (exact, range, or
   * same-major-and-not-older) against the ACTIVE version first, then the
   * retained history (older versions of the same major stay servable;
   * retired majors return undefined so the planner surfaces the drift).
   */
  getVersion(name: string, version: string): ToolDefinition<unknown, unknown> | undefined {
    const active = this.tools.get(name);
    if (!active) return undefined;
    const want = version.trim();
    if (want === "" || want === "*") return active;
    if (compatibleVersion(want, active.version)) return active;
    const older = this.history.get(name) ?? [];
    for (let i = older.length - 1; i >= 0; i--) {
      const candidate = older[i]!;
      if (candidate.version === want) return candidate;
    }
    return undefined;
  }

  /** All tools in deterministic name order. */
  list(): ToolDefinition<unknown, unknown>[] {
    return [...this.tools.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /**
   * Compact digest for planner prompts (Spec §3.2). Entries are ordered by
   * name; optionally narrowed to one family and/or read-only tools (the
   * observation-hygiene masking mode from Spec §3.3).
   */
  digest(filter?: { family?: string; readOnlyOnly?: boolean }): ToolDigestEntry[] {
    return this.list()
      .filter((tool) => filter?.family === undefined || familyOf(tool.name) === filter.family)
      .filter((tool) => filter?.readOnlyOnly !== true || tool.readOnly)
      .map((tool) => this.entryOf(tool));
  }

  /**
   * Dynamic catalog search (the harness pattern): rank tools by query
   * affinity. Score per query token:
   * - `+3` when the token equals the tool's FAMILY (`fs`, `web`, `mcp.…`);
   * - `+2` for each NAME token it matches (`read` in `fs.read`);
   * - `+1` when the token appears in the DESCRIPTION keywords.
   * Tokens come from the shared deterministic tokenizer (camelCase split,
   * stop words dropped) — never from raw substring matching, so `fsread`
   * still finds `fs.read`.
   */
  search(query: string, limit = 8): ToolDigestEntry[] {
    const queryTokens = tokenize(query.replace(/[.]/g, " "));
    if (queryTokens.length === 0) {
      return this.digest().slice(0, Math.max(0, limit));
    }
    const scored: Array<{ tool: ToolDefinition<unknown, unknown>; score: number }> = [];
    for (const tool of this.tools.values()) {
      const family = familyOf(tool.name);
      const nameTokens = new Set(tokenize(tool.name.replace(/[.]/g, " ")));
      const descTokens = new Set(tokenize(`${tool.description} ${tool.resultDoc}`));
      let score = 0;
      for (const token of queryTokens) {
        if (token === family) score += 3;
        if (nameTokens.has(token)) score += 2;
        if (descTokens.has(token)) score += 1;
      }
      if (score > 0) scored.push({ tool, score });
    }
    scored.sort((a, b) =>
      b.score - a.score || (a.tool.name < b.tool.name ? -1 : a.tool.name > b.tool.name ? 1 : 0),
    );
    return scored.slice(0, Math.max(0, limit)).map(({ tool }) => this.entryOf(tool));
  }

  /** Families present in the catalog, sorted — drives the `tool.search` mode. */
  families(): string[] {
    const fams = new Set<string>();
    for (const name of this.tools.keys()) fams.add(familyOf(name));
    return [...fams].sort();
  }

  /** Number of registered tools. */
  size(): number {
    return this.tools.size;
  }

  /** Build the digest entry for one tool (shape memoized via WeakMap). */
  private entryOf(tool: ToolDefinition<unknown, unknown>): ToolDigestEntry {
    const shape = shapeOf(tool);
    return {
      name: tool.name,
      version: tool.version,
      description: tool.description,
      resultDoc: tool.resultDoc,
      riskLevel: tool.riskLevel,
      readOnly: tool.readOnly,
      argShape: shape as unknown as Record<string, unknown>,
    };
  }

  /** The arg shape for a tool (exposed for tests and the prompt block). */
  argShapeOf(tool: ToolDefinition<unknown, unknown>): ArgShape {
    return shapeOf(tool);
  }

  /** The example invocation for a tool (used by `toPromptBlock`). */
  exampleOf(tool: ToolDefinition<unknown, unknown>): { tool: string; args: Record<string, unknown> } {
    return exampleInvocation(tool.name, shapeOf(tool));
  }

  /**
   * Provider-facing JSON Schema for one tool — the concrete derivation
   * behind `ToolDefinition.jsonSchemaHint` ("derived from zod when
   * absent"). Uses the tool's own hint when it declares one (escape hatch
   * for hand-tuned provider quirks), otherwise projects the derived arg
   * shape. Deterministic: same tool → same schema bytes.
   */
  jsonSchemaOf(tool: ToolDefinition<unknown, unknown>): Record<string, unknown> {
    if (tool.jsonSchemaHint !== undefined) return tool.jsonSchemaHint;
    return argShapeToJsonSchema(shapeOf(tool), {
      title: tool.name,
      description: tool.description.split("\n")[0] ?? "",
    });
  }
}

/** Extract the family prefix (`fs.read` → `fs`, `mcp.github.x` → `mcp`). */
export function familyOf(name: string): string {
  const dot = name.indexOf(".");
  return dot <= 0 ? name : name.slice(0, dot);
}

// ---------------------------------------------------------------------------
// Registration helper
// ---------------------------------------------------------------------------

/**
 * Register a batch of concrete tools, widening each through `asTool`.
 * Returns per-tool outcomes in input order — the composition layer logs
 * rejections instead of failing the whole batch (a bad MCP wrapper must
 * not take the builtin catalog down with it).
 *
 * @example
 * ```ts
 * const outcomes = registerAll(registry, createFsTools(deps));
 * for (const o of outcomes) if (o.kind === "rejected") log.warn("tool rejected", o);
 * ```
 */
export function registerAll(
  registry: ToolRegistry,
  tools: Array<ToolDefinition<never, never> | ToolDefinition<unknown, unknown>>,
): RegisterOutcome[] {
  return tools.map((tool) => registry.register(asTool(tool)));
}

// ---------------------------------------------------------------------------
// Prompt block
// ---------------------------------------------------------------------------

/**
 * Render a compact, markdown-ish digest block for the system prompt
 * (Spec §3.2/§3.3 — the tool section of the prompt layout).
 *
 * Format (one entry per tool, deterministic order by name):
 *
 * ```text
 * ## Tools (6)
 * - fs.read v1.0.0 · low risk · read-only
 *   Reads a workspace file …
 *   args: path:string*, maxBytes:number, offsetLine:number, maxLines:number
 *   example: fs.read({ path: "src/example.ts" })
 *   returns: {content, bytes, truncated, path}
 * ```
 *
 * Descriptions are written FOR THE MODEL (ACI, Spec §3.2) so they are
 * included nearly in full; `resultDoc` is clipped to one line to keep the
 * block compact. The block is byte-stable for a given registry state —
 * safe for the prompt cache prefix.
 *
 * @param tools - Tools to render (any order; output is sorted by name).
 * @param options - `maxDescriptionChars` (default 400) and `header`
 *   (default `"## Tools"`).
 */
export function toPromptBlock(
  tools: readonly ToolDefinition<unknown, unknown>[],
  options?: { maxDescriptionChars?: number; header?: string },
): string {
  const maxDescriptionChars = options?.maxDescriptionChars ?? 400;
  const header = options?.header ?? "## Tools";
  const sorted = [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (sorted.length === 0) return `${header} (0)\n(none registered)\n`;

  const lines: string[] = [`${header} (${sorted.length})`];
  for (const tool of sorted) {
    const shape = shapeOf(tool);
    const badges = [
      `v${tool.version}`,
      `${tool.riskLevel} risk`,
      tool.readOnly ? "read-only" : "writes",
    ].join(" · ");
    lines.push(`- ${tool.name} — ${badges}`);
    lines.push(`  ${oneLineDigest(tool.description.replace(/\s+/g, " "), maxDescriptionChars)}`);
    const argsSummary = summarizeArgShape(shape);
    if (argsSummary) lines.push(`  args: ${argsSummary}`);
    lines.push(`  example: ${formatExampleInvocation(tool.name, shape)}`);
    lines.push(`  returns: ${oneLineDigest(tool.resultDoc.replace(/\s+/g, " "), 200)}`);
  }
  return lines.join("\n") + "\n";
}

/**
 * Render the SHORT catalog index used by the dynamic `tool.search` mode:
 * one line per tool (`fs.read — Reads a workspace file…`), so the model can
 * pick families to expand without paying full-schema cost up front.
 */
export function toCatalogIndex(tools: readonly ToolDefinition<unknown, unknown>[]): string {
  const sorted = [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (sorted.length === 0) return "(no tools registered)";
  return sorted
    .map((tool) => `- ${tool.name} (${tool.readOnly ? "read-only" : "writes"}) — ${oneLineDigest(tool.description, 160)}`)
    .join("\n");
}

/**
 * Observation-hygiene MASKING (Spec §3.3: "the model sees the tools it may
 * use now, not everything"): filter a tool list down to read-only tools —
 * used by the context engine when a run/step is in a read-only mode
 * (replay guard, user-set safe mode, post-approval verification phase).
 *
 * Masking happens on the PROMPT surface only — the registry itself keeps
 * the full catalog registered so the permission gate can still evaluate
 * (and deny) writes that arrive by mistake.
 */
export function maskToReadOnly(tools: readonly ToolDefinition<unknown, unknown>[]): ToolDefinition<unknown, unknown>[] {
  return tools.filter((tool) => tool.readOnly);
}

/**
 * Render the masked (read-only) prompt block with an explicit header so the
 * model KNOWS why write tools are absent and asks instead of improvising
 * (e.g. "write tools are masked in replay mode").
 */
export function toReadOnlyPromptBlock(
  tools: readonly ToolDefinition<unknown, unknown>[],
  reason: string,
): string {
  const masked = maskToReadOnly(tools);
  const header = `## Tools (read-only mode — ${oneLineDigest(reason, 120)})`;
  return toPromptBlock(masked, { header });
}

/** Convenience: digest entries grouped per family, families sorted. */
export function digestByFamily(
  registry: ToolRegistry,
): Array<{ family: string; entries: ToolDigestEntry[] }> {
  return registry.families().map((family) => ({
    family,
    entries: registry.digest({ family }),
  }));
}

/**
 * Build a `tool.search`-style capability: a ToolDefinition that lets the
 * MODEL query the registry itself when the catalog is too large to inline
 * (Spec §3.2 static/dynamic modes). The search tool is read-only, low
 * risk, and deterministic — same query, same results.
 */
export function createToolSearchTool(registry: ToolRegistry): ToolDefinition<unknown, unknown> {
  return asTool({
    name: "tool.search",
    version: "1.0.0",
    description: [
      "Searches the tool catalog by task keywords and returns the matching tool digests",
      "(name, version, args, example, result shape) so you can decide which tool to",
      "call next. Use it when the inlined tool list above does not obviously cover",
      "your task — especially for `mcp.*` servers with many tools. Do NOT use it to",
      "re-read tools already shown in full; the inline list is authoritative.",
      "Example: {\"query\": \"create github issue\", \"limit\": 5}",
    ].join(" "),
    resultDoc:
      "{query, hits: [{name, version, description, resultDoc, riskLevel, readOnly, argShape}]} — the ranked matching tools, best first",
    riskLevel: "low",
    readOnly: true,
    schema: ToolSearchArgsSchema,
    execute: async (args: ToolSearchArgs) => {
      const hits = registry.search(args.query, args.limit);
      return {
        ok: true,
        result: { query: args.query, hits },
        meta: { toolCount: registry.size(), families: registry.families() },
      };
    },
  });
}

const ToolSearchArgsSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(200)
    .describe("Task keywords, e.g. 'create github issue' or 'read file range'"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(25)
    .default(8)
    .describe("Maximum number of tools to return (1-25, default 8)"),
});
type ToolSearchArgs = z.infer<typeof ToolSearchArgsSchema>;
