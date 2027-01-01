/**
 * SelfImpulse — the kernel policy DSL (a Cedar-like condition language).
 *
 * A real, small, fully deterministic policy language with fail-closed
 * semantics. Programs look like:
 *
 * ```
 * policy workspace-writes-need-asking
 *   when context.tool == "fs.write.workspace" && context.ring >= 1
 *   { ask }
 *
 * policy untrusted-content-analysis
 *   when context.tool in ["mail.parse", "file.parse.untrusted"]
 *      && subject.department == "security"
 *   { allow }
 *
 * policy shell-is-kernel-only
 *   when context.args has "command" && context.ring > 0
 *   { block }
 * ```
 *
 * Pipeline, all implemented here, no dependencies:
 *
 * 1. **Tokenizer** — identifiers, double-quoted strings (with `\\ \" \n
 *    \t \r` escapes), decimal numbers, the operators `== != <= >= < > &&
 *    || !`, the punctuation `( ) , . [ ] { }`, `//` line comments. Every
 *    token carries its line and column.
 * 2. **Pratt parser** producing a typed AST — precedence: `||` (1),
 *    `&&` (2), comparisons and membership (3), unary `!` (4), primaries
 *    (5). `has` takes a path on its right; `in` takes an array or path.
 *    Paths are rooted at exactly one of `context`, `subject`, `resource`.
 * 3. **Path safety** — `__proto__`, `prototype` and `constructor` are
 *    rejected at compile time, and runtime resolution walks only
 *    own-properties (`Object.hasOwn`), so a policy can never reach through
 *    a prototype chain. This is the no-prototype-pollution guarantee.
 * 4. **Evaluator** — strict, total, short-circuiting. Missing paths never
 *    match: `==` is false, `!=` is true, relational operators are numbers
 *    only, and any subexpression that references an absent path yields
 *    `false` unless it is the subject of `has`. Type mismatches are
 *    deterministic (`==` false, `!=` true). There is no `eval` anywhere
 *    in this file — the AST is walked.
 * 5. **Policy set compilation** — ordered rules, first match wins, default
 *    block (deny-by-default). `compilePolicySet` throws
 *    `SelfImpulseError('INVALID_INPUT')` with line/column details on the
 *    first syntax error.
 *
 * Node builtins only.
 */

import { SelfImpulseError } from '../sovereign-support/contracts'

/** The decision effects a policy can produce. */
export type PolicyEffect = 'allow' | 'ask' | 'block'

/** Literal values of the language. */
export type PolicyLiteral = string | number | boolean

/** The roots every path must start from. */
const PATH_ROOTS: readonly string[] = ['context', 'subject', 'resource']

/** Path segments that must never resolve — the prototype-pollution guard. */
const FORBIDDEN_SEGMENTS: readonly string[] = ['__proto__', 'prototype', 'constructor']

// ---------------------------------------------------------------------------
// AST
// ---------------------------------------------------------------------------

/** A rooted, dotted path such as `context.args.command`. */
export interface PolicyPathNode {
  kind: 'path'
  segments: string[]
}

/** A string, number or boolean literal. */
export interface PolicyLiteralNode {
  kind: 'literal'
  value: PolicyLiteral
}

/** An array literal (the right-hand side of `in`, or data for equality). */
export interface PolicyArrayNode {
  kind: 'array'
  items: PolicyNode[]
}

/** Unary boolean negation. */
export interface PolicyNotNode {
  kind: 'not'
  operand: PolicyNode
}

/** The binary operators. */
export type BinaryOperator =
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '&&'
  | '||'
  | 'in'

/** A binary operation. */
export interface PolicyBinaryNode {
  kind: 'binary'
  op: BinaryOperator
  left: PolicyNode
  right: PolicyNode
}

/** Attribute existence: `subject has department`. */
export interface PolicyHasNode {
  kind: 'has'
  /** The entity path being inspected (`subject`, `context.args`, …). */
  subject: PolicyNode
  /** The attribute path whose existence is asked about. */
  attribute: string[]
}

/** Every AST node type. */
export type PolicyNode =
  | PolicyPathNode
  | PolicyLiteralNode
  | PolicyArrayNode
  | PolicyNotNode
  | PolicyBinaryNode
  | PolicyHasNode

/** The evaluation context: exactly three rooted records. */
export interface PolicyEvalContext {
  context: Record<string, unknown>
  subject: Record<string, unknown>
  resource: Record<string, unknown>
}

