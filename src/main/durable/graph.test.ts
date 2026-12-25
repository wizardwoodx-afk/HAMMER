/**
 * SelfImpulse — behavioral tests for `@main/durable/graph`.
 *
 * The graph engine is the orchestration backbone, so the tests pin:
 *
 * - the expression language: tokenizer shapes, a 30+ case evaluator truth
 *   table (precedence, and/or/not, parentheses, comparisons, string paths,
 *   array indexing, missing-path → null, type-strict equality, ill-typed
 *   comparisons throwing rather than guessing);
 * - `validateSpec`: unknown entries, unknown edge targets, duplicate ids,
 *   retries bounds, pure cycles rejected, cycles with a terminating exit
 *   allowed, parallel/delay body validation, predicate paths referencing
 *   real node ids;
 * - `GraphEngine` execution over real files: linear happy paths with
 *   predicate/default routing, retry-then-success attempt counting, retry
 *   exhaustion → failed, human-node suspension via a real SuspensionLedger
 *   and resume completing the run, delay-node wakeAt computation, parallel
 *   fan-out, join fan-in (and join skipping after a failed branch), the
 *   iteration budget on runaway cycles, persisted state resumed by a second
 *   engine instance, and the CONFLICT guard against switching graphs.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSelfImpulseError, newId, SelfImpulseError } from '@shared/sovereign'
import type { GraphId, GraphNodeSpec, GraphSpec, RunId } from '@shared/sovereign'
import {
  compilePredicate,
  evaluatePredicate,
  GraphEngine,
  parsePredicate,
  tokenizePredicate,
  validateSpec
} from './graph'
import type { GraphExecuteContext, NodeRunner, PredicateOutputs } from './graph'
import { SuspensionLedger } from './suspension'

let dir: string
let stateDir: string
let ledger: SuspensionLedger
let engine: GraphEngine

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-graph-'))
  stateDir = join(dir, 'graph-states')
  ledger = new SuspensionLedger(dir)
  engine = new GraphEngine({ stateDir, suspensions: ledger })
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function expectSiError(
  code: string,
  fn: () => unknown | Promise<unknown>,
  messagePattern?: RegExp
): Promise<SelfImpulseError> {
  let thrown: unknown = undefined
  try {
    await fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown).toBeInstanceOf(SelfImpulseError)
  expect(isSelfImpulseError(thrown)).toBe(true)
  const error = thrown as SelfImpulseError
  expect(error.code).toBe(code)
  if (messagePattern !== undefined) expect(error.message).toMatch(messagePattern)
  return error
}

function node(
  id: string,
  kind: GraphNodeSpec['kind'],
  options: { body?: string; edges?: Array<{ to: string; when: string }>; retries?: number } = {}
): GraphNodeSpec {
  return {
    id,
    kind,
    body: options.body ?? '',
    edges: options.edges ?? [],
    retries: options.retries ?? 0
  }
}

function graph(nodes: GraphNodeSpec[], entry: string[], name = 'test graph'): GraphSpec {
  return {
    id: newId<GraphId>('grf'),
    name,
    nodes,
    entry,
    createdAt: new Date().toISOString()
  }
}

function doneRunner(
  outputFor: (ctx: { node: GraphNodeSpec; attempt: number }) => unknown
): NodeRunner {
  return async (ctx): Promise<{ outcome: 'done'; output: unknown }> => ({
    outcome: 'done',
    output: outputFor(ctx)
  })
}

/** The shared outputs envelope the truth table resolves paths against. */
const ENV: PredicateOutputs = {
  alpha: {
    status: 'done',
    attempts: 2,
    output: { flag: true, count: 3, label: 'ready', list: [10, 20, 30], nested: { deep: 'value' } }
  },
  beta: { status: 'pending', attempts: 0, output: null }
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

describe('tokenizePredicate', () => {
  it('splits identifiers, dot separators, operators and numbers', () => {
    const tokens = tokenizePredicate('a.output.count >= 3')
    expect(tokens.map((t) => t.text)).toEqual(['a', '.', 'output', '.', 'count', '>=', '3'])
    expect(tokens.map((t) => t.type)).toEqual(['ident', 'op', 'ident', 'op', 'ident', 'op', 'number'])
  })

  it('classifies case-insensitive keywords', () => {
    const tokens = tokenizePredicate('TRUE AND not FALSE or NULL')
    expect(tokens.map((t) => [t.text, t.type])).toEqual([
      ['true', 'keyword'],
      ['and', 'keyword'],
      ['not', 'keyword'],
      ['false', 'keyword'],
      ['or', 'keyword'],
      ['null', 'keyword']
    ])
  })

  it('lexes both quote styles with escapes', () => {
    expect(tokenizePredicate(`'a\\nb' == "tab\\there"`).map((t) => [t.text, t.type])).toEqual([
      ['a\nb', 'string'],
      ['==', 'op'],
      ['tab\there', 'string']
    ])
  })

  it('accepts negative, fractional and exponent numbers', () => {
    expect(tokenizePredicate('-3.5 <= 1e3').map((t) => [t.text, t.value])).toEqual([
      ['-3.5', -3.5],
      ['<=', 0],
      ['1e3', 1000]
    ])
  })

  it('rejects a single = (assignment is not the language)', async () => {
    await expectSiError('INVALID_INPUT', () => tokenizePredicate('a = 1'), /single '=' is not an operator/)
  })

  it('rejects an unterminated string literal', async () => {
    await expectSiError('INVALID_INPUT', () => tokenizePredicate("'oops"), /unterminated string/)
  })

  it('rejects a dangling escape', async () => {
    await expectSiError('INVALID_INPUT', () => tokenizePredicate("'oops\\"), /dangling escape/)
  })

  it('rejects a malformed exponent', async () => {
    await expectSiError('INVALID_INPUT', () => tokenizePredicate('1e'), /malformed number exponent/)
  })

  it("rejects a '.' that cannot be part of an identifier path", async () => {
    await expectSiError('INVALID_INPUT', () => tokenizePredicate('.a == 1'), /must be part of a single identifier path/)
    await expectSiError('INVALID_INPUT', () => tokenizePredicate('a..b == 1'), /must be part of a single identifier path/)
    await expectSiError('INVALID_INPUT', () => tokenizePredicate("'s'.x == 1"), /must be part of a single identifier path/)
  })

  it('skips all whitespace kinds', () => {
    const shape = (tokens: ReturnType<typeof tokenizePredicate>): Array<[string, string, number]> =>
      tokens.map((t) => [t.type, t.text, t.value])
    expect(shape(tokenizePredicate('a\t==\t1\r\n'))).toEqual(shape(tokenizePredicate('a == 1')))
    expect(shape(tokenizePredicate(' ( a ) '))).toEqual(shape(tokenizePredicate('(a)')))
  })
})

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

describe('parsePredicate', () => {
  it('parses a dotted path into segments (numeric segments index arrays)', () => {
    expect(parsePredicate('a.output.list.0 == 10')).toEqual({
      type: 'binary',
      op: '==',
      left: { type: 'path', segments: ['a', 'output', 'list', '0'] },
      right: { type: 'literal', value: 10 }
    })
  })

  it('builds left-associative trees for equal precedence', () => {
    expect(parsePredicate('a < b and b < c')).toEqual({
      type: 'binary',
      op: 'and',
      left: {
        type: 'binary',
        op: '<',
        left: { type: 'path', segments: ['a'] },
        right: { type: 'path', segments: ['b'] }
      },
      right: {
        type: 'binary',
        op: '<',
        left: { type: 'path', segments: ['b'] },
        right: { type: 'path', segments: ['c'] }
      }
    })
  })

  it('rejects trailing tokens after a complete expression', async () => {
    await expectSiError('INVALID_INPUT', () => parsePredicate('a b'), /unexpected "b" after a complete expression/)
  })

  it('rejects an unclosed parenthesis', async () => {
    await expectSiError('INVALID_INPUT', () => parsePredicate('(a == 1'), /unclosed parenthesis/)
  })

  it('rejects an unexpected end of expression', async () => {
    await expectSiError('INVALID_INPUT', () => parsePredicate('a =='), /unexpected end/)
  })

  it('rejects an empty expression', async () => {
    await expectSiError('INVALID_INPUT', () => parsePredicate('   '), /empty expression/)
  })

  it('rejects a path that ends at a bare dot', async () => {
    await expectSiError('INVALID_INPUT', () => parsePredicate('a.'), /ends at a bare dot/)
    await expectSiError('INVALID_INPUT', () => parsePredicate('a.b.'), /ends at a bare dot/)
    await expectSiError('INVALID_INPUT', () => parsePredicate('a.b.('), /ends at a bare dot/)
  })

  it('parses numeric path segments for array indexing', () => {
    expect(parsePredicate('a.output.list.0 == 1')).toMatchObject({
      left: { type: 'path', segments: ['a', 'output', 'list', '0'] }
    })
  })

  it('requires a non-string source', async () => {
    await expectSiError('INVALID_INPUT', () => parsePredicate(5 as unknown as string))
  })
})

// ---------------------------------------------------------------------------
// Evaluator — the truth table
// ---------------------------------------------------------------------------

describe('evaluatePredicate — truth table', () => {
  const cases: ReadonlyArray<{ src: string; expected: boolean }> = [
    // Equality over booleans, numbers, strings.
    { src: 'alpha.output.flag == true', expected: true },
    { src: 'alpha.output.flag == false', expected: false },
    { src: 'alpha.output.count == 3', expected: true },
    { src: 'alpha.output.count == 3.0', expected: true },
    { src: 'alpha.output.label == "ready"', expected: true },
    { src: "alpha.output.label == 'ready'", expected: true },
    { src: 'alpha.output.label != "ready"', expected: false },
    { src: 'alpha.output.label != "go"', expected: true },
    // Type-strict equality: numbers never equal their string form.
    { src: "alpha.output.count == '3'", expected: false },
    { src: 'alpha.output.count != "3"', expected: true },
    { src: 'null == 0', expected: false },
    { src: 'null == null', expected: true },
    // Numeric comparisons.
    { src: 'alpha.output.count > 2', expected: true },
    { src: 'alpha.output.count >= 3', expected: true },
    { src: 'alpha.output.count < 3', expected: false },
    { src: 'alpha.output.count <= 3', expected: true },
    { src: 'alpha.output.count > -1', expected: true },
    { src: 'alpha.output.count >= 1e0', expected: true },
    // String ordering comparisons.
    { src: "alpha.output.label < 'zed'", expected: true },
    { src: "alpha.output.label >= 'ready'", expected: true },
    { src: "alpha.output.label > 'zed'", expected: false },
    // Paths: nesting, array indexing, missing → null, envelopes.
    { src: "alpha.output.nested.deep == 'value'", expected: true },
    { src: 'alpha.output.list.1 == 20', expected: true },
    { src: 'alpha.output.list.5 == null', expected: true },
    { src: 'alpha.output.missing.deeper == null', expected: true },
    { src: 'beta.output == null', expected: true },
    { src: 'gamma.output == null', expected: true }, // unknown node resolves null
    { src: 'alpha.status == "done"', expected: true },
    { src: 'alpha.attempts == 2', expected: true },
    { src: 'beta.attempts >= 1', expected: false },
    // not / and / or with parentheses.
    { src: 'not alpha.output.flag', expected: false },
    { src: 'not (alpha.output.count > 5)', expected: true },
    { src: 'not not alpha.output.flag', expected: true },
    { src: 'alpha.output.flag and alpha.output.count > 2', expected: true },
    { src: 'alpha.output.flag and beta.attempts > 0', expected: false },
    { src: 'alpha.output.flag or beta.output.flag == true', expected: true },
    { src: 'beta.attempts >= 1 or alpha.output.flag', expected: true },
    { src: 'beta.attempts >= 1 or beta.output.flag == true', expected: false },
    { src: '(alpha.output.flag or beta.attempts == 1) and beta.attempts == 0', expected: true },
    { src: '(beta.attempts == 0 or alpha.output.flag) and alpha.output.count > 5', expected: false },
    // Precedence: `and` binds tighter than `or`.
    { src: 'alpha.output.flag or beta.attempts == 0 and beta.attempts == 1', expected: true },
    { src: 'beta.attempts == 0 and beta.attempts == 1 or alpha.output.flag', expected: true },
    { src: 'beta.attempts == 1 or alpha.output.flag and alpha.output.flag', expected: true },
    { src: 'beta.attempts == 1 or alpha.output.flag and beta.attempts == 1', expected: false },
    // Case-insensitive keywords.
    { src: 'TRUE AND NOT FALSE', expected: true },
    { src: 'not alpha.output.flag OR alpha.output.count == 3', expected: true }
  ]

  it('matches every truth-table row', () => {
    for (const { src, expected } of cases) {
      expect(evaluatePredicate(src, ENV), `expression: ${src}`).toBe(expected)
    }
  })

  it('covers at least 30 rows (the table cannot silently shrink)', () => {
    expect(cases.length).toBeGreaterThanOrEqual(30)
  })

  it('throws on ill-typed < comparisons instead of guessing', async () => {
    await expectSiError('INVALID_INPUT', () => evaluatePredicate('alpha.output.count > "a"', ENV), /two numbers or two strings/)
    await expectSiError('INVALID_INPUT', () => evaluatePredicate('alpha.output.label > 3', ENV), /two numbers or two strings/)
  })

  it('throws when the expression does not evaluate to a boolean', async () => {
    await expectSiError('INVALID_INPUT', () => evaluatePredicate('alpha.output.count', ENV), /non-boolean/)
    await expectSiError('INVALID_INPUT', () => evaluatePredicate('not alpha.output.count', ENV), /non-boolean/)
  })

  it('throws when `and`/`or` see non-boolean operands — except after a short-circuit', async () => {
    await expectSiError('INVALID_INPUT', () => evaluatePredicate('alpha.output.count and true', ENV), /non-boolean/)
    await expectSiError('INVALID_INPUT', () => evaluatePredicate('true and 5', ENV), /non-boolean/)
    await expectSiError('INVALID_INPUT', () => evaluatePredicate('false or alpha.output.count', ENV), /non-boolean/)
    // Short-circuit: the right operand is never evaluated.
    expect(evaluatePredicate('false and 5', ENV)).toBe(false)
    expect(evaluatePredicate('true or 5', ENV)).toBe(true)
  })

  it('compilePredicate caches: the same source compiles to the same function', () => {
    const a = compilePredicate('alpha.output.count == 3')
    const b = compilePredicate('alpha.output.count == 3')
    expect(a).toBe(b)
    expect(a(ENV)).toBe(true)
  })

  it('compilePredicate rejects empty sources', async () => {
    await expectSiError('INVALID_INPUT', () => compilePredicate(''))
  })
})

// ---------------------------------------------------------------------------
// validateSpec
// ---------------------------------------------------------------------------

describe('validateSpec', () => {
  it('accepts a well-formed multi-node graph and returns it unchanged', () => {
    const spec = graph(
      [
        node('start', 'deterministic', { edges: [{ to: 'end', when: 'start.output.go == true' }] }),
        node('end', 'deterministic')
      ],
      ['start']
    )
    expect(validateSpec(spec)).toBe(spec)
  })

  it('rejects unknown entry nodes', async () => {
    const spec = graph([node('a', 'deterministic')], ['ghost'])
    await expectSiError('INVALID_INPUT', () => validateSpec(spec), /entry "ghost" is not a declared node/)
  })

  it('rejects an empty entry list and an empty node list', async () => {
    await expectSiError('INVALID_INPUT', () => validateSpec(graph([node('a', 'deterministic')], [])), /at least one entry/)
    await expectSiError('INVALID_INPUT', () => validateSpec(graph([], ['a'])), /at least one node/)
  })

  it('rejects edges to unknown nodes', async () => {
    const spec = graph(
      [node('a', 'deterministic', { edges: [{ to: 'nowhere', when: 'default' }] })],
      ['a']
    )
    await expectSiError('INVALID_INPUT', () => validateSpec(spec), /edge to unknown node "nowhere"/)
  })

  it('rejects duplicate node ids', async () => {
    const spec = graph([node('a', 'deterministic'), node('a', 'agent')], ['a'])
    await expectSiError('INVALID_INPUT', () => validateSpec(spec), /duplicate node id "a"/)
  })

  it('rejects a pure cycle with no reachable terminal node', async () => {
    const spec = graph(
      [
        node('a', 'deterministic', { edges: [{ to: 'b', when: 'default' }] }),
        node('b', 'deterministic', { edges: [{ to: 'a', when: 'default' }] })
      ],
      ['a']
    )
    await expectSiError('INVALID_INPUT', () => validateSpec(spec), /no reachable terminal node/)
  })

  it('allows a cycle that has a terminating exit', () => {
    const spec = graph(
      [
        node('a', 'deterministic', {
          edges: [
            { to: 'b', when: 'a.output.again == true' },
            { to: 'exit', when: 'default' }
          ]
        }),
        node('b', 'deterministic', { edges: [{ to: 'a', when: 'default' }] }),
        node('exit', 'deterministic')
      ],
      ['a']
    )
    expect(() => validateSpec(spec)).not.toThrow()
  })

  it('bounds retries to 0..10', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () => validateSpec(graph([node('a', 'deterministic', { retries: 11 })], ['a'])),
      /retries must be an integer in 0\.\.10/
    )
    await expectSiError(
      'INVALID_INPUT',
      () => validateSpec(graph([node('a', 'deterministic', { retries: -1 })], ['a'])),
      /retries/
    )
    expect(() => validateSpec(graph([node('a', 'deterministic', { retries: 10 })], ['a']))).not.toThrow()
  })

  it('rejects edge predicates referencing unknown node ids in their paths', async () => {
    const spec = graph(
      [node('a', 'deterministic', { edges: [{ to: 'a', when: 'ghost.output.x == 1' }] })],
      ['a']
    )
    await expectSiError('INVALID_INPUT', () => validateSpec(spec), /references unknown node "ghost"/)
  })

  it('rejects edge predicates that do not compile', async () => {
    const spec = graph(
      [node('a', 'deterministic', { edges: [{ to: 'a', when: 'a == = 1' }] })],
      ['a']
    )
    await expectSiError('INVALID_INPUT', () => validateSpec(spec))
  })

  it('rejects malformed parallel and delay bodies', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () => validateSpec(graph([node('p', 'parallel', { body: 'not json' })], ['p'])),
      /JSON array of node ids/
    )
    await expectSiError(
      'INVALID_INPUT',
      () => validateSpec(graph([node('p', 'parallel', { body: '["ghost"]' })], ['p'])),
      /fans out to unknown node "ghost"/
    )
    await expectSiError(
      'INVALID_INPUT',
      () => validateSpec(graph([node('d', 'delay', { body: 'soon' })], ['d'])),
      /positive integer of milliseconds/
    )
    await expectSiError(
      'INVALID_INPUT',
      () => validateSpec(graph([node('d', 'delay', { body: '0' })], ['d'])),
      /positive integer of milliseconds/
    )
    expect(() => validateSpec(graph([node('d', 'delay', { body: '500' })], ['d']))).not.toThrow()
  })

  it('rejects a malformed envelope: bad id, name, createdAt, node shape', async () => {
    const good = graph([node('a', 'deterministic')], ['a'])
    await expectSiError('INVALID_INPUT', () => validateSpec({ ...good, id: 'nope' }), /grf_ identifier/)
    await expectSiError('INVALID_INPUT', () => validateSpec({ ...good, name: '' }), /1\.\.160/)
    await expectSiError('INVALID_INPUT', () => validateSpec({ ...good, createdAt: 'yesterday' }), /ISO instant/)
    await expectSiError(
      'INVALID_INPUT',
      () => validateSpec(graph([node('a', 'deterministic', { body: 5 as unknown as string })], ['a'])),
      /body must be a string/
    )
  })

  it('rejects unknown node kinds and malformed edges', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () => validateSpec(graph([node('a', 'quantum' as GraphNodeSpec['kind'])], ['a'])),
      /is not a node kind/
    )
    await expectSiError(
      'INVALID_INPUT',
      () => validateSpec(graph([node('a', 'deterministic', { edges: [{ to: 'a', when: '' }] })], ['a'])),
      /when must be a non-empty string/
    )
  })
})

