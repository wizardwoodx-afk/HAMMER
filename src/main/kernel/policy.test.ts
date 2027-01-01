/**
 * SelfImpulse — tests for the kernel policy DSL
 * (@main/kernel/policy).
 *
 * The tokenizer and Pratt parser are not exported, so they are exercised
 * exactly the way product code touches them: through `compilePolicySet`
 * (whose errors carry line/column details), through `evaluate` over compiled
 * conditions, and through the AST/format helpers.
 *
 * Coverage:
 *
 * - a 30-program decision table: boolean literals, `!`, `&&` over `||`
 *   precedence, parentheses, every comparison, string literals with all
 *   five escapes, numeric literals (integers, fractions, negatives), `has`
 *   path existence (including dotted and array-indexed attributes), `in`
 *   array membership (literal and path-valued arrays), nested
 *   `context.args` paths, `subject`/`resource` paths, missing-path
 *   semantics, type-mismatch semantics, short-circuit behavior;
 * - tokenizer defects: unterminated strings, unsupported escapes, newline
 *   in strings, unexpected characters, `//` comments;
 * - parser defects: keyword misuse, missing `when` / braces / effects,
 *   unrooted paths, forbidden segments, `in`/`has` as primaries — each
 *   reported with its line and column;
 * - `compilePolicySet`: first-match-wins order, deny-by-default via
 *   `matchFirstPolicy`, duplicate policy names rejected, rule positions;
 * - prototype-pollution hardening: `__proto__`/`prototype`/`constructor`
 *   rejected at compile time in both path and `has` positions, and runtime
 *   resolution walks own-properties only;
 * - `extractToolConstraint` static analysis and `formatNode` round-trips.
 */

import { describe, expect, it } from 'vitest'
import {
  compilePolicySet,
  evaluate,
  extractToolConstraint,
  formatNode,
  matchFirstPolicy,
  type PolicyEvalContext,
  type PolicyNode
} from './policy'
import { SelfImpulseError } from '@shared/sovereign'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Compiles `when` as a single named policy and returns its condition AST. */
function conditionOf(when: string): PolicyNode {
  const set = compilePolicySet(`policy probe when ${when} { allow }`)
  expect(set.policies).toHaveLength(1)
  return set.policies[0]?.when as PolicyNode
}

/** Evaluates a `when` expression against a context and returns the boolean. */
function evalWhen(when: string, ctx: PolicyEvalContext): boolean {
  return evaluate(conditionOf(when), ctx)
}

/** A rich, deterministic evaluation context. */
function ctx(overrides: { context?: Record<string, unknown>; subject?: Record<string, unknown>; resource?: Record<string, unknown> } = {}): PolicyEvalContext {
  return {
    context: {
      tool: 'fs.write.workspace',
      ring: 1,
      args: { command: 'ls -la', depth: 7, nested: { a: { b: 'deep' } }, items: ['x', 'y'] },
      count: 3,
      score: 3.25,
      delta: -2.5,
      flag: true,
      name: 'a"b\\c\nd\te\rf',
      empty: '',
      list: ['mail.parse', 'file.parse.untrusted'],
      ...overrides.context
    },
    subject: {
      coworker: 'cwk_abcdefghijkl',
      department: 'security',
      clearance: 2,
      ...overrides.subject
    },
    resource: { kind: 'fs', path: '/work/x', size: 120, ...overrides.resource }
  }
}

/** Asserts compilePolicySet throws with a located message matching `pattern`. */
function expectSyntaxError(src: string, pattern: RegExp, where?: { line: number; col: number }): void {
  try {
    compilePolicySet(src)
  } catch (e) {
    expect(e).toBeInstanceOf(SelfImpulseError)
    const err = e as SelfImpulseError
    expect(err.code).toBe('INVALID_INPUT')
    expect(err.message).toMatch(pattern)
    const details = err.details as { line?: number; col?: number } | undefined
    expect(details).toBeDefined()
    if (where !== undefined) {
      expect(details?.line).toBe(where.line)
      expect(details?.col).toBe(where.col)
    }
    return
  }
  throw new Error(`expected a syntax error matching ${String(pattern)}`)
}

// ---------------------------------------------------------------------------
// The decision table (30 programs)
// ---------------------------------------------------------------------------

