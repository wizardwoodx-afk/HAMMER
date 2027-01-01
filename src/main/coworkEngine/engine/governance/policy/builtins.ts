// Policy DSL — the seed policy pack shipped with every workspace.
/**
 * Built-in policy sources (Spec §3.4: "policies are data, not code").
 *
 * These are REAL DSL documents — plain strings, version-controlled here,
 * diffable in review, and overridable per workspace. `seedDefaultPolicies`
 * (in `governance/builtins.ts`) installs them idempotently into the
 * `PolicyStore`; admins can then edit, bump versions, or disable them like
 * any other policy.
 *
 * The pack encodes Work's default security posture:
 *
 * 1. **Workspace confinement** — file mutations may never leave the run's
 *    workspace root (org-wide hard deny). This is the single most important
 *    guardrail for a desktop agent: blast radius = workspace.
 * 2. **Shell binary allowlist** — only the listed dev-tool binaries may run;
 *    `git` and `node` are additionally PRE-APPROVED (permit) because they are
 *    the backbone of ordinary development loops. Everything else consults
 *    the user via the no-match fallback.
 * 3. **Read-only permits** — pure-read tools are pre-approved org-wide so
 *    agents can explore without a prompt storm (the tools' `readOnly` flag
 *    already skips the prompt; these rules document the intent in policy and
 *    cover read-only-ish tools that are not flagged in the registry).
 * 4. **MCP governance** — external MCP tools always consult unless the
 *    principal carries the `mcp:write` scope, in which case a hard-deny rule
 *    does NOT fire and the consult rule stands; principals WITHOUT the scope
 *    are hard-denied (third-party surfaces are the least trusted).
 * 5. **High-risk consult** — any `high` risk tool call asks the human, even
 *    when a family-level permit matched elsewhere (deny/consult outrank
 *    permits only when they match — this rule matches on `risk`, so it acts
 *    as a blanket "ask for dangerous things").
 * 6. **Workspace scratchpad consult** — writes INSIDE the workspace consult
 *    with a named rule (nice rule ids in prompts) rather than the anonymous
 *    no-match fallback; the workspace-scoped document also demonstrates the
 *    `scope workspace "<root>"` syntax that gate-generated "allow always"
 *    rules use.
 *
 * Versioning note: sources are version 1; the engine treats a same-name
 * higher-version record as an override (workspace > org, then version).
 * Administrators override a seed by upserting the same NAME with version 2+
 * in their preferred scope — never by editing this file.
 */

import { escapeDslString } from "./lexer";

// ---------------------------------------------------------------------------
// 1. Workspace confinement (org scope — applies to every run)
// ---------------------------------------------------------------------------

/**
 * File-mutation confinement. Hard-denies every mutating fs tool whose target
 * escapes the workspace root. `fs.move` checks BOTH endpoints (`from` via
 * `path`, `to` via `args.to`) so a move cannot smuggle a file out through
 * its destination.
 */
export const WORKSPACE_CONFINEMENT_SOURCE = `// Work seed policy: file mutations are confined to the workspace root.
// Overridden by upserting the same name with a higher version.
policy workspace-confinement version 1 scope org
{
  // Primary targets must stay inside the run's workspace.
  forbid (tool == "fs.write") when path outside workspace;
  forbid (tool == "fs.patch") when path outside workspace;
  forbid (tool == "fs.remove") when path outside workspace;
  forbid (tool == "fs.move") when path outside workspace;
  // A move also needs its destination confined.
  forbid (tool == "fs.move") when args.to outside workspace;
  // Directory creation follows the same rule.
  forbid (tool == "fs.mkdir") when path outside workspace;
}`;

// ---------------------------------------------------------------------------
// 2. Shell binary allowlist (org scope)
// ---------------------------------------------------------------------------

/**
 * Shell governance. Any `shell.*` call whose invoked binary is not on the
 * dev-tools allowlist is hard-denied. NOTHING on the allowlist is
 * pre-approved: `node`/`git` invocations consult the user like every other
 * shell call, because a blanket permit keyed on the word "node"/"git"
 * anywhere in the command (`node -e "<anything>"`) would auto-approve
 * arbitrary code execution with zero human review — the highest-blast-
 * radius capability the engine exposes must never be substring-approved.
 */
export const SHELL_ALLOWLIST_SOURCE = `// Work seed policy: only known dev binaries may run; all shell consults.
policy shell-allowlist version 1 scope org
{
  // The invoked binary (command[0]) must be on the allowlist.
  forbid (tool matches "shell\\\\.*") when command not in [ "node", "bun", "npm", "npx", "git", "ls", "cat", "mkdir", "rg", "grep", "sed", "awk", "python3", "pytest", "tsc", "eslint" ];
}`;

// ---------------------------------------------------------------------------
// 3. Read-only permits (org scope)
// ---------------------------------------------------------------------------

/**
 * Read-side pre-approval. Read-only families are permitted org-wide so
 * agents can explore (files, git state, web search, codebase queries, model
 * reasoning) without permission prompts. The tool registry's `readOnly` flag
 * already routes these through the fast path; these rules keep the posture
 * explicit in policy and cover read-only tools that are not flagged.
 */
