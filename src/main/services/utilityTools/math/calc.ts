import { z } from 'zod'
import { defineTool, toolResultError } from '../../../agent/tools/types'

const MAX_EXPR = 10_000

const FUNCTIONS = ['round', 'floor', 'ceil', 'abs', 'sqrt', 'min', 'max'] as const
type FuncName = (typeof FUNCTIONS)[number]

const CONSTANTS: Readonly<Record<string, number>> = { pi: Math.PI, e: Math.E }

class CalcError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CalcError'
  }
}

type TokenKind = 'number' | 'ident' | 'op' | 'lparen' | 'rparen' | 'comma'

interface Token {
  readonly kind: TokenKind
  readonly text: string
  readonly value?: number
  readonly pos: number
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

function isDigitOrDot(ch: string): boolean {
  return isDigit(ch) || ch === '.'
}

function isLetter(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
}

function isIdentChar(ch: string): boolean {
  return isLetter(ch) || isDigit(ch) || ch === '_'
}

function tokenize(expr: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < expr.length) {
    const ch = expr[i] ?? ''
    if (ch === ' ') {
      i++
      continue
    }
    if (isDigitOrDot(ch)) {
      const start = i
      while (i < expr.length && isDigitOrDot(expr[i] ?? '')) i++
      // scientific notation is only consumed when a digit actually follows the exponent
      if (i < expr.length && ((expr[i] ?? '') === 'e' || (expr[i] ?? '') === 'E')) {
        let j = i + 1
        const sign = expr[j] ?? ''
        if (sign === '+' || sign === '-') j++
        if (isDigit(expr[j] ?? '')) {
          i = j
          while (i < expr.length && isDigit(expr[i] ?? '')) i++
        }
      }
      const text = expr.slice(start, i)
      const value = Number(text)
      if (!Number.isFinite(value)) throw new CalcError(`malformed number "${text}" at position ${start}`)
      tokens.push({ kind: 'number', text, value, pos: start })
      continue
    }
    if (isLetter(ch) || ch === '_') {
      const start = i
      while (i < expr.length && isIdentChar(expr[i] ?? '')) i++
      tokens.push({ kind: 'ident', text: expr.slice(start, i), pos: start })
      continue
    }
    if (ch === '(' || ch === ')' || ch === ',') {
      const kind: TokenKind = ch === '(' ? 'lparen' : ch === ')' ? 'rparen' : 'comma'
      tokens.push({ kind, text: ch, pos: i })
      i++
      continue
    }
    if ('+-*/%^'.includes(ch)) {
      tokens.push({ kind: 'op', text: ch, pos: i })
      i++
      continue
    }
    throw new CalcError(`unexpected character "${ch}" at position ${i}`)
  }
  return tokens
}

type BinaryOp = '+' | '-' | '*' | '/' | '%' | '^'

type RpnToken =
  | { readonly t: 'num'; readonly v: number }
  | { readonly t: 'op'; readonly op: BinaryOp | 'neg' }
  | { readonly t: 'fn'; readonly fn: FuncName; readonly arity: number }

type StackEntry =
  | { readonly kind: 'op'; readonly op: BinaryOp | 'neg' }
  | { readonly kind: 'paren'; readonly fn: FuncName | null; args: number }

const BINARY_PREC: Readonly<Record<BinaryOp, number>> = { '+': 2, '-': 2, '*': 3, '/': 3, '%': 3, '^': 4 }
// prefix minus binds between ^ and * so that -2^2 = -4 while -2*3 = (-2)*3
const NEG_PREC = 3.5

function isFunction(name: string): name is FuncName {
  return (FUNCTIONS as readonly string[]).includes(name)
}

