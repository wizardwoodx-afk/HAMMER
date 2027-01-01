/**
 * SelfImpulse — durable orchestration graphs.
 *
 * A `GraphSpec` is the orchestration the sovereign engine executes:
 * nodes of six flavors (`deterministic`, `agent`, `human`, `delay`,
 * `parallel`, `join`) wired by edges whose `when` conditions are real
 * expressions evaluated over node outputs.
 *
 * ## The expression language
 *
 * Edge predicates are a tiny, side-effect-free language:
 *
 * ```text
 * count > 3 and not (a.status == 'done' or b.output.x == null)
 * ```
 *
 * - identifiers are `nodeId.output.field` paths (dot-separated; numeric
 *   segments index arrays) resolved against the outputs envelope —
 *   `{ nodeId: { status, attempts, output } }`;
 * - literals: strings ('single' / "double" quotes with escapes), numbers,
 *   `true` / `false` / `null` (case-insensitive);
 * - comparisons `==`, `!=`, `<`, `<=`, `>`, `>=` and boolean `and` / `or` /
 *   `not` (case-insensitive keywords), parentheses;
 * - missing paths resolve to `null`; `==` / `!=` are type-strict
 *   (different types are simply unequal), while `<`-class comparisons
 *   require both sides to be numbers or both strings (otherwise the
 *   evaluation throws — an ill-typed graph is a defect, not a guess);
 * - the special edge condition `default` catches everything.
 *
 * The language is compiled once per source (`compilePredicate`, cached),
 * parsed with a real tokenizer and a Pratt parser, and exposed for direct
 * use as `evaluatePredicate(src, outputs)`.
 *
 * ## The engine
 *
 * `GraphEngine.execute(spec, runners, ctx)` runs (or resumes) a graph for
 * one run:
 *
 * - every node walks `pending → running → suspended | done | failed |
 *   skipped`, with retries (`retries ≤ 10`) and attempt tracking;
 * - the durable state is persisted after **every** transition, so a crash
 *   resumes exactly where the last transition was recorded (re-running an
 *   at-most-in-flight node — runners must be idempotent or suspension-
 *   driven, which the durable stack elsewhere enforces);
 * - `parallel` nodes fan out (their body is a JSON array of target node
 *   ids, validated at spec time); `join` nodes wait for every incoming
 *   edge's source to settle (skipping themselves if any predecessor
 *   failed) and aggregate predecessor outputs by default;
 * - `human` and `delay` nodes suspend the run with zero compute: the
 *   engine creates a `Suspension` (reason `human_approval` / `timer`,
 *   `wakeAt` derived from the delay node's millisecond body when no
 *   runner supplies one) and parks; `delay` nodes never hold a timer —
 *   the host polls the suspension ledger's `due()`;
 * - cycles are allowed but bounded: `maxIterations` (default 1000) caps
 *   total node runs; a done node whose edge re-activates it resets to
 *   `pending` (attempts keep counting) so counter-loops can express
 *   "loop until the predicate says stop";
 * - resuming a suspended graph re-enters `execute` with
 *   `ctx.resume[nodeId]` payloads: each suspended node with a payload is
 *   completed with that payload as its output and the flow continues.
 *
 * Public surface: `PredicateAst`, `parsePredicate`, `compilePredicate`,
 * `evaluatePredicate`, `validateSpec`, `GraphEngine`, `NodeRunner`,
 * `NodeRunContext`, `NodeRunOutcome`, `GraphExecutionState`,
 * `GraphExecutionResult`, `DEFAULT_MAX_ITERATIONS`.
 */
import { join } from 'node:path'
import { stat } from 'node:fs/promises'
import { SelfImpulseError } from '@shared/sovereign'
import { isId } from '../sovereign-support/contracts'
import type { GraphId, GraphNodeSpec, GraphNodeState, GraphSpec, RunId, SuspensionId } from '@shared/sovereign'
import { isRecord, nowIso } from '../sovereign-support/fs-utils'
import { AtomicJsonFile } from '../sovereign-support/atomic-json'
import type { SuspensionLedger } from './suspension'

/** True when the file at `path` exists (best-effort, no error surface). */
async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Expression language — tokens
// ---------------------------------------------------------------------------

/** One lexed token of a predicate expression. */
interface Token {
  type: 'ident' | 'number' | 'string' | 'op' | 'lparen' | 'rparen' | 'keyword'
  text: string
  /** Numeric value for number tokens. */
  value: number
  at: number
}

/** The three keywords (case-insensitive): boolean connectives and literals. */
const KEYWORDS = new Set(['and', 'or', 'not', 'true', 'false', 'null'])

/**
 * Tokenize a predicate expression. Identifiers match `[A-Za-z_][A-Za-z0-9_]*`
 * (dot path segments are split later); numbers accept an optional leading
 * `-`, digits, fraction and exponent; strings accept both quote styles with
 * the usual escapes; operators are the six comparisons.
 */