/** One compiled policy rule. */
export interface CompiledPolicy {
  name: string
  effect: PolicyEffect
  when: PolicyNode
  /** 1-based source position of the `policy` keyword. */
  line: number
  col: number
}

/** A compiled, ordered policy set. */
export interface CompiledPolicySet {
  policies: CompiledPolicy[]
  /** SHA-free identity: the exact source text, kept for error reporting. */
  source: string
}

/** The first-match-wins evaluation product. */
export interface PolicyMatchResult {
  effect: PolicyEffect
  /** The matched rule (for trace attribution). */
  rule: CompiledPolicy
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

/** Token kinds. */
type TokenType = 'ident' | 'string' | 'number' | 'op' | 'eof'

/** One lexed token with its position. */
interface Token {
  type: TokenType
  value: string
  line: number
  col: number
}

/** Tokenizes `src`. Throws `PolicySyntaxError` on the first defect. */
function tokenize(src: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  let line = 1
  let col = 1
  const advance = (n = 1): void => {
    for (let k = 0; k < n; k++) {
      if (src.charCodeAt(i) === 10 /* \n */) {
        line++
        col = 1
      } else {
        col++
      }
      i++
    }
  }
  const push = (type: TokenType, value: string, l: number, c: number): void => {
    tokens.push({ type, value, line: l, col: c })
  }
  while (i < src.length) {
    const ch = src[i] as string
    const atLine = line
    const atCol = col
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance()
      continue
    }
    // Line comments.
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') advance()
      continue
    }
    // Identifiers.
    if (/[A-Za-z_]/.test(ch)) {
      let name = ''
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i] as string)) {
        name += src[i]
        advance()
      }
      push('ident', name, atLine, atCol)
      continue
    }
    // Numbers (optionally negative, decimal fraction).
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(src[i + 1] ?? ''))) {
      let num = ''
      if (ch === '-') {
        num += '-'
        advance()
      }
      while (i < src.length && /[0-9]/.test(src[i] as string)) {
        num += src[i]
        advance()
      }
      if (src[i] === '.' && /[0-9]/.test(src[i + 1] ?? '')) {
        num += '.'
        advance()
        while (i < src.length && /[0-9]/.test(src[i] as string)) {
          num += src[i]
          advance()
        }
      }
      push('number', num, atLine, atCol)
      continue
    }
    // Strings.
    if (ch === '"') {
      advance()
      let text = ''
      for (;;) {
        if (i >= src.length) {
          throw syntaxError('unterminated string literal', atLine, atCol)
        }
        const c = src[i] as string
        if (c === '"') {
          advance()
          break
        }
        if (c === '\\') {
          const esc = src[i + 1]
          if (esc === undefined) {
            throw syntaxError('unterminated string literal', atLine, atCol)
          }
          if (esc === 'n' || esc === 't' || esc === 'r' || esc === '"' || esc === '\\') {
            text += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc === 'r' ? '\r' : esc
            advance(2)
            continue
          }
          throw syntaxError(`unsupported escape sequence \\${String(esc)} in string literal`, line, col)
        }
        if (c === '\n') {
          throw syntaxError('unterminated string literal (newline in string)', line, col)
        }
        text += c
        advance()
      }
      push('string', text, atLine, atCol)
      continue
    }
    // Two-character operators.
    const two = src.slice(i, i + 2)
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||') {
      push('op', two, atLine, atCol)
      advance(2)
      continue
    }
    // Single-character operators and punctuation.
    if (ch === '<' || ch === '>' || ch === '!' || ch === '(' || ch === ')' || ch === ',' || ch === '.' || ch === '[' || ch === ']' || ch === '{' || ch === '}') {
      push('op', ch, atLine, atCol)
      advance()
      continue
    }
    throw syntaxError(`unexpected character '${ch}'`, atLine, atCol)
  }
  tokens.push({ type: 'eof', value: '', line, col })
  return tokens
}

/** A located syntax error. */
class PolicySyntaxError extends Error {
  readonly line: number
  readonly col: number

  constructor(message: string, line: number, col: number) {
    super(`${message} (line ${line}, column ${col})`)
    this.name = 'PolicySyntaxError'
    this.line = line
    this.col = col
  }
}

/** Constructor with the standard message shape. */
function syntaxError(message: string, line: number, col: number): PolicySyntaxError {
  return new PolicySyntaxError(message, line, col)
}

// ---------------------------------------------------------------------------
// Parser (Pratt)
// ---------------------------------------------------------------------------