export const READONLY_PERMITS_SOURCE = `// Work seed policy: read-only tools are pre-approved org-wide.
policy readonly-permits version 1 scope org
{
  permit (tool == "fs.read");
  permit (tool == "fs.list");
  permit (tool == "fs.stat");
  permit (tool == "git.status");
  permit (tool == "git.diff");
  permit (tool == "git.log");
  permit (tool == "web.search");
  permit (tool == "web.fetch");
  permit (tool == "explore.query");
  permit (tool == "llm.reason");
}`;

// ---------------------------------------------------------------------------
// 4. MCP governance (org scope)
// ---------------------------------------------------------------------------

/**
 * Third-party MCP surface. Every `mcp.*` call consults the user by default.
 * Principals WITHOUT the `mcp:write` scope are hard-denied instead — the
 * forbid rule wins by precedence whenever it matches, so the consult only
 * survives for scoped principals. Orgs that trust a specific server add
 * their own workspace-scoped permit rules.
 */
export const MCP_GOVERNANCE_SOURCE = `// Work seed policy: MCP tools consult; unscoped principals are denied.
policy mcp-governance version 1 scope org
{
  // Scoped principals still get the just-in-time prompt…
  consult (tool matches "mcp\\\\.*");
  // …but anyone without the mcp:write scope is hard-denied outright.
  forbid (tool matches "mcp\\\\.*") when principal.scope != "mcp:write";
}`;

// ---------------------------------------------------------------------------
// 5. High-risk consult (org scope)
// ---------------------------------------------------------------------------

/**
 * Risk backstop. Any high-risk call consults the human even when some other
 * policy permitted the tool — "ask for dangerous things" is a posture, not a
 * per-tool decision. (Permit and consult can both match; permit wins over
 * consult by precedence — so a workspace admin can still pre-approve a
 * specific high-risk tool with an explicit rule; this default only covers
 * the cases nothing else speaks to… and, more importantly, gives the
 * permission question a stable rule id to display.)
 */
export const HIGH_RISK_CONSULT_SOURCE = `// Work seed policy: high-risk calls ask the human.
policy high-risk-consult version 1 scope org
{
  consult (risk == high);
}`;

// ---------------------------------------------------------------------------
// 6. Workspace scratchpad consult (workspace scope — template)
// ---------------------------------------------------------------------------

/**
 * Workspace-scoped sample. File mutations INSIDE the workspace consult with
 * a named rule (the prompt shows `workspace-scratchpad#0` instead of an
 * anonymous fallback), which keeps the trust ratchet legible in the UI. The
 * root is substituted per workspace by {@link defaultPolicySources} and
 * escaped with {@link escapeDslString} so the generated header always
 * re-parses.
 */
export function workspaceScratchpadSource(workspaceRoot: string): string {
  return `// Work seed policy: in-workspace mutations consult with a named rule.
policy workspace-scratchpad version 1 scope workspace ${escapeDslString(workspaceRoot)}
{
  consult (tool == "fs.write") when path inside workspace;
  consult (tool == "fs.patch") when path inside workspace;
  consult (tool == "fs.move") when path inside workspace;
}`;
}

// ---------------------------------------------------------------------------
// The pack
// ---------------------------------------------------------------------------

/** One seed policy: name, scope, DSL source, and a human description. */
export interface SeedPolicy {
  /** Policy name — unique; used for idempotent seeding and overrides. */
  name: string;
  /** Document version (seeds are always 1). */
  version: number;
  scope: "org" | "workspace";
  /** Workspace root for workspace-scoped seeds, else null. */
  workspaceRoot: string | null;
  /** Full DSL source. */
  source: string;
  /** One-line human description for the policy management UI. */
  description: string;
}

/**
 * The default seed pack for a workspace.
 *
 * @param workspaceRoot - absolute path of the workspace being provisioned;
 *   used by the workspace-scoped seed policy (and ignored by org-scoped ones)
 * @returns the seed policies in application order (org first, then workspace)
 */
export function defaultPolicySources(workspaceRoot: string): SeedPolicy[] {
  return [
    {
      name: "workspace-confinement",
      version: 1,
      scope: "org",
      workspaceRoot: null,
      source: WORKSPACE_CONFINEMENT_SOURCE,
      description: "Hard-denies file mutations outside the workspace root (both move endpoints checked).",
    },
    {
      name: "shell-allowlist",
      version: 1,
      scope: "org",
      workspaceRoot: null,
      source: SHELL_ALLOWLIST_SOURCE,
      description: "Only allowlisted dev binaries may run; git and node are pre-approved.",
    },
    {
      name: "readonly-permits",
      version: 1,
      scope: "org",
      workspaceRoot: null,
      source: READONLY_PERMITS_SOURCE,
      description: "Read-only tools (fs/git reads, web search/fetch, explore, llm.reason) are pre-approved.",
    },
    {
      name: "mcp-governance",
      version: 1,
      scope: "org",
      workspaceRoot: null,
      source: MCP_GOVERNANCE_SOURCE,
      description: "MCP tools consult; principals without the mcp:write scope are denied.",
    },
    {
      name: "high-risk-consult",
      version: 1,
      scope: "org",
      workspaceRoot: null,
      source: HIGH_RISK_CONSULT_SOURCE,
      description: "High-risk tool calls always consult the human.",
    },
    {
      name: "workspace-scratchpad",
      version: 1,
      scope: "workspace",
      workspaceRoot,
      source: workspaceScratchpadSource(workspaceRoot),
      description: "In-workspace file mutations consult with a named rule (workspace-scoped sample).",
    },
  ];
}
