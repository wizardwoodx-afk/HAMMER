/**
 * triggers/dsl-eval.ts — Evaluator for the trigger condition DSL.
 *
 * Executes frozen {@link ExprNode} trees from `dsl-parser.ts` against a
 * context of named roots (`event`, `rule`, `metrics`, `world`, `env` —
 * whatever the caller provides). The semantics were tuned to be strict,
 * deterministic and null-aware:
 *
 *   - Paths resolve over nested records and arrays. Dotted NUMERIC
 *     segments index arrays (`event.payload.tags.1`); bracket expressions
 *     evaluate dynamically. An unknown ROOT yields null plus a soft error
 *     naming it: `unresolved path 'nope.thing': 'nope' not found (unknown
 *     context root)`. Resolution stops at the first missing link and names
 *     it. Soft errors never abort evaluation — the value is simply null.
 *   - `==` / `!=` are null-aware and type-strict (no coercion).
 *   - `< <= > >=` accept two numbers OR two strings; anything mixed is a
 *     HARD error: `comparison '<' requires two numbers or two strings, got
 *     number and string`. Hard errors abort evaluation and force `false`.
 *   - `in` works on arrays (deep membership) and strings (substring).
 *   - `contains` is string-in-string or item-in-array; `startsWith` /
 *     `endsWith` are string-only; `matches` is a glob where `*` matches any
 *     run INCLUDING empty (backtracking) and `?` exactly one character.
 *   - `+` adds numbers or concatenates strings; `-` and `*` are
 *     numbers-only; unary `-` is numbers-only.
 *   - `&&` and `||` SHORT-CIRCUIT: the right side is not evaluated at all.
 *   - Truthiness: `false`, `0`, `''`, `null` and `[]` are falsy.
 *   - `coalesce` is lazy (later alternatives are never evaluated); every
 *     other function evaluates its arguments strictly.
 *
 * {@link evaluateCondition} is the rules engine's entry point: it parses
 * (through a bounded source-keyed cache), evaluates and aggregates the
 * outcome into `{ value, parseErrors, evalErrors, compiled }` where parse
 * errors mean `value: false, compiled: false`.
 */

import type { ExprNode, ExprParseError, ExprValue } from '../types';
import { parseExpression } from './dsl-parser';
import type { ParseResult } from './dsl-parser';

/** A runtime DSL value: scalars, frozen arrays, or a nested record. */
export type DslValue =
  | string
  | number
  | boolean
  | null
  | readonly unknown[]
  | Readonly<Record<string, unknown>>;

/** A condition evaluation context: named roots → arbitrary JSON-ish data. */
export type DslContext = Readonly<Record<string, unknown>>;

/** Outcome of evaluating an AST: a value plus soft errors / hard failure. */
export interface EvalOutcome {
  readonly value: DslValue | null;
  readonly errors: readonly string[];
  readonly failed: boolean;
}

/** -----------------------------------------------------------------------
 * Value helpers
 * --------------------------------------------------------------------- */

/** Short type label used in every evaluation error message. */
export function typeLabel(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'object') return 'object';
  if (typeof value === 'function') return 'function';
  return typeof value;
}

/**
 * DSL truthiness: `false`, `0`, `''`, `null` (and `undefined`) and `[]`
 * are falsy; everything else — including empty records — is truthy.
 */
export function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/**
 * Null-aware, type-strict structural equality. Numbers never equal
 * strings; arrays compare element-wise; records compare by their stable
 * serialization; `null == null` is the only equality null participates in.
 */
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === null || b === null) return a === b && a === null;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!valuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) return false;
  if (typeof a === 'object' && typeof b === 'object') {
    return stableString(a) === stableString(b);
  }
  if (typeof a !== typeof b) return false;
  return a === b;
}

/** Stable stringify (sorted keys) used for record equality. */
function stableString(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableString).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableString(record[key])}`).join(',')}}`;
}

/**
 * Glob match where `*` covers any run of characters INCLUDING empty and `?`
 * covers exactly one. Implemented with the classic star-backtracking scan —
 * no regex translation, so `*` never swallows more than it must.
 */
