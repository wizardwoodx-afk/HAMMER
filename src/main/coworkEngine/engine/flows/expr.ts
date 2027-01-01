// Safe expression language: recursive-descent parser and tree-walk evaluator.

/**
 * Branch predicates and trigger filters run through this module and nothing
 * else. There is no eval, no Function constructor, no dynamic property access:
 * the language reaches only the injected JSON scope. Comparisons are total
 * over scalars so an untrusted predicate cannot crash a run.
 *
 * Grammar (whitespace ignored):
 *
 *   expr       := or
 *   or         := and ( 'or' and )*
 *   and        := equality ( 'and' equality )*
 *   equality   := relational ( ('==' | '!=' | 'in') relational )*
 *   relational := additive ( ('<' | '<=' | '>' | '>=') additive )*
 *   additive   := multiplicative ( ('+' | '-') multiplicative )*
 *   multiplicative := unary ( ('*' | '/' | '%') unary )*
 *   unary      := ('not' | '-') unary | primary
 *   primary    := literal | '$' path? | identifier path? | call | '(' expr ')' | list
 *   call       := identifier '(' [expr (',' expr)*] ')'
 *   path       := ('.' identifier | '[' string|number ']')*
 */

import type { ExprAst, ExprBinaryOp, JsonObject, JsonValue } from './types';

/** Maximum accepted expression length. */
export const MAX_EXPRESSION_LENGTH = 600;
/** Maximum parser recursion depth. */
export const MAX_EXPRESSION_DEPTH = 48;
const MAX_FIELD_PATH = 12;
const MAX_LIST_ITEMS = 64;
const MAX_CALL_ARGS = 6;

/** Typed parse error carrying the offending position. */
export class ExpressionSyntaxError extends Error {
  readonly position: number;
  constructor(message: string, position: number) {
    super(`${message} (at ${position})`);
    this.name = 'ExpressionSyntaxError';
    this.position = position;
  }
}

/* -------------------------------------------------------------------------- */
/* Tokenizer                                                                  */
/* -------------------------------------------------------------------------- */

type TokenType = 'number' | 'string' | 'identifier' | 'keyword' | 'op' | 'punct' | 'eof';

