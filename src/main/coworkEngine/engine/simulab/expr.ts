// Safe expression evaluator for scenario logic. Expressions are parsed by a
// tokenizer and recursive-descent parser and walked as an AST. There is no
// eval and no dynamic code construction, so a scenario definition cannot
// introduce executable behavior.

type BinaryOp = '+' | '-' | '*' | '/' | '%' | '^' | '==' | '!=' | '<' | '<=' | '>' | '>=' | '&&' | '||';

export type ExprAst =
  | { readonly k: 'num'; readonly v: number }
  | { readonly k: 'ident'; readonly name: string }
  | { readonly k: 'un'; readonly op: '-' | '+' | '!'; readonly arg: ExprAst }
  | { readonly k: 'bin'; readonly op: BinaryOp; readonly l: ExprAst; readonly r: ExprAst }
  | { readonly k: 'cond'; readonly c: ExprAst; readonly t: ExprAst; readonly f: ExprAst }
  | { readonly k: 'call'; readonly name: string; readonly args: readonly ExprAst[] };

export class SimExpressionError extends Error {
  readonly code = 'simulab.expression';
  readonly position: number;
  readonly expression: string;

  constructor(message: string, expression: string, position: number) {
    super(`${message} (position ${position}) in "${expression}"`);
    this.name = 'SimExpressionError';
    this.position = position;
    this.expression = expression;
  }
}

type Token =
  | { readonly t: 'num'; readonly v: number; readonly pos: number }
  | { readonly t: 'ident'; readonly v: string; readonly pos: number }
  | { readonly t: 'op'; readonly v: string; readonly pos: number };

const TWO_CHAR_OPS: readonly string[] = Object.freeze(['<=', '>=', '==', '!=', '&&', '||']);
const ONE_CHAR_OPS: readonly string[] = Object.freeze(['+', '-', '*', '/', '%', '^', '<', '>', '!', '?', ':', '(', ')', ',']);

function isDigit(ch: string): boolean { return ch >= '0' && ch <= '9'; }
function isIdentStart(ch: string): boolean { return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_'; }
function isIdentBody(ch: string): boolean { return isIdentStart(ch) || isDigit(ch); }

function tokenize(src: string): readonly Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
    if (isDigit(ch)) {
      const start = i;
      while (i < src.length && (isDigit(src[i]) || src[i] === '.')) i++;
      if (i < src.length && (src[i] === 'e' || src[i] === 'E')) {
        const save = i;
        i++;
        if (i < src.length && (src[i] === '+' || src[i] === '-')) i++;
        if (i < src.length && isDigit(src[i])) {
          while (i < src.length && isDigit(src[i])) i++;
        } else {
          i = save;
        }
      }
      const raw = src.slice(start, i);
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new SimExpressionError(`invalid number literal "${raw}"`, src, start);
      tokens.push({ t: 'num', v: value, pos: start });
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      while (i < src.length && (isIdentBody(src[i]) || src[i] === '.')) i++;
      const raw = src.slice(start, i);
      if (raw.endsWith('.') || raw.includes('..')) throw new SimExpressionError(`malformed dotted identifier "${raw}"`, src, start);
      tokens.push({ t: 'ident', v: raw, pos: start });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (TWO_CHAR_OPS.includes(two)) { tokens.push({ t: 'op', v: two, pos: i }); i += 2; continue; }
    if (ONE_CHAR_OPS.includes(ch)) { tokens.push({ t: 'op', v: ch, pos: i }); i++; continue; }
    throw new SimExpressionError(`unexpected character "${ch}"`, src, i);
  }
  return tokens;
}

class Parser {
  private pos = 0;

  constructor(private readonly tokens: readonly Token[], private readonly src: string) {}

  parseTop(): ExprAst {
    const node = this.parseTernary();
    if (this.pos < this.tokens.length) {
      const token = this.tokens[this.pos];
      throw new SimExpressionError(`unexpected trailing token "${token.v}"`, this.src, token.pos);
    }
    return node;
  }

  private peek(): Token | undefined { return this.tokens[this.pos]; }

  private next(): Token {
    const token = this.tokens[this.pos];
    if (token === undefined) throw new SimExpressionError('unexpected end of expression', this.src, this.src.length);
    this.pos++;
    return token;
  }

  private expectOp(op: string): void {
    const token = this.next();
    if (token.t !== 'op' || token.v !== op) throw new SimExpressionError(`expected "${op}"`, this.src, token.pos);
  }

  private matchOp(op: string): boolean {
    const token = this.peek();
    if (token !== undefined && token.t === 'op' && token.v === op) { this.pos++; return true; }
    return false;
  }

  private parseTernary(): ExprAst {
    const condition = this.parseOr();
    if (this.matchOp('?')) {
      const whenTrue = this.parseTernary();
      this.expectOp(':');
      return { k: 'cond', c: condition, t: whenTrue, f: this.parseTernary() };
    }
    return condition;
  }

  private parseOr(): ExprAst {
    let node = this.parseAnd();
    while (this.matchOp('||')) node = { k: 'bin', op: '||', l: node, r: this.parseAnd() };
    return node;
  }