export function globMatch(text: string, pattern: string): boolean {
  let textIndex = 0;
  let patternIndex = 0;
  let starIndex = -1;
  let markIndex = -1;
  while (textIndex < text.length) {
    if (patternIndex < pattern.length && (pattern[patternIndex] === '?'
      || pattern[patternIndex] === text[textIndex])) {
      textIndex += 1;
      patternIndex += 1;
    } else if (patternIndex < pattern.length && pattern[patternIndex] === '*') {
      starIndex = patternIndex;
      markIndex = textIndex;
      patternIndex += 1;
    } else if (starIndex >= 0) {
      patternIndex = starIndex + 1;
      markIndex += 1;
      textIndex = markIndex;
    } else {
      return false;
    }
  }
  while (patternIndex < pattern.length && pattern[patternIndex] === '*') patternIndex += 1;
  return patternIndex === pattern.length;
}

/** Render a DSL value for templates and diagnostics (deterministic text). */
export function renderDslValue(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return stableString(value);
}

/** -----------------------------------------------------------------------
 * Path resolution
 * --------------------------------------------------------------------- */

/** Result of resolving one dotted path against a context. */
export interface PathResolution {
  readonly value: DslValue | null;
  readonly error: string | null;
}

/**
 * Resolve a dotted path over nested records and arrays. Unknown roots and
 * missing links produce null plus a soft error that names the exact
 * segment that failed. Dotted numeric segments index arrays.
 */
export function resolvePathValue(path: readonly string[], context: DslContext): PathResolution {
  if (path.length === 0) {
    return { value: null, error: "unresolved path '': empty path" };
  }
  const joined = path.join('.');
  const root = path[0] as string;
  if (!Object.prototype.hasOwnProperty.call(context, root)) {
    return {
      value: null,
      error: `unresolved path '${joined}': '${root}' not found (unknown context root)`,
    };
  }
  let current: unknown = context[root];
  for (let i = 1; i < path.length; i += 1) {
    const segment = path[i] as string;
    if (current === null || current === undefined) {
      return { value: null, error: `unresolved path '${joined}': '${segment}' not found` };
    }
    if (Array.isArray(current)) {
      if (/^\d+$/.test(segment)) {
        const index = Number(segment);
        if (index >= current.length) {
          return {
            value: null,
            error: `unresolved path '${joined}': index ${index} out of bounds (length ${current.length})`,
          };
        }
        current = current[index];
        continue;
      }
      return { value: null, error: `unresolved path '${joined}': '${segment}' not found` };
    }
    if (typeof current === 'object') {
      const next = (current as Readonly<Record<string, unknown>>)[segment];
      if (next === undefined) {
        return { value: null, error: `unresolved path '${joined}': '${segment}' not found` };
      }
      current = next;
      continue;
    }
    return {
      value: null,
      error: `unresolved path '${joined}': cannot access '${segment}' on a ${typeLabel(current)}`,
    };
  }
  return { value: current as DslValue, error: null };
}

/** -----------------------------------------------------------------------
 * The evaluator
 * --------------------------------------------------------------------- */

/** Thrown internally for HARD evaluation errors (aborts the whole tree). */
class DslEvalError extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = 'DslEvalError';
  }
}

/**
 * Recursive tree walker. Soft errors (unresolved paths, bad index keys)
 * are pushed onto the shared error list and yield null; hard errors
 * (mixed-type comparisons, wrong function arguments) throw and abort.
 */
class Evaluator {
  constructor(
    private readonly context: DslContext,
    private readonly errors: string[],
  ) {}

  /** Record a soft error and yield null. */
  private soft(message: string): null {
    this.errors.push(message);
    return null;
  }

  /** Throw a hard error. */
  private hard(detail: string): never {
    throw new DslEvalError(detail);
  }

