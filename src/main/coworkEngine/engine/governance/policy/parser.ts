// Policy DSL — recursive-descent parser: tokens → PolicyDoc.
/**
 * The policy DSL parser.
 *
 * Concrete grammar (this is the product's policy surface — implement exactly):
 *
 * ```text
 * policy <name> version <int> scope org
 * policy <name> version <int> scope workspace "<path>"
 * {
 *   <rule>
 *   <rule> …
 * }
 *
 * <rule>    ::= <effect> "(" <condition> ")" [ "when" <expr> ] ";"
 * <effect>  ::= permit | forbid | consult
 * <condition> ::= <primary>            // a SINGLE predicate, not a boolean expr
 * <expr>    ::= <expr> or <expr> | <expr> and <expr> | not <expr>
 *             | "(" <expr> ")" | <primary>
 * <primary> ::= <attr> "==" <literal> | <attr> "!=" <literal>
 *             | <attr> in <list> | <attr> not in <list>
 *             | <attr> matches "<regex>"
 *             | <attr> inside workspace | <attr> outside workspace
 *             | <attr> has "<literal>" | <attr> exists
 * <attr>    ::= tool | action | risk | path | command
 *             | workspace.root | workspace.control
 *             | principal.id | principal.label | principal.role | principal.scope
 *             | args | args.<dotted-path>          // [0] indices allowed
 * <literal> ::= "string" | 'string' | number | true | false | null
 *             | <bare-identifier>                  // sugar: treated as a string
 * <list>    ::= "[" [ <literal> { "," <literal> } ] "]"
 * ```
 *
 * One deliberate sugar: a bare identifier in literal position is accepted as
 * a string literal, so the spec's own example `risk == high` parses without
 * quotes (`high` is not a keyword). It works everywhere literals do, for
 * consistency (`risk in [high, low]`).
 *
 * Precedence in `when` expressions: `or` < `and` < `not` < primary — i.e.
 * `not a and b` is `(not a) and b`, `a or b and c` is `a or (b and c)`.
 * `not` is right-associative; `and`/`or` are left-associative.
 *
 * Rejected variants (all throw `PolicyError` with code `"policy.parse"` and
 * details `{line, col, expected, got, excerpt}` — the list is the parser's
 * negative test matrix):
 *
 *  1. missing or non-identifier policy name (incl. keyword names, `policy permit …`);
 *  2. version that is not a positive integer (`version 0`, `version 1.5`,
 *     `version -1` — the last is a lex error — `version`);
 *  3. missing `version` / `scope` keywords;
 *  4. `scope workspace` without a following string, or with an empty string;
 *  5. `scope org "/path"` — org scope takes NO string;
 *  6. empty rule body `{}` or missing braces entirely;
 *  7. unknown effect (`allow (…)`, `deny (…)`);
 *  8. missing parentheses around the condition;
 *  9. a boolean expression as the condition — `permit (tool == "a" and …);`
 *     must be re-expressed with `when` (the error says so);
 * 10. missing `;` after a rule;
 * 11. `when` without a following expression, or `when;`;
 * 12. attribute not followed by a comparison operator (`permit (tool);`);
 * 13. `not` not followed by `in` (`command not [ "git" ]`);
 * 14. `inside`/`outside` not followed by the `workspace` keyword;
 * 15. `has`/`matches` with a non-string literal (`command has 5`);
 * 16. unknown attribute (`foo == "x"`, `tool.name == "x"`, `args..x == 1`);
 * 17. list literals with trailing commas, embedded expressions, or unclosed
 *     brackets;
 * 18. missing literal after `==`/`!=`;
 * 19. unbalanced parentheses/braces anywhere;
 * 20. trailing tokens after the closing `}` (a second policy in one source);
 * 21. end of input in the middle of any production.
 */

import { PolicyError } from "../../shared/errors";
import {
  ARGS_PATH_PATTERN,
  ATTRIBUTE_NAMES,
  type ExprNode,
  type LiteralValue,
  type PolicyDoc,
  type PolicyScope,
  type PrimaryNode,
  type RuleEffect,
  type RuleNode,
  type SourcePos,
} from "./ast";
import { formatExcerpt, tokenize, type Token } from "./lexer";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * Raise a parse error with position, expectation, and excerpt.
 *
 * @param source - full policy source (for the caret excerpt)
 * @param token - offending token (its position is reported)
 * @param expected - what the parser wanted at that point
 * @param hint - optional extra guidance appended to the message
 * @returns never — always throws
 */
