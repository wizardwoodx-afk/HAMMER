// Policy DSL — the engine: store loading, parse caching, multi-policy evaluation.
/**
 * The policy engine: loads policy records from the {@link PolicyStore},
 * parses them (with a content-hash cache — sources re-parse only when they
 * change), and evaluates them as one coherent ruleset against a call input.
 *
 * ## Scope and precedence rules
 *
 * - Only ENABLED policies apply. A workspace-scoped policy applies to a run
 *   only when its `workspaceRoot` normalizes equal to the run's root;
 *   org-scoped policies apply to every run.
 * - When several applicable records share a NAME, exactly one wins:
 *   workspace scope beats org scope, then the highest version, then the most
 *   recent `updatedAt`, then the greatest id (fully deterministic even with
 *   arbitrary store ordering). This is how an org ships a default and a
 *   workspace overrides it — same name, higher version in workspace scope.
 * - Evaluation order: org policies first, then workspace policies, each group
 *   sorted by name. The order matters only for WHICH ruleId is reported; the
 *   forbid > permit > consult precedence makes outcomes order-insensitive.
 *
 * ## Caching
 *
 * Parsed documents (and parse errors) are cached by a content fingerprint of
 * the source text. `evaluate` re-LISTS the store on every call (listing is
 * cheap and keeps external edits visible) but re-PARSES nothing until a
 * source actually changes.
 *
 * ## Failure posture
 *
 * A record whose source fails to parse is treated as DISABLED for
 * evaluation (with the failure visible in {@link PolicyEngine.healthCheck})
 * — a corrupt policy must not brick every gate call. Conversely,
 * {@link PolicyEngine.upsert} validates BEFORE persisting, so policies that
 * enter through the engine are always parseable.
 */

import { contentFingerprint } from "../../shared/json";
import type { HostTime } from "../../host/types";
import type { PolicyRecordData, PolicyStore } from "../../storage/ports";
import type { PolicyVerdict } from "../types";
import { parsePolicy } from "./parser";
import { evaluatePolicy, normalizePath, type PolicyEvalResult, type PolicyInput } from "./evaluator";
import { defaultPolicySources, type SeedPolicy } from "./builtins";
import { PolicyError } from "../../shared/errors";
import type { PolicyDoc } from "./ast";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Dependencies for the policy engine. */
export interface PolicyEngineDeps {
  /** Policy persistence (org + workspace records). */
  store: PolicyStore;
  /** Injected clock for record timestamps and evaluation durations. */
  time: HostTime;
}

/** Aggregate evaluation outcome across all applicable policies. */
export interface PolicyEvaluation {
  /** Final verdict (forbid > permit > consult across the whole ruleset). */
  decision: PolicyVerdict;
  /** Rule id of the winning rule, when any matched (`<policy>#<index>`). */
  ruleId?: string;
  /** Names of every applicable policy, in evaluation order. */
  policiesApplied: string[];
  /** Matched rules across all policies, as `<effect>@<ruleId>` in order. */
  matchedEffects: string[];
  /** Non-fatal warnings (bad regexes, odd `has` usage) from all policies. */
  warnings: string[];
  /** Wall time spent, from the injected monotonic clock. */
  durationMs: number;
}

/** Health entry for one stored policy record. */
export interface PolicyHealthEntry {
  id: string;
  name: string;
  version: number;
  scope: PolicyRecordData["scope"];
  workspaceRoot: string | null;
  enabled: boolean;
  /** Whether the source parses. */
  parseOk: boolean;
  /** Number of rules (0 when parse failed). */
  ruleCount: number;
  /** Parse failure details, when `parseOk` is false. */
  error?: { message: string; line?: number; col?: number };
}

/** Result of {@link PolicyEngine.healthCheck}. */
export interface PolicyHealthReport {
  /** True when every stored policy parses (disabled records included). */
  healthy: boolean;
  policies: PolicyHealthEntry[];
  /** Human-readable summary for the Security view. */
  report: string;
}