function checkArity(fn: FuncName, arity: number, pos: number): void {
  const expected = fn === 'round' ? '1 or 2' : fn === 'min' || fn === 'max' ? '2' : '1'
  const ok =
    fn === 'round' ? arity === 1 || arity === 2
      : fn === 'min' || fn === 'max' ? arity === 2
        : arity === 1
  if (!ok) {
    throw new CalcError(`${fn}() takes ${expected} argument(s), got ${arity} (call at position ${pos})`)
  }
}

function popOperators(stack: StackEntry[], out: RpnToken[]): void {
  for (;;) {
    const top = stack[stack.length - 1]
    if (top === undefined || top.kind === 'paren') return
    stack.pop()
    out.push({ t: 'op', op: top.op })
  }
}

function toRpn(tokens: readonly Token[]): RpnToken[] {
  const out: RpnToken[] = []
  const stack: StackEntry[] = []
  let expectValue = true

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === undefined) break

    if (token.kind === 'number') {
      if (!expectValue) throw new CalcError(`unexpected number "${token.text}" at position ${token.pos} (missing operator?)`)
      out.push({ t: 'num', v: token.value ?? 0 })
      expectValue = false
      continue
    }

    if (token.kind === 'ident') {
      if (!expectValue) throw new CalcError(`unexpected identifier "${token.text}" at position ${token.pos} (missing operator?)`)
      const next = tokens[i + 1]
      if (next !== undefined && next.kind === 'lparen') {
        if (!isFunction(token.text)) {
          throw new CalcError(`unknown function "${token.text}" at position ${token.pos}`)
        }
        stack.push({ kind: 'paren', fn: token.text, args: 0 })
        i++
        expectValue = true
        continue
      }
      const constant = CONSTANTS[token.text]
      if (constant === undefined) {
        if (isFunction(token.text)) {
          throw new CalcError(`function "${token.text}" needs parentheses at position ${token.pos}`)
        }
        throw new CalcError(`unknown identifier "${token.text}" at position ${token.pos}`)
      }
      out.push({ t: 'num', v: constant })
      expectValue = false
      continue
    }

    if (token.kind === 'lparen') {
      if (!expectValue) throw new CalcError(`unexpected "(" at position ${token.pos} (missing operator?)`)
      stack.push({ kind: 'paren', fn: null, args: 0 })
      expectValue = true
      continue
    }

    if (token.kind === 'rparen') {
      if (expectValue) throw new CalcError(`unexpected ")" at position ${token.pos}`)
      popOperators(stack, out)
      const paren = stack.pop()
      if (paren === undefined || paren.kind !== 'paren') throw new CalcError(`unbalanced ")" at position ${token.pos}`)
      if (paren.fn !== null) {
        const arity = paren.args + 1
        checkArity(paren.fn, arity, token.pos)
        out.push({ t: 'fn', fn: paren.fn, arity })
      }
      continue
    }

    if (token.kind === 'comma') {
      if (expectValue) throw new CalcError(`unexpected "," at position ${token.pos}`)
      popOperators(stack, out)
      const paren = stack[stack.length - 1]
      if (paren === undefined || paren.kind !== 'paren' || paren.fn === null) {
        throw new CalcError(`"," outside a function call at position ${token.pos}`)
      }
      paren.args++
      expectValue = true
      continue
    }

    if (expectValue) {
      if (token.text !== '-') throw new CalcError(`unexpected operator "${token.text}" at position ${token.pos}`)
      stack.push({ kind: 'op', op: 'neg' })
      expectValue = true
      continue
    }
    const op = token.text as BinaryOp
    const prec = BINARY_PREC[op]
    for (;;) {
      const top = stack[stack.length - 1]
      if (top === undefined || top.kind === 'paren') break
      const topPrec = top.op === 'neg' ? NEG_PREC : BINARY_PREC[top.op]
      const shouldPop = op === '^' ? topPrec > prec : topPrec >= prec
      if (!shouldPop) break
      stack.pop()
      out.push({ t: 'op', op: top.op })
    }
    stack.push({ kind: 'op', op })
    expectValue = true
  }

  if (tokens.length === 0) throw new CalcError('expression is empty')
  if (expectValue) throw new CalcError('expression ends with an operator')
  for (;;) {
    const top = stack.pop()
    if (top === undefined) break
    if (top.kind === 'paren') throw new CalcError('missing closing ")"')
    out.push({ t: 'op', op: top.op })
  }
  return out
}