function parseError(source: string, token: Token, expected: string, hint?: string): never {
  const got = describeToken(token);
  const message = `Parse error at line ${token.line}, col ${token.col}: expected ${expected}, got ${got}${hint ? ` — ${hint}` : ""}`;
  throw new PolicyError("policy.parse", message, {
    line: token.line,
    col: token.col,
    expected,
    got,
    excerpt: formatExcerpt(source, token.line, token.col),
  });
}

/**
 * Human-readable token description for error messages.
 *
 * @param token - token to describe
 * @returns e.g. `keyword 'permit'`, `string "fs.write"`, `end of input`
 */
export function describeToken(token: Token): string {
  switch (token.kind) {
    case "eof":
      return "end of input";
    case "string": {
      const shown = token.value.length > 24 ? `${token.value.slice(0, 24)}…` : token.value;
      return `string "${shown}"`;
    }
    case "keyword":
      return `keyword '${token.value}'`;
    case "ident":
      return `identifier '${token.value}'`;
    case "number":
      return `number '${token.value}'`;
    case "op":
      return `operator '${token.value}'`;
  }
}

// ---------------------------------------------------------------------------
// The parser
// ---------------------------------------------------------------------------

/**
 * Recursive-descent parser over a lexed token stream.
 *
 * Not exported directly; use {@link parsePolicy}. Kept as a class so the
 * grammar productions read top-down and share the cursor trivially.
 */
class Parser {
  private readonly source: string;
  private readonly tokens: readonly Token[];
  private pos = 0;

  constructor(source: string, tokens: readonly Token[]) {
    this.source = source;
    this.tokens = tokens;
  }

  // -- token cursor ---------------------------------------------------------

  /** Token at cursor (never out of range: the stream ends with `eof`). */
  private peek(ahead = 0): Token {
    return this.tokens[Math.min(this.pos + ahead, this.tokens.length - 1)]!;
  }

  /** Consume and return the token at the cursor. */
  private next(): Token {
    const tok = this.peek();
    if (tok.kind !== "eof") this.pos += 1;
    return tok;
  }

  /** True when the cursor is a keyword with the given value. */
  private atKeyword(word: string, ahead = 0): boolean {
    const tok = this.peek(ahead);
    return tok.kind === "keyword" && tok.value === word;
  }

  /** True when the cursor is an operator with the given value. */
  private atOp(op: string, ahead = 0): boolean {
    const tok = this.peek(ahead);
    return tok.kind === "op" && tok.value === op;
  }

  /** Consume a keyword or fail with a parse error. */
  private expectKeyword(word: string): Token {
    const tok = this.peek();
    if (tok.kind === "keyword" && tok.value === word) return this.next();
    parseError(this.source, tok, `keyword '${word}'`);
  }

  /** Consume an operator or fail with a parse error. */
  private expectOp(op: string): Token {
    const tok = this.peek();
    if (tok.kind === "op" && tok.value === op) return this.next();
    parseError(this.source, tok, `operator '${op}'`);
  }

  /** End position (exclusive) of the most recently consumed token. */
  private lastEnd(): SourcePos {
    const prev = this.tokens[Math.max(0, this.pos - 1)]!;
    return { line: prev.line, col: prev.col + Math.max(1, prev.value.length) };
  }

  /** True when the cursor sits on the terminating `eof` token. */
  atEnd(): boolean {
    return this.peek().kind === "eof";
  }

  /** The token at the cursor (for the full-consumption check). */
  current(): Token {
    return this.peek();
  }

  // -- document -------------------------------------------------------------

  /** Parse the whole document: header + braced rule body. */
  parseDocument(): PolicyDoc {
    this.expectKeyword("policy");
    const name = this.parsePolicyName();
    this.expectKeyword("version");
    const version = this.parseVersion();
    this.expectKeyword("scope");
    const scope = this.parseScope();
    const rules = this.parseBody();
    return { name, version, scope, rules };
  }