// ---------------------------------------------------------------------------
// GraphEngine — execution
// ---------------------------------------------------------------------------

describe('GraphEngine.execute', () => {
  it('runs a linear happy path to completion and records every output', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [
        node('start', 'deterministic', { edges: [{ to: 'end', when: 'start.output.go == true' }] }),
        node('end', 'deterministic')
      ],
      ['start']
    )
    const result = await engine.execute(spec, { deterministic: doneRunner(() => ({ go: true })) }, { runId })
    expect(result.status).toBe('complete')
    expect(result.nodes.start.status).toBe('done')
    expect(result.nodes.end.status).toBe('done')
    expect(result.nodes.start.output).toEqual({ go: true })
    expect(result.nodes.end.attempts).toBe(1)
    expect(result.error).toBeNull()
    expect(result.iterations).toBe(2)
    expect(result.suspensionIds).toEqual({})
  })

  it('routes the first matching edge; the default edge catches the rest', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [
        node('gate', 'deterministic', {
          edges: [
            { to: 'fast', when: 'gate.output.mode == "fast"' },
            { to: 'slow', when: 'gate.output.mode == "slow"' },
            { to: 'fallback', when: 'default' }
          ]
        }),
        node('fast', 'deterministic'),
        node('slow', 'deterministic'),
        node('fallback', 'deterministic')
      ],
      ['gate']
    )
    const runners = { deterministic: doneRunner(() => ({ mode: 'unknown' })) }
    const result = await engine.execute(spec, runners, { runId })
    expect(result.status).toBe('complete')
    expect(result.nodes.fallback.status).toBe('done')
    expect(result.nodes.fast.status).toBe('skipped') // dead branch retired
    expect(result.nodes.slow.status).toBe('skipped')

    const otherRun = newId<RunId>('srun')
    const fastResult = await engine.execute(
      spec,
      { deterministic: doneRunner(() => ({ mode: 'fast' })) },
      { runId: otherRun }
    )
    expect(fastResult.nodes.fast.status).toBe('done')
    expect(fastResult.nodes.slow.status).toBe('skipped')
    expect(fastResult.nodes.fallback.status).toBe('skipped')
  })

  it('retries a failing node and succeeds on the second attempt (attempts counted)', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph([node('flaky', 'deterministic', { retries: 2 })], ['flaky'])
    const runner: NodeRunner = async (ctx): Promise<{ outcome: 'done'; output: unknown }> => {
      if (ctx.attempt < 2) throw new Error('transient failure')
      return { outcome: 'done', output: { attempt: ctx.attempt } }
    }
    const result = await engine.execute(spec, { deterministic: runner }, { runId })
    expect(result.status).toBe('complete')
    expect(result.nodes.flaky.status).toBe('done')
    expect(result.nodes.flaky.attempts).toBe(2)
    expect(result.nodes.flaky.output).toEqual({ attempt: 2 })
    expect(result.iterations).toBe(2)
  })

  it('fails terminally when retries are exhausted, with attempts = retries + 1', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [
        node('hopeless', 'deterministic', { retries: 1, edges: [{ to: 'never', when: 'default' }] }),
        node('never', 'deterministic')
      ],
      ['hopeless']
    )
    const runner: NodeRunner = async (): Promise<{ outcome: 'failed'; error: { code: string; message: string } }> => ({
      outcome: 'failed',
      error: { code: 'TOOL_FAILED', message: 'the tool exploded' }
    })
    const result = await engine.execute(spec, { deterministic: runner }, { runId })
    expect(result.status).toBe('failed')
    expect(result.nodes.hopeless.status).toBe('failed')
    expect(result.nodes.hopeless.attempts).toBe(2) // 1 + 1 retry
    expect(result.error).toEqual({ code: 'TOOL_FAILED', message: 'the tool exploded' })
    expect(result.nodes.never.status).toBe('skipped') // downstream branch retired
  })

  it('a node with zero retries fails on its first attempt', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph([node('once', 'deterministic', { retries: 0 })], ['once'])
    const runner: NodeRunner = async (): Promise<{ outcome: 'failed'; error: { code: string; message: string } }> => ({
      outcome: 'failed',
      error: { code: 'NOPE', message: 'no retries configured' }
    })
    const result = await engine.execute(spec, { deterministic: runner }, { runId })
    expect(result.nodes.once.attempts).toBe(1)
    expect(result.status).toBe('failed')
  })

  it('requires a runner for deterministic and agent nodes', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph([node('a', 'deterministic')], ['a'])
    await expectSiError('INVALID_INPUT', () => engine.execute(spec, {}, { runId }), /requires a runner/)
    const agentSpec = graph([node('a', 'agent')], ['a'])
    await expectSiError('INVALID_INPUT', () => engine.execute(agentSpec, {}, { runId }), /requires a runner/)
  })

  it('validates the runId and the resume payload targets', async () => {
    const spec = graph([node('a', 'human')], ['a'])
    await expectSiError('INVALID_INPUT', () => engine.execute(spec, {}, { runId: 'nope' as RunId }))
    const runId = newId<RunId>('srun')
    await expectSiError(
      'INVALID_INPUT',
      () => engine.execute(spec, {}, { runId, resume: { ghost: 1 } }),
      /unknown node "ghost"/
    )
  })

  it('refuses to switch a run to a different graph (CONFLICT)', async () => {
    const runId = newId<RunId>('srun')
    const first = graph([node('a', 'deterministic')], ['a'])
    await engine.execute(first, { deterministic: doneRunner(() => null) }, { runId })
    const second = graph([node('b', 'deterministic')], ['b'])
    await expectSiError('CONFLICT', () => engine.execute(second, { deterministic: doneRunner(() => null) }, { runId }))
  })
})