/** Cache entry: a parsed document or a captured parse error. */
type CacheEntry = { ok: true; doc: PolicyDoc } | { ok: false; error: PolicyError };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Rank a record for same-name precedence (higher wins).
 *
 * @param record - stored policy record
 * @returns a comparable rank tuple
 */
function precedenceRank(record: PolicyRecordData): [number, number, number, string] {
  return [
    record.scope === "workspace" ? 1 : 0,
    record.version,
    Date.parse(record.updatedAt || "0") || 0,
    record.id,
  ];
}

/**
 * Compare two rank tuples lexicographically.
 *
 * @param a - first rank
 * @param b - second rank
 * @returns positive when `a` outranks `b`
 */
function outranks(a: [number, number, number, string], b: [number, number, number, string]): boolean {
  for (let i = 0; i < a.length; i++) {
    const av = a[i]!;
    const bv = b[i]!;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

/**
 * Loads, caches, and evaluates the policy ruleset.
 *
 * One instance per engine composition; safe for concurrent `evaluate` calls
 * (all state is either immutable or cache-only).
 */
export class PolicyEngine {
  private readonly store: PolicyStore;
  private readonly time: HostTime;
  /** Parse cache keyed by source content fingerprint. */
  private readonly cache = new Map<string, CacheEntry>();

  constructor(deps: PolicyEngineDeps) {
    this.store = deps.store;
    this.time = deps.time;
  }

  // -- parsing / caching ------------------------------------------------------

  /**
   * Parse a source with caching. Never throws — failures are captured as
   * cache entries so evaluation can skip broken policies cheaply.
   *
   * @param source - policy DSL source
   * @returns cache entry (document or error)
   */
  private parseCached(source: string): CacheEntry {
    const key = contentFingerprint(source);
    const cached = this.cache.get(key);
    if (cached) return cached;
    let entry: CacheEntry;
    try {
      entry = { ok: true, doc: parsePolicy(source) };
    } catch (e) {
      entry = { ok: false, error: e instanceof PolicyError ? e : new PolicyError("policy.parse", String(e)) };
    }
    this.cache.set(key, entry);
    return entry;
  }

  /** Drop the parse cache (tests / hot-reload nudges). */
  invalidateCache(): void {
    this.cache.clear();
  }

  // -- loading ------------------------------------------------------------------

  /**
   * Load and select the applicable policies for a run.
   *
   * @param input - the call input (its `workspaceRoot` scopes the ruleset)
   * @returns the winning record per policy name, in evaluation order
   *   (org first, then workspace, each sorted by name)
   */
  private async loadApplicable(input: PolicyInput): Promise<Array<{ record: PolicyRecordData; doc: PolicyDoc }>> {
    const records = await this.store.list({ enabledOnly: true });
    const root = normalizePath(input.workspaceRoot);

    const byName = new Map<string, { record: PolicyRecordData; rank: [number, number, number, string] }>();
    for (const record of records) {
      if (record.scope === "workspace") {
        if (!record.workspaceRoot) continue;
        if (normalizePath(record.workspaceRoot) !== root) continue;
      }
      const rank = precedenceRank(record);
      const existing = byName.get(record.name);
      if (!existing || outranks(rank, existing.rank)) {
        byName.set(record.name, { record, rank });
      }
    }

    const applicable: Array<{ record: PolicyRecordData; doc: PolicyDoc }> = [];
    for (const { record } of byName.values()) {
      const parsed = this.parseCached(record.source);
      if (!parsed.ok) continue; // broken policy ⇒ disabled (see healthCheck)
      if (parsed.doc.name !== record.name) {
        // The record name and the header name disagree — treat as broken so
        // rule ids (which use the header name) stay trustworthy.
        this.cache.set(contentFingerprint(record.source), {
          ok: false,
          error: new PolicyError(
            "policy.parse",
            `record name "${record.name}" does not match header name "${parsed.doc.name}"`,
          ),
        });
        continue;
      }
      applicable.push({ record, doc: parsed.doc });
    }

    // Org before workspace, then by name — deterministic regardless of
    // storage order (see module docs).
    applicable.sort((a, b) => {
      const scopeDiff =
        (a.record.scope === "workspace" ? 1 : 0) - (b.record.scope === "workspace" ? 1 : 0);
      if (scopeDiff !== 0) return scopeDiff;
      return a.doc.name < b.doc.name ? -1 : a.doc.name > b.doc.name ? 1 : 0;
    });
    return applicable;
  }

  // -- evaluation -----------------------------------------------------------------

  /**
   * Evaluate the applicable ruleset against a call input.
   *
   * All policies evaluate; the aggregate verdict applies forbid >
   * permit > consult precedence across the whole matched set, exactly like a
   * single document (see `evaluator.ts`). The first winning rule across the
   * ordered policy list is reported.
   *
   * @param input - the call input
   * @returns the aggregate evaluation
   * @example
   * ```ts
   * const verdict = await engine.evaluate(
   *   policyInputFor({ tool: "fs.write", risk: "medium", args: { path: "/etc/hosts" },
   *                    workspaceRoot: "/home/me/proj", principal }),
   * );
   * verdict.decision; // "deny" — workspace-confinement forbid rule
   * ```
   */
  async evaluate(input: PolicyInput): Promise<PolicyEvaluation> {
    const started = this.time.monotonicMs();
    const applicable = await this.loadApplicable(input);
    const policiesApplied = applicable.map((a) => a.doc.name);
    const matchedEffects: string[] = [];
    const warnings: string[] = [];

    let firstForbid: { ruleId: string } | undefined;
    let firstPermit: { ruleId: string } | undefined;
    let firstConsult: { ruleId: string } | undefined;

    for (const { doc } of applicable) {
      const result: PolicyEvalResult = evaluatePolicy(doc, input);
      matchedEffects.push(...result.matchedEffects);
      warnings.push(...result.warnings);
      if (result.decision === "deny" && result.ruleId && firstForbid === undefined) {
        firstForbid = { ruleId: result.ruleId };
      } else if (result.decision === "allow" && result.ruleId && firstPermit === undefined) {
        firstPermit = { ruleId: result.ruleId };
      } else if (result.decision === "consult" && result.ruleId && firstConsult === undefined) {
        firstConsult = { ruleId: result.ruleId };
      }
    }

    const durationMs = this.time.monotonicMs() - started;
    if (firstForbid) return { decision: "deny", ruleId: firstForbid.ruleId, policiesApplied, matchedEffects, warnings, durationMs };
    if (firstPermit) return { decision: "allow", ruleId: firstPermit.ruleId, policiesApplied, matchedEffects, warnings, durationMs };
    if (firstConsult) {
      return { decision: "consult", ruleId: firstConsult.ruleId, policiesApplied, matchedEffects, warnings, durationMs };
    }
    return { decision: "consult", policiesApplied, matchedEffects, warnings, durationMs };
  }

  // -- management -------------------------------------------------------------------

  /**
   * Validate and persist a policy record.
   *
   * Validation is fail-loud: the source must parse, and the header name must
   * equal `record.name` (rule ids are derived from header names; a mismatch
   * would make audit trails lie).
   *
   * @param record - the record to upsert
   * @throws {PolicyError} when the source does not parse or names disagree
   */
  async upsert(record: PolicyRecordData): Promise<void> {
    const doc = parsePolicy(record.source); // throws PolicyError on bad source
    if (doc.name !== record.name) {
      throw new PolicyError(
        "policy.parse",
        `record name "${record.name}" does not match policy header name "${doc.name}"`,
        { recordName: record.name, headerName: doc.name },
      );
    }
    if (doc.version !== record.version) {
      throw new PolicyError(
        "policy.parse",
        `record version ${record.version} does not match policy header version ${doc.version}`,
        { recordVersion: record.version, headerVersion: doc.version },
      );
    }
    await this.store.upsert(record);
  }

  /** Remove a policy record by id (management UI passthrough). */
  async remove(id: string): Promise<boolean> {
    return this.store.remove(id);
  }

  /**
   * The highest version stored for a policy name (0 when absent) — used by
   * the gate to bump versions of generated `allow_always_rule` policies.
   *
   * @param name - policy name
   * @returns the max version across all scopes and states
   */
  async latestVersionByName(name: string): Promise<number> {
    const records = await this.store.list();
    let max = 0;
    for (const record of records) {
      if (record.name === name && record.version > max) max = record.version;
    }
    return max;
  }

  /**
   * Health check: parse EVERY stored record (enabled or not) and surface
   * per-policy status. This is what the Security view renders — a policy
   * that stopped parsing shows up here with position and excerpt, while
   * evaluation quietly skips it.
   *
   * @returns the full report plus a human summary string
   */
  async healthCheck(): Promise<PolicyHealthReport> {
    const records = await this.store.list();
    const policies: PolicyHealthEntry[] = records
      .slice()
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version - b.version))
      .map((record) => {
        const parsed = this.parseCached(record.source);
        if (parsed.ok && parsed.doc.name === record.name) {
          return {
            id: record.id,
            name: record.name,
            version: record.version,
            scope: record.scope,
            workspaceRoot: record.workspaceRoot,
            enabled: record.enabled,
            parseOk: true,
            ruleCount: parsed.doc.rules.length,
          };
        }
        const err = parsed.ok
          ? new PolicyError("policy.parse", `header name "${parsed.doc.name}" ≠ record name "${record.name}"`)
          : parsed.error;
        return {
          id: record.id,
          name: record.name,
          version: record.version,
          scope: record.scope,
          workspaceRoot: record.workspaceRoot,
          enabled: record.enabled,
          parseOk: false,
          ruleCount: 0,
          error: {
            message: err.message,
            line: typeof err.details.line === "number" ? err.details.line : undefined,
            col: typeof err.details.col === "number" ? err.details.col : undefined,
          },
        };
      });

    const broken = policies.filter((p) => !p.parseOk);
    const disabled = policies.filter((p) => p.parseOk && !p.enabled);
    const lines: string[] = [];
    lines.push(`Policies: ${policies.length} stored, ${policies.length - broken.length - disabled.length} active`);
    if (broken.length > 0) {
      lines.push(`BROKEN (${broken.length}):`);
      for (const b of broken) {
        const at = b.error?.line !== undefined ? ` at line ${b.error.line}, col ${b.error?.col}` : "";
        lines.push(`  - ${b.name} v${b.version} [${b.scope}]:${at} ${b.error?.message ?? ""}`);
      }
    }
    if (disabled.length > 0) {
      lines.push(`Disabled (${disabled.length}): ${disabled.map((d) => `${d.name} v${d.version}`).join(", ")}`);
    }
    return { healthy: broken.length === 0, policies, report: lines.join("\n") };
  }

  /**
   * The seed pack as store records, ready to install (see
   * `seedDefaultPolicies` in `governance/builtins.ts`).
   *
   * @param workspaceRoot - workspace being provisioned
   * @returns one `PolicyRecordData` per seed policy
   */
  defaultPolicies(workspaceRoot: string): PolicyRecordData[] {
    const now = this.time.nowIso();
    const toRecord = (seed: SeedPolicy): PolicyRecordData => ({
      id: `seed-${seed.name}`,
      name: seed.name,
      version: seed.version,
      scope: seed.scope,
      workspaceRoot: seed.workspaceRoot,
      source: seed.source,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    return defaultPolicySources(workspaceRoot).map(toRecord);
  }
}
