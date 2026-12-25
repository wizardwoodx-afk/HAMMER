// Policy DSL — abstract syntax tree (Spec §3.4 F4: "policies are data, not code").
/**
 * AST node types for the Cedar-like policy DSL.
 *
 * The language (see `parser.ts` for the concrete grammar and `evaluator.ts`
 * for the semantics) is intentionally tiny — a policy is a named, versioned,
 * scoped document containing an ordered list of rules; each rule is an
 * effect (`permit` | `forbid` | `consult`), a primary condition, and an
 * optional `when` guard expression.
 *
 * Design notes:
 * - Every node carries a {@link SourceRange} so parse errors and evaluation
 *   warnings can point at the exact source position (line/col) — policies are
 *   authored by humans and reviewed in diffs; error quality matters.
 * - The `when` expression tree is a standard boolean expression with
 *   `and`/`or`/`not`/parentheses over the SAME primary predicates used by
 *   rule conditions, so there is exactly one predicate algebra to learn.
 * - Nodes are plain data (frozen by the parser) — the evaluator never mutates
 *   them, and cached parse results are safe to share across evaluations.
 *
 * @example
 * ```ts
 * policy workspace-confinement version 1 scope org
 * {
 *   forbid (tool == "fs.write") when path outside workspace;
 *   permit (tool == "fs.read");
 * }
 * ```
 */

// ---------------------------------------------------------------------------
// Source positions
// ---------------------------------------------------------------------------

/** A 1-based line/column position in the policy source text. */
export interface SourcePos {
  /** 1-based line number. */
  line: number;
  /** 1-based column number (counted in UTF-16 code units). */
  col: number;
}

/** Half-open source span [start, end] covering a node, for error reporting. */
export interface SourceRange {
  start: SourcePos;
  end: SourcePos;
}

/** Build a range from two positions (convenience used by the parser). */
export function range(start: SourcePos, end: SourcePos): SourceRange {
  return { start, end };
}

// ---------------------------------------------------------------------------
// Literals
// ---------------------------------------------------------------------------

/**
 * A literal value in the DSL. Strings may be single- or double-quoted;
 * numbers are JSON-style (integers and decimals, non-negative — the grammar
 * has no unary minus); `true`/`false`/`null` are keywords.
 */
export type LiteralValue = string | number | boolean | null;

/** Human-readable rendering of a literal for error messages and rule display. */
export function formatLiteral(value: LiteralValue): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null) return "null";
  return String(value);
}

// ---------------------------------------------------------------------------
// Attributes
// ---------------------------------------------------------------------------

/**
 * The attribute vocabulary accepted by the parser (anything else is a parse
 * error — the language is closed by design so typos fail loudly at load time,
 * never silently at evaluation time).
 *
 * Members:
 * - `tool` — full tool name, e.g. `"fs.write"`, `"mcp.github.create_issue"`.
 * - `action` — the segment after the family dot (`"write"` for `fs.write`).
 * - `risk` — the tool's risk level: `"low" | "medium" | "high"`.
 * - `path` — the primary path argument of the call, or null.
 * - `command` — the argv array of a shell call, or null.
 * - `workspace.root` — absolute workspace root for this run.
 * - `workspace.control` — the `.co-work` control directory inside the root.
 * - `principal.id` / `principal.label` — identity of the acting principal.
 * - `principal.role` / `principal.scope` — singular sugar: comparisons are
 *   membership tests against the principal's `roles` / `scopes` arrays
 *   (e.g. `principal.role == "admin"` ⇒ `roles.includes("admin")`).
 * - `args` — the whole validated argument object (structural comparisons only).
 * - `args.<dotted.path>` — the value at that path in `args` (supports `[0]`
 *   array indices), or null when the path is missing.
 */
export const ATTRIBUTE_NAMES: readonly string[] = [
  "tool",
  "action",
  "risk",
  "path",
  "command",
  "workspace.root",
  "workspace.control",
  "principal.id",
  "principal.label",
  "principal.role",
  "principal.scope",
  "args",
];

/** Validation pattern for the dotted/indexed `args.<path>` attribute family. */
export const ARGS_PATH_PATTERN = /^args(?:\.[A-Za-z_][A-Za-z0-9_]*(?:\[\d+\])?)+$/;

/**
 * True when `attr` is a valid, known attribute reference.
 *
 * @param attr - raw attribute text as produced by the lexer (one token)
 * @returns whether the parser may accept it
 * @example
 * ```ts
 * isValidAttribute("args.items[0].id"); // true
 * isValidAttribute("tool.name");        // false — not in the vocabulary
 * ```
 */