export function tokenizePredicate(src: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < src.length) {
    const ch = src.charCodeAt(i)
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
      i += 1
      continue
    }
    if (ch === 0x28) {
      tokens.push({ type: 'lparen', text: '(', value: 0, at: i })
      i += 1
      continue
    }
    if (ch === 0x29) {
      tokens.push({ type: 'rparen', text: ')', value: 0, at: i })
      i += 1
      continue
    }
    if (ch === 0x27 || ch === 0x22) {
      const quote = src[i]
      let text = ''
      i += 1
      let closed = false
      while (i < src.length) {
        const c = src[i]
        if (c === '\\') {
          const next = src[i + 1]
          if (next === undefined) {
            throw new SelfImpulseError('INVALID_INPUT', `predicate at ${i}: dangling escape in string literal`)
          }
          if (next === 'n') text += '\n'
          else if (next === 't') text += '\t'
          else if (next === 'r') text += '\r'
          else text += next
          i += 2
          continue
        }
        if (c === quote) {
          closed = true
          i += 1
          break
        }
        text += c
        i += 1
      }
      if (!closed) {
        throw new SelfImpulseError('INVALID_INPUT', `predicate at ${i}: unterminated string literal`)
      }
      tokens.push({ type: 'string', text, value: 0, at: i })
      continue
    }
    if (isIdentStart(ch)) {
      let text = ''
      const start = i
      while (i < src.length && isIdentPart(src.charCodeAt(i))) {
        text += src[i]
        i += 1
      }
      const lowered = text.toLowerCase()
      if (KEYWORDS.has(lowered)) {
        tokens.push({ type: 'keyword', text: lowered, value: 0, at: start })
      } else {
        tokens.push({ type: 'ident', text, value: 0, at: start })
      }
      continue
    }
    if (isDigit(ch) || (ch === 0x2d && isDigit(src.charCodeAt(i + 1)))) {
      const start = i
      let text = ''
      if (src[i] === '-') {
        text += '-'
        i += 1
      }
      while (i < src.length && (isDigit(src.charCodeAt(i)) || src[i] === '.')) {
        text += src[i]
        i += 1
      }
      if (i < src.length && (src[i] === 'e' || src[i] === 'E')) {
        let exp = src[i]
        i += 1
        if (i < src.length && (src[i] === '+' || src[i] === '-')) {
          exp += src[i]
          i += 1
        }
        if (i >= src.length || !isDigit(src.charCodeAt(i))) {
          throw new SelfImpulseError('INVALID_INPUT', `predicate at ${i}: malformed number exponent`)
        }
        while (i < src.length && isDigit(src.charCodeAt(i))) {
          exp += src[i]
          i += 1
        }
        text += exp
      }
      const value = Number(text)
      if (!Number.isFinite(value)) {
        throw new SelfImpulseError('INVALID_INPUT', `predicate at ${start}: number "${text}" is not finite`)
      }
      tokens.push({ type: 'number', text, value, at: start })
      continue
    }
    if (ch === 0x3d) {
      if (src[i + 1] === '=') {
        tokens.push({ type: 'op', text: '==', value: 0, at: i })
        i += 2
        continue
      }
      throw new SelfImpulseError('INVALID_INPUT', `predicate at ${i}: single '=' is not an operator (use ==)`)
    }
    if (ch === 0x21 && src[i + 1] === '=') {
      tokens.push({ type: 'op', text: '!=', value: 0, at: i })
      i += 2
      continue
    }
    if (ch === 0x3c) {
      tokens.push({ type: 'op', text: src[i + 1] === '=' ? '<=' : '<', value: 0, at: i })
      i = src[i + 1] === '=' ? i + 2 : i + 1
      continue
    }
    if (ch === 0x3e) {
      tokens.push({ type: 'op', text: src[i + 1] === '=' ? '>=' : '>', value: 0, at: i })
      i = src[i + 1] === '=' ? i + 2 : i + 1
      continue
    }
    if (ch === 0x2e) {
      // A '.' continues an identifier path (a.b.c) only when it directly
      // follows an identifier; anywhere else it cannot be part of a path.
      const previous = tokens.length > 0 ? tokens[tokens.length - 1] : null
      if (previous === null || previous.type !== 'ident') {
        throw new SelfImpulseError('INVALID_INPUT', `predicate at ${i}: '.' must be part of a single identifier path`)
      }
      tokens.push({ type: 'op', text: '.', value: 0, at: i })
      i += 1
      continue
    }
    throw new SelfImpulseError('INVALID_INPUT', `predicate at ${i}: unexpected character "${src[i]}"`)
  }
  return tokens
}

/** ASCII letter or underscore. */
function isIdentStart(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f
}

/** ASCII letter, digit or underscore. */
function isIdentPart(code: number): boolean {
  return isIdentStart(code) || isDigit(code)
}

/** ASCII digit. */
function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39
}

// ---------------------------------------------------------------------------
// Expression language — AST and parser
// ---------------------------------------------------------------------------

/** The parsed predicate AST. */
export type PredicateAst =
  | { type: 'literal'; value: string | number | boolean | null }
  | { type: 'path'; segments: string[] }
  | { type: 'unary'; op: 'not'; operand: PredicateAst }
  | { type: 'binary'; op: '==' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or'; left: PredicateAst; right: PredicateAst }

/** Binary operator precedence (higher binds tighter). */
const PRECEDENCE: Record<string, number> = {
  or: 1,
  and: 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4
}

/** Recursive-descent Pratt parser over the token stream. */
class PredicateParser {
  private readonly tokens: Token[]
  private pos: number

  constructor(src: string) {
    this.tokens = tokenizePredicate(src)
    this.pos = 0
  }

  /** Parse the whole expression; trailing tokens are an error. */
  parse(): PredicateAst {
    if (this.tokens.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'predicate: empty expression')
    }
    const ast = this.parseExpression(0)
    if (this.pos < this.tokens.length) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `predicate at ${this.tokens[this.pos].at}: unexpected "${this.tokens[this.pos].text}" after a complete expression`
      )
    }
    return ast
  }

  /** Parse an expression whose operators bind tighter than `minPrec`. */
  private parseExpression(minPrec: number): PredicateAst {
    let left = this.parseUnary()
    while (this.pos < this.tokens.length) {
      const token = this.tokens[this.pos]
      if (token.type === 'op' || (token.type === 'keyword' && (token.text === 'and' || token.text === 'or'))) {
        const prec = PRECEDENCE[token.text]
        if (prec === undefined || prec < minPrec) break
        this.pos += 1
        const right = this.parseExpression(prec + 1)
        left = { type: 'binary', op: token.text as '==' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or', left, right }
        continue
      }
      break
    }
    return left
  }

  /** Parse a unary `not` or a primary expression. */
  private parseUnary(): PredicateAst {
    const token = this.peek()
    if (token !== null && token.type === 'keyword' && token.text === 'not') {
      this.pos += 1
      return { type: 'unary', op: 'not', operand: this.parseUnary() }
    }
    return this.parsePrimary()
  }

  /** Parse a primary: literal, path, or parenthesized expression. */
  private parsePrimary(): PredicateAst {
    const token = this.peek()
    if (token === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'predicate: unexpected end of expression')
    }
    if (token.type === 'number') {
      this.pos += 1
      return { type: 'literal', value: token.value }
    }
    if (token.type === 'string') {
      this.pos += 1
      return { type: 'literal', value: token.text }
    }
    if (token.type === 'keyword') {
      if (token.text === 'true' || token.text === 'false') {
        this.pos += 1
        return { type: 'literal', value: token.text === 'true' }
      }
      if (token.text === 'null') {
        this.pos += 1
        return { type: 'literal', value: null }
      }
      if (token.text === 'not') {
        this.pos += 1
        return { type: 'unary', op: 'not', operand: this.parseUnary() }
      }
      throw new SelfImpulseError('INVALID_INPUT', `predicate at ${token.at}: keyword "${token.text}" is not valid here`)
    }
    if (token.type === 'ident') {
      this.pos += 1
      const segments = [token.text]
      while (this.pos < this.tokens.length && this.tokens[this.pos].text === '.') {
        this.pos += 1
        const next = this.peek()
        // Identifier segments name object keys; numeric segments index arrays.
        if (next === null || (next.type !== 'ident' && next.type !== 'number')) {
          throw new SelfImpulseError('INVALID_INPUT', `predicate at ${token.at}: path "${segments.join('.')}" ends at a bare dot`)
        }
        segments.push(next.type === 'number' ? String(next.value) : next.text)
        this.pos += 1
      }
      return { type: 'path', segments }
    }
    if (token.type === 'lparen') {
      this.pos += 1
      const inner = this.parseExpression(0)
      const closer = this.peek()
      if (closer === null || closer.type !== 'rparen') {
        throw new SelfImpulseError('INVALID_INPUT', `predicate at ${token.at}: unclosed parenthesis`)
      }
      this.pos += 1
      return inner
    }
    throw new SelfImpulseError('INVALID_INPUT', `predicate at ${token.at}: unexpected "${token.text}"`)
  }

  /** The next token or `null`. */
  private peek(): Token | null {
    return this.pos < this.tokens.length ? this.tokens[this.pos] : null
  }
}