// ---------------------------------------------------------------------------
// Human suspension + resume (real ledger)
// ---------------------------------------------------------------------------

describe('GraphEngine — human suspension', () => {
  it('a human node suspends the run at zero compute and records a real suspension', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [
        node('work', 'deterministic', { edges: [{ to: 'approve', when: 'default' }] }),
        node('approve', 'human', { edges: [{ to: 'after', when: 'default' }] }),
        node('after', 'deterministic')
      ],
      ['work']
    )
    const result = await engine.execute(
      spec,
      { deterministic: doneRunner(() => ({ ready: true })) },
      { runId, journalSeq: 42 }
    )

    expect(result.status).toBe('suspended')
    expect(result.nodes.work.status).toBe('done')
    expect(result.nodes.approve.status).toBe('suspended')
    expect(result.nodes.after.status).toBe('pending')

    const suspensionId = result.suspensionIds.approve
    expect(suspensionId).toMatch(/^sus_/)
    const suspension = await ledger.get(suspensionId as never)
    expect(suspension?.reason).toBe('human_approval')
    expect(suspension?.wakeAt).toBeNull()
    expect(suspension?.resumedAt).toBeNull()
    expect(suspension?.afterSeq).toBe(42)
    expect(suspension?.nodeId).toBe('approve')
    expect(suspension?.graphId).toBe(spec.id)
    // The suspension is open and waiting for the human.
    expect((await ledger.open()).map((s) => s.id)).toContain(suspensionId)
  })

  it('resume completes the human node with the payload and finishes the graph', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [
        node('work', 'deterministic', { edges: [{ to: 'approve', when: 'default' }] }),
        node('approve', 'human', { edges: [{ to: 'after', when: 'default' }] }),
        node('after', 'deterministic')
      ],
      ['work']
    )
    const runners = { deterministic: doneRunner(() => ({ step: 1 })) }
    const suspended = await engine.execute(spec, runners, { runId })
    expect(suspended.status).toBe('suspended')

    const resumed = await engine.execute(spec, runners, {
      runId,
      resume: { approve: { approved: true, by: 'human' } }
    })
    expect(resumed.status).toBe('complete')
    expect(resumed.nodes.approve.status).toBe('done')
    expect(resumed.nodes.approve.output).toEqual({ approved: true, by: 'human' })
    expect(resumed.nodes.after.status).toBe('done')

    // The suspension was resumed in the ledger as part of the flow.
    const suspension = await ledger.get(resumed.suspensionIds.approve as never)
    expect(suspension?.resumedAt).not.toBeNull()
    expect(await ledger.open()).toEqual([])
  })

  it('a human runner replaces the built-in suspension gate', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph([node('gate', 'human')], ['gate'])
    const result = await engine.execute(
      spec,
      { human: doneRunner(() => ({ answered: true })) },
      { runId }
    )
    expect(result.status).toBe('complete')
    expect(result.suspensionIds).toEqual({})
  })
})

