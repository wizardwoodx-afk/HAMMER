// Policy DSL — evaluator: a parsed document × a call input → a verdict.
/**
 * Policy evaluation semantics (Spec §3.4 — "policies are data, not code").
 *
 * ## Decision procedure
 *
 * ALL rules of a document are evaluated in document order (no early exit —
 * the full match set is collected for auditability). A rule MATCHES when its
 * parenthesized condition is true AND (when present) its `when` guard is
 * true. Over the matched rules:
 *
 * 1. ANY matching `forbid` → **deny** (the FIRST forbid's ruleId is reported);
 * 2. else ANY matching `permit` → **allow** (first permit's ruleId);
 * 3. else ANY matching `consult` → **consult** (first consult's ruleId);
 * 4. else (no rule matched) → **consult** with no ruleId — the user prompt is
 *    the default fallback. Deny-by-default applies to SILENT allows only:
 *    nothing is silently allowed without a rule or a human.
 *
 * Precedence examples (rules listed in document order):
 *
 * ```text
 * forbid (tool == "fs.write");  permit (tool == "fs.write");   → deny   (forbid wins over a later permit)
 * permit (tool == "fs.read");   forbid (tool == "fs.read");    → deny   (forbid wins even when it comes second)
 * consult (risk == high);       permit (risk == high);         → allow  (permit beats consult)
 * permit (tool == "fs.read");   consult (tool == "fs.read");   → allow
 * (no rule matches)                                            → consult
 * ```
 *
 * `when` guards short-circuit: `and` stops at the first false operand, `or`
 * at the first true operand, mirroring ordinary boolean logic.
 *
 * ## Attribute semantics
 *
 * | Attribute | Resolves to | Notes |
 * |---|---|---|
 * | `tool` | full tool name | e.g. `"mcp.github.create_issue"` |
 * | `action` | segment after the family dot | `"write"` for `fs.write`; whole name when no dot |
 * | `risk` | `"low" \| "medium" \| "high"` | |
 * | `path` | primary path arg or null | from `args.path` when it is a string |
 * | `command` | argv array or null | from `args.command` when it is a string array |
 * | `workspace.root` | absolute workspace root | |
 * | `workspace.control` | `<root>/.co-work` | |
 * | `principal.id` / `principal.label` | identity strings | |
 * | `principal.role` / `principal.scope` | roles / scopes ARRAYS | membership sugar — see below |
 * | `args` | whole argument object | structural comparisons only |
 * | `args.<path>` | value at path, or null | supports `[0]` indices; missing ⇒ null |
 *
 * **Membership sugar.** `principal.role` and `principal.scope` resolve to
 * arrays, so every comparison operator applies element-wise membership:
 * `principal.role == "admin"` ⇒ `roles.includes("admin")`; `!=` is the
 * negation; `in`/`not in` test any member; `matches` tests any member
 * (full-match); `exists` ⇒ non-empty array.
 *
 * **Command semantics.** For the `command` attribute, operators test the
 * invoked BINARY (`command[0]`): `command has "git"` ⇒ the first argv
 * element is exactly `"git"`; `command in [ … ]` ⇒ `command[0]` is in the
 * list. Testing only the binary is deliberate — a contains-any-element test
 * would let `bash -c '<anything>'` masquerade as an approved binary.
 *
 * **Comparisons are type-strict.** `"5" == 5` is false, `null != "x"` is
 * true. `inside workspace` / `outside workspace` do path containment (see
 * {@link insideWorkspace}); null/non-string paths count as OUTSIDE (so
 * `forbid … when path outside workspace` fires deny-safely for
 * path-less calls that reach it). `matches` compiles the regex with
 * full-match anchoring; a regex that fails to compile evaluates to FALSE
 * plus a recorded warning instead of throwing — one bad rule must not take
 * down the gate.
 */

import { getPath } from "../../shared/json";
import type { PrincipalInfo } from "../../shared/run";
import type { PolicyVerdict } from "../types";
import {
  ruleIdFor,
  type ExprNode,
  type LiteralValue,
  type PolicyDoc,
  type PrimaryNode,
  type RuleNode,
} from "./ast";

// ---------------------------------------------------------------------------
// Pure path helpers (workspace confinement — no host fs access)
// ---------------------------------------------------------------------------

/** A parsed pure path: drive/absolute flag plus normalized segments. */
interface PurePath {
  /** True for POSIX-absolute (`/…`) or Windows-drive (`C:/…`) paths. */
  absolute: boolean;
  /** Drive prefix (`"C:"`) when present, else `""`. */
  drive: string;
  /** Normalized segments (`.` removed, `..` resolved, no empties). */
  segments: string[];
}