export function isValidAttribute(attr: string): boolean {
  if (ATTRIBUTE_NAMES.includes(attr)) return true;
  return ARGS_PATH_PATTERN.test(attr);
}

// ---------------------------------------------------------------------------
// Primary predicates (shared by rule conditions and `when` expressions)
// ---------------------------------------------------------------------------

/** `attr == literal` / `attr != literal`. */
export interface CmpNode {
  kind: "cmp";
  attr: string;
  op: "eq" | "ne";
  literal: LiteralValue;
  sourceRange: SourceRange;
}

/**
 * `attr in [ ... ]` / `attr not in [ ... ]`.
 *
 * For array-valued attributes (`command`, `principal.role`, `principal.scope`)
 * the test applies to the meaningful element (the invoked binary, each
 * role/scope) — see `evaluator.ts` for the exact semantics.
 */
export interface InNode {
  kind: "in";
  attr: string;
  negated: boolean;
  list: LiteralValue[];
  sourceRange: SourceRange;
}

/**
 * `attr matches "<regex>"` — full-match (anchored) JavaScript RegExp.
 * Invalid regexes compile at evaluation time to `false` plus a recorded
 * warning rather than throwing, so one bad rule cannot take down the gate.
 */
export interface MatchesNode {
  kind: "matches";
  attr: string;
  regexSource: string;
  regexFlags: "";
  sourceRange: SourceRange;
}

/** `attr inside workspace` / `attr outside workspace` — path containment. */
export interface WithinNode {
  kind: "within";
  attr: string;
  /** true for `inside workspace`, false for `outside workspace`. */
  inside: boolean;
  sourceRange: SourceRange;
}

/**
 * `attr has "<literal>"` — membership: principal roles/scopes contain the
 * value; the command's invoked binary equals the value; generic arrays
 * contain the value.
 */
export interface HasNode {
  kind: "has";
  attr: string;
  literal: string;
  sourceRange: SourceRange;
}

/** `attr exists` — the resolved value is non-null (missing args paths are null). */
export interface ExistsNode {
  kind: "exists";
  attr: string;
  sourceRange: SourceRange;
}

/** Union of all primary predicate nodes. */
export type PrimaryNode = CmpNode | InNode | MatchesNode | WithinNode | HasNode | ExistsNode;

// ---------------------------------------------------------------------------
// Boolean expressions (the `when` guard)
// ---------------------------------------------------------------------------

/** `left and right` / `left or right` — short-circuiting, `and` binds tighter. */
export interface BinaryExprNode {
  kind: "binary";
  op: "and" | "or";
  left: ExprNode;
  right: ExprNode;
  sourceRange: SourceRange;
}

/** `not <expr>`. */
export interface NotExprNode {
  kind: "not";
  operand: ExprNode;
  sourceRange: SourceRange;
}

/** A primary predicate used in expression position. */
export interface PrimaryExprNode {
  kind: "primary";
  primary: PrimaryNode;
  sourceRange: SourceRange;
}

/** Union of `when`-guard expression nodes. */
export type ExprNode = BinaryExprNode | NotExprNode | PrimaryExprNode;

// ---------------------------------------------------------------------------
// Rules and documents
// ---------------------------------------------------------------------------

/** The effect a matching rule contributes to the decision. */
export type RuleEffect = "permit" | "forbid" | "consult";

/** One rule: `effect ( condition ) [ when expr ] ;` */
export interface RuleNode {
  effect: RuleEffect;
  /** The parenthesized primary condition. */
  condition: PrimaryNode;
  /** Optional boolean guard — evaluated only when the condition matches. */
  when?: ExprNode;
  /** 0-based index within the document (rule ids are `<name>#<index>`). */
  index: number;
  sourceRange: SourceRange;
}

/** Document scope: org-wide, or pinned to one workspace root. */
export type PolicyScope =
  | { kind: "org" }
  | { kind: "workspace"; root: string };

/** A parsed policy document. */
export interface PolicyDoc {
  /** Policy name — unique per scope; workspace records override org by name. */
  name: string;
  /** Monotonically increasing integer version (≥ 1). */
  version: number;
  scope: PolicyScope;
  /** Ordered rules; evaluation order is this order (see evaluator precedence). */
  rules: RuleNode[];
}

// ---------------------------------------------------------------------------
// Formatting (for audit reasons, UI display, and generated-rule templates)
// ---------------------------------------------------------------------------

/**
 * Render a literal the way the DSL lexer would accept it (double-quoted with
 * escapes). Non-printable characters are escaped defensively so generated
 * policy text can always be re-parsed.
 *
 * @param value - literal to render
 * @returns a DSL-source-safe quoted string
 */