// ---------------------------------------------------------------------------
// Delay nodes
// ---------------------------------------------------------------------------

describe('GraphEngine — delay nodes', () => {
  it('a delay node suspends with a timer whose wakeAt is now + body ms', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph([node('wait', 'delay', { body: '1500' })], ['wait'])
    const before = Date.now()
    const result = await engine.execute(spec, {}, { runId })
    const after = Date.now()

    expect(result.status).toBe('suspended')
    expect(result.nodes.wait.status).toBe('suspended')
    const suspension = await ledger.get(result.suspensionIds.wait as never)
    expect(suspension?.reason).toBe('timer')
    const wakeMs = Date.parse(suspension?.wakeAt ?? '')
    expect(wakeMs).toBeGreaterThanOrEqual(before + 1450)
    expect(wakeMs).toBeLessThanOrEqual(after + 1550)
    // The host polls due(): the wake is in the future, so nothing is due yet.
    expect(await ledger.due(after)).toEqual([])
    expect(await ledger.due(wakeMs)).toHaveLength(1)
  })

  it('resuming a delay node with a payload completes it', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [node('wait', 'delay', { body: '60000', edges: [{ to: 'end', when: 'default' }] }), node('end', 'deterministic')],
      ['wait']
    )
    const runners = { deterministic: doneRunner(() => null) }
    const first = await engine.execute(spec, runners, { runId })
    expect(first.status).toBe('suspended')
    const resumed = await engine.execute(spec, runners, {
      runId,
      resume: { wait: { elapsed: true } }
    })
    expect(resumed.status).toBe('complete')
    expect(resumed.nodes.wait.status).toBe('done')
    expect(resumed.nodes.end.status).toBe('done')
  })

  it('a delay runner owns the outcome (custom wakeAt honored)', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph([node('wait', 'delay', { body: '10' })], ['wait'])
    const wakeAt = new Date(Date.now() + 30_000).toISOString()
    const result = await engine.execute(
      spec,
      { delay: async (): Promise<{ outcome: 'suspended'; reason: 'timer'; wakeAt: string }> => ({ outcome: 'suspended', reason: 'timer', wakeAt }) },
      { runId }
    )
    expect(result.status).toBe('suspended')
    const suspension = await ledger.get(result.suspensionIds.wait as never)
    expect(suspension?.wakeAt).toBe(wakeAt)
  })
})

