/**
 * Compact virtual machine (blueprint §16.1): deterministic, sandboxed
 * expressions used by plan completion criteria templating, contract
 * checks, and UI badges. NO filesystem, NO network, NO eval — a tree-
 * walking interpreter over a tiny pure expression language.
 *
 * Grammar (pratt-lite):
 *   expr    := or
 *   or      := and ( "||" and )*
 *   and     := cmp ( "&&" cmp )*
 *   cmp     := add ( ("=="|"!="|"<"|"<="|">"|">="|"in"|"contains") add )?
 *   add     := mul ( ("+"|"-") mul )*
 *   mul     := unary ( ("*"|"/"|"%") unary )*
 *   unary   := ("!"|"-")? primary
 *   primary := number | string | true | false | null | ident | "(" expr ")" | "[" args "]" | "{" pairs "}"
 *   call    := ident "(" args ")"
 */

export type TokenKind = "number" | "string" | "ident" | "op" | "punct" | "eof";

export interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  readonly pos: number;
}

export class ExprParseError extends Error {
  constructor(message: string, readonly pos: number) {
    super(`${message} at position ${pos}`);
    this.name = "ExprParseError";
  }
}

const OPERATORS = new Set(["||", "&&", "==", "!=", "<=", ">=", "<", ">", "+", "-", "*", "/", "%", "!"]);
const PUNCT = new Set(["(", ")", "[", "]", "{", "}", ",", ":", "."]);

export function tokenize(source: string): readonly Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/u.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let value = "";
      i += 1;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === "\\") {
          const next = source[i + 1];
          if (next === "n") value += "\n";
          else if (next === "t") value += "\t";
          else value += next ?? "";
          i += 2;
          continue;
        }
        value += source[i]!;
        i += 1;
      }
      if (i >= source.length) {
        throw new ExprParseError("unterminated string", i);
      }
      i += 1;
      tokens.push({ kind: "string", value, pos: i });
      continue;
    }
    if (/[0-9]/u.test(ch) || (ch === "." && /[0-9]/u.test(source[i + 1] ?? ""))) {
      let number = "";
      while (i < source.length && /[0-9.]/u.test(source[i]!)) {
        number += source[i]!;
        i += 1;
      }
      tokens.push({ kind: "number", value: number, pos: i });
      continue;
    }
    if (/[A-Za-z_]/u.test(ch)) {
      let ident = "";
      while (i < source.length && /[A-Za-z0-9_]/u.test(source[i]!)) {
        ident += source[i]!;
        i += 1;
      }
      tokens.push({ kind: "ident", value: ident, pos: i });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (OPERATORS.has(two)) {
      tokens.push({ kind: "op", value: two, pos: i });
      i += 2;
      continue;
    }
    if (OPERATORS.has(ch)) {
      tokens.push({ kind: "op", value: ch, pos: i });
      i += 1;
      continue;
    }
    if (PUNCT.has(ch)) {
      tokens.push({ kind: "punct", value: ch, pos: i });
      i += 1;
      continue;
    }
    throw new ExprParseError(`unexpected character "${ch}"`, i);
  }
  tokens.push({ kind: "eof", value: "", pos: source.length });
  return tokens;
}

/* ------------------------------------------------------------------ *
 * AST
 * ------------------------------------------------------------------ */

export type ExprNode =
  | { readonly kind: "literal"; readonly value: string | number | boolean | null }
  | { readonly kind: "ident"; readonly name: string }
  | { readonly kind: "unary"; readonly op: "!" | "-"; readonly operand: ExprNode }
  | { readonly kind: "binary"; readonly op: string; readonly left: ExprNode; readonly right: ExprNode }
  | { readonly kind: "call"; readonly callee: string; readonly args: readonly ExprNode[] }
  | { readonly kind: "member"; readonly object: ExprNode; readonly property: string }
  | { readonly kind: "index"; readonly object: ExprNode; readonly index: ExprNode }
  | { readonly kind: "array"; readonly items: readonly ExprNode[] }
  | { readonly kind: "object"; readonly entries: readonly { readonly key: string; readonly value: ExprNode }[] };