/**
 * Parse a path into normalized segments WITHOUT touching the file system.
 *
 * Backslashes are treated as separators (defensive: paths arriving from
 * Windows hosts), duplicate separators collapse, `.` segments drop, and `..`
 * pops — for absolute paths `..` above the root clamps at the root; for
 * relative paths leading `..` segments are PRESERVED (they are what makes a
 * path "outside" the workspace).
 *
 * @param p - raw path string (absolute, drive-absolute, or relative)
 * @returns the parsed pure path
 * @example
 * ```ts
 * parsePurePath("/a/b/../c"); // { absolute: true, drive: "", segments: ["a","c"] }
 * parsePurePath("../x");      // { absolute: false, drive: "", segments: ["..","x"] }
 * ```
 */
export function parsePurePath(p: string): PurePath {
  const unified = p.replace(/\\/g, "/");
  const driveMatch = /^([A-Za-z]):(.*)$/.exec(unified);
  const drive = driveMatch?.[1] ?? "";
  const rest = driveMatch ? driveMatch[2]! : unified;
  const absolute = rest.startsWith("/");
  const rawSegments = rest.split("/").filter((s) => s.length > 0 && s !== ".");
  const segments: string[] = [];
  for (const seg of rawSegments) {
    if (seg === "..") {
      const prev = segments[segments.length - 1];
      if (prev === undefined || prev === "..") {
        if (absolute || drive) {
          // `..` above an absolute root clamps at the root.
          continue;
        }
        segments.push("..");
      } else {
        segments.pop();
      }
    } else {
      segments.push(seg);
    }
  }
  return { absolute: absolute || drive !== "", drive, segments };
}

/** Render a pure path back to string form (`/a/b`, `C:/x`, `a/b`, `.`). */
function formatPurePath(pp: PurePath): string {
  const prefix = pp.drive ? `${pp.drive}/` : pp.absolute ? "/" : "";
  if (pp.segments.length === 0) return prefix || ".";
  return prefix + pp.segments.join("/");
}

/**
 * True when every segment of `prefix` is a prefix of `segments`
 * (boundary-aware: `/a/b` contains `/a/b` and `/a/b/c`, not `/a/bb`).
 */
function startsWithSegments(prefix: readonly string[], segments: readonly string[]): boolean {
  if (prefix.length === 0) return true;
  if (prefix.length > segments.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== segments[i]) return false;
  }
  return true;
}

/**
 * Workspace containment check (the `inside workspace` / `outside workspace`
 * operators). Pure — no host fs access, no symlink resolution (that is the
 * fs tool's job before calling the gate; this is the policy-layer backstop).
 *
 * Rules:
 * - an ABSOLUTE candidate is inside iff it is the root itself or a path
 *   segment-prefix of it (case-sensitive, boundary-aware);
 * - a RELATIVE candidate is inside iff its normalization does not escape
 *   upward (no leading `..` segment) — relative paths resolve against the
 *   workspace root by the tool layer, so only upward escape means "outside";
 * - a null/empty candidate counts as OUTSIDE (deny-safe for `forbid … when
 *   path outside workspace`).
 *
 * @param root - workspace root path
 * @param candidate - path to test
 * @returns whether the candidate is confined inside the root
 * @example
 * ```ts
 * insideWorkspace("/home/me/proj", "/home/me/proj/src/a.ts"); // true
 * insideWorkspace("/home/me/proj", "/home/me/proj/../etc");   // false (clamps to /home/me/etc)
 * insideWorkspace("/home/me/proj", "src/a.ts");               // true (relative, no escape)
 * insideWorkspace("/home/me/proj", "../secrets");             // false
 * ```
 */
export function insideWorkspace(root: string, candidate: string): boolean {
  if (!root || !candidate) return false;
  const rootPp = parsePurePath(root);
  const candPp = parsePurePath(candidate);
  if (candPp.absolute || candPp.drive) {
    if (!rootPp.absolute && !rootPp.drive) return false; // incomparable bases
    if (candPp.drive !== rootPp.drive) return false;
    if (rootPp.segments.length === 0) return true; // root IS the filesystem root
    return startsWithSegments(rootPp.segments, candPp.segments);
  }
  // Relative candidate: inside unless it escapes upward.
  const first = candPp.segments[0];
  return first !== "..";
}

/**
 * Canonical normalized form of a path — used for scope equality checks
 * (`scope workspace` records match a run by root) where containment is the
 * wrong relation.
 *
 * @param p - raw path
 * @returns the normalized path string (`/a/b`, `C:/x`, `a/b`, `.`)
 */