/** Operator precedence — higher binds tighter. */
const PRECEDENCE: Readonly<Record<string, number>> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 3,
  '<=': 3,
  '>': 3,
  '>=': 3,
  in: 3,
  has: 3
}

/** The recursive-descent core over the token stream. */
class Parser {
  readonly #tokens: Token[]
  #pos = 0

  constructor(tokens: Token[]) {
    this.#tokens = tokens
  }

  #peek(): Token {
    return this.#tokens[this.#pos] as Token
  }

  #next(): Token {
    const t = this.#tokens[this.#pos] as Token
    this.#pos++
    return t
  }

  #expectOp(op: string): Token {
    const t = this.#peek()
    if (t.type !== 'op' || t.value !== op) {
      throw syntaxError(`expected '${op}' but found ${describeToken(t)}`, t.line, t.col)
    }
    return this.#next()
  }

  #expectIdent(what: string): Token {
    const t = this.#peek()
    if (t.type !== 'ident') {
      throw syntaxError(`expected ${what} but found ${describeToken(t)}`, t.line, t.col)
    }
    return this.#next()
  }

  /** Parses a whole policy set. */
  parsePolicySet(): CompiledPolicy[] {
    const policies: CompiledPolicy[] = []
    const names = new Set<string>()
    while (this.#peek().type !== 'eof') {
      const policy = this.#parsePolicy()
      if (names.has(policy.name)) {
        throw syntaxError(`duplicate policy name '${policy.name}'`, policy.line, policy.col)
      }
      names.add(policy.name)
      policies.push(policy)
    }
    return policies
  }

  /** `policy <name> when <expr> { <effect> }` */
  #parsePolicy(): CompiledPolicy {
    const kw = this.#expectIdent('the keyword')
    if (kw.value !== 'policy') {
      throw syntaxError(`expected the 'policy' keyword but found '${kw.value}'`, kw.line, kw.col)
    }
    const nameTok = this.#expectIdent('a policy name')
    if (KEYWORDS.has(nameTok.value)) {
      throw syntaxError(`'${nameTok.value}' is a keyword and cannot be a policy name`, nameTok.line, nameTok.col)
    }
    const whenTok = this.#expectIdent("'when'")
    if (whenTok.value !== 'when') {
      throw syntaxError(`expected 'when' but found '${whenTok.value}'`, whenTok.line, whenTok.col)
    }
    const when = this.#parseExpr(0)
    this.#expectOp('{')
    const effectTok = this.#expectIdent('an effect (allow | ask | block)')
    if (effectTok.value !== 'allow' && effectTok.value !== 'ask' && effectTok.value !== 'block') {
      throw syntaxError(
        `expected an effect 'allow', 'ask' or 'block' but found '${effectTok.value}'`,
        effectTok.line,
        effectTok.col
      )
    }
    this.#expectOp('}')
    return {
      name: nameTok.value,
      effect: effectTok.value as PolicyEffect,
      when,
      line: kw.line,
      col: kw.col
    }
  }

  /** Pratt expression parser: `minPrec` is the binding threshold. */
  #parseExpr(minPrec: number): PolicyNode {
    let left: PolicyNode = this.#parseUnary()
    for (;;) {
      const t = this.#peek()
      const isKeywordOp = t.type === 'ident' && (t.value === 'in' || t.value === 'has')
      if (t.type !== 'op' && !isKeywordOp) break
      const opName = isKeywordOp ? t.value : t.value
      const prec = isKeywordOp
        ? (PRECEDENCE[opName] as number | undefined)
        : (PRECEDENCE[t.value] as number | undefined)
      if (prec === undefined || prec < minPrec) break
      this.#next()
      if (opName === 'has') {
        const attribute = this.#parseDottedName('an attribute name after "has"')
        left = { kind: 'has', subject: left, attribute }
        continue
      }
      const right = this.#parseExpr(prec + 1)
      left = { kind: 'binary', op: opName as BinaryOperator, left, right }
    }
    return left
  }

  /** Unary `!` and primaries. */
  #parseUnary(): PolicyNode {
    const t = this.#peek()
    if (t.type === 'op' && t.value === '!') {
      this.#next()
      return { kind: 'not', operand: this.#parseUnary() }
    }
    return this.#parsePrimary()
  }

  /** Literals, arrays, parenthesized expressions and paths. */
  #parsePrimary(): PolicyNode {
    const t = this.#peek()
    if (t.type === 'op' && t.value === '(') {
      this.#next()
      const inner = this.#parseExpr(0)
      this.#expectOp(')')
      return inner
    }
    if (t.type === 'op' && t.value === '[') {
      this.#next()
      const items: PolicyNode[] = []
      if (!(this.#peek().type === 'op' && this.#peek().value === ']')) {
        for (;;) {
          items.push(this.#parseExpr(0))
          const sep = this.#peek()
          if (sep.type === 'op' && sep.value === ',') {
            this.#next()
            continue
          }
          break
        }
      }
      this.#expectOp(']')
      return { kind: 'array', items }
    }
    if (t.type === 'string') {
      this.#next()
      return { kind: 'literal', value: t.value }
    }
    if (t.type === 'number') {
      this.#next()
      const value = Number(t.value)
      if (!Number.isFinite(value)) {
        throw syntaxError(`malformed number '${t.value}'`, t.line, t.col)
      }
      return { kind: 'literal', value }
    }
    if (t.type === 'ident') {
      if (t.value === 'true' || t.value === 'false') {
        this.#next()
        return { kind: 'literal', value: t.value === 'true' }
      }
      if (t.value === 'in' || t.value === 'has') {
        throw syntaxError(`'${t.value}' cannot start an expression`, t.line, t.col)
      }
      return this.#parsePath()
    }
    throw syntaxError(`expected a value but found ${describeToken(t)}`, t.line, t.col)
  }

  /** A rooted dotted path: `context.tool`, `subject.coworker`, … */
  #parsePath(): PolicyPathNode {
    const root = this.#expectIdent('a path')
    if (!PATH_ROOTS.includes(root.value)) {
      throw syntaxError(
        `paths must start with 'context', 'subject' or 'resource' but found '${root.value}'`,
        root.line,
        root.col
      )
    }
    const segments: string[] = [root.value]
    for (;;) {
      const t = this.#peek()
      if (t.type === 'op' && t.value === '.') {
        this.#next()
        const seg = this.#expectIdent('a path segment after "."')
        segments.push(seg.value)
        continue
      }
      break
    }
    for (const segment of segments) {
      if (FORBIDDEN_SEGMENTS.includes(segment)) {
        throw syntaxError(`path segment '${segment}' is forbidden (prototype access is not policy-evaluable)`, root.line, root.col)
      }
    }
    return { kind: 'path', segments }
  }

  /** A dotted name after `has` — the attribute being asked about. */
  #parseDottedName(what: string): string[] {
    const first = this.#expectIdent(what)
    const segments = [first.value]
    for (;;) {
      const t = this.#peek()
      if (t.type === 'op' && t.value === '.') {
        this.#next()
        const seg = this.#expectIdent('a path segment after "."')
        segments.push(seg.value)
        continue
      }
      break
    }
    for (const segment of segments) {
      if (FORBIDDEN_SEGMENTS.includes(segment)) {
        throw syntaxError(`attribute segment '${segment}' is forbidden`, first.line, first.col)
      }
    }
    return segments
  }
}

