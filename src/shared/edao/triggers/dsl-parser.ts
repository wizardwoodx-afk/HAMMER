/**
 * triggers/dsl-parser.ts — Recursive-descent parser for the condition DSL.
 *
 * Turns the token stream from `dsl-lexer.ts` into the frozen {@link ExprNode}
 * AST defined by the platform contract. The grammar is deliberately small
 * and unambiguous, with one precedence chain (loosest → tightest):
 *
 *   or → and → not → comparison → additive (+ and -) → multiplicative (*)
 *       → unary (- and !) → postfix (.ident and [expr]) → primary
 *
 * Contract details this parser enforces:
 *   - `and` / `or` / `not` are IDENT tokens aliased to operators.
 *   - Comparisons (`== != < <= > >= in contains startsWith endsWith
 *     matches`) are SINGLE and NON-CHANNING — `1 < 2 < 3` is a parse error.
 *   - The comparison words also parse as CALLS: `contains(a, b)` is legal
 *     wherever `a contains b` is.
 *   - Paths like `event.payload.severity` lex as one ident and parse as
 *     `['event', 'payload', 'severity']`; dotted numeric segments
 *     (`event.payload.tags.1`) are ordinary segments.
 *   - Array literals `[a, b]` produce `{ kind: 'array', elements }`.
 *   - Function arity is validated at PARSE time via {@link DSL_FUNCTIONS}.
 *   - Reserved words in value position fail with
 *     `unexpected operator '<word>' — expected a value`.
 *   - Errors are COLLECTED (never thrown raw) with message + pos + tokenText;
 *     the parser recovers and keeps scanning so every problem is reported.
 *   - Every produced node (and its child arrays) is deep-frozen.
 *
 * {@link formatNode} renders an AST back to canonical DSL text. Rendering is
 * round-trip safe: parsing a formatted node yields the identical tree.
 */

import type { ExprNode, ExprParseError, ExprToken } from '../types';
import {
  describeToken, isComparisonWord, isIdentStart, isReservedWord,
  lexExpression, DSL_COMPARISON_OPS,
} from './dsl-lexer';

/** -----------------------------------------------------------------------
 * The builtin function table (arity is validated at parse time)
 * --------------------------------------------------------------------- */

/** One callable in the DSL, with its argument-count bounds. */
export interface DslFunctionSpec {
  readonly name: string;
  readonly minArity: number;
  readonly maxArity: number;
  readonly description: string;
}

/** Every function the evaluator implements, with arity bounds. */
export const DSL_FUNCTIONS: readonly DslFunctionSpec[] = [
  { name: 'has', minArity: 1, maxArity: 1, description: 'true when the value resolved (not null).' },
  { name: 'len', minArity: 1, maxArity: 1, description: 'length of a string (code units) or array.' },
  { name: 'abs', minArity: 1, maxArity: 1, description: 'absolute value of a number.' },
  { name: 'lower', minArity: 1, maxArity: 1, description: 'lowercase a string.' },
  { name: 'upper', minArity: 1, maxArity: 1, description: 'uppercase a string.' },
  { name: 'trim', minArity: 1, maxArity: 1, description: 'trim surrounding whitespace.' },
  { name: 'num', minArity: 1, maxArity: 1, description: 'coerce a string to a number (strict).' },
  { name: 'str', minArity: 1, maxArity: 1, description: 'coerce a scalar to its display string.' },
  { name: 'contains', minArity: 2, maxArity: 2, description: 'substring or array membership test.' },
  { name: 'startsWith', minArity: 2, maxArity: 2, description: 'string prefix test.' },
  { name: 'endsWith', minArity: 2, maxArity: 2, description: 'string suffix test.' },
  { name: 'matches', minArity: 2, maxArity: 2, description: 'glob match (* any run, ? exactly one).' },
  { name: 'coalesce', minArity: 2, maxArity: 8, description: 'first non-null argument (lazy).' },
  { name: 'min', minArity: 2, maxArity: 8, description: 'smallest numeric argument.' },
  { name: 'max', minArity: 2, maxArity: 8, description: 'largest numeric argument.' },
] as const;

/** Look up a function spec by name, or null when unknown. */
export function dslFunctionSpec(name: string): DslFunctionSpec | null {
  for (const spec of DSL_FUNCTIONS) {
    if (spec.name === name) return spec;
  }
  return null;
}

/** -----------------------------------------------------------------------
 * Node builders + freezing
 * --------------------------------------------------------------------- */

/** Build a literal node. */
function literalNode(value: string | number | boolean | null): ExprNode {
  return { kind: 'literal', literal: value };
}