  /** Evaluate one node. */
  eval(node: ExprNode): DslValue | null {
    switch (node.kind) {
      case 'literal': {
        if (node.literal === undefined) this.hard('malformed literal node (no value)');
        return node.literal as DslValue | null;
      }
      case 'path': {
        const path = node.path;
        if (path === undefined || path.length === 0) this.hard('malformed path node (no segments)');
        const resolution = resolvePathValue(path as readonly string[], this.context);
        if (resolution.error !== null) return this.soft(resolution.error);
        return resolution.value;
      }
      case 'array': {
        const elements = node.elements ?? [];
        const values: unknown[] = [];
        for (const element of elements) values.push(this.eval(element));
        return Object.freeze(values) as readonly unknown[];
      }
      case 'unary': {
        const operand = this.evalChild(node, 'left');
        const operator = node.operator ?? '-';
        if (operator === '!') return !truthy(operand);
        if (typeof operand !== 'number') this.hard(`unary '-' requires a number, got ${typeLabel(operand)}`);
        return -operand;
      }
      case 'not': {
        const operand = this.evalChild(node, 'left');
        return !truthy(operand);
      }
      case 'and': {
        const left = this.evalChild(node, 'left');
        if (!truthy(left)) return false; // right side NOT evaluated
        return truthy(this.evalChild(node, 'right'));
      }
      case 'or': {
        const left = this.evalChild(node, 'left');
        if (truthy(left)) return true; // right side NOT evaluated
        return truthy(this.evalChild(node, 'right'));
      }
      case 'in': {
        const left = this.evalChild(node, 'left');
        const right = this.evalChild(node, 'right');
        return this.evalIn(left, right);
      }
      case 'binary': {
        const operator = node.operator;
        if (operator === undefined) this.hard('malformed binary node (no operator)');
        const left = this.evalChild(node, 'left');
        const right = this.evalChild(node, 'right');
        return this.evalBinary(operator as string, left, right);
      }
      case 'call': {
        const callee = node.callee;
        if (callee === undefined) this.hard('malformed call node (no callee)');
        return this.evalCall(callee as string, node.args ?? []);
      }
      case 'index': {
        const base = this.evalChild(node, 'left');
        const key = this.evalChild(node, 'key');
        return this.evalIndex(base, key);
      }
      default:
        this.hard(`unsupported AST node kind '${node.kind}'`);
    }
  }

  /** Evaluate a required child field (hard error when missing). */
  private evalChild(node: ExprNode, field: 'left' | 'right' | 'key'): DslValue | null {
    const child = node[field];
    if (child === undefined) this.hard(`malformed '${node.kind}' node (missing ${field})`);
    return this.eval(child as ExprNode);
  }

  /** `a in b`: array membership (deep) or string substring. */
  private evalIn(left: DslValue | null, right: DslValue | null): boolean {
    if (Array.isArray(right)) {
      for (const candidate of right) {
        if (valuesEqual(left, candidate)) return true;
      }
      return false;
    }
    if (typeof right === 'string') {
      if (typeof left !== 'string') {
        this.hard(`'in' on a string requires a string on the left, got ${typeLabel(left)}`);
      }
      return right.includes(left);
    }
    this.hard(`'in' requires an array or string on the right side, got ${typeLabel(right)}`);
  }

  /** Binary operator dispatch (comparison words included). */
  private evalBinary(operator: string, left: DslValue | null, right: DslValue | null): DslValue {
    switch (operator) {
      case '==': return valuesEqual(left, right);
      case '!=': return !valuesEqual(left, right);
      case '<':
      case '<=':
      case '>':
      case '>=':
        return this.compareOrdered(operator, left, right);
      case 'contains':
        return this.evalContains(left, right);
      case 'startsWith':
        return this.evalAffix('startsWith', left, right);
      case 'endsWith':
        return this.evalAffix('endsWith', left, right);
      case 'matches':
        return this.evalMatches(left, right);
      case '+': {
        if (typeof left === 'number' && typeof right === 'number') return left + right;
        if (typeof left === 'string' && typeof right === 'string') return left + right;
        return this.hard(`'+' requires two numbers or two strings, got ${typeLabel(left)} and ${typeLabel(right)}`);
      }
      case '-': {
        if (typeof left === 'number' && typeof right === 'number') return left - right;
        return this.hard(`'-' requires two numbers, got ${typeLabel(left)} and ${typeLabel(right)}`);
      }
      case '*': {
        if (typeof left === 'number' && typeof right === 'number') return left * right;
        return this.hard(`'*' requires two numbers, got ${typeLabel(left)} and ${typeLabel(right)}`);
      }
      default:
        this.hard(`unsupported binary operator '${operator}'`);
    }
  }