export function normalizePath(p: string): string {
  return formatPurePath(parsePurePath(p));
}

/**
 * Join two pure paths (used to derive `<root>/.co-work` and scratch paths
 * without a host fs).
 *
 * @param base - base path (usually absolute)
 * @param rel - relative addition (an absolute `rel` wins)
 * @returns the normalized joined path
 * @example
 * ```ts
 * joinPurePath("/home/me/proj", ".co-work"); // "/home/me/proj/.co-work"
 * ```
 */
export function joinPurePath(base: string, rel: string): string {
  const relPp = parsePurePath(rel);
  if (relPp.absolute || relPp.drive) return formatPurePath(relPp);
  const basePp = parsePurePath(base);
  return formatPurePath({
    absolute: basePp.absolute,
    drive: basePp.drive,
    segments: [...basePp.segments, ...relPp.segments],
  });
}

// ---------------------------------------------------------------------------
// Input model
// ---------------------------------------------------------------------------

/** Everything a policy is evaluated against — one tool call in context. */
export interface PolicyInput {
  /** Full tool name, e.g. `fs.write`. */
  tool: string;
  /** Family action segment (`"write"` for `fs.write`). */
  action: string;
  /** Tool risk level: `low | medium | high`. */
  risk: string;
  /** Primary path argument, or null when the call has none. */
  path: string | null;
  /** Shell argv (strings only), or null when the call has none. */
  command: string[] | null;
  /** Absolute workspace root for the run. */
  workspaceRoot: string;
  /** The `.co-work` control directory inside the root. */
  controlDir: string;
  /** Acting principal (id, label, roles, scopes). */
  principal: PrincipalInfo;
  /** Validated tool arguments (arbitrary JSON tree). */
  args: unknown;
}

/** Outcome of evaluating one document against one input. */
export interface PolicyEvalResult {
  decision: PolicyVerdict;
  /** Rule id (`<name>#<index>`) of the winning rule, when any matched. */
  ruleId?: string;
  /** Every matched rule as `<effect>@<ruleId>`, in document order. */
  matchedEffects: string[];
  /** Non-fatal evaluation warnings (bad regexes, `has` on non-collections). */
  warnings: string[];
}

/**
 * Build a {@link PolicyInput} from the gate's raw call description.
 *
 * Derives `action` from the tool name, pulls `path`/`command` out of `args`
 * (defensively typed), and derives `controlDir` as `<root>/.co-work`.
 *
 * @param params - tool identity, risk, args, workspace root and principal
 * @returns a complete, policy-ready input
 */
export function policyInputFor(params: {
  tool: string;
  risk: string;
  args: unknown;
  workspaceRoot: string;
  principal: PrincipalInfo;
}): PolicyInput {
  const dotAt = params.tool.indexOf(".");
  const action = dotAt >= 0 ? params.tool.slice(dotAt + 1) : params.tool;
  const rawPath = getPath(params.args, "path");
  const rawCommand = getPath(params.args, "command");
  const command =
    Array.isArray(rawCommand) && rawCommand.every((c) => typeof c === "string")
      ? (rawCommand as string[])
      : null;
  return {
    tool: params.tool,
    action,
    risk: params.risk,
    path: typeof rawPath === "string" ? rawPath : null,
    command,
    workspaceRoot: params.workspaceRoot,
    controlDir: joinPurePath(params.workspaceRoot, ".co-work"),
    principal: params.principal,
    args: params.args,
  };
}

// ---------------------------------------------------------------------------
// Attribute resolution
// ---------------------------------------------------------------------------

/**
 * Resolve an attribute reference to its value for the input.
 *
 * @param attr - attribute name (validated at parse time)
 * @param input - the call input
 * @returns the raw value; membership-sugar attributes resolve to ARRAYS and
 * `args.<path>` misses resolve to `null`
 */
export function resolveAttribute(attr: string, input: PolicyInput): unknown {
  switch (attr) {
    case "tool":
      return input.tool;
    case "action":
      return input.action;
    case "risk":
      return input.risk;
    case "path":
      return input.path;
    case "command":
      return input.command;
    case "workspace.root":
      return input.workspaceRoot;
    case "workspace.control":
      return input.controlDir;
    case "principal.id":
      return input.principal.id;
    case "principal.label":
      return input.principal.label;
    case "principal.role":
      return input.principal.roles;
    case "principal.scope":
      return input.principal.scopes;
    case "args":
      return input.args;
    default: {
      if (attr.startsWith("args.")) {
        const value = getPath(input.args, attr.slice("args.".length));
        return value === undefined ? null : value;
      }
      // Unreachable: the parser validates attributes against the closed set.
      return null;
    }
  }
}

