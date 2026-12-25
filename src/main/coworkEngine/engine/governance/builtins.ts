// Governance built-ins — consequence phrases, seeding, egress defaults.
/**
 * The glue-level built-ins of the governance module:
 *
 * - {@link consequencePhrase} — the human-language consequence table the
 *   permission prompt shows. Real phrases, per tool family, enriched with
 *   the actual path/command/url when available, and closed by a risk-tier
 *   sentence. A permission dialog that says "run tool shell.run" teaches
 *   users to click Allow without reading; this table is the countermeasure.
 * - {@link seedDefaultPolicies} — installs the seed policy pack
 *   (`policy/builtins.ts`) into the store, idempotently by name: existing
 *   policies (any version, any enabled state) are never overwritten.
 * - {@link defaultEgressConfig} — re-exported from `egress.ts` so the
 *   governance barrel exposes one place to find every default.
 */

import type { RiskLevel } from "../shared/plan";
import type { PolicyEngine } from "./policy/engine";

// ---------------------------------------------------------------------------
// Consequence phrases
// ---------------------------------------------------------------------------

/** The argument detail used to enrich consequence phrases. */
export interface ConsequenceDetail {
  /** Primary target path, when the tool takes one. */
  path?: string;
  /** Shell argv, when the tool takes one. */
  command?: string[];
  /** Target URL, when the tool takes one. */
  url?: string;
}

/** Risk-tier closing sentences (index by risk level). */
const RISK_SUFFIX: Record<RiskLevel, string> = {
  low: " This is low risk and easily reversible.",
  medium: " This changes state on your machine; checkpoints keep it recoverable.",
  high: " This is HIGH RISK and may be irreversible — review carefully before approving.",
};

/** Family-level phrase builders: family → (detail) → core sentence. */
const FAMILY_PHRASES: Record<string, (d: ConsequenceDetail) => string> = {
  fs: (d) => {
    if (d.path !== undefined) return `write files under "${d.path}"`;
    return "write files in your workspace";
  },
  shell: (d) => {
    if (d.command !== undefined && d.command.length > 0) {
      return `run the shell command \`${d.command.join(" ")}\` on your machine`;
    }
    return "run a shell command on your machine";
  },
  web: (d) => {
    if (d.url !== undefined) return `fetch the web page at ${d.url}`;
    return "make a web request";
  },
  git: (d) => {
    if (d.command !== undefined && d.command.length > 0) {
      return `run the git command \`${d.command.join(" ")}\``;
    }
    return "run a git command against your repository";
  },
  mcp: (d) => {
    if (d.path !== undefined) return `call the external MCP tool "${d.path}"`;
    return "call an external MCP server (third-party system)";
  },
  memory: () => "write to long-term workspace memory",
  skills: () => "modify the skill library",
  checkpoint: () => "snapshot or restore workspace state",
};

/**
 * The human consequence sentence for a permission prompt.
 *
 * Composition: tool-specific core phrase (enriched with the actual
 * path/command/url from the args) + risk-tier closing sentence. Unknown
 * families fall back to a generic-but-honest phrase that names the tool.
 *
 * @param tool - tool name (`fs.write`, `shell.run`, …)
 * @param risk - the tool's risk level
 * @param detail - optional args detail (path / command / url)
 * @returns one or two sentences for the PermissionQuestion
 * @example
 * ```ts
 * consequencePhrase("shell.run", "medium", { command: ["rm", "-rf", "build"] });
 * // "run the shell command `rm -rf build` on your machine. This changes
 * //  state on your machine; checkpoints keep it recoverable."
 * ```
 */
export function consequencePhrase(tool: string, risk: RiskLevel, detail: ConsequenceDetail = {}): string {
  const family = tool.split(".")[0] ?? "";
  const builder = FAMILY_PHRASES[family];
  const core = builder ? builder(detail) : `run the tool "${tool}"`;
  const suffix = RISK_SUFFIX[risk] ?? "";
  return `This step will ${core}.${suffix}`;
}

// ---------------------------------------------------------------------------
// Policy seeding
// ---------------------------------------------------------------------------

/** Result of {@link seedDefaultPolicies}. */
export interface SeedResult {
  /** Names of policies installed by this call. */
  seeded: string[];
  /** Names skipped because a policy with that name already exists. */
  skipped: string[];
}

/**
 * Install the seed policy pack into the store, idempotently by name.
 *
 * A policy name that exists in ANY state (enabled, disabled, higher version,
 * admin-edited) is skipped untouched — seeding never clobbers administrator
 * intent. Call it at workspace provisioning time and after policy-store
 * resets.
 *
 * @param engine - the policy engine (provides the records and validation)
 * @param workspaceRoot - workspace being provisioned
 * @returns what was seeded and what was left alone
 * @example
 * ```ts
 * const result = await seedDefaultPolicies(engine, "/home/me/proj");
 * result.seeded;  // ["workspace-confinement", "shell-allowlist", …] on first run
 * result.skipped; // [] — and on the second call, seeded is [] and skipped is full
 * ```
 */
export async function seedDefaultPolicies(engine: PolicyEngine, workspaceRoot: string): Promise<SeedResult> {
  const health = await engine.healthCheck();
  const existing = new Set(health.policies.map((p) => p.name));
  const seeded: string[] = [];
  const skipped: string[] = [];
  for (const record of engine.defaultPolicies(workspaceRoot)) {
    if (existing.has(record.name)) {
      skipped.push(record.name);
      continue;
    }
    await engine.upsert(record); // validates by parsing before persisting
    seeded.push(record.name);
  }
  return { seeded, skipped };
}

// ---------------------------------------------------------------------------
// Re-exports (single discovery point for governance defaults)
// ---------------------------------------------------------------------------

export { defaultEgressConfig, DEFAULT_EGRESS_HOSTS } from "./egress";