// ---------------------------------------------------------------------------
// Parallel fan-out and join fan-in
// ---------------------------------------------------------------------------

describe('GraphEngine — parallel and join', () => {
  const fanSpec = (): GraphSpec =>
    graph(
      [
        node('fanout', 'parallel', { body: '["a", "b"]' }),
        node('a', 'deterministic', { edges: [{ to: 'joined', when: 'default' }] }),
        node('b', 'deterministic', { edges: [{ to: 'joined', when: 'default' }] }),
        node('joined', 'join')
      ],
      ['fanout']
    )

  it('fans out to both branches and joins after every incoming edge settles', async () => {
    const runId = newId<RunId>('srun')
    const spec = fanSpec()
    const outputs: Record<string, unknown> = { a: { branch: 'A' }, b: { branch: 'B' } }
    const result = await engine.execute(
      spec,
      { deterministic: doneRunner((ctx) => outputs[ctx.node.id]) },
      { runId }
    )

    expect(result.status).toBe('complete')
    expect(result.nodes.fanout.status).toBe('done')
    expect(result.nodes.a.status).toBe('done')
    expect(result.nodes.b.status).toBe('done')
    expect(result.nodes.joined.status).toBe('done')
    // The default join aggregates every predecessor's output.
    expect(result.nodes.joined.output).toEqual({
      joined: { a: { branch: 'A' }, b: { branch: 'B' } }
    })
  })

  it('join waits: it does not run while a predecessor is still pending', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [
        node('fanout', 'parallel', { body: '["slow"]' }),
        node('slow', 'deterministic', { edges: [{ to: 'joined', when: 'default' }] }),
        node('joined', 'join')
      ],
      ['fanout']
    )
    const result = await engine.execute(spec, { deterministic: doneRunner(() => null) }, { runId })
    expect(result.status).toBe('complete')
    expect(result.nodes.joined.output).toEqual({ joined: { slow: null } })
  })

  it('join skips itself when any predecessor failed', async () => {
    const runId = newId<RunId>('srun')
    const spec = fanSpec()
    const runner: NodeRunner = async (ctx) => {
      if (ctx.node.id === 'a') throw new Error('branch A died')
      return { outcome: 'done', output: { branch: 'B' } }
    }
    const result = await engine.execute(spec, { deterministic: runner }, { runId })
    expect(result.status).toBe('failed')
    expect(result.nodes.a.status).toBe('failed')
    expect(result.nodes.b.status).toBe('done')
    expect(result.nodes.joined.status).toBe('skipped')
    expect(result.error?.message).toBe('branch A died')
  })
})