export function literalToDsl(value: LiteralValue): string {
  if (typeof value !== "string") return formatLiteral(value);
  let out = '"';
  for (const ch of value) {
    switch (ch) {
      case "\\":
        out += "\\\\";
        break;
      case '"':
        out += '\\"';
        break;
      case "'":
        out += "\\'";
        break;
      case "\n":
        out += "\\n";
        break;
      case "\t":
        out += "\\t";
        break;
      case "\r":
        out += "\\r";
        break;
      default: {
        const code = ch.codePointAt(0) ?? 0;
        if (code < 0x20 || code === 0x7f) {
          // Control characters have no DSL escape; drop them (they cannot
          // appear in lexer-valid source anyway).
          out += "";
        } else {
          out += ch;
        }
      }
    }
  }
  return `${out}"`;
}

/**
 * Render a list literal: `[ "a", "b" ]` with stable spacing.
 *
 * @param values - literal list members
 * @returns DSL source for the list
 */
export function listToDsl(values: readonly LiteralValue[]): string {
  return `[${values.map((v) => ` ${literalToDsl(v)}`).join(",")}${values.length > 0 ? " " : ""}]`;
}

/**
 * Render a primary predicate back to DSL source (used in audit reasons and
 * the trace console — the text round-trips through the parser).
 *
 * @param node - predicate node
 * @returns DSL source text
 */
export function primaryToDsl(node: PrimaryNode): string {
  switch (node.kind) {
    case "cmp":
      return `${node.attr} ${node.op === "eq" ? "==" : "!="} ${literalToDsl(node.literal)}`;
    case "in":
      return `${node.attr} ${node.negated ? "not in" : "in"} ${listToDsl(node.list)}`;
    case "matches":
      return `${node.attr} matches ${literalToDsl(node.regexSource)}`;
    case "within":
      return `${node.attr} ${node.inside ? "inside" : "outside"} workspace`;
    case "has":
      return `${node.attr} has ${literalToDsl(node.literal)}`;
    case "exists":
      return `${node.attr} exists`;
  }
}

/**
 * Render a `when` expression back to DSL source with minimal parentheses
 * (outermost parentheses only where required by precedence).
 *
 * @param node - expression node
 * @returns DSL source text
 */
export function exprToDsl(node: ExprNode): string {
  switch (node.kind) {
    case "primary":
      return primaryToDsl(node.primary);
    case "not":
      return `not ${exprToDsl(node.operand)}`;
    case "binary": {
      const left = exprToDsl(node.left);
      const right = exprToDsl(node.right);
      // `or` binds looser than `and`: parenthesize an `or` operand when it
      // sits inside an `and`, and always parenthesize nested `or` inside `or`
      // only when needed for readability — precedence makes `a or b or c`
      // unambiguous, so we keep it flat.
      const needsParens = (child: ExprNode): boolean =>
        child.kind === "binary" &&
        ((node.op === "and" && child.op === "or") || (node.op === "or" && child.op === "and"));
      const l = needsParens(node.left) ? `(${left})` : left;
      const r = needsParens(node.right) ? `(${right})` : right;
      return `${l} ${node.op} ${r}`;
    }
  }
}

/**
 * Render a full rule back to DSL source.
 *
 * @param rule - rule node
 * @returns DSL source text, e.g. `forbid (tool == "fs.write") when path outside workspace;`
 */
export function ruleToDsl(rule: RuleNode): string {
  const when = rule.when ? ` when ${exprToDsl(rule.when)}` : "";
  return `${rule.effect} (${primaryToDsl(rule.condition)})${when};`;
}

/**
 * Render a document's canonical id for a rule: `<policy name>#<rule index>`.
 *
 * Rule ids appear in `GateDecision.ruleId`, `permission.auto` and
 * `policy.evaluated` events, so the format is part of the public contract.
 *
 * @param doc - owning document
 * @param index - 0-based rule index within the document
 * @returns stable rule id
 */
export function ruleIdFor(doc: PolicyDoc, index: number): string {
  return `${doc.name}#${index}`;
}

/**
 * Describe a scope for display: `org` or `workspace "/path"`.
 *
 * @param scope - document scope
 * @returns human-readable scope text
 */
export function formatScope(scope: PolicyScope): string {
  return scope.kind === "org" ? "org" : `workspace ${literalToDsl(scope.root)}`;
}

/**
 * One-line summary of a document (header line only) for health reports.
 *
 * @param doc - parsed document
 * @returns e.g. `policy shell-allowlist version 2 scope org`
 */
export function policyHeaderLine(doc: PolicyDoc): string {
  return `policy ${doc.name} version ${doc.version} scope ${formatScope(doc.scope)}`;
}