/** True for the membership-sugar attributes (`principal.role` / `principal.scope`). */
function isMembershipAttr(attr: string): boolean {
  return attr === "principal.role" || attr === "principal.scope";
}

/** The invoked binary of a command array, or null. */
function commandBinary(command: string[] | null): string | null {
  const first = command?.[0];
  return typeof first === "string" ? first : null;
}

/**
 * Strict literal equality over the DSL literal space.
 *
 * @param a - runtime value
 * @param b - literal value
 * @returns whether they are equal AND same-typed
 */
function literalEquals(a: unknown, b: LiteralValue): boolean {
  if (a === null || a === undefined) return b === null;
  if (typeof a === "string") return typeof b === "string" && a === b;
  if (typeof a === "number") return typeof b === "number" && a === b;
  if (typeof a === "boolean") return typeof b === "boolean" && a === b;
  return false; // objects/arrays never equal a literal
}

// ---------------------------------------------------------------------------
// Regex matching
// ---------------------------------------------------------------------------

/**
 * Full-match regex test with compile isolation.
 *
 * @param source - regex source text from the policy
 * @param value - string to test
 * @returns matched flag, or `ok: false` when the regex does not compile
 * @example
 * ```ts
 * matchesFull("shell\\..*", "shell.run"); // { ok: true, matched: true }
 * matchesFull("shell\\..*", "fs.write");  // { ok: true, matched: false }
 * matchesFull("(", "x");                  // { ok: false, matched: false }
 * ```
 */
export function matchesFull(source: string, value: string): { ok: boolean; matched: boolean } {
  try {
    // Full-match semantics: anchor both ends. A non-capturing group keeps
    // `|` alternations from leaking past the anchors.
    const re = new RegExp(`^(?:${source})$`);
    return { ok: true, matched: re.test(value) };
  } catch {
    return { ok: false, matched: false };
  }
}

// ---------------------------------------------------------------------------
// Primary evaluation
// ---------------------------------------------------------------------------

/**
 * Evaluate a single primary predicate.
 *
 * @param node - predicate node
 * @param input - call input
 * @param warnings - accumulator for non-fatal warnings (prefixed with rule id)
 * @param ruleId - rule id for warning attribution
 * @returns whether the predicate holds
 */
function evalPrimary(node: PrimaryNode, input: PolicyInput, warnings: string[], ruleId: string): boolean {
  const value = resolveAttribute(node.attr, input);

  switch (node.kind) {
    case "cmp": {
      // Membership sugar: principal.role/scope and the command binary.
      if (isMembershipAttr(node.attr)) {
        const members = Array.isArray(value) ? value : [];
        const included = members.some((m) => literalEquals(m, node.literal));
        return node.op === "eq" ? included : !included;
      }
      if (node.attr === "command") {
        const bin = commandBinary(input.command);
        const equals = bin !== null && literalEquals(bin, node.literal);
        return node.op === "eq" ? equals : !equals;
      }
      const equals = literalEquals(value, node.literal);
      return node.op === "eq" ? equals : !equals;
    }

    case "in": {
      const list = node.list;
      let included: boolean;
      if (isMembershipAttr(node.attr)) {
        const members = Array.isArray(value) ? value : [];
        included = members.some((m) => list.some((l) => literalEquals(m, l)));
      } else if (node.attr === "command") {
        const bin = commandBinary(input.command);
        included = bin !== null && list.some((l) => literalEquals(bin, l));
      } else if (Array.isArray(value)) {
        included = value.some((item) => list.some((l) => literalEquals(item, l)));
      } else {
        included = value !== null && value !== undefined && list.some((l) => literalEquals(value, l));
      }
      return node.negated ? !included : included;
    }

    case "matches": {
      if (typeof node.regexSource !== "string") return false;
      const test = (s: string): boolean => {
        const r = matchesFull(node.regexSource, s);
        if (!r.ok) {
          warnings.push(`rule ${ruleId}: regex ${JSON.stringify(node.regexSource)} failed to compile and evaluated to false`);
          return false;
        }
        return r.matched;
      };
      if (isMembershipAttr(node.attr)) {
        const members = Array.isArray(value) ? value : [];
        return members.some((m) => typeof m === "string" && test(m));
      }
      if (node.attr === "command") {
        const bin = commandBinary(input.command);
        return bin !== null && test(bin);
      }
      if (typeof value === "string") return test(value);
      return false;
    }

    case "within": {
      if (typeof value !== "string") {
        // Non-string (or missing) paths count as outside — deny-safe for
        // `forbid … when path outside workspace`.
        return !node.inside;
      }
      const isInside = insideWorkspace(input.workspaceRoot, value);
      return node.inside ? isInside : !isInside;
    }

    case "has": {
      if (isMembershipAttr(node.attr)) {
        const members = Array.isArray(value) ? value : [];
        return members.some((m) => literalEquals(m, node.literal));
      }
      if (node.attr === "command") {
        const bin = commandBinary(input.command);
        return bin !== null && bin === node.literal;
      }
      if (Array.isArray(value)) {
        return value.some((item) => literalEquals(item, node.literal));
      }
      warnings.push(`rule ${ruleId}: 'has' applied to non-collection attribute '${node.attr}' — evaluated to false`);
      return false;
    }

    case "exists": {
      if (isMembershipAttr(node.attr)) {
        return Array.isArray(value) && value.length > 0;
      }
      if (node.attr === "command") {
        return input.command !== null && input.command.length > 0;
      }
      return value !== null && value !== undefined;
    }
  }
}