  /** `< <= > >=` — numbers with numbers, strings with strings, nothing else. */
  private compareOrdered(operator: string, left: DslValue | null, right: DslValue | null): boolean {
    if (typeof left === 'number' && typeof right === 'number') {
      switch (operator) {
        case '<': return left < right;
        case '<=': return left <= right;
        case '>': return left > right;
        default: return left >= right;
      }
    }
    if (typeof left === 'string' && typeof right === 'string') {
      switch (operator) {
        case '<': return left < right;
        case '<=': return left <= right;
        case '>': return left > right;
        default: return left >= right;
      }
    }
    this.hard(`comparison '${operator}' requires two numbers or two strings, got ${typeLabel(left)} and ${typeLabel(right)}`);
  }

  /** `contains`: substring in string, or deep item membership in array. */
  private evalContains(left: DslValue | null, right: DslValue | null): boolean {
    if (Array.isArray(left)) {
      for (const candidate of left) {
        if (valuesEqual(right, candidate)) return true;
      }
      return false;
    }
    if (typeof left === 'string') {
      if (typeof right !== 'string') {
        this.hard(`'contains' on a string requires a string argument, got ${typeLabel(right)}`);
      }
      return left.includes(right);
    }
    this.hard(`'contains' requires a string or array on the left side, got ${typeLabel(left)}`);
  }

  /** `startsWith` / `endsWith`: two strings, nothing else. */
  private evalAffix(which: 'startsWith' | 'endsWith', left: DslValue | null, right: DslValue | null): boolean {
    if (typeof left !== 'string' || typeof right !== 'string') {
      this.hard(`'${which}' requires two strings, got ${typeLabel(left)} and ${typeLabel(right)}`);
    }
    return which === 'startsWith'
      ? (left as string).startsWith(right as string)
      : (left as string).endsWith(right as string);
  }

  /** `matches`: glob (`*` any run incl. empty, `?` exactly one). */
  private evalMatches(left: DslValue | null, right: DslValue | null): boolean {
    if (typeof left !== 'string' || typeof right !== 'string') {
      this.hard(`'matches' requires two strings, got ${typeLabel(left)} and ${typeLabel(right)}`);
    }
    return globMatch(left as string, right as string);
  }

  /** Postfix index: string keys read properties, numeric keys index arrays. */
  private evalIndex(base: DslValue | null, key: DslValue | null): DslValue | null {
    if (typeof key === 'string') {
      if (base === null) return this.soft(`cannot access '${key}' on null`);
      if (Array.isArray(base)) return this.soft(`cannot access property '${key}' on an array`);
      if (typeof base !== 'object') return this.soft(`cannot access '${key}' on a ${typeLabel(base)}`);
      const next = (base as Readonly<Record<string, unknown>>)[key];
      if (next === undefined) return this.soft(`unresolved access '${key}': not found`);
      return next as DslValue;
    }
    if (typeof key === 'number') {
      if (!Number.isInteger(key)) this.hard(`index must be an integer, got ${key}`);
      if (Array.isArray(base)) {
        if (key < 0 || key >= base.length) {
          return this.soft(`index ${key} out of bounds (length ${base.length})`);
        }
        return base[key] as DslValue;
      }
      if (base === null) return this.soft(`cannot index into null with ${key}`);
      if (typeof base !== 'object') return this.soft(`cannot index into a ${typeLabel(base)} with a number`);
      const next = (base as Readonly<Record<string, unknown>>)[String(key)];
      if (next === undefined) return this.soft(`unresolved access '${key}': not found`);
      return next as DslValue;
    }
    this.hard(`index key must be a string or number, got ${typeLabel(key)}`);
  }