export function parseExpr(source: string): ExprNode {
  const tokens = tokenize(source);
  if (tokens.length > 5000) {
    throw new ExprParseError(`expression too long (${tokens.length} tokens)`, 0);
  }
  let cursor = 0;
  let depthUsed = 0;
  const peek = (): Token => tokens[cursor] ?? tokens[tokens.length - 1]!;
  const advance = (): Token => tokens[cursor++] ?? peek();
  const expectPunct = (value: string): void => {
    const token = advance();
    if (token.kind !== "punct" || token.value !== value) {
      throw new ExprParseError(`expected "${value}", got "${token.value || "end"}"`, token.pos);
    }
  };

  const parsePostfix = (): ExprNode => {
    let node = parsePrimary();
    while (true) {
      const next = peek();
      if (next.kind === "punct" && (next as { value: string }).value === ".") {
        advance();
        const property = advance();
        if (property.kind !== "ident" && property.kind !== "string") {
          throw new ExprParseError("expected property name after '.'", property.pos);
        }
        node = { kind: "member", object: node, property: property.value };
        continue;
      }
      if (next.kind === "punct" && (next as { value: string }).value === "[") {
        advance();
        const index = parseOr();
        expectPunct("]");
        node = { kind: "index", object: node, index };
        continue;
      }
      return node;
    }
  };

  const parsePrimary = (): ExprNode => {
    const token = advance();
    if (token.kind === "number") {
      return { kind: "literal", value: Number(token.value) };
    }
    if (token.kind === "string") {
      return { kind: "literal", value: token.value };
    }
    if (token.kind === "ident") {
      if (token.value === "true") return { kind: "literal", value: true };
      if (token.value === "false") return { kind: "literal", value: false };
      if (token.value === "null") return { kind: "literal", value: null };
      if (peek().kind === "punct" && (peek() as { value: string }).value === "(") {
        advance();
        const args: ExprNode[] = [];
        if (!(peek().kind === "punct" && (peek() as { value: string }).value === ")")) {
          args.push(parseOr());
          while (peek().kind === "punct" && (peek() as { value: string }).value === ",") {
            advance();
            args.push(parseOr());
          }
        }
        expectPunct(")");
        return { kind: "call", callee: token.value, args };
      }
      return { kind: "ident", name: token.value };
    }
    if (token.kind === "punct" && token.value === "(") {
      depthUsed += 1;
      if (depthUsed > 64) {
        throw new ExprParseError("expression nesting too deep", token.pos);
      }
      const inner = parseOr();
      expectPunct(")");
      depthUsed -= 1;
      return inner;
    }
    if (token.kind === "punct" && token.value === "[") {
      const items: ExprNode[] = [];
      if (!(peek().kind === "punct" && (peek() as { value: string }).value === "]")) {
        items.push(parseOr());
        while (peek().kind === "punct" && (peek() as { value: string }).value === ",") {
          advance();
          items.push(parseOr());
        }
      }
      expectPunct("]");
      return { kind: "array", items };
    }
    if (token.kind === "punct" && token.value === "{") {
      const entries: { key: string; value: ExprNode }[] = [];
      while (!(peek().kind === "punct" && (peek() as { value: string }).value === "}")) {
        const keyToken = advance();
        if (keyToken.kind !== "ident" && keyToken.kind !== "string") {
          throw new ExprParseError("expected object key", keyToken.pos);
        }
        expectPunct(":");
        entries.push({ key: keyToken.value, value: parseOr() });
        if (peek().kind === "punct" && (peek() as { value: string }).value === ",") {
          advance();
        }
      }
      expectPunct("}");
      return { kind: "object", entries };
    }
    throw new ExprParseError(`unexpected token "${token.value || "end"}"`, token.pos);
  };

  const parseUnary = (): ExprNode => {
    const token = peek();
    if (token.kind === "op" && (token.value === "!" || token.value === "-")) {
      advance();
      return { kind: "unary", op: token.value as "!" | "-", operand: parseUnary() };
    }
    return parsePostfix();
  };

  const makeBinary = (next: () => ExprNode, ops: readonly string[]): () => ExprNode => () => {
    let left = next();
    while (peek().kind === "op" && ops.includes((peek() as { value: string }).value)) {
      const op = (advance() as { value: string }).value;
      left = { kind: "binary", op, left, right: next() };
    }
    return left;
  };

  const parseMul = makeBinary(parseUnary, ["*", "/", "%"]);
  const parseAdd = makeBinary(parseMul, ["+", "-"]);
  const parseCmp = makeBinary(parseAdd, ["==", "!=", "<", "<=", ">", ">="]);
  const parseAnd = makeBinary(parseCmp, ["&&"]);
  const parseOr = makeBinary(parseAnd, ["||"]);

  const root = parseOr();
  const tail = peek();
  if (tail.kind !== "eof") {
    throw new ExprParseError(`unexpected trailing input "${tail.value}"`, tail.pos);
  }
  return root;
}