  /** Policy name: a single non-keyword identifier. */
  private parsePolicyName(): string {
    const tok = this.peek();
    if (tok.kind !== "ident") {
      parseError(this.source, tok, "a policy name identifier", "names use letters, digits, `_`, and `.:-` separators (e.g. `workspace-confinement`)");
    }
    this.next();
    return tok.value;
  }

  /** Version: a positive integer literal (`1`, `2`, …). */
  private parseVersion(): number {
    const tok = this.peek();
    if (tok.kind !== "number" || !/^\d+$/.test(tok.value)) {
      parseError(this.source, tok, "a positive integer version (e.g. `version 1`)");
    }
    const value = Number(tok.value);
    if (!Number.isInteger(value) || value < 1) {
      parseError(this.source, tok, "a version ≥ 1");
    }
    this.next();
    return value;
  }

  /** Scope: `org` or `workspace "<root>"`. */
  private parseScope(): PolicyScope {
    if (this.atKeyword("org")) {
      this.next();
      // Defensive: `scope org "/path"` is a mistake — org takes no string.
      if (this.peek().kind === "string") {
        parseError(this.source, this.peek(), "the body `{` (org scope takes no path — use `scope workspace \"…\"`)");
      }
      return { kind: "org" };
    }
    if (this.atKeyword("workspace")) {
      this.next();
      const tok = this.peek();
      if (tok.kind !== "string") {
        parseError(this.source, tok, `a quoted workspace path after 'scope workspace'`);
      }
      if (tok.value.length === 0) {
        parseError(this.source, tok, "a non-empty workspace path");
      }
      this.next();
      return { kind: "workspace", root: tok.value };
    }
    parseError(this.source, this.peek(), "'org' or 'workspace' after 'scope'");
  }

  /** Rule body: `{ rule… }` with at least one rule. */
  private parseBody(): RuleNode[] {
    this.expectOp("{");
    const rules: RuleNode[] = [];
    while (!this.atOp("}")) {
      if (this.peek().kind === "eof") {
        parseError(this.source, this.peek(), "a rule or '}' before end of input");
      }
      rules.push(this.parseRule(rules.length));
    }
    this.expectOp("}");
    if (rules.length === 0) {
      const close = this.tokens[Math.max(0, this.pos - 1)]!;
      parseError(this.source, close, "at least one rule inside the policy body (an empty policy is an authoring error — disable it instead)");
    }
    return rules;
  }

  // -- rules ------------------------------------------------------------------

  /** One rule: `effect ( condition ) [ when expr ] ;` */
  private parseRule(index: number): RuleNode {
    const start = this.peek();
    const effect = this.parseEffect();
    this.expectOp("(");
    const condition = this.parsePrimary();
    // The condition is a SINGLE predicate. If the author wrote a boolean
    // expression here, point them at `when` instead of a generic error.
    const after = this.peek();
    if (after.kind === "keyword" && (after.value === "and" || after.value === "or" || after.value === "not")) {
      parseError(
        this.source,
        after,
        "')' (the parenthesized condition is a single predicate — put compound logic in a `when` guard)",
      );
    }
    this.expectOp(")");
    let when: ExprNode | undefined;
    if (this.atKeyword("when")) {
      this.next();
      if (this.atOp(";") || this.peek().kind === "eof") {
        parseError(this.source, this.peek(), "a boolean expression after 'when'");
      }
      when = this.parseExpr();
    }
    this.expectOp(";");
    return { effect, condition, when, index, sourceRange: { start: { line: start.line, col: start.col }, end: this.lastEnd() } };
  }

  /** Effect keyword: permit | forbid | consult. */
  private parseEffect(): RuleEffect {
    const tok = this.peek();
    if (tok.kind === "keyword" && (tok.value === "permit" || tok.value === "forbid" || tok.value === "consult")) {
      this.next();
      return tok.value;
    }
    parseError(this.source, tok, "an effect keyword: permit, forbid, or consult");
  }

  // -- expressions --------------------------------------------------------------

  /** Full `when` expression: `or`-level entry point. */
  parseExpr(): ExprNode {
    let left = this.parseAnd();
    while (this.atKeyword("or")) {
      this.next();
      const right = this.parseAnd();
      left = {
        kind: "binary",
        op: "or",
        left,
        right,
        sourceRange: { start: left.sourceRange.start, end: right.sourceRange.end },
      };
    }
    return left;
  }