// ---------------------------------------------------------------------------
// Expression evaluation
// ---------------------------------------------------------------------------

/**
 * Evaluate a `when` guard expression with short-circuiting.
 *
 * @param node - expression node
 * @param input - call input
 * @param warnings - accumulator
 * @param ruleId - rule id for warning attribution
 * @returns whether the guard holds
 */
function evalExpr(node: ExprNode, input: PolicyInput, warnings: string[], ruleId: string): boolean {
  switch (node.kind) {
    case "primary":
      return evalPrimary(node.primary, input, warnings, ruleId);
    case "not":
      return !evalExpr(node.operand, input, warnings, ruleId);
    case "binary": {
      if (node.op === "and") {
        return evalExpr(node.left, input, warnings, ruleId) && evalExpr(node.right, input, warnings, ruleId);
      }
      return evalExpr(node.left, input, warnings, ruleId) || evalExpr(node.right, input, warnings, ruleId);
    }
  }
}

// ---------------------------------------------------------------------------
// Document evaluation
// ---------------------------------------------------------------------------

/**
 * Evaluate one rule against the input.
 *
 * @param doc - owning document (for rule ids)
 * @param rule - the rule
 * @param input - call input
 * @param warnings - accumulator
 * @returns whether the rule matches (condition AND optional guard)
 */
export function evaluateRule(doc: PolicyDoc, rule: RuleNode, input: PolicyInput, warnings: string[]): boolean {
  const ruleId = ruleIdFor(doc, rule.index);
  if (!evalPrimary(rule.condition, input, warnings, ruleId)) return false;
  if (rule.when && !evalExpr(rule.when, input, warnings, ruleId)) return false;
  return true;
}

/**
 * Evaluate a whole document against a call input.
 *
 * Applies the decision procedure documented in the module header: all rules
 * evaluated in order, forbid > permit > consult precedence over the matched
 * set, consult as the no-match fallback.
 *
 * @param doc - parsed policy document
 * @param input - the call input
 * @returns the verdict, winning rule id, matched-effect audit list, warnings
 * @example
 * ```ts
 * const doc = parsePolicy(
 *   'policy p version 1 scope org { forbid (tool == "fs.write") when path outside workspace; }',
 * );
 * const r = evaluatePolicy(doc, inputForFsWriteOutsideWorkspace);
 * r.decision; // "deny"
 * r.ruleId;   // "p#0"
 * ```
 */
export function evaluatePolicy(doc: PolicyDoc, input: PolicyInput): PolicyEvalResult {
  const warnings: string[] = [];
  const matchedEffects: string[] = [];
  let firstForbid: string | undefined;
  let firstPermit: string | undefined;
  let firstConsult: string | undefined;

  for (const rule of doc.rules) {
    const ruleId = ruleIdFor(doc, rule.index);
    if (!evaluateRule(doc, rule, input, warnings)) continue;
    matchedEffects.push(`${rule.effect}@${ruleId}`);
    if (rule.effect === "forbid" && firstForbid === undefined) firstForbid = ruleId;
    else if (rule.effect === "permit" && firstPermit === undefined) firstPermit = ruleId;
    else if (rule.effect === "consult" && firstConsult === undefined) firstConsult = ruleId;
  }

  if (firstForbid !== undefined) return { decision: "deny", ruleId: firstForbid, matchedEffects, warnings };
  if (firstPermit !== undefined) return { decision: "allow", ruleId: firstPermit, matchedEffects, warnings };
  if (firstConsult !== undefined) return { decision: "consult", ruleId: firstConsult, matchedEffects, warnings };
  return { decision: "consult", matchedEffects, warnings };
}