/** Build a path node from already-validated segments. */
function pathNode(segments: readonly string[]): ExprNode {
  return { kind: 'path', path: Object.freeze([...segments]) };
}

/** Build an index node (`base[key]`, where `.ident` becomes a string key). */
function indexNode(base: ExprNode, key: ExprNode): ExprNode {
  return { kind: 'index', left: base, key };
}

/**
 * Deep-freeze an AST: the node itself, its child arrays and every nested
 * node. Parsed trees are shared through the evaluator cache, so they must
 * be immutable.
 */
export function freezeNode(node: ExprNode): ExprNode {
  if (node.path !== undefined) Object.freeze(node.path);
  if (node.args !== undefined) {
    for (const arg of node.args) freezeNode(arg);
    Object.freeze(node.args);
  }
  if (node.elements !== undefined) {
    for (const element of node.elements) freezeNode(element);
    Object.freeze(node.elements);
  }
  if (node.left !== undefined) freezeNode(node.left);
  if (node.right !== undefined) freezeNode(node.right);
  if (node.key !== undefined) freezeNode(node.key);
  return Object.freeze(node);
}

/**
 * Split an ident token into path segments. Returns null when the ident has
 * an empty segment (`a..b`, `a.`) — the caller reports the error.
 */
export function splitPathIdent(text: string): readonly string[] | null {
  const segments = text.split('.');
  for (const segment of segments) {
    if (segment.length === 0) return null;
  }
  return segments;
}

/** -----------------------------------------------------------------------
 * Parse results
 * --------------------------------------------------------------------- */

/** Outcome of parsing one DSL source string. */
export interface ParseResult {
  /** True when there were no errors and a root node exists. */
  readonly ok: boolean;
  /** The recovered AST (present even alongside errors, for diagnostics). */
  readonly node: ExprNode | null;
  /** Every parse + lex error found, in source order. */
  readonly errors: readonly ExprParseError[];
}

/**
 * Parse a condition DSL source string into an AST. Lexes first (lexer
 * errors are merged in), then runs the recursive-descent parser with full
 * error recovery: every problem is collected, none is thrown.
 */
export function parseExpression(source: string): ParseResult {
  const lexed = lexExpression(source);
  const errors: ExprParseError[] = [...lexed.errors];
  const parser = new Parser(source, lexed.tokens, errors);
  const node = parser.parse();
  const ok = errors.length === 0 && node !== null;
  return { ok, node: node === null ? null : freezeNode(node), errors: Object.freeze(errors) };
}

/** -----------------------------------------------------------------------
 * The recursive-descent parser
 * --------------------------------------------------------------------- */

/** Sentinel used where an error already produced a placeholder value. */
const PLACEHOLDER: ExprNode = literalNode(null);

/**
 * Hand-written parser over the token stream. Holds a cursor and an error
 * sink; every production returns a node (a placeholder after an error) so
 * parsing always makes forward progress.
 */
class Parser {
  private index = 0;

  constructor(
    private readonly source: string,
    private readonly tokens: readonly ExprToken[],
    private readonly errors: ExprParseError[],
  ) {}

  /** Token at `offset` from the cursor, or null at end of input. */
  private peek(offset = 0): ExprToken | null {
    const i = this.index + offset;
    return i < this.tokens.length ? (this.tokens[i] as ExprToken) : null;
  }

  /** Consume and return the current token (or null at end of input). */
  private advance(): ExprToken | null {
    const token = this.peek();
    if (token !== null) this.index += 1;
    return token;
  }

  /** Record a parse error anchored at `token` (or end of input). */
  private fail(message: string, token: ExprToken | null): void {
    this.errors.push({
      message,
      pos: token === null ? this.source.length : token.pos,
      tokenText: token === null ? null : token.text,
    });
  }

  /** True when the current token is an op token with exactly this text. */
  private atOp(text: string): boolean {
    const token = this.peek();
    return token !== null && token.kind === 'op' && token.text === text;
  }

  /** True when the current token is an ident token with exactly this text. */
  private atIdent(text: string): boolean {
    const token = this.peek();
    return token !== null && token.kind === 'ident' && token.text === text;
  }

  /** True when the current token can start a comparison (op or word form). */
  private comparisonAhead(): string | null {
    const token = this.peek();
    if (token === null) return null;
    if (token.kind === 'op' && DSL_COMPARISON_OPS.includes(token.text)) return token.text;
    if (token.kind === 'ident' && isComparisonWord(token.text)) return token.text;
    return null;
  }

  // ------------------------------------------------------------------
  // Root
  // ------------------------------------------------------------------