/* ------------------------------------------------------------------ *
 * Evaluator
 * ------------------------------------------------------------------ */

export type ExprValue = string | number | boolean | null | readonly unknown[] | Readonly<Record<string, unknown>>;

export interface ExprScope {
  readonly vars: Readonly<Record<string, ExprValue>>;
  readonly functions?: Readonly<Record<string, (args: readonly ExprValue[]) => ExprValue>>;
}

export class ExprRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExprRuntimeError";
  }
}

/** Built-in pure functions available to every expression. */
export const BUILTIN_FUNCTIONS: Readonly<Record<string, (args: readonly ExprValue[]) => ExprValue>> = {
  len: (args) => {
    const value = args[0];
    if (Array.isArray(value)) return value.length;
    if (typeof value === "string") return value.length;
    if (value !== null && typeof value === "object") return Object.keys(value).length;
    throw new ExprRuntimeError("len() expects a string, array, or object");
  },
  lower: (args) => String(args[0] ?? "").toLowerCase(),
  upper: (args) => String(args[0] ?? "").toUpperCase(),
  trim: (args) => String(args[0] ?? "").trim(),
  contains: (args) => String(args[0] ?? "").includes(String(args[1] ?? "")),
  startsWith: (args) => String(args[0] ?? "").startsWith(String(args[1] ?? "")),
  endsWith: (args) => String(args[0] ?? "").endsWith(String(args[1] ?? "")),
  abs: (args) => Math.abs(Number(args[0] ?? 0)),
  min: (args) => Math.min(...args.map((value) => Number(value))),
  max: (args) => Math.max(...args.map((value) => Number(value))),
  floor: (args) => Math.floor(Number(args[0] ?? 0)),
  ceil: (args) => Math.ceil(Number(args[0] ?? 0)),
  round: (args) => Math.round(Number(args[0] ?? 0)),
  keys: (args) => {
    const value = args[0];
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return Object.keys(value);
    }
    throw new ExprRuntimeError("keys() expects an object");
  },
  join: (args) => {
    const list = args[0];
    const separator = String(args[1] ?? ", ");
    if (Array.isArray(list)) {
      return list.map((item) => String(item)).join(separator);
    }
    throw new ExprRuntimeError("join() expects an array");
  },
  if: (args) => (args[0] === true ? (args[1] ?? null) : (args[2] ?? null)),
  coalesce: (args) => args.find((value) => value !== null && value !== undefined) ?? null,
};

const MAX_DEPTH = 32;
const MAX_STEPS = 10_000;