  /** `and` binds tighter than `or`. */
  private parseAnd(): ExprNode {
    let left = this.parseNot();
    while (this.atKeyword("and")) {
      this.next();
      const right = this.parseNot();
      left = {
        kind: "binary",
        op: "and",
        left,
        right,
        sourceRange: { start: left.sourceRange.start, end: right.sourceRange.end },
      };
    }
    return left;
  }

  /** `not` binds tighter than `and`; right-associative. */
  private parseNot(): ExprNode {
    if (this.atKeyword("not")) {
      const start = this.next();
      const operand = this.parseNot();
      return { kind: "not", operand, sourceRange: { start: { line: start.line, col: start.col }, end: operand.sourceRange.end } };
    }
    return this.parseExprPrimary();
  }

  /** Primary in expression position: parenthesized expr or a predicate. */
  private parseExprPrimary(): ExprNode {
    if (this.atOp("(")) {
      this.next();
      const inner = this.parseExpr();
      this.expectOp(")");
      return inner;
    }
    const primary = this.parsePrimary();
    return { kind: "primary", primary, sourceRange: primary.sourceRange };
  }

  // -- primary predicates ---------------------------------------------------------

  /**
   * A primary predicate: `<attr> <operator> …`.
   *
   * Attributes are lexed as single dotted identifiers and validated against
   * the closed vocabulary — unknown attributes fail at parse time so typos
   * can never silently disable a rule.
   */
  private parsePrimary(): PrimaryNode {
    const attrTok = this.peek();
    if (attrTok.kind !== "ident") {
      parseError(
        this.source,
        attrTok,
        "an attribute (tool, action, risk, path, command, workspace.root, workspace.control, principal.id, principal.label, principal.role, principal.scope, args, args.<path>)",
      );
    }
    this.next();
    const attr = attrTok.value;
    if (!isValidAttributeRef(attr)) {
      parseError(
        this.source,
        attrTok,
        `a known attribute, but '${attr}' is not one (valid: ${ATTRIBUTE_NAMES.join(", ")}, args.<dotted-path>)`,
      );
    }
    const start: SourcePos = { line: attrTok.line, col: attrTok.col };

    // == / !=
    if (this.atOp("==") || this.atOp("!=")) {
      const opTok = this.next();
      const literal = this.parseLiteral();
      return {
        kind: "cmp",
        attr,
        op: opTok.value === "==" ? "eq" : "ne",
        literal,
        sourceRange: { start, end: this.lastEnd() },
      };
    }

    // in / not in
    if (this.atKeyword("in")) {
      this.next();
      const list = this.parseListLiteral();
      return { kind: "in", attr, negated: false, list, sourceRange: { start, end: this.lastEnd() } };
    }
    if (this.atKeyword("not")) {
      this.next();
      if (!this.atKeyword("in")) {
        parseError(this.source, this.peek(), "keyword 'in' after 'not' (negation of a predicate is `not <predicate>`; `not in` negates list membership)");
      }
      this.next();
      const list = this.parseListLiteral();
      return { kind: "in", attr, negated: true, list, sourceRange: { start, end: this.lastEnd() } };
    }

    // matches "<regex>"
    if (this.atKeyword("matches")) {
      this.next();
      const lit = this.peek();
      if (lit.kind !== "string") {
        parseError(this.source, lit, `a quoted regex source after 'matches' (e.g. matches "shell.*")`);
      }
      this.next();
      return { kind: "matches", attr, regexSource: lit.value, regexFlags: "", sourceRange: { start, end: this.lastEnd() } };
    }

    // inside / outside workspace
    if (this.atKeyword("inside") || this.atKeyword("outside")) {
      const kw = this.next();
      if (!this.atKeyword("workspace")) {
        parseError(this.source, this.peek(), `keyword 'workspace' after '${kw.value}' (path confinement is always against the run's workspace root)`);
      }
      this.next();
      return { kind: "within", attr, inside: kw.value === "inside", sourceRange: { start, end: this.lastEnd() } };
    }

    // has "<literal>"
    if (this.atKeyword("has")) {
      this.next();
      const lit = this.peek();
      if (lit.kind !== "string") {
        parseError(this.source, lit, `a quoted member string after 'has' (e.g. command has "git")`);
      }
      this.next();
      return { kind: "has", attr, literal: lit.value, sourceRange: { start, end: this.lastEnd() } };
    }

    // exists
    if (this.atKeyword("exists")) {
      this.next();
      return { kind: "exists", attr, sourceRange: { start, end: this.lastEnd() } };
    }

    parseError(
      this.source,
      this.peek(),
      `a comparison operator after attribute '${attr}' (==, !=, in, not in, matches, inside workspace, outside workspace, has, exists)`,
    );
  }