/** Reserved words that cannot serve as policy names. */
const KEYWORDS: ReadonlySet<string> = new Set([
  'policy',
  'when',
  'allow',
  'ask',
  'block',
  'true',
  'false',
  'has',
  'in',
  'context',
  'subject',
  'resource'
])

/** Human description of a token for error messages. */
function describeToken(t: Token): string {
  if (t.type === 'eof') return 'the end of input'
  if (t.type === 'string') return `the string "${t.value}"`
  return `'${t.value}'`
}

// ---------------------------------------------------------------------------
// Compilation + evaluation
// ---------------------------------------------------------------------------

/**
 * Compiles a policy set. Throws `SelfImpulseError('INVALID_INPUT')` on the
 * first syntax error, with `line`/`col` in the message and details.
 */
export function compilePolicySet(src: string): CompiledPolicySet {
  if (typeof src !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'policy source must be a string')
  }
  let policies: CompiledPolicy[]
  try {
    policies = new Parser(tokenize(src)).parsePolicySet()
  } catch (e) {
    if (e instanceof PolicySyntaxError) {
      throw new SelfImpulseError('INVALID_INPUT', `policy: ${e.message}`, {
        details: { line: e.line, col: e.col }
      })
    }
    throw e
  }
  return { policies, source: src }
}