  private parseAnd(): ExprAst {
    let node = this.parseEquality();
    while (this.matchOp('&&')) node = { k: 'bin', op: '&&', l: node, r: this.parseEquality() };
    return node;
  }

  private parseEquality(): ExprAst {
    let node = this.parseComparison();
    for (;;) {
      if (this.matchOp('==')) node = { k: 'bin', op: '==', l: node, r: this.parseComparison() };
      else if (this.matchOp('!=')) node = { k: 'bin', op: '!=', l: node, r: this.parseComparison() };
      else return node;
    }
  }

  private parseComparison(): ExprAst {
    let node = this.parseAdditive();
    for (;;) {
      if (this.matchOp('<')) node = { k: 'bin', op: '<', l: node, r: this.parseAdditive() };
      else if (this.matchOp('<=')) node = { k: 'bin', op: '<=', l: node, r: this.parseAdditive() };
      else if (this.matchOp('>')) node = { k: 'bin', op: '>', l: node, r: this.parseAdditive() };
      else if (this.matchOp('>=')) node = { k: 'bin', op: '>=', l: node, r: this.parseAdditive() };
      else return node;
    }
  }

  private parseAdditive(): ExprAst {
    let node = this.parseMultiplicative();
    for (;;) {
      if (this.matchOp('+')) node = { k: 'bin', op: '+', l: node, r: this.parseMultiplicative() };
      else if (this.matchOp('-')) node = { k: 'bin', op: '-', l: node, r: this.parseMultiplicative() };
      else return node;
    }
  }

  private parseMultiplicative(): ExprAst {
    let node = this.parsePower();
    for (;;) {
      if (this.matchOp('*')) node = { k: 'bin', op: '*', l: node, r: this.parsePower() };
      else if (this.matchOp('/')) node = { k: 'bin', op: '/', l: node, r: this.parsePower() };
      else if (this.matchOp('%')) node = { k: 'bin', op: '%', l: node, r: this.parsePower() };
      else return node;
    }
  }

  private parsePower(): ExprAst {
    const base = this.parseUnary();
    return this.matchOp('^') ? { k: 'bin', op: '^', l: base, r: this.parsePower() } : base;
  }