  // -- literals ---------------------------------------------------------------------

  /**
   * A literal: string, number, true/false/null — or a bare identifier,
   * accepted as string sugar so `risk == high` parses (the spec's own
   * example). Keyword literals are checked before the bare-identifier case.
   */
  private parseLiteral(): LiteralValue {
    const tok = this.peek();
    switch (tok.kind) {
      case "string":
        this.next();
        return tok.value;
      case "number": {
        if (!/^\d+(\.\d+)?$/.test(tok.value)) {
          parseError(this.source, tok, "a well-formed number literal (digits with optional decimal part)");
        }
        this.next();
        return Number(tok.value);
      }
      case "keyword":
        if (tok.value === "true" || tok.value === "false") {
          this.next();
          return tok.value === "true";
        }
        if (tok.value === "null") {
          this.next();
          return null;
        }
        parseError(this.source, tok, "a literal (string, number, true, false, null)");
        break;
      case "ident":
        // Bare-identifier sugar: `risk == high` ≡ `risk == "high"`.
        this.next();
        return tok.value;
      default:
        parseError(this.source, tok, "a literal (string, number, true, false, null)");
    }
  }

  /** List literal: `[ literal, … ]`; empty allowed; trailing comma rejected. */
  private parseListLiteral(): LiteralValue[] {
    this.expectOp("[");
    const items: LiteralValue[] = [];
    if (this.atOp("]")) {
      this.next();
      return items;
    }
    for (;;) {
      if (this.atOp("]")) {
        parseError(this.source, this.peek(), "a literal (trailing commas are not allowed in list literals)");
      }
      items.push(this.parseLiteral());
      if (this.atOp(",")) {
        this.next();
        continue;
      }
      this.expectOp("]");
      return items;
    }
  }
}

/**
 * True when `attr` is a known attribute or a well-formed `args.<path>`.
 *
 * @param attr - attribute token value
 * @returns whether the attribute may be used in a predicate
 */
function isValidAttributeRef(attr: string): boolean {
  if (ATTRIBUTE_NAMES.includes(attr)) return true;
  return ARGS_PATH_PATTERN.test(attr);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Recursively freeze an AST (documents are cached and shared; freezing makes
 * accidental mutation impossible across evaluations).
 *
 * @param value - node, array, or plain value
 */
function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  if (Object.isFrozen(value)) return;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return;
  }
  for (const nested of Object.values(value as Record<string, unknown>)) {
    deepFreeze(nested);
  }
}

/**
 * Parse policy DSL source into a {@link PolicyDoc}.
 *
 * The returned document (and every node in it) is deeply frozen — cached
 * parses are safe to share across evaluations.
 *
 * @param source - full policy source text
 * @returns the parsed, frozen document
 * @throws {PolicyError} code `"policy.lex"` for lexical errors, `"policy.parse"` for grammatical errors; both carry `{line, col, excerpt}` and the parse error additionally `{expected, got}`
 * @example
 * ```ts
 * const doc = parsePolicy(
 *   'policy demo version 1 scope org { permit (tool == "fs.read"); }',
 * );
 * doc.rules[0]?.effect; // "permit"
 * ```
 */
export function parsePolicy(source: string): PolicyDoc {
  const tokens = tokenize(source);
  const parser = new Parser(source, tokens);
  const doc = parser.parseDocument();
  // After the body only whitespace/comments may remain, and the tokenizer
  // already dropped those — so the cursor must sit exactly on `eof`.
  // This rejects a second `policy` header in the same source, stray `;`,
  // and every other "trailing garbage" variant.
  if (!parser.atEnd()) {
    parseError(
      source,
      parser.current(),
      "end of input after the policy body (one document per source; a second `policy` header needs its own record)",
    );
  }
  deepFreeze(doc);
  return doc;
}
