// Session rules — run-scoped "allow session" grants (the gate's fast path).
/**
 * In-memory bookkeeping for the `allow_session` permission choice.
 *
 * When a user answers "allow for this session", the gate records a grant
 * scoped to the run: a tool name plus (optionally) an argument pattern.
 * Later consult decisions check the session rules BEFORE prompting the user
 * again — one approval per distinct action per run, which is the "trust
 * ratchet" behavior users expect from Work-style agents.
 *
 * Security properties:
 * - Grants are consulted only AFTER the policy engine has already produced a
 *   `consult` verdict — a policy `forbid` ALWAYS wins over a session grant
 *   (the gate checks policy first; this class never sees deny situations).
 * - Grants live in memory only: they die with the process and are explicitly
 *   expired by the gate when a run ends (`expireSession`), so "session"
 *   never leaks across runs or restarts.
 * - An `argPattern` grant is deliberately a CONTAINMENT heuristic (a
 *   substring of the stable-stringified args), not an exact-match: the
 *   pattern is derived from the approved call's most identifying argument
 *   (path, url, destination, or invoked binary). Documented as a heuristic —
 *   the policy engine remains the precise instrument.
 */

import { getPath, stableStringify } from "../shared/json";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One granted session rule. */
export interface SessionRule {
  /** Tool name the grant applies to. */
  tool: string;
  /** Optional containment pattern over `stableStringify(args)`. */
  argPattern?: string;
  /** ISO timestamp of the grant (audit display only). */
  grantedAt: string;
}

/** Derivation inputs for {@link deriveArgPattern}. */
interface ArgPatternInputs {
  path?: unknown;
  url?: unknown;
  file?: unknown;
  to?: unknown;
  dest?: unknown;
  command?: unknown;
}

// ---------------------------------------------------------------------------
// Pattern derivation
// ---------------------------------------------------------------------------

/**
 * Derive the most identifying argument pattern from a tool call.
 *
 * Order of preference: `path` → `file` → `url` → `to`/`dest` (move targets)
 * → the invoked binary (`command[0]`). When none apply the grant is
 * tool-wide for the session (no pattern) — still scoped to the run.
 *
 * @param tool - tool name (used for logging context only; derivation is
 *   field-driven so it generalizes across families)
 * @param args - the approved call's arguments
 * @returns the containment pattern, or undefined for a tool-wide grant
 * @example
 * ```ts
 * deriveArgPattern("fs.write", { path: "src/a.ts", content: "…" }); // "src/a.ts"
 * deriveArgPattern("shell.run", { command: ["git", "status"] });     // "git"
 * ```
 */
export function deriveArgPattern(tool: string, args: unknown): string | undefined {
  void tool; // field-driven; kept in the signature for symmetry with the gate
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const fields = args as ArgPatternInputs;
  for (const key of ["path", "file", "url", "to", "dest"] as const) {
    const value = fields[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  const command = getPath(args, "command");
  if (Array.isArray(command) && typeof command[0] === "string" && command[0].length > 0) {
    return command[0];
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/**
 * Run-scoped grant store. One instance per engine composition; the gate is
 * the only writer, and `granted` is the hot read path (kept O(rules) with
 * early tool filtering — sessions carry at most a handful of grants).
 */
export class SessionRules {
  private readonly byRun = new Map<string, SessionRule[]>();

  /**
   * Record a session grant for a run.
   *
   * @param runId - the run the grant belongs to
   * @param tool - approved tool name
   * @param argPattern - optional containment pattern (see {@link deriveArgPattern})
   * @param grantedAt - ISO timestamp for audit display
   */
  grant(runId: string, tool: string, argPattern: string | undefined, grantedAt: string): void {
    if (!runId || !tool) return; // defensive: never record anonymous grants
    const rules = this.byRun.get(runId) ?? [];
    // Idempotent per (tool, pattern): re-approving the same action does not
    // duplicate entries.
    const duplicate = rules.some(
      (r) => r.tool === tool && r.argPattern === argPattern,
    );
    if (duplicate) return;
    rules.push(argPattern === undefined ? { tool, grantedAt } : { tool, argPattern, grantedAt });
    this.byRun.set(runId, rules);
  }

  /**
   * Does a session grant cover this call?
   *
   * A rule covers the call when its tool matches and either it carries no
   * pattern (tool-wide session grant) or its pattern is contained in the
   * stable-stringified arguments.
   *
   * @param runId - the run asking
   * @param tool - tool name about to execute
   * @param args - the call's arguments
   * @returns true when a grant covers the call
   * @example
   * ```ts
   * rules.grant("run_1", "fs.write", "src/a.ts", now);
   * rules.granted("run_1", "fs.write", { path: "src/a.ts", content: "x" }); // true
   * rules.granted("run_1", "fs.write", { path: "src/b.ts", content: "x" }); // false
   * ```
   */
  granted(runId: string, tool: string, args: unknown): boolean {
    const rules = this.byRun.get(runId);
    if (!rules) return false;
    let serialized: string | undefined;
    for (const rule of rules) {
      if (rule.tool !== tool) continue;
      if (rule.argPattern === undefined) return true;
      // Lazy: serialize args at most once per call.
      serialized ??= stableStringify(args);
      if (serialized.includes(rule.argPattern)) return true;
    }
    return false;
  }

  /**
   * Expire every grant for a run (the gate calls this when a run ends).
   *
   * @param runId - the run whose grants expire
   * @returns how many grants were dropped
   */
  expireSession(runId: string): number {
    const rules = this.byRun.get(runId);
    if (!rules) return 0;
    this.byRun.delete(runId);
    return rules.length;
  }

  /**
   * Introspection for the UI/tests: the grants recorded for a run (copies —
   * callers cannot mutate the store through them).
   *
   * @param runId - the run to inspect
   * @returns the run's grants in approval order
   */
  rulesFor(runId: string): SessionRule[] {
    const rules = this.byRun.get(runId);
    return rules ? rules.map((r) => ({ ...r })) : [];
  }

  /** Total grants across all runs (diagnostics). */
  size(): number {
    let n = 0;
    for (const rules of this.byRun.values()) n += rules.length;
    return n;
  }

  /** Drop all state (tests). */
  clear(): void {
    this.byRun.clear();
  }
}