function applyFunction(fn: FuncName, args: readonly number[]): number {
  const first = args[0] ?? 0
  switch (fn) {
    case 'floor': return Math.floor(first)
    case 'ceil': return Math.ceil(first)
    case 'abs': return Math.abs(first)
    case 'sqrt':
      if (first < 0) throw new CalcError(`sqrt of negative number ${first}`)
      return Math.sqrt(first)
    case 'min': return Math.min(first, args[1] ?? 0)
    case 'max': return Math.max(first, args[1] ?? 0)
    case 'round': {
      if (args.length === 1) return Math.round(first)
      const places = args[1] ?? 0
      if (!Number.isInteger(places) || Math.abs(places) > 15) {
        throw new CalcError(`round() places must be an integer between -15 and 15`)
      }
      const factor = Math.pow(10, places)
      const scaled = first * factor
      if (!Number.isFinite(scaled)) throw new CalcError(`round(${first}, ${places}) overflows`)
      return Math.round(scaled) / factor
    }
  }
}

function evalRpn(rpn: readonly RpnToken[]): number {
  const stack: number[] = []
  const pop = (): number => {
    const value = stack.pop()
    if (value === undefined) throw new CalcError('not enough operands (check your operators)')
    return value
  }
  for (const token of rpn) {
    if (token.t === 'num') {
      stack.push(token.v)
      continue
    }
    if (token.t === 'op') {
      if (token.op === 'neg') {
        stack.push(-pop())
        continue
      }
      const b = pop()
      const a = pop()
      switch (token.op) {
        case '+': stack.push(a + b); break
        case '-': stack.push(a - b); break
        case '*': stack.push(a * b); break
        case '/':
          if (b === 0) throw new CalcError('division by zero')
          stack.push(a / b)
          break
        case '%':
          if (b === 0) throw new CalcError('modulo by zero')
          stack.push(a % b)
          break
        case '^': {
          const value = Math.pow(a, b)
          if (!Number.isFinite(value)) throw new CalcError(`${a}^${b} is not finite`)
          stack.push(value)
          break
        }
      }
      continue
    }
    const args: number[] = []
    for (let i = 0; i < token.arity; i++) args.unshift(pop())
    stack.push(applyFunction(token.fn, args))
  }
  if (stack.length !== 1) throw new CalcError('expression did not resolve to a single value')
  const result = stack[0]
  if (result === undefined || !Number.isFinite(result)) throw new CalcError('result is not finite')
  return result
}

// Tokenize to a flat stream, reorder to postfix, then fold the postfix program.
export function calculate(expression: string): number {
  const text = expression.trim()
  if (text.length === 0) throw new CalcError('expression is empty')
  if (text.length > MAX_EXPR) throw new CalcError(`expression is ${text.length} characters; the cap is ${MAX_EXPR}`)
  return evalRpn(toRpn(tokenize(text)))
}

function display(value: number): string {
  return String(Number(value.toPrecision(12)))
}

export const calcTool = defineTool({
  name: 'utility_calc',
  title: 'Calculator',
  description:
    'Evaluate an arithmetic expression without eval: operator precedence, parentheses, unary minus, ' +
    'scientific notation, and round/floor/ceil/abs/sqrt/min/max with the constants pi and e.',
  schema: z.object({
    expression: z.string().min(1).describe('Arithmetic expression using + - * / % ^, parentheses and the supported functions.')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      return { content: `= ${display(calculate(args.expression))}` }
    } catch (error) {
      return toolResultError(error)
    }
  }
})