/**
 * Evaluates one condition AST against a context (the task-level `evaluate`
 * entry point). Total and deterministic: every evaluation returns a
 * boolean; nothing throws for context content (missing paths, wrong types
 * and absent attributes all resolve to well-defined outcomes — see the
 * file header).
 */
export function evaluate(ast: PolicyNode, ctx: PolicyEvalContext): boolean {
  const outcome = evalNode(ast, ctx)
  if (typeof outcome === 'boolean') return outcome
  return false
}

/** The internal evaluation algebra. */
function evalNode(node: PolicyNode, ctx: PolicyEvalContext): PolicyValueOutcome {
  switch (node.kind) {
    case 'literal':
      return node.value
    case 'path':
      return resolvePath(node.segments, ctx)
    case 'array': {
      const items: PolicyLiteral[] = []
      for (const item of node.items) {
        const v = evalNode(item, ctx)
        if (v === MISSING || Array.isArray(v)) return MISSING
        items.push(v as PolicyLiteral)
      }
      return items
    }
    case 'not': {
      const v = evalNode(node.operand, ctx)
      if (typeof v !== 'boolean') return MISSING
      return !v
    }
    case 'has':
      return evalHas(node, ctx)
    case 'binary':
      return evalBinary(node, ctx)
  }
}

/** `has` — attribute existence on a resolved record. */
function evalHas(node: PolicyHasNode, ctx: PolicyEvalContext): boolean {
  const subject = node.subject
  if (subject.kind !== 'path') return false
  const resolved = resolvePath(subject.segments, ctx)
  if (typeof resolved !== 'object' || resolved === null || Array.isArray(resolved)) return false
  let current: unknown = resolved
  for (const segment of node.attribute) {
    if (FORBIDDEN_SEGMENTS.includes(segment)) return false
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) return false
      const idx = Number(segment)
      if (idx < 0 || idx >= current.length) return false
      current = current[idx]
      continue
    }
    if (typeof current !== 'object' || current === null) return false
    if (!Object.hasOwn(current, segment)) return false
    current = (current as Record<string, unknown>)[segment]
  }
  return true
}

/** Binary operators with strict, type-safe semantics. */
function evalBinary(node: PolicyBinaryNode, ctx: PolicyEvalContext): PolicyValueOutcome {
  if (node.op === '&&') {
    const l = evalNode(node.left, ctx)
    if (typeof l === 'boolean' && !l) return false
    const r = evalNode(node.right, ctx)
    if (typeof r !== 'boolean') return MISSING
    if (typeof l !== 'boolean') return MISSING
    return l && r
  }
  if (node.op === '||') {
    const l = evalNode(node.left, ctx)
    if (l === true) return true
    const r = evalNode(node.right, ctx)
    if (l === false && r === true) return true
    if (l === false && r === false) return false
    return MISSING
  }
  if (node.op === 'in') {
    const l = evalNode(node.left, ctx)
    if (l === MISSING) return false
    const r = evalNode(node.right, ctx)
    if (!Array.isArray(r)) return false
    for (const item of r) {
      if (item === l && typeof item === typeof l) return true
    }
    return false
  }
  const l = evalNode(node.left, ctx)
  const r = evalNode(node.right, ctx)
  if (l === MISSING || r === MISSING) {
    // Missing operands never satisfy equality and never order.
    return node.op === '!=' ? true : false
  }
  switch (node.op) {
    case '==':
      return l === r
    case '!=':
      return l !== r
    case '<':
    case '<=':
    case '>':
    case '>=': {
      if (typeof l !== 'number' || typeof r !== 'number') return false
      switch (node.op) {
        case '<':
          return l < r
        case '<=':
          return l <= r
        case '>':
          return l > r
        case '>=':
          return l >= r
      }
      return false
    }
    default:
      return false
  }
}

/** Marker for "no value" (missing paths / type errors). */
const MISSING: unique symbol = Symbol('missing')
type PolicyValueOutcome =
  | PolicyLiteral
  | PolicyLiteral[]
  | Record<string, unknown>
  | typeof MISSING

/**
 * Resolves a rooted path through own-properties only. Unknown roots and
 * missing links yield `MISSING`; the prototype chain is never consulted.
 */