describe('policy program decision table', () => {
  interface ProgramCase {
    when: string
    context?: Record<string, unknown>
    subject?: Record<string, unknown>
    resource?: Record<string, unknown>
    expected: boolean
    note: string
  }

  const cases: ProgramCase[] = [
    { when: 'true', expected: true, note: 'boolean literal true' },
    { when: 'false', expected: false, note: 'boolean literal false' },
    { when: '!true', expected: false, note: 'negation of true' },
    { when: '!false', expected: true, note: 'negation of false' },
    { when: '!(true && true)', expected: false, note: 'negation of a parenthesized group' },
    { when: 'false && false || true', expected: true, note: '&& binds tighter than || (left)' },
    { when: 'true || false && false', expected: true, note: '&& binds tighter than || (right)' },
    { when: '!false && true', expected: true, note: '! binds tighter than &&' },
    { when: 'context.flag == true', expected: true, note: 'boolean equality against context' },
    { when: 'context.flag != false', expected: true, note: 'boolean inequality' },
    { when: 'context.tool == "fs.write.workspace"', expected: true, note: 'string equality' },
    { when: 'context.tool != "shell.exec"', expected: true, note: 'string inequality' },
    { when: 'context.ring < 3', expected: true, note: 'less-than on numbers' },
    { when: 'context.ring <= 1', expected: true, note: 'less-or-equal at the boundary' },
    { when: 'context.ring > 0', expected: true, note: 'greater-than' },
    { when: 'context.ring >= 2', expected: false, note: 'greater-or-equal above the boundary' },
    { when: 'context.ring >= 1 && context.ring <= 2', expected: true, note: 'comparisons compose with &&' },
    { when: 'context.count == 3', expected: true, note: 'integer literal equality' },
    { when: 'context.score == 3.25', expected: true, note: 'decimal fraction literal' },
    { when: 'context.delta == -2.5', expected: true, note: 'negative fraction literal' },
    { when: 'context.args has command', expected: true, note: 'has on a present attribute' },
    { when: 'context.args has missing', expected: false, note: 'has on an absent attribute' },
    { when: 'context.args has nested.a.b', expected: true, note: 'has with a dotted attribute path' },
    { when: 'context.args has items', expected: true, note: 'has on a nested array attribute' },
    { when: 'subject has department', expected: true, note: 'has on the subject root' },
    { when: 'context.tool in ["mail.parse", "file.parse.untrusted"]', expected: false, note: 'in over a string array (miss)' },
    { when: 'context.tool in ["fs.write.workspace", "shell.exec"]', expected: true, note: 'in over a string array (hit)' },
    { when: 'context.count in [1, 2, 3]', expected: true, note: 'in over a numeric array' },
    { when: 'context.tool in context.list', expected: false, note: 'in over a path-valued array' },
    { when: 'context.args.depth == 7', expected: true, note: 'nested context.args path' },
    { when: 'context.args.nested.a.b == "deep"', expected: true, note: 'deeply nested path' },
    { when: 'subject.department == "security"', expected: true, note: 'subject path' },
    { when: 'resource.kind == "fs"', expected: true, note: 'resource path' },
    { when: 'context.nope == 1', expected: false, note: 'missing path never equals' },
    { when: 'context.nope != 1', expected: true, note: 'missing path always differs' },
    { when: 'context.nope < 5', expected: false, note: 'missing path never orders' },
    { when: 'context.tool < 5', expected: false, note: 'relational on a non-number is false' },
    { when: 'context.tool == 1', expected: false, note: 'cross-type equality is false' },
    { when: 'true && context.nope == 1', expected: false, note: '&& with a missing right side is false' },
    { when: 'false && context.nope == 1', expected: false, note: '&& short-circuits on false' },
    { when: 'true || context.nope == 1', expected: true, note: '|| short-circuits on true' },
    { when: 'context.nope == 1 || context.tool == "fs.write.workspace"', expected: true, note: '|| recovers from a missing left side' },
    { when: 'context.nope in [1, 2]', expected: false, note: 'in with a missing left side is false' },
    { when: 'context.count in context.ring', expected: false, note: 'in with a non-array right side is false' },
    { when: 'context.name == "a\\"b\\\\c\\nd\\te\\rf"', expected: true, note: 'all five string escapes' },
    { when: '(context.ring == 1 || subject.clearance > 5) && context.flag', expected: true, note: 'parens override precedence' },
    { when: '!(context.tool == "shell.exec")', expected: true, note: 'negated equality' }
  ]

  for (const [index, testCase] of cases.entries()) {
    it(`program #${index + 1} (${testCase.note}): ${testCase.when}`, () => {
      const c = ctx({
        context: testCase.context,
        subject: testCase.subject,
        resource: testCase.resource
      })
      expect(evalWhen(testCase.when, c)).toBe(testCase.expected)
    })
  }

  it('evaluates every table program deterministically twice', () => {
    const c = ctx()
    for (const testCase of cases) {
      const first = evalWhen(testCase.when, c)
      const second = evalWhen(testCase.when, c)
      expect(first).toBe(second)
    }
  })
})