// ---------------------------------------------------------------------------
// Durability — persisted state, second engine, cycle budget
// ---------------------------------------------------------------------------

describe('GraphEngine — durability', () => {
  it('a second engine instance over the same state dir resumes the run', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [
        node('work', 'deterministic', { edges: [{ to: 'gate', when: 'default' }] }),
        node('gate', 'human', { edges: [{ to: 'end', when: 'default' }] }),
        node('end', 'deterministic')
      ],
      ['work']
    )
    const runners = { deterministic: doneRunner(() => ({ ok: true })) }

    const first = await engine.execute(spec, runners, { runId })
    expect(first.status).toBe('suspended')

    // A brand-new engine (fresh process view) reads the persisted state.
    const reborn = new GraphEngine({ stateDir, suspensions: new SuspensionLedger(dir) })
    const persisted = await reborn.executionState(runId)
    expect(persisted).not.toBeNull()
    expect(persisted?.status).toBe('suspended')
    expect(persisted?.nodes.gate.status).toBe('suspended')
    expect(persisted?.graphId).toBe(spec.id)
    expect(persisted?.suspensionIds.gate).toBe(first.suspensionIds.gate)

    const resumed = await reborn.execute(spec, runners, { runId, resume: { gate: { ok: 1 } } })
    expect(resumed.status).toBe('complete')
    expect(resumed.nodes.end.status).toBe('done')
  })

  it('executionState returns null for unknown runs and rejects bad ids', async () => {
    expect(await engine.executionState(newId<RunId>('srun'))).toBeNull()
    await expectSiError('INVALID_INPUT', () => engine.executionState('nope' as RunId))
  })

  it('fails a runaway cycle at the iteration budget (attempts keep counting)', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [
        node('loop', 'deterministic', {
          edges: [
            { to: 'loop', when: 'loop.output.go == true' },
            { to: 'exit', when: 'default' }
          ]
        }),
        node('exit', 'deterministic')
      ],
      ['loop']
    )
    const result = await engine.execute(
      spec,
      { deterministic: doneRunner(() => ({ go: true })) },
      { runId, maxIterations: 5 }
    )
    expect(result.status).toBe('failed')
    expect(result.error?.message).toMatch(/iteration budget of 5/)
    expect(result.nodes.loop.attempts).toBe(5)
    expect(result.nodes.exit.status).toBe('pending')
  })

  it('a counter loop with a predicate exit completes within the budget', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [
        node('count', 'deterministic', {
          edges: [
            { to: 'count', when: 'count.output.next == true' },
            { to: 'done-node', when: 'default' }
          ]
        }),
        node('done-node', 'deterministic')
      ],
      ['count']
    )
    const runner: NodeRunner = async (ctx): Promise<{ outcome: 'done'; output: unknown }> => ({
      outcome: 'done',
      output: { next: ctx.attempt < 3 }
    })
    const result = await engine.execute(spec, { deterministic: runner }, { runId })
    expect(result.status).toBe('complete')
    expect(result.nodes.count.attempts).toBe(3)
    expect(result.nodes['done-node'].status).toBe('done')
  })
})

// ---------------------------------------------------------------------------
// NodeRunContext plumbing
// ---------------------------------------------------------------------------

describe('GraphEngine — runner context', () => {
  it('hands runners the node, runId, attempt and outputs envelope', async () => {
    const runId = newId<RunId>('srun')
    const spec = graph(
      [
        node('first', 'deterministic', { edges: [{ to: 'second', when: 'default' }] }),
        node('second', 'deterministic')
      ],
      ['first']
    )
    const seen: Array<Record<string, unknown>> = []
    const runner: NodeRunner = async (ctx) => {
      seen.push({
        nodeId: ctx.node.id,
        runId: ctx.runId,
        attempt: ctx.attempt,
        firstStatus: ctx.outputs.first?.status,
        firstOutput: ctx.outputs.first?.output,
        resume: ctx.resume
      })
      return { outcome: 'done', output: null }
    }
    await engine.execute(spec, { deterministic: runner }, { runId })
    expect(seen).toEqual([
      // The node itself is already `running` when its runner is invoked.
      { nodeId: 'first', runId, attempt: 1, firstStatus: 'running', firstOutput: null, resume: null },
      { nodeId: 'second', runId, attempt: 1, firstStatus: 'done', firstOutput: null, resume: null }
    ])
  })
})