export function evaluateExpr(node: ExprNode, scope: ExprScope, depth = 0, steps = { count: 0 }): ExprValue {
  if (depth > MAX_DEPTH) {
    throw new ExprRuntimeError("expression nesting too deep");
  }
  steps.count += 1;
  if (steps.count > MAX_STEPS) {
    throw new ExprRuntimeError("expression evaluation exceeded step budget");
  }
  switch (node.kind) {
    case "literal":
      return node.value;
    case "ident": {
      if (!(node.name in scope.vars)) {
        throw new ExprRuntimeError(`unknown variable "${node.name}"`);
      }
      return scope.vars[node.name]!;
    }
    case "unary": {
      const operand = evaluateExpr(node.operand, scope, depth + 1, steps);
      if (node.op === "!") {
        return !truthy(operand);
      }
      const numeric = Number(operand);
      if (!Number.isFinite(numeric)) {
        throw new ExprRuntimeError("unary minus on non-number");
      }
      return -numeric;
    }
    case "array":
      return node.items.map((item) => evaluateExpr(item, scope, depth + 1, steps)) as readonly unknown[];
    case "object": {
      const out: Record<string, ExprValue> = {};
      for (const entry of node.entries) {
        out[entry.key] = evaluateExpr(entry.value, scope, depth + 1, steps);
      }
      return out;
    }
    case "member": {
      const object = evaluateExpr(node.object, scope, depth + 1, steps);
      if (object === null || typeof object !== "object" || Array.isArray(object)) {
        throw new ExprRuntimeError(`cannot read property "${node.property}" of ${object === null ? "null" : typeof object}`);
      }
      const record = object as Record<string, unknown>;
      if (!(node.property in record)) {
        return null;
      }
      return record[node.property] as ExprValue;
    }
    case "index": {
      const object = evaluateExpr(node.object, scope, depth + 1, steps);
      const index = evaluateExpr(node.index, scope, depth + 1, steps);
      if (Array.isArray(object)) {
        const numeric = Number(index);
        if (!Number.isInteger(numeric) || numeric < 0 || numeric >= object.length) {
          return null;
        }
        return object[numeric] as ExprValue;
      }
      if (object !== null && typeof object === "object") {
        const record = object as Record<string, unknown>;
        const key = String(index);
        if (!(key in record)) {
          return null;
        }
        return record[key] as ExprValue;
      }
      if (typeof object === "string") {
        const numeric = Number(index);
        if (!Number.isInteger(numeric) || numeric < 0 || numeric >= object.length) {
          return null;
        }
        return object[numeric]!;
      }
      throw new ExprRuntimeError("index access on a non-indexable value");
    }
    case "call": {
      const fn = scope.functions?.[node.callee] ?? BUILTIN_FUNCTIONS[node.callee];
      if (fn === undefined) {
        throw new ExprRuntimeError(`unknown function "${node.callee}"`);
      }
      const args = node.args.map((arg) => evaluateExpr(arg, scope, depth + 1, steps));
      return fn(args);
    }
    case "binary": {
      if (node.op === "&&") {
        return truthy(evaluateExpr(node.left, scope, depth + 1, steps))
          ? evaluateExpr(node.right, scope, depth + 1, steps)
          : false;
      }
      if (node.op === "||") {
        const left = evaluateExpr(node.left, scope, depth + 1, steps);
        return truthy(left) ? left : evaluateExpr(node.right, scope, depth + 1, steps);
      }
      const left = evaluateExpr(node.left, scope, depth + 1, steps);
      const right = evaluateExpr(node.right, scope, depth + 1, steps);
      switch (node.op) {
        case "+":
          if (typeof left === "string" || typeof right === "string") {
            return `${String(left ?? "")}${String(right ?? "")}`;
          }
          return requireNumber(left) + requireNumber(right);
        case "-":
          return requireNumber(left) - requireNumber(right);
        case "*":
          return requireNumber(left) * requireNumber(right);
        case "/": {
          const divisor = requireNumber(right);
          if (divisor === 0) {
            throw new ExprRuntimeError("division by zero");
          }
          return requireNumber(left) / divisor;
        }
        case "%": {
          const divisor = requireNumber(right);
          if (divisor === 0) {
            throw new ExprRuntimeError("modulo by zero");
          }
          return requireNumber(left) % divisor;
        }
        case "==":
          return deepEqual(left, right);
        case "!=":
          return !deepEqual(left, right);
        case "<":
          return compare(left, right) < 0;
        case "<=":
          return compare(left, right) <= 0;
        case ">":
          return compare(left, right) > 0;
        case ">=":
          return compare(left, right) >= 0;
        default:
          throw new ExprRuntimeError(`unknown operator "${node.op}"`);
      }
    }
  }
}

function truthy(value: ExprValue): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return Object.keys(value).length > 0;
}

function requireNumber(value: ExprValue): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    throw new ExprRuntimeError(`expected a number, got ${typeof value}`);
  }
  return numeric;
}

function compare(left: ExprValue, right: ExprValue): number {
  if (typeof left === "string" && typeof right === "string") {
    return left.localeCompare(right);
  }
  return requireNumber(left) - requireNumber(right);
}

function deepEqual(left: ExprValue, right: ExprValue): boolean {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => deepEqual(item, right[index]!));
  }
  if (left !== null && right !== null && typeof left === "object" && typeof right === "object" && !Array.isArray(left) && !Array.isArray(right)) {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    return leftKeys.length === rightKeys.length && leftKeys.every((key) => key in rightRecord && deepEqual(leftRecord[key] as ExprValue, rightRecord[key] as ExprValue));
  }
  return false;
}

/** One-shot convenience: parse + evaluate with a step budget. */
export function evalExpression(source: string, vars: Readonly<Record<string, ExprValue>>): ExprValue {
  const node = parseExpr(source);
  return evaluateExpr(node, { vars });
}