/**
 * Parse a predicate expression into its AST. Syntax errors throw
 * `INVALID_INPUT` with the offending position.
 */
export function parsePredicate(src: string): PredicateAst {
  if (typeof src !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'predicate source must be a string')
  }
  return new PredicateParser(src).parse()
}

// ---------------------------------------------------------------------------
// Expression language — evaluation
// ---------------------------------------------------------------------------

/** The outputs envelope predicates resolve paths against. */
export type PredicateOutputs = Record<string, { status: string; attempts: number; output: unknown }>

/** A compiled predicate function. */
export type PredicateFn = (outputs: PredicateOutputs) => boolean

/** Evaluate an AST against the outputs envelope. */
function evalAst(ast: PredicateAst, outputs: PredicateOutputs): unknown {
  switch (ast.type) {
    case 'literal':
      return ast.value
    case 'path':
      return resolvePath(ast.segments, outputs)
    case 'unary': {
      const value = evalAst(ast.operand, outputs)
      if (typeof value !== 'boolean') {
        throw new SelfImpulseError('INVALID_INPUT', `predicate: "not" applied to a non-boolean (${typeof value})`)
      }
      return !value
    }
    case 'binary': {
      if (ast.op === 'and' || ast.op === 'or') {
        const left = evalAst(ast.left, outputs)
        if (typeof left !== 'boolean') {
          throw new SelfImpulseError('INVALID_INPUT', `predicate: "${ast.op}" applied to a non-boolean left operand`)
        }
        if (ast.op === 'and' && !left) return false
        if (ast.op === 'or' && left) return true
        const right = evalAst(ast.right, outputs)
        if (typeof right !== 'boolean') {
          throw new SelfImpulseError('INVALID_INPUT', `predicate: "${ast.op}" applied to a non-boolean right operand`)
        }
        return right
      }
      const left = evalAst(ast.left, outputs)
      const right = evalAst(ast.right, outputs)
      if (ast.op === '==' || ast.op === '!=') {
        const equal = looseEqual(left, right)
        return ast.op === '==' ? equal : !equal
      }
      if ((typeof left === 'number' && typeof right === 'number') || (typeof left === 'string' && typeof right === 'string')) {
        switch (ast.op) {
          case '<':
            return left < right
          case '<=':
            return left <= right
          case '>':
            return left > right
          case '>=':
            return left >= right
        }
      }
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `predicate: "${ast.op}" requires two numbers or two strings (got ${typeof left} and ${typeof right})`
      )
    }
  }
}

/** Type-strict equality: different types are simply unequal. */
function looseEqual(left: unknown, right: unknown): boolean {
  if (typeof left !== typeof right) return false
  return left === right
}

/** Resolve a dot path against the outputs envelope; missing → null. */
function resolvePath(segments: readonly string[], outputs: PredicateOutputs): unknown {
  const first = outputs[segments[0]]
  if (first === undefined) return null
  let current: unknown = first
  for (let i = 1; i < segments.length; i++) {
    if (current === null || current === undefined) return null
    const segment = segments[i]
    if (Array.isArray(current)) {
      const index = Number(segment)
      if (!Number.isInteger(index) || index < 0) return null
      current = current[index]
      continue
    }
    if (isRecord(current)) {
      if (!(segment in current)) return null
      current = current[segment]
      continue
    }
    return null
  }
  return current === undefined ? null : current
}

/** Compile cache keyed by source text (bounded by distinct conditions used). */
const predicateCache = new Map<string, PredicateFn>()

/**
 * Compile a predicate expression once into a fast function. Compilation
 * errors throw `INVALID_INPUT`; evaluation errors (ill-typed comparisons)
 * throw at call time.
 */
export function compilePredicate(src: string): PredicateFn {
  if (typeof src !== 'string' || src.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'compilePredicate: source must be a non-empty string')
  }
  const cached = predicateCache.get(src)
  if (cached !== undefined) return cached
  const ast = parsePredicate(src)
  const fn: PredicateFn = (outputs: PredicateOutputs): boolean => {
    const value = evalAst(ast, outputs)
    if (typeof value !== 'boolean') {
      throw new SelfImpulseError('INVALID_INPUT', `predicate "${src}" evaluated to a non-boolean (${typeof value})`)
    }
    return value
  }
  predicateCache.set(src, fn)
  return fn
}

/**
 * Evaluate a predicate expression against an outputs envelope: compile
 * (cached) then call. The one-shot form of `compilePredicate`.
 */
export function evaluatePredicate(src: string, outputs: PredicateOutputs): boolean {
  return compilePredicate(src)(outputs)
}

// ---------------------------------------------------------------------------
// Spec validation
// ---------------------------------------------------------------------------

/** Every node flavor. */
export type GraphNodeKind = GraphNodeSpec['kind']