  private parseUnary(): ExprAst {
    const token = this.peek();
    if (token !== undefined && token.t === 'op' && (token.v === '-' || token.v === '+' || token.v === '!')) {
      this.pos++;
      return { k: 'un', op: token.v as '-' | '+' | '!', arg: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprAst {
    const token = this.next();
    if (token.t === 'num') return { k: 'num', v: token.v };
    if (token.t === 'ident') {
      const next = this.peek();
      if (next !== undefined && next.t === 'op' && next.v === '(') {
        this.pos++;
        const args: ExprAst[] = [];
        if (!this.matchOp(')')) {
          for (;;) {
            args.push(this.parseTernary());
            if (this.matchOp(',')) continue;
            this.expectOp(')');
            break;
          }
        }
        return { k: 'call', name: token.v, args };
      }
      return { k: 'ident', name: token.v };
    }
    if (token.t === 'op' && token.v === '(') {
      const inner = this.parseTernary();
      this.expectOp(')');
      return inner;
    }
    throw new SimExpressionError(`unexpected token "${token.v}"`, this.src, token.pos);
  }
}

export function compileExpression(src: string, maxLength = 2000): ExprAst {
  if (typeof src !== 'string' || src.trim().length === 0) throw new SimExpressionError('expression is empty', String(src), 0);
  if (src.length > maxLength) throw new SimExpressionError(`expression exceeds the ${maxLength}-character limit`, src.slice(0, 64), maxLength);
  return new Parser(tokenize(src), src).parseTop();
}

export function collectIdentifiers(ast: ExprAst): readonly string[] {
  const seen = new Set<string>();
  const walk = (node: ExprAst): void => {
    switch (node.k) {
      case 'num': break;
      case 'ident': seen.add(node.name); break;
      case 'un': walk(node.arg); break;
      case 'bin': walk(node.l); walk(node.r); break;
      case 'cond': walk(node.c); walk(node.t); walk(node.f); break;
      case 'call': for (const arg of node.args) walk(arg); break;
    }
  };
  walk(ast);
  return [...seen];
}

const FUNCTIONS: Readonly<Record<string, { readonly arity: number | null; readonly fn: (args: readonly number[]) => number }>> = Object.freeze({
  min: { arity: null, fn: (a) => Math.min(...a) },
  max: { arity: null, fn: (a) => Math.max(...a) },
  clamp: { arity: 3, fn: (a) => Math.min(Math.max(a[0], a[1]), a[2]) },
  abs: { arity: 1, fn: (a) => Math.abs(a[0]) },
  floor: { arity: 1, fn: (a) => Math.floor(a[0]) },
  ceil: { arity: 1, fn: (a) => Math.ceil(a[0]) },
  round: { arity: 1, fn: (a) => Math.round(a[0]) },
  sqrt: { arity: 1, fn: (a) => Math.sqrt(a[0]) },
  pow: { arity: 2, fn: (a) => Math.pow(a[0], a[1]) },
  exp: { arity: 1, fn: (a) => Math.exp(a[0]) },
  log: { arity: 1, fn: (a) => Math.log(a[0]) },
  sign: { arity: 1, fn: (a) => Math.sign(a[0]) }
});

const CONSTANTS: Readonly<Record<string, number>> = Object.freeze({ true: 1, false: 0, pi: Math.PI, e: Math.E });

export interface EvalScope {
  readonly root: Readonly<Record<string, unknown>>;
  readonly params?: Readonly<Record<string, number>>;
  readonly onWarn?: (message: string) => void;
}

function coerceLeaf(value: unknown, name: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  throw new SimExpressionError(`identifier "${name}" resolved to a non-numeric value`, name, 0);
}

function resolveIdentifier(name: string, scope: EvalScope): number {
  const segments = name.split('.');
  let current: unknown = scope.root;
  let resolved = true;
  for (const segment of segments) {
    if (current !== null && typeof current === 'object' && !Array.isArray(current) && segment in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[segment];
      continue;
    }
    resolved = false;
    break;
  }
  if (resolved) return coerceLeaf(current, name);
  if (segments.length === 1) {
    if (scope.params !== undefined && name in scope.params && typeof scope.params[name] === 'number') return scope.params[name];
    if (name in CONSTANTS) return CONSTANTS[name];
  }
  throw new SimExpressionError(`unknown identifier "${name}"`, name, 0);
}

function truthy(value: number): boolean { return value !== 0; }

function guard(value: number, op: string, scope: EvalScope): number {
  if (Number.isFinite(value)) return value;
  scope.onWarn?.(`${op} produced a non-finite value; saturated to 0`);
  return 0;
}

export function evaluateExpression(ast: ExprAst, scope: EvalScope): number {
  switch (ast.k) {
    case 'num': return ast.v;
    case 'ident': return resolveIdentifier(ast.name, scope);
    case 'un': {
      const value = evaluateExpression(ast.arg, scope);
      if (ast.op === '-') return guard(-value, 'unary -', scope);
      if (ast.op === '+') return value;
      return value === 0 ? 1 : 0;
    }
    case 'cond':
      return truthy(evaluateExpression(ast.c, scope))
        ? evaluateExpression(ast.t, scope)
        : evaluateExpression(ast.f, scope);
    case 'call': {
      if (ast.name === 'if') {
        if (ast.args.length !== 3) throw new SimExpressionError('if() takes exactly 3 arguments', ast.name, 0);
        return truthy(evaluateExpression(ast.args[0], scope))
          ? evaluateExpression(ast.args[1], scope)
          : evaluateExpression(ast.args[2], scope);
      }
      const builtin = FUNCTIONS[ast.name];
      if (builtin === undefined) throw new SimExpressionError(`unknown function "${ast.name}"`, ast.name, 0);
      if (builtin.arity !== null && ast.args.length !== builtin.arity) {
        throw new SimExpressionError(`${ast.name}() takes ${builtin.arity} argument(s)`, ast.name, 0);
      }
      if (builtin.arity === null && ast.args.length === 0) {
        throw new SimExpressionError(`${ast.name}() requires at least 1 argument`, ast.name, 0);
      }
      return guard(builtin.fn(ast.args.map((arg) => evaluateExpression(arg, scope))), `${ast.name}()`, scope);
    }
    case 'bin': {
      const op = ast.op;
      if (op === '&&') {
        return truthy(evaluateExpression(ast.l, scope)) ? (truthy(evaluateExpression(ast.r, scope)) ? 1 : 0) : 0;
      }
      if (op === '||') {
        return truthy(evaluateExpression(ast.l, scope)) ? 1 : (truthy(evaluateExpression(ast.r, scope)) ? 1 : 0);
      }
      const left = evaluateExpression(ast.l, scope);
      const right = evaluateExpression(ast.r, scope);
      switch (op) {
        case '+': return guard(left + right, '+', scope);
        case '-': return guard(left - right, '-', scope);
        case '*': return guard(left * right, '*', scope);
        case '/':
          if (right === 0) { scope.onWarn?.('division by zero; saturated to 0'); return 0; }
          return guard(left / right, '/', scope);
        case '%':
          if (right === 0) { scope.onWarn?.('modulo by zero; saturated to 0'); return 0; }
          return guard(left % right, '%', scope);
        case '^': return guard(Math.pow(left, right), '^', scope);
        case '==': return left === right ? 1 : 0;
        case '!=': return left !== right ? 1 : 0;
        case '<': return left < right ? 1 : 0;
        case '<=': return left <= right ? 1 : 0;
        case '>': return left > right ? 1 : 0;
        case '>=': return left >= right ? 1 : 0;
      }
    }
  }
}

export function evalInline(src: string, scope: EvalScope, maxLength = 2000): number {
  return evaluateExpression(compileExpression(src, maxLength), scope);
}