  /** Builtin function dispatch. */
  private evalCall(callee: string, args: readonly ExprNode[]): DslValue | null {
    switch (callee) {
      case 'coalesce':
        return this.evalCoalesce(args);
      case 'has': {
        this.requireArity('has', args, 1);
        const value = this.eval(args[0] as ExprNode);
        return value !== null && value !== undefined;
      }
      case 'len': {
        this.requireArity('len', args, 1);
        const value = this.eval(args[0] as ExprNode);
        if (typeof value === 'string') return value.length;
        if (Array.isArray(value)) return value.length;
        return this.hard(`'len' requires a string or array, got ${typeLabel(value)}`);
      }
      case 'abs': {
        this.requireArity('abs', args, 1);
        const value = this.eval(args[0] as ExprNode);
        if (typeof value !== 'number') this.hard(`'abs' requires a number, got ${typeLabel(value)}`);
        return Math.abs(value);
      }
      case 'lower': {
        this.requireArity('lower', args, 1);
        const value = this.eval(args[0] as ExprNode);
        if (typeof value !== 'string') this.hard(`'lower' requires a string, got ${typeLabel(value)}`);
        return value.toLowerCase();
      }
      case 'upper': {
        this.requireArity('upper', args, 1);
        const value = this.eval(args[0] as ExprNode);
        if (typeof value !== 'string') this.hard(`'upper' requires a string, got ${typeLabel(value)}`);
        return value.toUpperCase();
      }
      case 'trim': {
        this.requireArity('trim', args, 1);
        const value = this.eval(args[0] as ExprNode);
        if (typeof value !== 'string') this.hard(`'trim' requires a string, got ${typeLabel(value)}`);
        return value.trim();
      }
      case 'num': {
        this.requireArity('num', args, 1);
        const value = this.eval(args[0] as ExprNode);
        if (typeof value === 'number') return value;
        if (typeof value === 'string') {
          const trimmed = value.trim();
          if (trimmed.length === 0) this.hard("'num' cannot parse an empty string as a number");
          const parsed = Number(trimmed);
          if (Number.isNaN(parsed)) this.hard(`'num' cannot parse '${value}' as a number`);
          return parsed;
        }
        return this.hard(`'num' requires a number or string, got ${typeLabel(value)}`);
      }
      case 'str': {
        this.requireArity('str', args, 1);
        const value = this.eval(args[0] as ExprNode);
        if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          return renderDslValue(value);
        }
        return this.hard(`'str' requires a scalar value, got ${typeLabel(value)}`);
      }
      case 'min':
      case 'max': {
        const numbers: number[] = [];
        for (const arg of args) {
          const value = this.eval(arg);
          if (typeof value !== 'number') {
            this.hard(`'${callee}' requires number arguments, got ${typeLabel(value)}`);
          }
          numbers.push(value);
        }
        return callee === 'min' ? Math.min(...numbers) : Math.max(...numbers);
      }
      case 'contains': {
        this.requireArity('contains', args, 2);
        const left = this.eval(args[0] as ExprNode);
        const right = this.eval(args[1] as ExprNode);
        return this.evalContains(left, right);
      }
      case 'startsWith': {
        this.requireArity('startsWith', args, 2);
        const left = this.eval(args[0] as ExprNode);
        const right = this.eval(args[1] as ExprNode);
        return this.evalAffix('startsWith', left, right);
      }
      case 'endsWith': {
        this.requireArity('endsWith', args, 2);
        const left = this.eval(args[0] as ExprNode);
        const right = this.eval(args[1] as ExprNode);
        return this.evalAffix('endsWith', left, right);
      }
      case 'matches': {
        this.requireArity('matches', args, 2);
        const left = this.eval(args[0] as ExprNode);
        const right = this.eval(args[1] as ExprNode);
        return this.evalMatches(left, right);
      }
      default:
        this.hard(`unknown function '${callee}'`);
    }
  }

  /** `coalesce`: first non-null alternative; later args are NEVER evaluated. */
  private evalCoalesce(args: readonly ExprNode[]): DslValue | null {
    for (const arg of args) {
      const value = this.eval(arg);
      if (value !== null && value !== undefined) return value;
    }
    return null;
  }

  /** Runtime arity guard (the parser already validated; this is defense). */
  private requireArity(name: string, args: readonly ExprNode[], expected: number): void {
    if (args.length !== expected) {
      this.hard(`function '${name}' expects exactly ${expected} argument${expected === 1 ? '' : 's'}, got ${args.length}`);
    }
  }
}