/** Node kinds whose runners are mandatory at execute time. */
const RUNNER_REQUIRED: readonly GraphNodeKind[] = ['deterministic', 'agent']

/** Default total node-run budget before a cyclic graph is failed. */
export const DEFAULT_MAX_ITERATIONS = 1000

/** Validate one decoded graph node spec; throws INVALID_INPUT. */
function assertGraphNodeSpec(node: unknown, label: string): GraphNodeSpec {
  if (!isRecord(node)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a plain object`)
  }
  if (typeof node.id !== 'string' || node.id.length === 0 || node.id.length > 64) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.id must be a 1..64 character string`)
  }
  const kinds: GraphNodeKind[] = ['deterministic', 'agent', 'human', 'delay', 'parallel', 'join']
  if (typeof node.kind !== 'string' || !kinds.includes(node.kind as GraphNodeKind)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.kind "${String(node.kind)}" is not a node kind`)
  }
  if (typeof node.body !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.body must be a string`)
  }
  if (typeof node.retries !== 'number' || !Number.isInteger(node.retries) || node.retries < 0 || node.retries > 10) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.retries must be an integer in 0..10`)
  }
  if (!Array.isArray(node.edges)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.edges must be an array`)
  }
  for (const edge of node.edges) {
    if (!isRecord(edge) || typeof edge.to !== 'string' || edge.to.length === 0 || edge.to.length > 64) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.edges[].to must be a 1..64 character string`)
    }
    if (typeof edge.when !== 'string' || edge.when.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.edges[].when must be a non-empty string`)
    }
  }
  return node as unknown as GraphNodeSpec
}

/** Parse the fan-out targets of a parallel node body. */
function parallelTargets(node: GraphNodeSpec): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(node.body) as unknown
  } catch {
    throw new SelfImpulseError('INVALID_INPUT', `parallel node "${node.id}" body must be a JSON array of node ids`)
  }
  if (!Array.isArray(parsed) || parsed.some((t) => typeof t !== 'string')) {
    throw new SelfImpulseError('INVALID_INPUT', `parallel node "${node.id}" body must be a JSON array of node ids`)
  }
  return parsed as string[]
}

/** Parse the delay milliseconds of a delay node body. */
function delayMs(node: GraphNodeSpec): number {
  const parsed = Number(node.body)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', `delay node "${node.id}" body must be a positive integer of milliseconds`)
  }
  return parsed
}

/**
 * Validate a graph spec completely, throwing `INVALID_INPUT` with precise
 * details on any defect:
 *
 * - node ids are unique; entry nodes exist; edges reference known nodes;
 * - `retries ≤ 10`; every `when` compiles and its identifier paths start
 *   at a known node id; `default` is allowed as the catch-all;
 * - `parallel` bodies parse as arrays of known node ids; `delay` bodies
 *   parse as positive integer milliseconds;
 * - at least one terminal node (no outgoing edges, counting parallel
 *   fan-out targets as outgoing) is reachable from the entries — pure
 *   cycles with no exit are rejected.
 */
export function validateSpec(spec: GraphSpec): GraphSpec {
  if (!isRecord(spec)) {
    throw new SelfImpulseError('INVALID_INPUT', 'graph spec must be a plain object')
  }
  if (!isId(spec.id, 'grf')) {
    throw new SelfImpulseError('INVALID_INPUT', 'graph spec id must be a grf_ identifier')
  }
  if (typeof spec.name !== 'string' || spec.name.length === 0 || spec.name.length > 160) {
    throw new SelfImpulseError('INVALID_INPUT', 'graph spec name must be a 1..160 character string')
  }
  if (!Array.isArray(spec.nodes) || spec.nodes.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'graph spec must declare at least one node')
  }
  if (!Array.isArray(spec.entry) || spec.entry.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'graph spec must declare at least one entry node')
  }
  if (typeof spec.createdAt !== 'string' || Number.isNaN(Date.parse(spec.createdAt))) {
    throw new SelfImpulseError('INVALID_INPUT', 'graph spec createdAt must be an ISO instant')
  }
  const nodes = spec.nodes.map((n, i) => assertGraphNodeSpec(n, `nodes[${i}]`))
  const ids = new Set<string>()
  for (const node of nodes) {
    if (ids.has(node.id)) {
      throw new SelfImpulseError('INVALID_INPUT', `graph spec has duplicate node id "${node.id}"`)
    }
    ids.add(node.id)
  }
  for (const entry of spec.entry) {
    if (!ids.has(entry)) {
      throw new SelfImpulseError('INVALID_INPUT', `graph entry "${entry}" is not a declared node`)
    }
  }
  for (const node of nodes) {
    for (const edge of node.edges) {
      if (!ids.has(edge.to)) {
        throw new SelfImpulseError('INVALID_INPUT', `node "${node.id}" has an edge to unknown node "${edge.to}"`)
      }
      if (edge.when === 'default') continue
      compilePredicate(edge.when)
      for (const segment of firstPathSegments(edge.when)) {
        if (!ids.has(segment)) {
          throw new SelfImpulseError('INVALID_INPUT', `node "${node.id}" edge condition "${edge.when}" references unknown node "${segment}"`)
        }
      }
    }
    if (node.kind === 'parallel') {
      for (const target of parallelTargets(node)) {
        if (!ids.has(target)) {
          throw new SelfImpulseError('INVALID_INPUT', `parallel node "${node.id}" fans out to unknown node "${target}"`)
        }
      }
    }
    if (node.kind === 'delay') {
      delayMs(node)
    }
  }
  // Reachability: at least one terminal (no outgoing links) reachable from entries.
  const links = new Map<string, string[]>()
  for (const node of nodes) {
    const targets = node.edges.map((e) => e.to)
    if (node.kind === 'parallel') targets.push(...parallelTargets(node))
    links.set(node.id, targets)
  }
  const seen = new Set<string>()
  const queue = [...spec.entry]
  while (queue.length > 0) {
    const id = queue.shift() as string
    if (seen.has(id)) continue
    seen.add(id)
    for (const target of links.get(id) ?? []) {
      queue.push(target)
    }
  }
  const hasTerminal = [...seen].some((id) => (links.get(id) ?? []).length === 0)
  if (!hasTerminal) {
    throw new SelfImpulseError('INVALID_INPUT', 'graph spec has no reachable terminal node (every reachable node has outgoing links — pure cycle)')
  }
  return spec
}