  /** Parse the whole source: one expression, then demand end of input. */
  parse(): ExprNode | null {
    const node = this.parseOr();
    let leftover = this.peek();
    while (leftover !== null) {
      this.fail(`unexpected token '${leftover.text}' after expression`, leftover);
      this.advance();
      leftover = this.peek();
    }
    return node;
  }

  // ------------------------------------------------------------------
  // or → and → not
  // ------------------------------------------------------------------

  /** `a or b` — loosest level, left-associative (`||` aliases `or`). */
  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.atIdent('or') || this.atOp('||')) {
      this.advance();
      const right = this.parseAnd();
      left = { kind: 'or', left, right };
    }
    return left;
  }

  /** `a and b` — left-associative (`&&` aliases `and`). */
  private parseAnd(): ExprNode {
    let left = this.parseNot();
    while (this.atIdent('and') || this.atOp('&&')) {
      this.advance();
      const right = this.parseNot();
      left = { kind: 'and', left, right };
    }
    return left;
  }

  /** `not a` — prefix operator; `not not a` is legal (it loops). */
  private parseNot(): ExprNode {
    if (this.atIdent('not')) {
      this.advance();
      const operand = this.parseNot();
      return { kind: 'not', left: operand };
    }
    return this.parseComparison();
  }

  // ------------------------------------------------------------------
  // comparison — single, non-chaining
  // ------------------------------------------------------------------

  /** One optional comparison; chained comparisons are reported as errors. */
  private parseComparison(): ExprNode {
    let node = this.parseAdditive();
    let operator = this.comparisonAhead();
    if (operator === null) return node;
    this.advance();
    let right = this.parseAdditive();
    node = operator === 'in'
      ? { kind: 'in', left: node, right }
      : { kind: 'binary', operator, left: node, right };
    // Reject chains: `a < b < c`, `a == b in x`, ... The operator is
    // consumed (and a further operand parsed) so recovery can continue.
    let chained = this.comparisonAhead();
    while (chained !== null) {
      const offender = this.peek();
      this.fail(`chained comparison: '${chained}' cannot follow '${operator}' — combine expressions with 'and'/'or' or add parentheses`, offender);
      this.advance();
      right = this.parseAdditive();
      node = chained === 'in'
        ? { kind: 'in', left: node, right }
        : { kind: 'binary', operator: chained, left: node, right };
      operator = chained;
      chained = this.comparisonAhead();
    }
    return node;
  }

  // ------------------------------------------------------------------
  // additive → multiplicative → unary
  // ------------------------------------------------------------------

  /** `a + b`, `a - b` — both are binary here; left-associative. */
  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    for (;;) {
      const token = this.peek();
      if (token === null || token.kind !== 'op' || (token.text !== '+' && token.text !== '-')) return left;
      this.advance();
      const right = this.parseMultiplicative();
      left = { kind: 'binary', operator: token.text, left, right };
    }
  }

  /** `a * b` — multiplication only (no division in this DSL). */
  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    for (;;) {
      const token = this.peek();
      if (token === null || token.kind !== 'op' || token.text !== '*') return left;
      this.advance();
      const right = this.parseUnary();
      left = { kind: 'binary', operator: '*', left, right };
    }
  }

  /** Prefix `-x` and `!x`. */
  private parseUnary(): ExprNode {
    const token = this.peek();
    if (token !== null && token.kind === 'op' && (token.text === '-' || token.text === '!')) {
      this.advance();
      const operand = this.parseUnary();
      return { kind: 'unary', operator: token.text, left: operand };
    }
    return this.parsePostfix();
  }

  // ------------------------------------------------------------------
  // postfix — `.ident` continuation and `[expression]` indexing
  // ------------------------------------------------------------------

  /** Apply any number of `.field` / `[index]` postfixes to a primary. */
  private parsePostfix(): ExprNode {
    let node = this.parsePrimary();
    for (;;) {
      const token = this.peek();
      if (token === null) return node;
      if (token.kind === 'dot') {
        this.advance();
        const field = this.peek();
        if (field === null || field.kind !== 'ident') {
          this.fail(`expected identifier after '.' but found ${describeToken(field)}`, field);
          return node;
        }
        this.advance();
        const segments = splitPathIdent(field.text);
        if (segments === null) {
          this.fail(`empty path segment in '${field.text}'`, field);
          return node;
        }
        for (const segment of segments) {
          node = indexNode(node, literalNode(segment));
        }
        continue;
      }
      if (token.kind === 'lbracket') {
        this.advance();
        const key = this.parseOr();
        const closing = this.peek();
        if (closing === null || closing.kind !== 'rbracket') {
          this.fail(`expected ']' to close '[' but found ${describeToken(closing)}`, closing);
          return indexNode(node, key);
        }
        this.advance();
        node = indexNode(node, key);
        continue;
      }
      return node;
    }
  }

  // ------------------------------------------------------------------
  // primary — literals, paths, calls, parens, array literals
  // ------------------------------------------------------------------

  /** Parse a value: literal, path, call, parenthesized group or array. */
  private parsePrimary(): ExprNode {
    const token = this.peek();
    if (token === null) {
      this.fail('unexpected end of input — expected a value', null);
      return PLACEHOLDER;
    }
    switch (token.kind) {
      case 'number': {
        this.advance();
        return literalNode(Number(token.text));
      }
      case 'string': {
        this.advance();
        return literalNode(token.text);
      }
      case 'boolean': {
        this.advance();
        return literalNode(token.text === 'true');
      }
      case 'null': {
        this.advance();
        return literalNode(null);
      }
      case 'ident': {
        // Comparison words parse as calls when immediately followed by '('.
        if (isComparisonWord(token.text) && this.peek(1)?.kind === 'lparen') {
          return this.parseCall();
        }
        // Reserved words in value position are a hard error — including
        // `not` followed by anything that is not a value.
        const rootSegment = token.text.split('.')[0] ?? token.text;
        if (isReservedWord(rootSegment) || rootSegment === 'in' || isComparisonWord(rootSegment)) {
          this.fail(`unexpected operator '${rootSegment}' — expected a value`, token);
          this.advance();
          return PLACEHOLDER;
        }
        if (this.peek(1)?.kind === 'lparen') {
          return this.parseCall();
        }
        this.advance();
        const segments = splitPathIdent(token.text);
        if (segments === null) {
          this.fail(`empty path segment in '${token.text}'`, token);
          return PLACEHOLDER;
        }
        return pathNode(segments);
      }
      case 'lparen': {
        this.advance();
        const inner = this.parseOr();
        const closing = this.peek();
        if (closing === null || closing.kind !== 'rparen') {
          this.fail(`expected ')' to close '(' but found ${describeToken(closing)}`, closing);
          return inner;
        }
        this.advance();
        return inner;
      }
      case 'lbracket': {
        return this.parseArrayLiteral();
      }
      case 'op': {
        this.fail(`unexpected operator '${token.text}' — expected a value`, token);
        this.advance();
        return PLACEHOLDER;
      }
      default: {
        // rparen / rbracket / comma / dot: report, do NOT consume — the
        // enclosing structure owns these tokens.
        this.fail(`unexpected '${token.text}' — expected a value`, token);
        return PLACEHOLDER;
      }
    }
  }

  /** Parse `name(arg, ...)` — validates the callee and its arity. */
  private parseCall(): ExprNode {
    const nameToken = this.peek();
    if (nameToken === null) return PLACEHOLDER;
    this.advance(); // callee ident
    this.advance(); // '('
    const args: ExprNode[] = [];
    if (this.peek()?.kind === 'rparen') {
      this.advance();
    } else {
      for (;;) {
        args.push(this.parseOr());
        const next = this.peek();
        if (next === null) {
          this.fail(`expected ')' to close argument list of '${nameToken.text}' but found end of input`, null);
          break;
        }
        if (next.kind === 'comma') {
          this.advance();
          if (this.peek()?.kind === 'rparen') break; // trailing comma tolerated
          continue;
        }
        if (next.kind === 'rparen') {
          this.advance();
          break;
        }
        this.fail(`expected ',' or ')' in argument list of '${nameToken.text}' but found ${describeToken(next)}`, next);
        this.advance();
      }
    }
    const spec = dslFunctionSpec(nameToken.text);
    if (spec === null) {
      this.fail(`unknown function '${nameToken.text}'`, nameToken);
    } else if (args.length < spec.minArity || args.length > spec.maxArity) {
      const expected = spec.minArity === spec.maxArity
        ? `exactly ${spec.minArity} argument${spec.minArity === 1 ? '' : 's'}`
        : `between ${spec.minArity} and ${spec.maxArity} arguments`;
      this.fail(`function '${spec.name}' expects ${expected}, got ${args.length}`, nameToken);
    }
    return { kind: 'call', callee: nameToken.text, args: Object.freeze(args) };
  }

  /** Parse an array literal `[a, b, c]` (trailing comma tolerated). */
  private parseArrayLiteral(): ExprNode {
    this.advance(); // '['
    const elements: ExprNode[] = [];
    if (this.peek()?.kind === 'rbracket') {
      this.advance();
      return { kind: 'array', elements: Object.freeze(elements) };
    }
    for (;;) {
      elements.push(this.parseOr());
      const next = this.peek();
      if (next === null) {
        this.fail("expected ']' to close array literal but found end of input", null);
        break;
      }
      if (next.kind === 'comma') {
        this.advance();
        if (this.peek()?.kind === 'rbracket') {
          this.advance(); // consume the closing bracket — trailing comma tolerated
          break;
        }
        continue;
      }
      if (next.kind === 'rbracket') {
        this.advance();
        break;
      }
      this.fail(`expected ',' or ']' in array literal but found ${describeToken(next)}`, next);
      this.advance();
    }
    return { kind: 'array', elements: Object.freeze(elements) };
  }
}