/**
 * Evaluate a parsed AST against a context. Soft errors are collected; the
 * first hard error aborts and marks the outcome failed (value null).
 */
export function evaluateNode(node: ExprNode, context: DslContext): EvalOutcome {
  const errors: string[] = [];
  const evaluator = new Evaluator(context, errors);
  try {
    const value = evaluator.eval(node);
    return { value, errors: Object.freeze(errors), failed: false };
  } catch (error) {
    if (error instanceof DslEvalError) {
      errors.push(error.detail);
      return { value: null, errors: Object.freeze(errors), failed: true };
    }
    throw error;
  }
}

/** -----------------------------------------------------------------------
 * evaluateCondition — the rules engine entry point
 * --------------------------------------------------------------------- */

/** Aggregated outcome of parsing + evaluating one condition source. */
export interface ConditionEvaluation {
  /** The boolean verdict (truthiness of the result; false on any failure). */
  readonly value: boolean;
  /** Parse/lex errors — present only when `compiled` is false. */
  readonly parseErrors: readonly ExprParseError[];
  /** Runtime diagnostics: soft path errors and hard operator errors. */
  readonly evalErrors: readonly string[];
  /** True when the source PARSED cleanly (usable condition). */
  readonly compiled: boolean;
}

/** Upper bound for the source → AST cache (rules re-evaluate hot sources). */
const PARSE_CACHE_CAPACITY = 256;

/** Source-keyed parse cache (bounded, insertion-order eviction). */
const parseCache = new Map<string, ParseResult>();

/** Parse `source` through the bounded cache. */
function parseCached(source: string): ParseResult {
  const hit = parseCache.get(source);
  if (hit !== undefined) return hit;
  const result = parseExpression(source);
  parseCache.set(source, result);
  if (parseCache.size > PARSE_CACHE_CAPACITY) {
    const oldest = parseCache.keys().next().value;
    if (oldest !== undefined) parseCache.delete(oldest);
  }
  return result;
}

/**
 * Parse (cached) and evaluate one condition against a context. A source
 * with parse errors never evaluates: `{ value: false, compiled: false }`.
 * Runtime hard errors force `value: false` while `compiled` stays true.
 */
export function evaluateCondition(source: string, context: DslContext): ConditionEvaluation {
  const parsed = parseCached(source);
  if (!parsed.ok || parsed.node === null) {
    return { value: false, parseErrors: parsed.errors, evalErrors: [], compiled: false };
  }
  const outcome = evaluateNode(parsed.node, context);
  return {
    value: outcome.failed ? false : truthy(outcome.value),
    parseErrors: [],
    evalErrors: outcome.errors,
    compiled: true,
  };
}

/** Low-level helper: parse + evaluate, returning the raw outcome. */
export function evaluateExpression(source: string, context: DslContext): EvalOutcome & { readonly parseErrors: readonly ExprParseError[] } {
  const parsed = parseCached(source);
  if (!parsed.ok || parsed.node === null) {
    return {
      value: null,
      errors: parsed.errors.map((error) => error.message),
      failed: true,
      parseErrors: parsed.errors,
    };
  }
  const outcome = evaluateNode(parsed.node, context);
  return { ...outcome, parseErrors: [] };
}

/** Clear the parse cache (tests and restores only). */
export function resetDslCaches(): void {
  parseCache.clear();
}

/** Current parse-cache size (diagnostics + tests). */
export function dslCacheSize(): number {
  return parseCache.size;
}

/** Coerce an evaluation outcome to the contract's ExprValue union. */
export function asExprValue(value: DslValue | null): ExprValue | null {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) return value as readonly ExprValue[];
  return null;
}