/** Extract the first path segment of every identifier in a predicate source. */
function firstPathSegments(src: string): string[] {
  const tokens = tokenizePredicate(src)
  const segments: string[] = []
  let i = 0
  while (i < tokens.length) {
    if (tokens[i].type === 'ident') {
      segments.push(tokens[i].text)
      i += 1
      while (i + 1 < tokens.length && tokens[i].text === '.' && tokens[i + 1].type === 'ident') {
        i += 2
      }
      continue
    }
    i += 1
  }
  return segments
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/** The context handed to a node runner. */
export interface NodeRunContext {
  /** The node being run. */
  node: GraphNodeSpec
  runId: RunId
  /** 1-based attempt count (retries and re-activations both advance it). */
  attempt: number
  /** Settled node outputs so far, keyed by node id. */
  outputs: PredicateOutputs
  /** Present when the run re-entered after a suspension resume. */
  resume: { payload: unknown } | null
}

/** What a runner decided about one node attempt. */
export type NodeRunOutcome =
  | { outcome: 'done'; output: unknown }
  | { outcome: 'failed'; error: { code: string; message: string } }
  | {
      outcome: 'suspended'
      reason?: 'human_approval' | 'timer' | 'external_event' | 'resource'
      wakeAt?: string
      detail?: string
    }

/** The seam that performs one node's work, keyed by node kind. */
export type NodeRunner = (ctx: NodeRunContext) => Promise<NodeRunOutcome>

/** The durable execution state persisted after every transition. */
export interface GraphExecutionState {
  runId: string
  graphId: string
  spec: GraphSpec
  nodes: Record<string, GraphNodeState>
  /** Node ids activated so far (entries plus edge/parallel activations). */
  activated: string[]
  /** Node id → suspension id for suspended nodes. */
  suspensionIds: Record<string, string>
  /** Total node runs consumed (the cycle bound counter). */
  iterations: number
  /** Total state transitions persisted (the resume-point marker). */
  transitions: number
  status: 'running' | 'suspended' | 'complete' | 'failed'
  startedAt: string
  updatedAt: string
  /** First node error (or the iteration-bound error) of the execution. */
  error: { code: string; message: string } | null
}

/** The result of one `execute` call. */
export interface GraphExecutionResult {
  runId: RunId
  graphId: GraphId
  status: GraphExecutionState['status']
  nodes: Record<string, GraphNodeState>
  suspensionIds: Record<string, string>
  iterations: number
  error: { code: string; message: string } | null
}

/** Options for one `execute` call. */
export interface GraphExecuteContext {
  runId: RunId
  /** Total node-run budget across the whole (resumed) execution. Default 1000. */
  maxIterations?: number
  /** Resume payloads keyed by suspended node id. */
  resume?: Record<string, unknown>
  /** Current journal tail seq, used as suspension `afterSeq` when provided. */
  journalSeq?: number
}

/** Validate a decoded `GraphExecutionState` document; throws INVALID_INPUT. */
function assertExecutionState(raw: unknown): GraphExecutionState {
  if (
    !isRecord(raw) ||
    typeof raw.runId !== 'string' ||
    typeof raw.graphId !== 'string' ||
    !isRecord(raw.spec) ||
    !isRecord(raw.nodes) ||
    !Array.isArray(raw.activated) ||
    !isRecord(raw.suspensionIds) ||
    typeof raw.iterations !== 'number' ||
    typeof raw.transitions !== 'number' ||
    (raw.status !== 'running' && raw.status !== 'suspended' && raw.status !== 'complete' && raw.status !== 'failed') ||
    typeof raw.startedAt !== 'string' ||
    typeof raw.updatedAt !== 'string' ||
    (raw.error !== null && !isRecord(raw.error))
  ) {
    throw new SelfImpulseError('INVALID_INPUT', 'graph execution state is malformed')
  }
  for (const [nodeId, node] of Object.entries(raw.nodes)) {
    if (
      !isRecord(node) ||
      node.nodeId !== nodeId ||
      (node.status !== 'pending' && node.status !== 'running' && node.status !== 'suspended' && node.status !== 'done' && node.status !== 'failed' && node.status !== 'skipped') ||
      typeof node.attempts !== 'number' ||
      !('output' in node) ||
      (node.lastDurationMs !== null && typeof node.lastDurationMs !== 'number') ||
      typeof node.updatedAt !== 'string'
    ) {
      throw new SelfImpulseError('INVALID_INPUT', `graph execution state node "${nodeId}" is malformed`)
    }
  }
  return raw as unknown as GraphExecutionState
}

/**
 * The durable graph engine. Construct with a state directory (execution
 * states persist at `<stateDir>/<runId>.json`) and — optionally — the
 * shared suspension ledger so `human`/`delay` suspensions are recorded
 * where the host can poll them.
 */
export class GraphEngine {
  private readonly stateDir: string
  private readonly suspensions: SuspensionLedger | null
  private readonly files: Map<string, AtomicJsonFile<GraphExecutionState>>

  constructor(options: { stateDir: string; suspensions?: SuspensionLedger | null }) {
    if (typeof options?.stateDir !== 'string' || options.stateDir.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'GraphEngine: stateDir is required')
    }
    this.stateDir = options.stateDir
    this.suspensions = options.suspensions ?? null
    this.files = new Map<string, AtomicJsonFile<GraphExecutionState>>()
  }

  /** The per-run state file (cached). */
  private fileFor(runId: RunId): AtomicJsonFile<GraphExecutionState> {
    const existing = this.files.get(runId)
    if (existing !== undefined) return existing
    const file = new AtomicJsonFile<GraphExecutionState>(
      join(this.stateDir, `${runId}.json`),
      (raw): GraphExecutionState => assertExecutionState(raw),
      (): GraphExecutionState => {
        throw new SelfImpulseError('INTERNAL', 'graph execution state fallback must not be used')
      }
    )
    this.files.set(runId, file)
    return file
  }

  /** The persisted execution state of a run, or `null` when none exists. */
  async executionState(runId: RunId): Promise<GraphExecutionState | null> {
    if (!isId(runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', 'executionState: runId must be an srun_ identifier')
    }
    const exists = await fileExists(this.statePath(runId))
    if (!exists) return null
    return this.fileFor(runId).read()
  }

  /** The on-disk state path of a run. */
  private statePath(runId: RunId): string {
    return join(this.stateDir, `${runId}.json`)
  }

  /**
   * Execute (or resume) a graph for one run.
   *
   * Validation happens up front: the spec must pass `validateSpec`, and
   * every node of a runner-required kind must have a runner. If the run
   * already has a persisted state it must belong to the same graph
   * (`CONFLICT` otherwise), suspended nodes with `ctx.resume` payloads are
   * completed with those payloads, and the scheduler continues.
   *
   * The scheduler repeatedly runs every ready node (activated, pending,
   * join fan-in satisfied) — one node at a time so every transition is a
   * strictly ordered, durable write — evaluates edge predicates on
   * completion, and stops when nothing is runnable: all settled while
   * some node is suspended (park, status `suspended`), all settled
   * (`complete` or `failed` — the first node failure wins), or the
   * iteration budget exhausted (`failed` with `INVALID_INPUT`).
   */
  async execute(
    spec: GraphSpec,
    runners: Partial<Record<GraphNodeKind, NodeRunner>>,
    ctx: GraphExecuteContext
  ): Promise<GraphExecutionResult> {
    validateSpec(spec)
    if (!isRecord(runners)) {
      throw new SelfImpulseError('INVALID_INPUT', 'execute: runners must be a record of node kind → runner')
    }
    if (!isId(ctx?.runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', 'execute: ctx.runId must be an srun_ identifier')
    }
    for (const node of spec.nodes) {
      if (RUNNER_REQUIRED.includes(node.kind) && typeof runners[node.kind] !== 'function') {
        throw new SelfImpulseError('INVALID_INPUT', `execute: node "${node.id}" of kind "${node.kind}" requires a runner`)
      }
    }
    const runId = ctx.runId
    const file = this.fileFor(runId)
    let state = await this.loadOrCreateState(spec, runId, file)
    if (state.graphId !== spec.id) {
      throw new SelfImpulseError('CONFLICT', `run ${runId} is already executing graph ${state.graphId}, cannot switch to ${spec.id}`)
    }
    // Resume: complete suspended nodes that received payloads, then route
    // their outgoing edges as if their runner had returned done.
    const resume = ctx.resume ?? {}
    for (const nodeId of Object.keys(resume)) {
      const nodeState = state.nodes[nodeId]
      if (nodeState === undefined) {
        throw new SelfImpulseError('INVALID_INPUT', `execute: resume payload targets unknown node "${nodeId}"`)
      }
      if (nodeState.status !== 'suspended') continue
      const suspensionId = state.suspensionIds[nodeId]
      if (this.suspensions !== null && suspensionId !== undefined) {
        await this.suspensions.resume(suspensionId as SuspensionId).catch(() => undefined)
      }
      state = await this.transition(state, runId, file, (s): GraphExecutionState => {
        const nodes = { ...s.nodes }
        nodes[nodeId] = { ...nodes[nodeId], status: 'done', output: resume[nodeId] ?? null, updatedAt: nowIso() }
        return { ...s, nodes, status: 'running' }
      })
      const specNode = spec.nodes.find((n) => n.id === nodeId)
      if (specNode !== undefined) {
        state = await this.routeEdges(specNode, state, runId, file)
      }
    }
    // Scheduler.
    const maxIterations = ctx.maxIterations ?? DEFAULT_MAX_ITERATIONS
    for (;;) {
      const ready = this.readyNodes(spec, state)
      if (ready.length > 0) {
        if (state.iterations >= maxIterations) {
          state = await this.transition(state, runId, file, (s): GraphExecutionState => ({
            ...s,
            status: 'failed',
            error: {
              code: 'INVALID_INPUT',
              message: `graph exceeded the iteration budget of ${maxIterations} node runs (cycle bound)`
            }
          }))
          return this.toResult(state)
        }
        // One node at a time: every transition is a strictly ordered
        // durable write, and fan-out means every branch is activated and run.
        for (const node of ready) {
          if (state.iterations >= maxIterations) {
            break
          }
          state = await this.runNode(spec, state, node, runners, runId, file, ctx)
        }
        continue
      }
      // Nothing runnable: parked while something is suspended.
      if (Object.values(state.nodes).some((n) => n.status === 'suspended')) {
        state = await this.transition(state, runId, file, (s): GraphExecutionState => ({ ...s, status: 'suspended' }))
        return this.toResult(state)
      }
      // Nothing runnable and nothing suspended: retire dead branches
      // (pending nodes never activated), then re-check — retiring a
      // predecessor can unblock a waiting join.
      const before = JSON.stringify(Object.values(state.nodes).map((n) => [n.nodeId, n.status]))
      state = await this.settle(spec, state, runId, file)
      const after = JSON.stringify(Object.values(state.nodes).map((n) => [n.nodeId, n.status]))
      if (before !== after) {
        continue
      }
      return this.toResult(state)
    }
  }

  /** Load the persisted state, or initialize a fresh one. */
  private async loadOrCreateState(
    spec: GraphSpec,
    runId: RunId,
    file: AtomicJsonFile<GraphExecutionState>
  ): Promise<GraphExecutionState> {
    const exists = await fileExists(this.statePath(runId))
    if (exists) {
      // A corrupt state file fails loudly (durability first): the read
      // validates, quarantines and surfaces the error.
      return file.read()
    }
    const now = nowIso()
    const nodes: Record<string, GraphNodeState> = {}
    for (const node of spec.nodes) {
      nodes[node.id] = {
        nodeId: node.id,
        status: 'pending',
        attempts: 0,
        output: null,
        lastDurationMs: null,
        updatedAt: now
      }
    }
    const fresh: GraphExecutionState = {
      runId,
      graphId: spec.id,
      spec,
      nodes,
      activated: [...spec.entry],
      suspensionIds: {},
      iterations: 0,
      transitions: 0,
      status: 'running',
      startedAt: now,
      updatedAt: now,
      error: null
    }
    await file.write(fresh)
    return fresh
  }

  /** Nodes that are activated, pending and allowed to run this round. */
  private readyNodes(spec: GraphSpec, state: GraphExecutionState): GraphNodeSpec[] {
    const result: GraphNodeSpec[] = []
    for (const node of spec.nodes) {
      const nodeState = state.nodes[node.id]
      if (nodeState === undefined || nodeState.status !== 'pending') continue
      if (!state.activated.includes(node.id)) continue
      if (node.kind === 'join') {
        const incoming = spec.nodes.filter((candidate) => candidate.edges.some((edge) => edge.to === node.id))
        const allSettled = incoming.every((candidate) => {
          const status = state.nodes[candidate.id]?.status
          return status === 'done' || status === 'failed' || status === 'skipped'
        })
        if (!allSettled) continue
      }
      result.push(node)
    }
    return result
  }

  /** Persist one transition and return the new state view. */
  private async transition(
    state: GraphExecutionState,
    runId: RunId,
    file: AtomicJsonFile<GraphExecutionState>,
    apply: (s: GraphExecutionState) => GraphExecutionState
  ): Promise<GraphExecutionState> {
    const next = apply(state)
    const stamped: GraphExecutionState = {
      ...next,
      transitions: next.transitions + 1,
      updatedAt: nowIso()
    }
    await file.write(stamped)
    return stamped
  }

  /** Run one node to its next terminal-ish state, persisting every step. */
  private async runNode(
    spec: GraphSpec,
    state: GraphExecutionState,
    node: GraphNodeSpec,
    runners: Partial<Record<GraphNodeKind, NodeRunner>>,
    runId: RunId,
    file: AtomicJsonFile<GraphExecutionState>,
    ctx: GraphExecuteContext
  ): Promise<GraphExecutionState> {
    let current = await this.transition(state, runId, file, (s): GraphExecutionState => {
      const nodes = { ...s.nodes }
      const before = nodes[node.id]
      nodes[node.id] = { ...before, status: 'running', attempts: before.attempts + 1, updatedAt: nowIso() }
      return {
        ...s,
        nodes,
        iterations: s.iterations + 1
      }
    })
    // Structural nodes need no runner.
    if (node.kind === 'parallel') {
      const targets = parallelTargets(node)
      current = await this.transition(current, runId, file, (s): GraphExecutionState => {
        const nodes = { ...s.nodes }
        nodes[node.id] = {
          ...nodes[node.id],
          status: 'done',
          output: { fannedOut: targets },
          lastDurationMs: 0,
          updatedAt: nowIso()
        }
        return { ...s, nodes }
      })
      current = await this.routeEdges(node, current, runId, file)
      current = await this.activate(current, targets, runId, file)
      return current
    }
    if (node.kind === 'join') {
      const incoming = spec.nodes.filter((candidate) => candidate.edges.some((edge) => edge.to === node.id))
      if (incoming.some((candidate) => current.nodes[candidate.id]?.status === 'failed')) {
        return this.transition(current, runId, file, (s): GraphExecutionState => {
          const nodes = { ...s.nodes }
          nodes[node.id] = { ...nodes[node.id], status: 'skipped', updatedAt: nowIso() }
          return { ...s, nodes }
        })
      }
      const runner = runners.join
      const started = Date.now()
      const outcome: NodeRunOutcome =
        runner !== undefined
          ? await this.safeRunner(runner, node, current, ctx, runId)
          : {
              outcome: 'done',
              output: {
                joined: Object.fromEntries(incoming.map((candidate) => [candidate.id, current.nodes[candidate.id]?.output ?? null]))
              }
            }
      return this.finishOutcome(outcome, node, current, runId, file, ctx, started)
    }
    // delay: engine-managed zero-compute suspension when no runner owns it.
    if (node.kind === 'delay' && runners.delay === undefined) {
      const ms = delayMs(node)
      const wakeAt = new Date(Date.now() + ms).toISOString()
      return this.suspendNode(
      { outcome: 'suspended', reason: 'timer', wakeAt },
        node,
        current,
        runId,
        file,
        ctx
      )
    }
    // human: engine-managed approval gate when no runner owns it.
    if (node.kind === 'human' && runners.human === undefined) {
      return this.suspendNode(
      { outcome: 'suspended', reason: 'human_approval' },
        node,
        current,
        runId,
        file,
        ctx
      )
    }
    const runner = runners[node.kind]
    if (runner === undefined) {
      return this.failNode(node, current, runId, file, {
        code: 'INVALID_INPUT',
        message: `no runner registered for node kind "${node.kind}"`
      })
    }
    const started = Date.now()
    let outcome = await this.safeRunner(runner, node, current, ctx, runId)
    // Retry loop: consume retries while the runner keeps failing.
    while (outcome.outcome === 'failed') {
      const attempts = current.nodes[node.id]?.attempts ?? 1
      if (attempts > node.retries) {
        return this.failNode(node, current, runId, file, outcome.error)
      }
      current = await this.transition(current, runId, file, (s): GraphExecutionState => {
        const nodes = { ...s.nodes }
        const before = nodes[node.id]
        nodes[node.id] = { ...before, status: 'running', attempts: before.attempts + 1, updatedAt: nowIso() }
        return { ...s, nodes, iterations: s.iterations + 1 }
      })
      outcome = await this.safeRunner(runner, node, current, ctx, runId)
    }
    return this.finishOutcome(outcome, node, current, runId, file, ctx, started)
  }

  /** Invoke a runner, converting unexpected throws into failed outcomes. */
  private async safeRunner(
    runner: NodeRunner,
    node: GraphNodeSpec,
    state: GraphExecutionState,
    ctx: GraphExecuteContext,
    runId: RunId
  ): Promise<NodeRunOutcome> {
    try {
      return await runner({
        node,
        runId,
        attempt: state.nodes[node.id]?.attempts ?? 1,
        outputs: this.outputsEnvelope(state),
        resume: null
      })
    } catch (e) {
      const code = e instanceof SelfImpulseError ? e.code : 'INTERNAL'
      return { outcome: 'failed', error: { code, message: e instanceof Error ? e.message : String(e) } }
    }
  }

  /** Apply a runner's outcome (done / suspended / failed) durably. */
  private async finishOutcome(
    outcome: NodeRunOutcome,
    node: GraphNodeSpec,
    state: GraphExecutionState,
    runId: RunId,
    file: AtomicJsonFile<GraphExecutionState>,
    ctx: GraphExecuteContext,
    started: number
  ): Promise<GraphExecutionState> {
    if (outcome.outcome === 'failed') {
      return this.failNode(node, state, runId, file, outcome.error)
    }
    if (outcome.outcome === 'suspended') {
      return this.suspendNode(outcome, node, state, runId, file, ctx)
    }
    let current = await this.transition(state, runId, file, (s): GraphExecutionState => {
      const nodes = { ...s.nodes }
      nodes[node.id] = {
        ...nodes[node.id],
        status: 'done',
        output: outcome.output ?? null,
        lastDurationMs: Date.now() - started,
        updatedAt: nowIso()
      }
      return { ...s, nodes }
    })
    // Edge routing: first matching condition; else the default edge.
    current = await this.routeEdges(node, current, runId, file)
    if (node.kind === 'parallel') {
      current = await this.activate(current, parallelTargets(node), runId, file)
    }
    return current
  }

  /** Evaluate a completed node's edges and activate the chosen target. */
  private async routeEdges(
    node: GraphNodeSpec,
    state: GraphExecutionState,
    runId: RunId,
    file: AtomicJsonFile<GraphExecutionState>
  ): Promise<GraphExecutionState> {
    if (node.edges.length === 0) return state
    const outputs = this.outputsEnvelope(state)
    let target: string | null = null
    let defaultTarget: string | null = null
    for (const edge of node.edges) {
      if (edge.when === 'default') {
        if (defaultTarget === null) defaultTarget = edge.to
        continue
      }
      if (compilePredicate(edge.when)(outputs)) {
        target = edge.to
        break
      }
    }
    if (target === null) target = defaultTarget
    if (target === null) return state
    return this.activate(state, [target], runId, file)
  }

  /** Activate nodes (resetting done nodes for cyclic re-entry). */
  private async activate(
    state: GraphExecutionState,
    targets: readonly string[],
    runId: RunId,
    file: AtomicJsonFile<GraphExecutionState>
  ): Promise<GraphExecutionState> {
    return this.transition(state, runId, file, (s): GraphExecutionState => {
      const nodes = { ...s.nodes }
      const activated = new Set(s.activated)
      for (const target of targets) {
        const before = nodes[target]
        if (before === undefined) continue
        activated.add(target)
        if (before.status === 'done' || before.status === 'skipped') {
          // Cyclic re-entry: the node becomes runnable again; attempts
          // keep counting so loop iterations stay observable.
          nodes[target] = { ...before, status: 'pending', output: null, lastDurationMs: null, updatedAt: nowIso() }
        }
      }
      return { ...s, nodes, activated: [...activated] }
    })
  }

  /** Park a node (and the run) at zero compute. */
  private async suspendNode(
    outcome: Extract<NodeRunOutcome, { outcome: 'suspended' }>,
    node: GraphNodeSpec,
    state: GraphExecutionState,
    runId: RunId,
    file: AtomicJsonFile<GraphExecutionState>,
    ctx: GraphExecuteContext
  ): Promise<GraphExecutionState> {
    const reason: 'human_approval' | 'timer' | 'external_event' | 'resource' =
      outcome.reason ?? (node.kind === 'human' ? 'human_approval' : node.kind === 'delay' ? 'timer' : 'external_event')
    let suspensionId: string | null = null
    if (this.suspensions !== null) {
      const suspension = await this.suspensions.create({
        runId,
        reason,
        wakeAt: reason === 'timer' ? outcome.wakeAt ?? new Date().toISOString() : null,
        afterSeq: ctx.journalSeq ?? state.transitions + 1,
        graphId: state.graphId as GraphId,
        nodeId: node.id
      })
      suspensionId = suspension.id
    }
    return this.transition(state, runId, file, (s): GraphExecutionState => {
      const nodes = { ...s.nodes }
      nodes[node.id] = { ...nodes[node.id], status: 'suspended', updatedAt: nowIso() }
      const suspensionIds = { ...s.suspensionIds }
      if (suspensionId !== null) suspensionIds[node.id] = suspensionId
      return { ...s, nodes, suspensionIds, status: 'suspended' }
    })
  }

  /** Fail a node terminally (retries exhausted or structural error). */
  private async failNode(
    node: GraphNodeSpec,
    state: GraphExecutionState,
    runId: RunId,
    file: AtomicJsonFile<GraphExecutionState>,
    error: { code: string; message: string }
  ): Promise<GraphExecutionState> {
    return this.transition(state, runId, file, (s): GraphExecutionState => {
      const nodes = { ...s.nodes }
      nodes[node.id] = { ...nodes[node.id], status: 'failed', updatedAt: nowIso() }
      return { ...s, nodes, status: 'failed', error: s.error ?? error }
    })
  }

  /** Nothing is runnable: retire dead branches and compute the final status.
   * The caller re-checks readiness afterwards — retiring a predecessor can
   * unblock a waiting join, in which case the scheduler keeps going. */
  private async settle(
    spec: GraphSpec,
    state: GraphExecutionState,
    runId: RunId,
    file: AtomicJsonFile<GraphExecutionState>
  ): Promise<GraphExecutionState> {
    return this.transition(state, runId, file, (s): GraphExecutionState => {
      const nodes = { ...s.nodes }
      // Dead branches: pending nodes that were never activated are skipped.
      for (const node of spec.nodes) {
        const nodeState = nodes[node.id]
        if (nodeState !== undefined && nodeState.status === 'pending' && !s.activated.includes(node.id)) {
          nodes[node.id] = { ...nodeState, status: 'skipped', updatedAt: nowIso() }
        }
      }
      const anyFailed = Object.values(nodes).some((n) => n.status === 'failed')
      return {
        ...s,
        nodes,
        status: anyFailed ? 'failed' : 'complete'
      }
    })
  }

  /** The outputs envelope predicates resolve paths against. */
  private outputsEnvelope(state: GraphExecutionState): PredicateOutputs {
    const envelope: PredicateOutputs = {}
    for (const [nodeId, node] of Object.entries(state.nodes)) {
      envelope[nodeId] = { status: node.status, attempts: node.attempts, output: node.output }
    }
    return envelope
  }

  /** Project a persisted state into the public result shape. */
  private toResult(state: GraphExecutionState): GraphExecutionResult {
    return {
      runId: state.runId as RunId,
      graphId: state.graphId as GraphId,
      status: state.status,
      nodes: { ...state.nodes },
      suspensionIds: { ...state.suspensionIds },
      iterations: state.iterations,
      error: state.error
    }
  }
}