// ---------------------------------------------------------------------------
// Tokenizer defects (through compilePolicySet)
// ---------------------------------------------------------------------------

describe('tokenizer', () => {
  it('tokenizes identifiers, keywords and operators without comment noise', () => {
    const set = compilePolicySet(
      ['// leading comment', 'policy p1 // trailing comment', '  when true { allow }'].join('\n')
    )
    expect(set.policies).toHaveLength(1)
    expect(set.policies[0]?.name).toBe('p1')
    expect(set.policies[0]?.effect).toBe('allow')
  })

  it('rejects unterminated string literals with position', () => {
    expectSyntaxError(
      'policy p when context.tool == "unterminated { allow }',
      /unterminated string literal/,
      { line: 1, col: 31 }
    )
  })

  it('rejects a newline inside a string literal', () => {
    expectSyntaxError('policy p when context.tool == "a\nb" { allow }', /unterminated string literal/, {
      line: 1,
      col: 33
    })
  })

  it('rejects unsupported escape sequences', () => {
    expectSyntaxError('policy p when context.tool == "a\\qb" { allow }', /unsupported escape sequence \\q in string literal/)
  })

  it('rejects unexpected characters with their position', () => {
    expectSyntaxError('policy p when @context.ring == 1 { allow }', /unexpected character '@'/, {
      line: 1,
      col: 15
    })
    expectSyntaxError('policy p when context.ring == 1 { allow }\n;', /unexpected character ';'/, {
      line: 2,
      col: 1
    })
  })

  it('tracks line and column across newlines', () => {
    // a clean multi-line set compiles with correct positions
    const set = compilePolicySet(
      ['policy first when true { allow }', '', 'policy second when false { block }'].join('\n')
    )
    expect(set.policies[0]?.line).toBe(1)
    expect(set.policies[0]?.col).toBe(1)
    expect(set.policies[1]?.line).toBe(3)
    expect(set.policies[1]?.col).toBe(1)
    // comments do not shift line numbers
    const commented = compilePolicySet(
      ['// header comment', 'policy first when true { allow }', '// middle', 'policy second when false { block }'].join('\n')
    )
    expect(commented.policies.map((p) => p.line)).toEqual([2, 4])
  })

  it('rejects non-string source', () => {
    expect(() => compilePolicySet(42 as unknown as string)).toThrow(SelfImpulseError)
  })

  it('accepts an empty source as an empty set', () => {
    const set = compilePolicySet('')
    expect(set.policies).toEqual([])
    expect(set.source).toBe('')
    expect(matchFirstPolicy(set, ctx())).toBeNull()
  })

  it('accepts whitespace-only and comment-only sources', () => {
    expect(compilePolicySet('   \n\t  ').policies).toEqual([])
    expect(compilePolicySet('// nothing here\n').policies).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Parser defects
// ---------------------------------------------------------------------------

describe('parser', () => {
  it('rejects a set that does not start with the policy keyword', () => {
    expectSyntaxError('rule p when true { allow }', /expected the 'policy' keyword but found 'rule'/, {
      line: 1,
      col: 1
    })
  })

  it('rejects keywords as policy names', () => {
    expectSyntaxError('policy allow when true { allow }', /'allow' is a keyword and cannot be a policy name/, {
      line: 1,
      col: 8
    })
    expectSyntaxError('policy when when true { allow }', /'when' is a keyword and cannot be a policy name/)
  })

  it('rejects a missing when clause', () => {
    expectSyntaxError('policy p if true { allow }', /expected 'when' but found 'if'/, { line: 1, col: 10 })
  })

  it('rejects a missing opening brace', () => {
    expectSyntaxError('policy p when true allow }', /expected '\{' but found 'allow'/, { line: 1, col: 20 })
  })

  it('rejects a malformed effect', () => {
    expectSyntaxError('policy p when true { maybe }', /expected an effect 'allow', 'ask' or 'block' but found 'maybe'/, {
      line: 1,
      col: 22
    })
  })

  it('rejects a missing closing brace', () => {
    expectSyntaxError('policy p when true { allow', /expected '\}' but found the end of input/, {
      line: 1,
      col: 27
    })
  })

  it('rejects paths not rooted at context, subject or resource', () => {
    expectSyntaxError(
      'policy p when foo.bar == 1 { allow }',
      /paths must start with 'context', 'subject' or 'resource' but found 'foo'/,
      { line: 1, col: 15 }
    )
    expectSyntaxError('policy p when args.path == 1 { allow }', /paths must start with 'context'/)
  })

  it('rejects numeric path segments (array indexing is a has-only form)', () => {
    expectSyntaxError('policy p when context.items.0 == "x" { allow }', /expected a path segment after "\."/)
  })

  it('rejects `in` and `has` as expression primaries', () => {
    expectSyntaxError('policy p when in [1, 2] { allow }', /'in' cannot start an expression/)
    expectSyntaxError('policy p when has "x" { allow }', /'has' cannot start an expression/)
  })

  it('rejects trailing garbage after a complete set', () => {
    expectSyntaxError('policy p when true { allow } policy', /expected a policy name but found the end of input/)
  })

  it('rejects arrays with dangling separators', () => {
    expectSyntaxError('policy p when context.ring in [1, 2,] { allow }', /expected a value but found '\]'/)
  })

  it('rejects malformed numbers', () => {
    expectSyntaxError(
      'policy p when context.ring == 1.2.3 { allow }',
      /expected '\{' but found '\.'/
    )
  })

  it('rejects has without an attribute', () => {
    expectSyntaxError('policy p when context has { allow }', /expected an attribute name after "has"/)
  })

  it('rejects has with a string attribute', () => {
    expectSyntaxError('policy p when context has "x" { allow }', /expected an attribute name after "has"/)
  })

  it('parses all three effects', () => {
    for (const effect of ['allow', 'ask', 'block'] as const) {
      const set = compilePolicySet(`policy p_${effect} when true { ${effect} }`)
      expect(set.policies[0]?.effect).toBe(effect)
      expect(set.policies[0]?.name).toBe(`p_${effect}`)
    }
  })

  it('keeps the exact source text for error reporting', () => {
    const src = 'policy p when true { allow }'
    expect(compilePolicySet(src).source).toBe(src)
  })
})

// ---------------------------------------------------------------------------
// compilePolicySet / matchFirstPolicy
// ---------------------------------------------------------------------------

describe('compilePolicySet and matchFirstPolicy', () => {
  const SOURCE = [
    'policy shell_block when context.tool == "shell.exec" { block }',
    'policy any_ask when context.ring >= 2 { ask }',
    'policy workspace_allow when context.ring <= 1 { allow }'
  ].join('\n')

  it('compiles into ordered rules with positions', () => {
    const set = compilePolicySet(SOURCE)
    expect(set.policies.map((p) => p.name)).toEqual(['shell_block', 'any_ask', 'workspace_allow'])
    expect(set.policies.map((p) => p.line)).toEqual([1, 2, 3])
    expect(set.policies.map((p) => p.effect)).toEqual(['block', 'ask', 'allow'])
  })

  it('first match wins', () => {
    const set = compilePolicySet(SOURCE)
    const ringTwo = matchFirstPolicy(set, ctx({ context: { ring: 2, tool: 'x' } }))
    expect(ringTwo?.effect).toBe('ask')
    expect(ringTwo?.rule.name).toBe('any_ask')
    // ring=1: rule 2 misses (1 >= 2 false), rule 3 hits
    const ringOne = matchFirstPolicy(set, ctx({ context: { ring: 1, tool: 'x' } }))
    expect(ringOne?.effect).toBe('allow')
    expect(ringOne?.rule.name).toBe('workspace_allow')
    // rule 1 takes precedence over later matches
    const shell = matchFirstPolicy(set, ctx({ context: { ring: 1, tool: 'shell.exec' } }))
    expect(shell?.effect).toBe('block')
    expect(shell?.rule.name).toBe('shell_block')
  })

  it('is deny-by-default when nothing matches', () => {
    const sparse = compilePolicySet(
      ['policy only_shell when context.tool == "shell.exec" { allow }'].join('\n')
    )
    expect(matchFirstPolicy(sparse, ctx({ context: { tool: 'fs.read.workspace' } }))).toBeNull()
    expect(matchFirstPolicy(sparse, ctx({ context: { tool: 'shell.exec' } }))).not.toBeNull()
  })

  it('rejects duplicate policy names with the duplicate position', () => {
    expectSyntaxError(
      'policy same when true { allow }\npolicy same when false { block }',
      /duplicate policy name 'same'/,
      { line: 2, col: 1 }
    )
  })

  it('compiles a realistic multi-condition set', () => {
    const set = compilePolicySet(
      [
        'policy untrusted_content_analysis',
        '  when context.tool in ["mail.parse", "file.parse.untrusted"]',
        '      && subject.department == "security"',
        '  { allow }',
        '',
        'policy untrusted_content_ask',
        '  when context.tool in ["mail.parse", "file.parse.untrusted"]',
        '  { ask }',
        '',
        'policy workspace_writes_need_asking',
        '  when context.tool == "fs.write.workspace" && context.ring >= 1',
        '  { ask }',
        '',
        'policy shell_is_kernel_only',
        '  when context.args has command && context.ring > 0',
        '  { block }'
      ].join('\n')
    )
    expect(set.policies).toHaveLength(4)
    const security = ctx({ context: { tool: 'mail.parse' }, subject: { department: 'security' } })
    expect(matchFirstPolicy(set, security)?.effect).toBe('allow')
    const otherDept = ctx({ context: { tool: 'mail.parse' }, subject: { department: 'legal' } })
    expect(matchFirstPolicy(set, otherDept)?.effect).toBe('ask')
    const writeLowRing = ctx({ context: { tool: 'fs.write.workspace', ring: 1 } })
    expect(matchFirstPolicy(set, writeLowRing)?.effect).toBe('ask')
    const writeKernel = ctx({ context: { tool: 'fs.write.workspace', ring: 0 } })
    expect(matchFirstPolicy(set, writeKernel)).toBeNull()
    const shellWithArgs = ctx({ context: { tool: 'shell.exec', ring: 1, args: { command: 'ls' } } })
    expect(matchFirstPolicy(set, shellWithArgs)?.effect).toBe('block')
  })
})

// ---------------------------------------------------------------------------
// Prototype-pollution hardening
// ---------------------------------------------------------------------------

describe('prototype pollution hardening', () => {
  it('rejects __proto__ in path position at compile time', () => {
    expectSyntaxError(
      'policy p when context.__proto__ == 1 { allow }',
      /path segment '__proto__' is forbidden/
    )
  })

  it('rejects constructor in path position at compile time', () => {
    expectSyntaxError(
      'policy p when subject.constructor == 1 { allow }',
      /path segment 'constructor' is forbidden/
    )
  })

  it('rejects prototype in deep path positions at compile time', () => {
    expectSyntaxError(
      'policy p when resource.a.prototype == 1 { allow }',
      /path segment 'prototype' is forbidden/
    )
  })

  it('rejects forbidden segments in has attribute positions', () => {
    expectSyntaxError('policy p when context has "__proto__"', /expected an attribute name after "has"/)
    expectSyntaxError('policy p when context has __proto__ { allow }', /attribute segment '__proto__' is forbidden/)
    expectSyntaxError('policy p when context has constructor { allow }', /attribute segment 'constructor' is forbidden/)
    expectSyntaxError('policy p when subject has a.prototype { allow }', /attribute segment 'prototype' is forbidden/)
  })

  it('never resolves inherited properties at runtime', () => {
    // the context record itself is prototype-linked: only own properties resolve
    const c: PolicyEvalContext = {
      context: Object.create({ inherited: 'leak' }, { own: { value: 'visible', enumerable: true } }),
      subject: {},
      resource: {}
    }
    expect(evalWhen('context.inherited == "leak"', c)).toBe(false)
    expect(evalWhen('context has inherited', c)).toBe(false)
    expect(evalWhen('context.own == "visible"', c)).toBe(true)
    expect(evalWhen('context has own', c)).toBe(true)
  })

  it('never resolves inherited properties mid-path', () => {
    const mid = Object.create({ polluted: { secret: 'leak' } })
    Object.defineProperty(mid, 'real', { value: { value: 1 }, enumerable: true })
    const c: PolicyEvalContext = { context: mid, subject: {}, resource: {} }
    expect(evalWhen('context.polluted.secret == "leak"', c)).toBe(false)
    expect(evalWhen('context.polluted has secret', c)).toBe(false)
    expect(evalWhen('context.real.value == 1', c)).toBe(true)
  })

  it('resolves arrays as data, never as has subjects', () => {
    const c = ctx({ context: { arr: ['a', 'b'] } })
    // arrays reachable as `in` operands and `has` attributes
    expect(evalWhen('context.arr in ["a"]', c)).toBe(false) // ["a","b"] is an array, not a member of ["a"]
    expect(evalWhen('context has arr', c)).toBe(true)
    // an array itself is never a valid `has` subject — existence is always false
    expect(evalWhen('context.arr has zero', c)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// extractToolConstraint
// ---------------------------------------------------------------------------

describe('extractToolConstraint', () => {
  it('returns any for unconstrained conditions', () => {
    expect(extractToolConstraint(conditionOf('context.ring <= 1'))).toEqual({ kind: 'any' })
    expect(extractToolConstraint(conditionOf('true'))).toEqual({ kind: 'any' })
    expect(extractToolConstraint(conditionOf('subject.department == "ops"'))).toEqual({ kind: 'any' })
  })

  it('extracts a single pinned tool', () => {
    expect(extractToolConstraint(conditionOf('context.tool == "fs.write.workspace"'))).toEqual({
      kind: 'tools',
      tools: ['fs.write.workspace']
    })
  })

  it('detects the literal on either side of the comparison', () => {
    expect(extractToolConstraint(conditionOf('"shell.exec" == context.tool'))).toEqual({
      kind: 'tools',
      tools: ['shell.exec']
    })
  })

  it('intersects tools across a conjunction', () => {
    const node = conditionOf('(context.tool == "a" || context.tool == "b") && context.tool == "a"')
    expect(extractToolConstraint(node)).toEqual({ kind: 'tools', tools: ['a'] })
  })

  it('unions tools across a disjunction', () => {
    const node = conditionOf('context.tool == "a" || context.tool == "b"')
    expect(extractToolConstraint(node)).toEqual({ kind: 'tools', tools: ['a', 'b'] })
  })

  it('returns none for contradictory conjunctions', () => {
    const node = conditionOf('context.tool == "a" && context.tool == "b"')
    const constraint = extractToolConstraint(node)
    expect(constraint.kind).toBe('none')
  })

  it('propagates any through one unconstrained disjunct', () => {
    expect(extractToolConstraint(conditionOf('context.tool == "a" || context.ring <= 1'))).toEqual({
      kind: 'any'
    })
  })

  it('keeps pinning when the other conjunct is unconstrained', () => {
    const node = conditionOf('context.tool == "a" && context.ring <= 1')
    expect(extractToolConstraint(node)).toEqual({ kind: 'tools', tools: ['a'] })
  })
})

// ---------------------------------------------------------------------------
// formatNode
// ---------------------------------------------------------------------------

describe('formatNode', () => {
  it('renders literals, paths, arrays, not, has and binary nodes', () => {
    expect(formatNode(conditionOf('true'))).toBe('true')
    expect(formatNode(conditionOf('context.tool'))).toBe('context.tool')
    expect(formatNode(conditionOf('context.args.nested.a.b'))).toBe('context.args.nested.a.b')
    expect(formatNode(conditionOf('[1, 2, 3]'))).toBe('[1, 2, 3]')
    expect(formatNode(conditionOf('["a", "b"]'))).toBe('["a", "b"]')
    expect(formatNode(conditionOf('!(true)'))).toBe('!(true)')
    expect(formatNode(conditionOf('context has tool'))).toBe('context has tool')
    expect(formatNode(conditionOf('context.tool == "x"'))).toBe('(context.tool == "x")')
    expect(formatNode(conditionOf('context.ring in [1, 2]'))).toBe('(context.ring in [1, 2])')
  })
})