/** -----------------------------------------------------------------------
 * Formatting — AST back to canonical text (round-trip safe)
 * --------------------------------------------------------------------- */

/** Binding power per node shape (higher binds tighter). */
function precedenceOf(node: ExprNode): number {
  switch (node.kind) {
    case 'or': return 1;
    case 'and': return 2;
    case 'not': return 3;
    case 'in': return 4;
    case 'binary': {
      const operator = node.operator ?? '';
      if (DSL_COMPARISON_OPS.includes(operator) || isComparisonWord(operator)) return 4;
      if (operator === '+' || operator === '-') return 5;
      return 6; // '*'
    }
    case 'unary': return 7;
    case 'index': return 8;
    default: return 9; // literal / path / call / array
  }
}

/** Render `text` wrapped in parens when its level binds looser than needed. */
function parenthesize(text: string, level: number, minimum: number): string {
  return level < minimum ? `(${text})` : text;
}

/** Render a literal value in DSL syntax. */
function formatLiteral(value: string | number | boolean | null | undefined): string {
  if (value === undefined) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return 'null';
}

/** Render an index key — string keys always use the bracket form. */
function formatIndexKey(key: ExprNode): string {
  if (key.kind === 'literal' && typeof key.literal === 'string') {
    // Bracket form keeps the render round-trip safe: `a["k"]` re-parses to
    // the same index node, whereas `a.k` would collapse into a path.
    return `["${key.literal}"]`;
  }
  return `[${renderNode(key, 1)}]`;
}