interface Token {
  readonly type: TokenType;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

const KEYWORDS: readonly string[] = ['and', 'or', 'not', 'in', 'true', 'false', 'null'];
const TWO_CHAR_OPS: readonly string[] = ['==', '!=', '<=', '>='];
const ONE_CHAR_OPS: readonly string[] = ['<', '>', '+', '-', '*', '/', '%'];
const PUNCT: readonly string[] = ['(', ')', '[', ']', ',', '.', '$'];

function isDigit(value: string | undefined): boolean {
  return value !== undefined && /[0-9]/.test(value);
}

function isIdentStart(value: string | undefined): boolean {
  return value !== undefined && /[A-Za-z_]/.test(value);
}

function isIdentPart(value: string | undefined): boolean {
  return value !== undefined && /[A-Za-z0-9_]/.test(value);
}

function tokenize(source: string): readonly Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i] ?? '';
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i += 1;
      continue;
    }
    if (isDigit(c)) {
      const start = i;
      while (i < source.length && isDigit(source[i])) i += 1;
      if (source[i] === '.' && isDigit(source[i + 1] ?? '')) {
        i += 1;
        while (i < source.length && isDigit(source[i])) i += 1;
      }
      tokens.push({ type: 'number', value: source.slice(start, i), start, end: i });
      continue;
    }
    if (c === '"' || c === "'") {
      const start = i;
      const quote = c;
      i += 1;
      let out = '';
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') {
          const esc = source[i + 1] ?? '';
          if (esc === quote || esc === '\\' || esc === '/') out += esc;
          else if (esc === 'n') out += '\n';
          else if (esc === 't') out += '\t';
          else throw new ExpressionSyntaxError(`unsupported escape \\${esc}`, start);
          i += 2;
          continue;
        }
        out += source[i];
        i += 1;
      }
      if (i >= source.length) throw new ExpressionSyntaxError('unterminated string', start);
      i += 1;
      tokens.push({ type: 'string', value: out, start, end: i });
      continue;
    }
    if (isIdentStart(c)) {
      const start = i;
      while (i < source.length && isIdentPart(source[i])) i += 1;
      const word = source.slice(start, i);
      tokens.push({
        type: KEYWORDS.includes(word) ? 'keyword' : 'identifier',
        value: word,
        start,
        end: i,
      });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (TWO_CHAR_OPS.includes(two)) {
      tokens.push({ type: 'op', value: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (ONE_CHAR_OPS.includes(c)) {
      tokens.push({ type: 'op', value: c, start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (PUNCT.includes(c)) {
      tokens.push({ type: 'punct', value: c, start: i, end: i + 1 });
      i += 1;
      continue;
    }
    throw new ExpressionSyntaxError(`unexpected character '${c}'`, i);
  }
  tokens.push({ type: 'eof', value: '', start: source.length, end: source.length });
  return tokens;
}

/* -------------------------------------------------------------------------- */
/* Parser                                                                     */
/* -------------------------------------------------------------------------- */

class Parser {
  private index = 0;
  private depth = 0;

  constructor(
    private readonly tokens: readonly Token[],
    private readonly source: string,
  ) {}

  parseExpression(): ExprAst {
    const ast = this.parseOr();
    const token = this.peek();
    if (token.type !== 'eof') {
      throw new ExpressionSyntaxError(`unexpected '${this.describe(token)}' after expression`, token.start);
    }
    return ast;
  }

  private peek(): Token {
    return this.tokens[this.index] ?? { type: 'eof', value: '', start: this.source.length, end: this.source.length };
  }

  private next(): Token {
    const token = this.peek();
    this.index += 1;
    return token;
  }

  private describe(token: Token): string {
    return token.type === 'eof' ? 'end of expression' : token.value;
  }

  private expectPunct(value: string): Token {
    const token = this.next();
    if (token.type !== 'punct' || token.value !== value) {
      throw new ExpressionSyntaxError(`expected '${value}', found '${this.describe(token)}'`, token.start);
    }
    return token;
  }

  private enter(): void {
    this.depth += 1;
    if (this.depth > MAX_EXPRESSION_DEPTH) {
      throw new ExpressionSyntaxError('expression nesting too deep', this.peek().start);
    }
  }

  private exit(): void {
    this.depth -= 1;
  }

  private parseOr(): ExprAst {
    this.enter();
    const operands: ExprAst[] = [this.parseAnd()];
    for (;;) {
      const token = this.peek();
      if (token.type === 'keyword' && token.value === 'or') {
        this.next();
        operands.push(this.parseAnd());
        continue;
      }
      break;
    }
    this.exit();
    return operands.length === 1 ? (operands[0] as ExprAst) : { kind: 'logical', op: 'or', operands };
  }

  private parseAnd(): ExprAst {
    this.enter();
    const operands: ExprAst[] = [this.parseEquality()];
    for (;;) {
      const token = this.peek();
      if (token.type === 'keyword' && token.value === 'and') {
        this.next();
        operands.push(this.parseEquality());
        continue;
      }
      break;
    }
    this.exit();
    return operands.length === 1 ? (operands[0] as ExprAst) : { kind: 'logical', op: 'and', operands };
  }

  private parseEquality(): ExprAst {
    this.enter();
    let left = this.parseRelational();
    for (;;) {
      const token = this.peek();
      if (token.type === 'op' && (token.value === '==' || token.value === '!=')) {
        this.next();
        left = { kind: 'binary', op: token.value as ExprBinaryOp, left, right: this.parseRelational() };
        continue;
      }
      if (token.type === 'keyword' && token.value === 'in') {
        this.next();
        left = { kind: 'in', operand: left, values: this.parseListTail() };
        continue;
      }
      break;
    }
    this.exit();
    return left;
  }

  private parseListTail(): readonly ExprAst[] {
    this.expectPunct('[');
    const items: ExprAst[] = [];
    for (;;) {
      const token = this.peek();
      if (token.type === 'punct' && token.value === ']') {
        this.next();
        break;
      }
      if (items.length >= MAX_LIST_ITEMS) throw new ExpressionSyntaxError('list literal too long', token.start);
      items.push(this.parseOr());
      const comma = this.peek();
      if (comma.type === 'punct' && comma.value === ',') {
        this.next();
        continue;
      }
      this.expectPunct(']');
      break;
    }
    return items;
  }

  private parseRelational(): ExprAst {
    this.enter();
    let left = this.parseAdditive();
    for (;;) {
      const token = this.peek();
      if (token.type === 'op' && ['<', '<=', '>', '>='].includes(token.value)) {
        this.next();
        left = { kind: 'binary', op: token.value as ExprBinaryOp, left, right: this.parseAdditive() };
        continue;
      }
      break;
    }
    this.exit();
    return left;
  }

  private parseAdditive(): ExprAst {
    this.enter();
    let left = this.parseMultiplicative();
    for (;;) {
      const token = this.peek();
      if (token.type === 'op' && (token.value === '+' || token.value === '-')) {
        this.next();
        left = { kind: 'binary', op: token.value as ExprBinaryOp, left, right: this.parseMultiplicative() };
        continue;
      }
      break;
    }
    this.exit();
    return left;
  }

  private parseMultiplicative(): ExprAst {
    this.enter();
    let left = this.parseUnary();
    for (;;) {
      const token = this.peek();
      if (token.type === 'op' && ['*', '/', '%'].includes(token.value)) {
        this.next();
        left = { kind: 'binary', op: token.value as ExprBinaryOp, left, right: this.parseUnary() };
        continue;
      }
      break;
    }
    this.exit();
    return left;
  }

  private parseUnary(): ExprAst {
    this.enter();
    const token = this.peek();
    if (token.type === 'keyword' && token.value === 'not') {
      this.next();
      const operand = this.parseUnary();
      this.exit();
      return { kind: 'unary', op: 'not', operand };
    }
    if (token.type === 'op' && token.value === '-') {
      this.next();
      const operand = this.parseUnary();
      this.exit();
      return { kind: 'unary', op: 'minus', operand };
    }
    const primary = this.parsePrimary();
    this.exit();
    return primary;
  }

  private parsePrimary(): ExprAst {
    const token = this.next();
    if (token.type === 'number') {
      const value = Number(token.value);
      if (!Number.isFinite(value)) throw new ExpressionSyntaxError('bad number literal', token.start);
      return { kind: 'literal', value };
    }
    if (token.type === 'string') return { kind: 'literal', value: token.value };
    if (token.type === 'keyword' && token.value === 'true') return { kind: 'literal', value: true };
    if (token.type === 'keyword' && token.value === 'false') return { kind: 'literal', value: false };
    if (token.type === 'keyword' && token.value === 'null') return { kind: 'literal', value: null };
    if (token.type === 'punct' && token.value === '$') {
      const next = this.peek();
      if (next.type === 'punct' && next.value === '.') {
        this.next();
        return this.parsePath([], true);
      }
      return { kind: 'field', path: [] };
    }
    if (token.type === 'punct' && token.value === '(') {
      const inner = this.parseOr();
      this.expectPunct(')');
      return inner;
    }
    if (token.type === 'punct' && token.value === '[') {
      this.index -= 1;
      return { kind: 'list', items: this.parseListTail() };
    }
    if (token.type === 'identifier') {
      const next = this.peek();
      if (next.type === 'punct' && next.value === '(') return this.parseCall(token.value, token.start);
      return this.parsePathFrom(token.value, [], token.start);
    }
    throw new ExpressionSyntaxError(`unexpected '${this.describe(token)}'`, token.start);
  }

  private parseCall(name: string, start: number): ExprAst {
    this.expectPunct('(');
    const args: ExprAst[] = [];
    for (;;) {
      const token = this.peek();
      if (token.type === 'punct' && token.value === ')') {
        this.next();
        break;
      }
      if (args.length >= MAX_CALL_ARGS) throw new ExpressionSyntaxError('too many call arguments', token.start);
      args.push(this.parseOr());
      const comma = this.peek();
      if (comma.type === 'punct' && comma.value === ',') {
        this.next();
        continue;
      }
      this.expectPunct(')');
      break;
    }
    if (!isKnownFunction(name)) throw new ExpressionSyntaxError(`unknown function '${name}'`, start);
    return { kind: 'call', name, args };
  }

  private parsePath(base: readonly string[], rooted: boolean): ExprAst {
    void rooted;
    const first = this.next();
    if (first.type !== 'identifier') {
      throw new ExpressionSyntaxError(`expected field name after '.', found '${this.describe(first)}'`, first.start);
    }
    return this.parsePathFrom(first.value, base, first.start);
  }

  private parsePathFrom(head: string, base: readonly string[], start: number): ExprAst {
    const path: string[] = [...base, head];
    for (;;) {
      const token = this.peek();
      if (token.type === 'punct' && token.value === '.') {
        this.next();
        const member = this.next();
        if (member.type !== 'identifier') {
          throw new ExpressionSyntaxError(`expected field name after '.', found '${this.describe(member)}'`, member.start);
        }
        path.push(member.value);
        if (path.length > MAX_FIELD_PATH) throw new ExpressionSyntaxError('field path too long', start);
        continue;
      }
      if (token.type === 'punct' && token.value === '[') {
        this.next();
        const key = this.next();
        if (key.type !== 'string' && key.type !== 'number') {
          throw new ExpressionSyntaxError('field index must be a string or number literal', key.start);
        }
        path.push(key.value);
        this.expectPunct(']');
        if (path.length > MAX_FIELD_PATH) throw new ExpressionSyntaxError('field path too long', start);
        continue;
      }
      break;
    }
    return { kind: 'field', path };
  }
}

/* -------------------------------------------------------------------------- */
/* Function table                                                             */
/* -------------------------------------------------------------------------- */

const KNOWN_FUNCTIONS: Readonly<Record<string, number>> = Object.freeze({
  len: 1,
  contains: 2,
  startsWith: 2,
  endsWith: 2,
  lower: 1,
  upper: 1,
  trim: 1,
  abs: 1,
  min: 2,
  max: 2,
  coalesce: 2,
  typeofValue: 1,
  has: 2,
  isEmpty: 1,
  round: 1,
  floor: 1,
  ceil: 1,
  number: 1,
  string: 1,
});

/** True when `name` is a supported builtin function. */
export function isKnownFunction(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(KNOWN_FUNCTIONS, name);
}

/** Names of every supported builtin function. */
export function knownFunctionNames(): readonly string[] {
  return Object.keys(KNOWN_FUNCTIONS);
}

/* -------------------------------------------------------------------------- */
/* Compile API                                                                */
/* -------------------------------------------------------------------------- */

/** Parse an expression into an AST; throws ExpressionSyntaxError on bad input. */
export function compileExpression(source: string): ExprAst {
  if (typeof source !== 'string') throw new ExpressionSyntaxError('expression must be a string', 0);
  if (source.trim().length === 0) throw new ExpressionSyntaxError('expression is empty', 0);
  if (source.length > MAX_EXPRESSION_LENGTH) {
    throw new ExpressionSyntaxError(`expression exceeds ${MAX_EXPRESSION_LENGTH} characters`, MAX_EXPRESSION_LENGTH);
  }
  return new Parser(tokenize(source), source).parseExpression();
}

/** Parse or return null for callers that treat a bad expression as absent. */
export function tryCompileExpression(source: string): ExprAst | null {
  try {
    return compileExpression(source);
  } catch {
    return null;
  }
}

/** Validate without keeping the AST; returns an issue message or null. */
export function validateExpression(source: string): string | null {
  try {
    compileExpression(source);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'invalid expression';
  }
}

/* -------------------------------------------------------------------------- */
/* Evaluation                                                                 */
/* -------------------------------------------------------------------------- */

/** The JSON-only scope an expression may read. */
export interface ExpressionScope {
  readonly run: JsonObject;
  readonly node: JsonObject;
  readonly trigger: JsonObject;
  readonly inputs: Readonly<Record<string, JsonValue>>;
  readonly vars: JsonObject;
  readonly input: JsonValue;
  readonly now: MillisLike;
}

/** Clock value in scope (milliseconds). */
type MillisLike = number;

const MISSING: unique symbol = Symbol('flows.expr.missing');

function lookupPath(scope: ExpressionScope, path: readonly string[]): JsonValue | typeof MISSING {
  if (path.length === 0) {
    return {
      run: scope.run,
      node: scope.node,
      trigger: scope.trigger,
      inputs: scope.inputs,
      vars: scope.vars,
      input: scope.input,
      now: scope.now,
    } as unknown as JsonValue;
  }
  const root = (scope as unknown as Record<string, JsonValue>)[path[0] ?? ''];
  if (root === undefined) return MISSING;
  let cursor: JsonValue = root;
  for (let i = 1; i < path.length; i += 1) {
    if (cursor === null || typeof cursor !== 'object') return MISSING;
    const container = cursor as Record<string, JsonValue>;
    const key = path[i] ?? '';
    if (!Object.prototype.hasOwnProperty.call(container, key)) return MISSING;
    cursor = container[key] ?? null;
  }
  return cursor;
}

function kindRank(value: JsonValue): number {
  if (value === null) return 0;
  if (typeof value === 'boolean') return value ? 2 : 1;
  if (typeof value === 'number') return 3;
  if (typeof value === 'string') return 4;
  return 5;
}

function scalarEquals(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b;
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

function toNumber(value: JsonValue): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function evaluateBinary(op: ExprBinaryOp, left: JsonValue, right: JsonValue): JsonValue {
  switch (op) {
    case '==':
      return scalarEquals(left, right);
    case '!=':
      return !scalarEquals(left, right);
    case '<':
    case '<=':
    case '>':
    case '>=': {
      const lr = kindRank(left);
      const rr = kindRank(right);
      if (lr === rr && (lr === 3 || lr === 4)) {
        const l = left as number | string;
        const r = right as number | string;
        if (op === '<') return l < r;
        if (op === '<=') return l <= r;
        if (op === '>') return l > r;
        return l >= r;
      }
      if (lr !== rr) {
        const ln = toNumber(left);
        const rn = toNumber(right);
        if (ln !== null && rn !== null) {
          if (op === '<') return ln < rn;
          if (op === '<=') return ln <= rn;
          if (op === '>') return ln > rn;
          return ln >= rn;
        }
        return false;
      }
      return false;
    }
    case '+': {
      if (typeof left === 'string' || typeof right === 'string') {
        const ls = typeof left === 'string' ? left : (JSON.stringify(left) ?? 'null');
        const rs = typeof right === 'string' ? right : (JSON.stringify(right) ?? 'null');
        return ls + rs;
      }
      const ln = toNumber(left);
      const rn = toNumber(right);
      if (ln === null || rn === null) return null;
      return ln + rn;
    }
    case '-':
    case '*':
    case '/':
    case '%': {
      const ln = toNumber(left);
      const rn = toNumber(right);
      if (ln === null || rn === null) return null;
      if (op === '-') return ln - rn;
      if (op === '*') return ln * rn;
      if (op === '/') return rn === 0 ? null : ln / rn;
      return rn === 0 ? null : ln % rn;
    }
  }
}

function truthy(value: JsonValue): boolean {
  if (value === null) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return value.length > 0;
  return true;
}

function evaluateCall(name: string, args: readonly JsonValue[]): JsonValue {
  switch (name) {
    case 'len': {
      const value = args[0];
      if (typeof value === 'string') return value.length;
      if (Array.isArray(value)) return value.length;
      if (value !== null && typeof value === 'object') return Object.keys(value).length;
      return 0;
    }
    case 'contains': {
      const [hay, needle] = args;
      if (typeof hay === 'string' && typeof needle === 'string') return hay.includes(needle);
      if (Array.isArray(hay)) return hay.some((item) => scalarEquals(item, needle ?? null));
      if (hay !== null && typeof hay === 'object' && typeof needle === 'string') {
        return Object.prototype.hasOwnProperty.call(hay, needle);
      }
      return false;
    }
    case 'startsWith': {
      const a = args[0];
      const b = args[1];
      return typeof a === 'string' && typeof b === 'string' && a.startsWith(b);
    }
    case 'endsWith': {
      const a = args[0];
      const b = args[1];
      return typeof a === 'string' && typeof b === 'string' && a.endsWith(b);
    }
    case 'lower': {
      const a = args[0];
      return typeof a === 'string' ? a.toLowerCase() : (a ?? null);
    }
    case 'upper': {
      const a = args[0];
      return typeof a === 'string' ? a.toUpperCase() : (a ?? null);
    }
    case 'trim': {
      const a = args[0];
      return typeof a === 'string' ? a.trim() : (a ?? null);
    }
    case 'abs': {
      const n = toNumber(args[0] ?? null);
      return n === null ? null : Math.abs(n);
    }
    case 'min': {
      const l = toNumber(args[0] ?? null);
      const r = toNumber(args[1] ?? null);
      if (l === null) return r;
      if (r === null) return l;
      return Math.min(l, r);
    }
    case 'max': {
      const l = toNumber(args[0] ?? null);
      const r = toNumber(args[1] ?? null);
      if (l === null) return r;
      if (r === null) return l;
      return Math.max(l, r);
    }
    case 'coalesce':
      return args[0] ?? args[1] ?? null;
    case 'typeofValue': {
      const value = args[0];
      if (value === null) return 'null';
      if (Array.isArray(value)) return 'array';
      return typeof value;
    }
    case 'has': {
      const [container, key] = args;
      if (container !== null && typeof container === 'object' && !Array.isArray(container) && typeof key === 'string') {
        return Object.prototype.hasOwnProperty.call(container, key);
      }
      return false;
    }
    case 'isEmpty': {
      const value = args[0];
      if (value === null) return true;
      if (typeof value === 'string') return value.length === 0;
      if (Array.isArray(value)) return value.length === 0;
      if (typeof value === 'object') return Object.keys(value).length === 0;
      return false;
    }
    case 'round': {
      const n = toNumber(args[0] ?? null);
      return n === null ? null : Math.round(n);
    }
    case 'floor': {
      const n = toNumber(args[0] ?? null);
      return n === null ? null : Math.floor(n);
    }
    case 'ceil': {
      const n = toNumber(args[0] ?? null);
      return n === null ? null : Math.ceil(n);
    }
    case 'number':
      return toNumber(args[0] ?? null);
    case 'string': {
      const value = args[0];
      if (typeof value === 'string') return value;
      return JSON.stringify(value) ?? 'null';
    }
    default:
      return null;
  }
}

/** Maximum evaluated nodes per expression: a runtime DoS guard. */
const MAX_EVAL_NODES = 2048;

/** Evaluate an AST against a scope. Unresolvable fields become null. */
export function evaluateExpression(ast: ExprAst, scope: ExpressionScope): JsonValue {
  return evalNode(ast, scope, { remaining: MAX_EVAL_NODES });
}

function evalNode(ast: ExprAst, scope: ExpressionScope, budget: { remaining: number }): JsonValue {
  if (budget.remaining <= 0) return null;
  budget.remaining -= 1;
  switch (ast.kind) {
    case 'literal':
      return ast.value;
    case 'field': {
      const value = lookupPath(scope, ast.path);
      return value === MISSING ? null : value;
    }
    case 'unary': {
      if (ast.op === 'not') return !truthy(evalNode(ast.operand, scope, budget));
      const n = toNumber(evalNode(ast.operand, scope, budget));
      return n === null ? null : -n;
    }
    case 'binary':
      return evaluateBinary(ast.op, evalNode(ast.left, scope, budget), evalNode(ast.right, scope, budget));
    case 'logical': {
      const results: JsonValue[] = [];
      for (const operand of ast.operands) {
        const value = evalNode(operand, scope, budget);
        if (ast.op === 'and' && !truthy(value)) return value;
        if (ast.op === 'or' && truthy(value)) return value;
        results.push(value);
      }
      if (ast.op === 'and') return true;
      return results.length > 0 ? (results[results.length - 1] ?? null) : false;
    }
    case 'in': {
      const operand = evalNode(ast.operand, scope, budget);
      return ast.values.some((item) => scalarEquals(evalNode(item, scope, budget), operand));
    }
    case 'list':
      return ast.items.map((item) => evalNode(item, scope, budget));
    case 'call':
      return evaluateCall(ast.name, ast.args.map((arg) => evalNode(arg, scope, budget)));
  }
}

/** Compile and evaluate in one call. */
export function evalExpression(source: string, scope: ExpressionScope): JsonValue {
  return evaluateExpression(compileExpression(source), scope);
}