function resolvePath(segments: string[], ctx: PolicyEvalContext): PolicyValueOutcome {
  let current: unknown
  switch (segments[0]) {
    case 'context':
      current = ctx.context
      break
    case 'subject':
      current = ctx.subject
      break
    case 'resource':
      current = ctx.resource
      break
    default:
      return MISSING
  }
  for (let i = 1; i < segments.length; i++) {
    const segment = segments[i] as string
    if (FORBIDDEN_SEGMENTS.includes(segment)) return MISSING
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) return MISSING
      const idx = Number(segment)
      if (idx < 0 || idx >= current.length) return MISSING
      current = current[idx]
      continue
    }
    if (typeof current !== 'object' || current === null) return MISSING
    if (!Object.hasOwn(current, segment)) return MISSING
    current = (current as Record<string, unknown>)[segment]
  }
  if (current === undefined || current === null) return MISSING
  if (typeof current === 'object' && !Array.isArray(current)) {
    // Records resolve (for `has` subjects); policy values are leaf data.
    return current as Record<string, unknown>
  }
  if (typeof current === 'string' || typeof current === 'number' || typeof current === 'boolean') {
    return current
  }
  return MISSING
}

/** Evaluates the compiled set against a context: ordered rules, first match wins, `null` when nothing matched (the caller's default is `block` — deny by default). */
export function matchFirstPolicy(
  set: CompiledPolicySet,
  ctx: PolicyEvalContext
): PolicyMatchResult | null {
  for (const rule of set.policies) {
    if (evaluate(rule.when, ctx)) {
      return { effect: rule.effect, rule }
    }
  }
  return null
}

/**
 * Static analysis used by the kernel's compiled-rule cache: extracts the
 * set of tools a rule can possibly match, when the rule constrains
 * `context.tool == "<literal>"` conjunctively.
 *
 * - `{ kind: 'any' }` — the rule does not statically pin a tool.
 * - `{ kind: 'tools', tools: string[] }` — the rule can only match these
 *   tools (an AND of constraints intersects; an OR unions).
 * - `{ kind: 'none' }` — the constraints are contradictory; the rule can
 *   never match any tool.
 */
export type ToolConstraint =
  | { kind: 'any' }
  | { kind: 'tools'; tools: string[] }
  | { kind: 'none' }

/** Walks a condition AST collecting `context.tool == "literal"` constraints. */
export function extractToolConstraint(node: PolicyNode): ToolConstraint {
  const tools = collect(node)
  if (tools === null) return { kind: 'any' }
  if (tools.length === 0) return { kind: 'none' }
  return { kind: 'tools', tools }
}

/**
 * Returns the pinned tool set (`null` = unconstrained), recursing into
 * conjunctions (intersect) and disjunctions (union).
 */
function collect(node: PolicyNode): string[] | null {
  if (node.kind === 'binary' && node.op === '==') {
    const lit = literalToolOf(node)
    return lit === null ? null : [lit]
  }
  if (node.kind === 'binary' && node.op === '&&') {
    const l = collect(node.left)
    const r = collect(node.right)
    if (l === null) return r
    if (r === null) return l
    return l.filter((t) => r.includes(t))
  }
  if (node.kind === 'binary' && node.op === '||') {
    const l = collect(node.left)
    const r = collect(node.right)
    if (l === null || r === null) return null
    return [...new Set([...l, ...r])]
  }
  return null
}

/** The literal of `context.tool == "<literal>"` (either side), else null. */
function literalToolOf(node: PolicyBinaryNode): string | null {
  const left = node.left
  const right = node.right
  if (left !== undefined && right !== undefined) {
    if (left.kind === 'path' && isToolPath(left) && right.kind === 'literal' && typeof right.value === 'string') {
      return right.value
    }
    if (right.kind === 'path' && isToolPath(right) && left.kind === 'literal' && typeof left.value === 'string') {
      return left.value
    }
  }
  return null
}

/** True when the path is exactly `context.tool`. */
function isToolPath(node: PolicyPathNode): boolean {
  return node.segments.length === 2 && node.segments[0] === 'context' && node.segments[1] === 'tool'
}

/** Renders a node back to source-like text (diagnostics only). */
export function formatNode(node: PolicyNode): string {
  switch (node.kind) {
    case 'literal':
      return typeof node.value === 'string' ? `"${node.value}"` : String(node.value)
    case 'path':
      return node.segments.join('.')
    case 'array':
      return `[${node.items.map(formatNode).join(', ')}]`
    case 'not':
      return `!(${formatNode(node.operand)})`
    case 'has':
      return `${formatNode(node.subject)} has ${node.attribute.join('.')}`
    case 'binary':
      return `(${formatNode(node.left)} ${node.op} ${formatNode(node.right)})`
  }
}