/** Render `node`, parenthesizing children that bind too loosely. */
function renderNode(node: ExprNode, minimum: number): string {
  const level = precedenceOf(node);
  const text = renderBare(node);
  return parenthesize(text, level, minimum);
}

/** Render a node without its own parens. */
function renderBare(node: ExprNode): string {
  switch (node.kind) {
    case 'literal':
      return formatLiteral(node.literal);
    case 'path':
      return (node.path ?? []).join('.');
    case 'or':
      return `${renderNode(node.left as ExprNode, 1)} or ${renderNode(node.right as ExprNode, 2)}`;
    case 'and':
      return `${renderNode(node.left as ExprNode, 2)} and ${renderNode(node.right as ExprNode, 3)}`;
    case 'not':
      return `not ${renderNode(node.left as ExprNode, 3)}`;
    case 'in':
      return `${renderNode(node.left as ExprNode, 5)} in ${renderNode(node.right as ExprNode, 5)}`;
    case 'binary': {
      const operator = node.operator ?? '';
      const childFloor = operator === '*' ? 6 : 5;
      const rightFloor = (operator === '+' || operator === '-') ? childFloor + 1 : childFloor;
      return `${renderNode(node.left as ExprNode, childFloor)} ${operator} ${renderNode(node.right as ExprNode, rightFloor)}`;
    }
    case 'unary':
      return `${node.operator ?? '-'}${renderNode(node.left as ExprNode, 7)}`;
    case 'index':
      return `${renderNode(node.left as ExprNode, 8)}${formatIndexKey(node.key as ExprNode)}`;
    case 'call':
      return `${node.callee ?? '?'}(${(node.args ?? []).map((arg) => renderNode(arg, 1)).join(', ')})`;
    case 'array':
      return `[${(node.elements ?? []).map((element) => renderNode(element, 1)).join(', ')}]`;
    default:
      return '?';
  }
}

/**
 * Render an AST back to canonical condition-DSL text. Arrays render as
 * `[a, b]`; every nested expression keeps exactly the parens needed to
 * re-parse into the identical tree.
 */
export function formatNode(node: ExprNode): string {
  return renderBare(node);
}

/** Does `text` look like a single clean ident segment? (exported for tests) */
export function isIdentTokenText(text: string): boolean {
  return text.length > 0 && isIdentStart(text[0] as string) && text.split('.').every((s) => s.length > 0);
}
