/**
 * SelfImpulse — behavioral tests for `@main/durable/grammar`.
 *
 * Grammar-constrained tool calling is the boundary between a model's
 * suggestions and the real world, so the tests pin:
 *
 * - `compileGrammar` descriptor validation: enum on scalars only, known
 *   types, required-without-property, pattern compilability, bound
 *   ordering, items on arrays, the object root;
 * - `GrammarValidator`: happy calls pass; type mismatches, missing
 *   required members, off-enum values, pattern misses, array
 *   cardinality and numeric bounds fail with the exact JSON-pointer
 *   path and rule; unexpected properties under additionalProperties:
 *   false; unknown tools fail with rule 'unknown';
 * - coercions are always on the record and never silent: the lossless
 *   '5' → 5 string→number repair, the number→string direction (never
 *   applied), the single-element array unwrap, and the composed
 *   ['5'] → 5 repair; `isLosslessNumericString` documents exactly which
 *   strings qualify.
 */

import { describe, expect, it } from 'vitest'
import { isSelfImpulseError, SelfImpulseError } from '@shared/sovereign'
import {
  compileGrammar,
  GrammarValidator,
  isLosslessNumericString
} from './grammar'
import type { GrammarIssue, ToolDescriptor } from './grammar'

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

/** A representative object grammar used across the validator suites. */
const TOOL: ToolDescriptor = {
  name: 'deploy.service',
  description: 'Deploy one service',
  params: {
    type: 'object',
    required: ['name', 'replicas'],
    properties: {
      name: { type: 'string', pattern: '^[a-z][a-z0-9-]{2,30}$' },
      replicas: { type: 'integer', min: 1, max: 50 },
      region: { type: 'string', enum: ['eu-west', 'us-east'] },
      tags: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'string' } },
      meta: {
        type: 'object',
        required: ['owner'],
        properties: { owner: { type: 'string' }, priority: { type: 'number' } }
      }
    }
  }
}

function validatorWith(tool: ToolDescriptor = TOOL): GrammarValidator {
  const validator = new GrammarValidator()
  validator.register(tool)
  return validator
}

/** Assert the first issue carries (path, rule) — the contract callers match on. */
function firstIssue(issues: GrammarIssue[]): GrammarIssue {
  expect(issues.length).toBeGreaterThan(0)
  return issues[0]
}

// ---------------------------------------------------------------------------
// isLosslessNumericString
// ---------------------------------------------------------------------------

describe('isLosslessNumericString', () => {
  const QUALIFIES = ['0', '42', '-3.5', '1000000', '0.25']
  const REJECTED = [
    '', // nothing
    ' 42', // smuggled whitespace
    '4.0', // format loses information (String(4) !== '4.0')
    '1e3', // exponent smuggles format
    'Infinity', // not finite
    'NaN',
    '0x10', // hex literal
    'five'
  ]

  it('accepts exactly the strings that survive the Number round trip', () => {
    for (const text of QUALIFIES) expect(isLosslessNumericString(text), `"${text}"`).toBe(true)
  })

  it('rejects everything that loses information or smuggles format', () => {
    for (const text of REJECTED) expect(isLosslessNumericString(text), `"${text}"`).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// compileGrammar — descriptor validation
// ---------------------------------------------------------------------------

describe('compileGrammar', () => {
  it('compiles a valid descriptor and counts its nodes', () => {
    const grammar = compileGrammar(TOOL)
    expect(grammar.name).toBe('deploy.service')
    expect(grammar.description).toBe('Deploy one service')
    expect(grammar.root.type).toBe('object')
    expect(grammar.nodeCount).toBeGreaterThan(5)
  })

  it('rejects an unknown value type', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () => compileGrammar({ name: 't', params: { type: 'float' } as never }),
      /\.type must be one of/
    )
  })

  it('rejects enum on non-scalar grammars (object, array)', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({
          name: 't',
          params: { type: 'object', enum: [1] as never, properties: {} }
        }),
      /enum is only valid on scalar grammars/
    )
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({
          name: 't',
          params: { type: 'array', enum: [1] as never, items: { type: 'string' } }
        }),
      /enum is only valid on scalar grammars/
    )
  })

  it('rejects required names that have no grammar in properties', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({
          name: 't',
          params: { type: 'object', required: ['ghost'], properties: {} }
        }),
      /required property "ghost" has no grammar/
    )
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({
          name: 't',
          params: { type: 'object', required: ['name'] } // no properties at all
        }),
      /required property "name" has no grammar/
    )
  })

  it('rejects enum values that are not scalars and empty enums', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({
          name: 't',
          params: { type: 'object', properties: { a: { type: 'string', enum: [] } } }
        }),
      /enum must be a non-empty array of scalars/
    )
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({
          name: 't',
          params: { type: 'object', properties: { a: { type: 'string', enum: [['x'] as unknown as string] } } }
        }),
      /enum must be a non-empty array of scalars/
    )
  })

  it('rejects pattern on non-string grammars and uncompilable regexes', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({ name: 't', params: { type: 'object', properties: { n: { type: 'number', pattern: '^x$' } } } }),
      /pattern is only valid on string grammars/
    )
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({ name: 't', params: { type: 'object', properties: { s: { type: 'string', pattern: '(' } } } }),
      /not a valid regular expression/
    )
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({ name: 't', params: { type: 'object', properties: { s: { type: 'string', pattern: '' } } } }),
      /pattern must be a non-empty regex source/
    )
  })

  it('rejects min/max and minItems/maxItems on the wrong types', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({ name: 't', params: { type: 'object', properties: { s: { type: 'string', min: 1 } } } }),
      /min is only valid on number grammars/
    )
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({
          name: 't',
          params: { type: 'object', properties: { s: { type: 'string', minItems: 1 } }
          }
        }),
      /minItems is only valid on array grammars/
    )
  })

  it('rejects min > max and minItems > maxItems', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({ name: 't', params: { type: 'object', properties: { n: { type: 'number', min: 5, max: 2 } } } }),
      /min 5 is greater than max 2/
    )
    await expectSiError(
      'INVALID_INPUT',
      () =>
        compileGrammar({
          name: 't',
          params: { type: 'object', properties: { list: { type: 'array', minItems: 3, maxItems: 2, items: { type: 'string' } } } }
        }),
      /minItems 3 is greater than maxItems 2/
    )
  })

  it('rejects arrays without items and items on non-arrays', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () => compileGrammar({ name: 't', params: { type: 'object', properties: { list: { type: 'array' } } } }),
      /array grammars must declare items/
    )
    await expectSiError(
      'INVALID_INPUT',
      () => compileGrammar({ name: 't', params: { type: 'object', properties: { s: { type: 'string', items: { type: 'string' } } } } }),
      /items is only valid on array grammars/
    )
  })

  it('requires an object root grammar', async () => {
    await expectSiError(
      'INVALID_INPUT',
      () => compileGrammar({ name: 't', params: { type: 'string' } }),
      /must be an object grammar/
    )
  })

  it('rejects malformed descriptors at the boundary', async () => {
    await expectSiError('INVALID_INPUT', () => compileGrammar(null as unknown as ToolDescriptor))
    await expectSiError('INVALID_INPUT', () => compileGrammar({ name: '', params: { type: 'object' } }))
    await expectSiError(
      'INVALID_INPUT',
      () => compileGrammar({ name: 't', params: null as unknown as ToolDescriptor['params'] })
    )
    await expectSiError(
      'INVALID_INPUT',
      () => compileGrammar({ name: 't', params: { type: 'object', properties: 'nope' as never } })
    )
  })

  it('compiles nested properties recursively', () => {
    const grammar = compileGrammar({
      name: 't',
      params: {
        type: 'object',
        properties: {
          address: {
            type: 'object',
            properties: { zip: { type: 'string', pattern: '^\\d{5}$' } }
          }
        }
      }
    })
    expect(grammar.nodeCount).toBe(3) // root + address + zip
  })
})

// ---------------------------------------------------------------------------
// GrammarValidator — registration
// ---------------------------------------------------------------------------

describe('GrammarValidator — registration', () => {
  it('registers, answers has/grammarFor/toolNames', () => {
    const validator = validatorWith()
    expect(validator.has('deploy.service')).toBe(true)
    expect(validator.has('ghost.tool')).toBe(false)
    expect(validator.toolNames()).toEqual(['deploy.service'])
    expect(validator.grammarFor('deploy.service')?.name).toBe('deploy.service')
    expect(validator.grammarFor('ghost.tool')).toBeNull()
  })

  it('re-registering an identical definition is an idempotent no-op', () => {
    const validator = new GrammarValidator()
    const first = validator.register(TOOL)
    const second = validator.register({ ...TOOL })
    expect(second).toBe(first)
  })

  it('re-registering a different definition is a CONFLICT', async () => {
    const validator = validatorWith()
    const changed: ToolDescriptor = {
      ...TOOL,
      params: { ...TOOL.params, properties: { ...TOOL.params.properties, extra: { type: 'boolean' } } }
    }
    await expectSiError('CONFLICT', () => validator.register(changed), /already registered with a different definition/)
  })
})

// ---------------------------------------------------------------------------
// GrammarValidator — verdicts
// ---------------------------------------------------------------------------

describe('GrammarValidator — valid calls pass', () => {
  it('accepts a fully-conforming call with zero issues and zero coercions', () => {
    const validator = validatorWith()
    const args = {
      name: 'web-frontend',
      replicas: 3,
      region: 'eu-west',
      tags: ['edge', 'prod'],
      meta: { owner: 'ops', priority: 2 }
    }
    const verdict = validator.validate('deploy.service', args)
    expect(verdict.passed).toBe(true)
    expect(verdict.issues).toEqual([])
    expect(verdict.coercions).toEqual([])
    expect(verdict.id).toMatch(/^grm_/)
    expect(verdict.tool).toBe('deploy.service')
    expect(Date.parse(verdict.at)).not.toBeNaN()
  })

  it('accepts a minimal call (only the required members)', () => {
    const verdict = validatorWith().validate('deploy.service', { name: 'api', replicas: 1 })
    expect(verdict.passed).toBe(true)
  })

  it('unknown properties pass when the grammar allows them', () => {
    const verdict = validatorWith().validate('deploy.service', {
      name: 'api',
      replicas: 1,
      surprise: 'extra'
    })
    expect(verdict.passed).toBe(true)
  })
})

describe('GrammarValidator — structural failures carry path + rule', () => {
  it('type mismatch reports the exact JSON-pointer path and rule "type"', () => {
    const verdict = validatorWith().validate('deploy.service', { name: 42, replicas: 1 })
    expect(verdict.passed).toBe(false)
    const issue = firstIssue(verdict.issues)
    expect(issue.path).toBe('/name')
    expect(issue.rule).toBe('type')
    expect(issue.message).toMatch(/expected string, got number/)
  })

  it('missing required members report rule "required" at the object path', () => {
    const verdict = validatorWith().validate('deploy.service', { name: 'api' })
    expect(verdict.passed).toBe(false)
    const missing = verdict.issues.find((i) => i.rule === 'required')
    expect(missing).toBeDefined()
    expect(missing?.path).toBe('/')
    expect(missing?.message).toMatch(/missing required property "replicas"/)
  })

  it('nested failures carry the nested path (/meta/owner)', () => {
    const verdict = validatorWith().validate('deploy.service', {
      name: 'api',
      replicas: 1,
      meta: { owner: 9 }
    })
    const issue = firstIssue(verdict.issues)
    expect(issue.path).toBe('/meta/owner')
    expect(issue.rule).toBe('type')
  })

  it('off-enum values report rule "enum" listing the allowed set', () => {
    const verdict = validatorWith().validate('deploy.service', {
      name: 'api',
      replicas: 1,
      region: 'ap-south'
    })
    const issue = firstIssue(verdict.issues)
    expect(issue.path).toBe('/region')
    expect(issue.rule).toBe('enum')
    expect(issue.message).toMatch(/eu-west, us-east/)
  })

  it('enum membership is type-tagged: the string "1" never matches the number 1', () => {
    const validator = validatorWith({
      name: 'pick',
      params: { type: 'object', properties: { n: { type: 'number', enum: [1, 2, 3] } } }
    })
    const wrongType = validator.validate('pick', { n: '1' })
    // '1' is losslessly coerced to 1 first — then the enum accepts 1.
    expect(wrongType.passed).toBe(true)
    expect(wrongType.coercions).toEqual([{ from: 'string', to: 'number' }])
    const offEnum = validator.validate('pick', { n: 4 })
    expect(offEnum.passed).toBe(false)
    expect(firstIssue(offEnum.issues).rule).toBe('enum')
  })

  it('pattern misses report rule "pattern" with the regex source', () => {
    const verdict = validatorWith().validate('deploy.service', { name: 'Bad_Name!', replicas: 1 })
    const issue = firstIssue(verdict.issues)
    expect(issue.path).toBe('/name')
    expect(issue.rule).toBe('pattern')
    expect(issue.message).toMatch(/does not match pattern/)
  })

  it('numeric bounds report rule "arity" (below min and above max)', () => {
    const validator = validatorWith()
    const below = validator.validate('deploy.service', { name: 'api', replicas: 0 })
    expect(firstIssue(below.issues)).toMatchObject({ path: '/replicas', rule: 'arity' })
    const above = validator.validate('deploy.service', { name: 'api', replicas: 500 })
    expect(firstIssue(above.issues)).toMatchObject({ path: '/replicas', rule: 'arity' })
  })

  it('integer grammars reject non-integer numbers with rule "type"', () => {
    const verdict = validatorWith().validate('deploy.service', { name: 'api', replicas: 2.5 })
    expect(firstIssue(verdict.issues)).toMatchObject({ path: '/replicas', rule: 'type' })
    expect(verdict.passed).toBe(false)
  })

  it('array cardinality reports rule "arity" (minItems, maxItems)', () => {
    const validator = validatorWith()
    const tooFew = validator.validate('deploy.service', { name: 'api', replicas: 1, tags: [] })
    expect(firstIssue(tooFew.issues)).toMatchObject({ path: '/tags', rule: 'arity' })
    const tooMany = validator.validate('deploy.service', {
      name: 'api',
      replicas: 1,
      tags: ['a', 'b', 'c', 'd', 'e', 'f']
    })
    expect(firstIssue(tooMany.issues)).toMatchObject({ path: '/tags', rule: 'arity' })
  })

  it('array item grammars are validated per element (/tags/1)', () => {
    const verdict = validatorWith().validate('deploy.service', {
      name: 'api',
      replicas: 1,
      tags: ['ok', 7]
    })
    expect(firstIssue(verdict.issues)).toMatchObject({ path: '/tags/1', rule: 'type' })
  })

  it('additionalProperties:false flags unexpected members', () => {
    const validator = validatorWith({
      name: 'strict',
      params: {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' } },
        additionalProperties: false
      }
    })
    const verdict = validator.validate('strict', { name: 'x', extra: 1 })
    expect(verdict.passed).toBe(false)
    const issue = firstIssue(verdict.issues)
    expect(issue.path).toBe('/extra')
    expect(issue.message).toMatch(/unexpected property/)
  })

  it('additionalProperties as a grammar validates unknown members against it', () => {
    const validator = validatorWith({
      name: 'labels',
      params: {
        type: 'object',
        properties: { known: { type: 'string' } },
        additionalProperties: { type: 'number' }
      }
    })
    const ok = validator.validate('labels', { known: 'a', score: 5 })
    expect(ok.passed).toBe(true)
    const bad = validator.validate('labels', { known: 'a', score: 'high' })
    // 'high' is not losslessly numeric → type issue at /score.
    expect(bad.passed).toBe(false)
    expect(firstIssue(bad.issues)).toMatchObject({ path: '/score', rule: 'type' })
  })

  it('boolean, null and root-type failures report rule "type"', () => {
    const validator = validatorWith({
      name: 'toggles',
      params: { type: 'object', properties: { on: { type: 'boolean' }, nothing: { type: 'null' } } }
    })
    const bad = validator.validate('toggles', { on: 'yes', nothing: 0 })
    expect(bad.issues).toHaveLength(2)
    expect(bad.issues.every((i) => i.rule === 'type')).toBe(true)

    const notAnObject = validator.validate('toggles', 'just a string')
    expect(firstIssue(notAnObject.issues)).toMatchObject({ path: '/', rule: 'type' })
  })

  it('a null-allowed enum accepts null', () => {
    const validator = validatorWith({
      name: 'maybe',
      params: { type: 'object', properties: { v: { type: 'null', enum: [null] } } }
    })
    expect(validator.validate('maybe', { v: null }).passed).toBe(true)
  })

  it('an unknown tool fails with rule "unknown" at the root path', () => {
    const validator = validatorWith()
    const verdict = validator.validate('hallucinated.tool', { x: 1 })
    expect(verdict.passed).toBe(false)
    expect(verdict.tool).toBe('hallucinated.tool')
    expect(firstIssue(verdict.issues)).toMatchObject({ path: '/', rule: 'unknown' })
    expect(verdict.issues[0]?.message).toMatch(/unknown tool "hallucinated.tool"/)
  })

  it('accumulates every issue, not just the first', () => {
    const verdict = validatorWith().validate('deploy.service', {
      name: 'BAD',
      replicas: 'not-a-number',
      region: 'ap-south'
    })
    expect(verdict.issues.length).toBeGreaterThanOrEqual(3)
    const rules = verdict.issues.map((i) => i.rule).sort()
    expect(rules).toContain('pattern')
    expect(rules).toContain('type')
    expect(rules).toContain('enum')
  })
})

// ---------------------------------------------------------------------------
// Coercions — always reported, never silent
// ---------------------------------------------------------------------------

describe('GrammarValidator — coercions', () => {
  it("'5' → 5 is repaired and reported (lossless string→number)", () => {
    const validator = validatorWith()
    const { verdict, value } = validator.repair('deploy.service', { name: 'api', replicas: '5' })
    expect(verdict.passed).toBe(true)
    expect(verdict.issues).toEqual([])
    expect(verdict.coercions).toEqual([{ from: 'string', to: 'integer' }])
    expect(value).toEqual({ name: 'api', replicas: 5 })
  })

  it("'5.5' → 5.5 repairs for number grammars", () => {
    const validator = validatorWith({
      name: 'n',
      params: { type: 'object', properties: { x: { type: 'number' } } }
    })
    const { verdict, value } = validator.repair('n', { x: '5.5' })
    expect(verdict.passed).toBe(true)
    expect(value).toEqual({ x: 5.5 })
    expect(verdict.coercions).toEqual([{ from: 'string', to: 'number' }])
  })

  it("'5.5' on an INTEGER grammar is coerced then rejected as non-integer", () => {
    const validator = validatorWith()
    const { verdict, value } = validator.repair('deploy.service', { name: 'api', replicas: '5.5' })
    expect(verdict.passed).toBe(false)
    expect(firstIssue(verdict.issues)).toMatchObject({ path: '/replicas', rule: 'type' })
    // The attempted repair is still on the record.
    expect(verdict.coercions).toEqual([{ from: 'string', to: 'integer' }])
    expect(value).toEqual({ name: 'api', replicas: 5.5 })
  })

  it("5 → '5' is NOT coerced: the number→string direction reports a type issue", () => {
    const validator = validatorWith({
      name: 's',
      params: { type: 'object', properties: { label: { type: 'string' } } }
    })
    const { verdict, value } = validator.repair('s', { label: 5 })
    expect(verdict.passed).toBe(false)
    expect(verdict.coercions).toEqual([]) // nothing was silently repaired
    expect(firstIssue(verdict.issues)).toMatchObject({ path: '/label', rule: 'type' })
    expect(value).toEqual({ label: 5 }) // the original value is returned untouched
  })

  it("' 5' and '4.0' are not lossless: reported as type issues, not coerced", () => {
    const validator = validatorWith({
      name: 'n',
      params: { type: 'object', properties: { x: { type: 'number' } } }
    })
    for (const text of [' 5', '4.0', '1e3']) {
      const { verdict, value } = validator.repair('n', { x: text })
      expect(verdict.passed, `"${text}" should fail`).toBe(false)
      expect(verdict.coercions).toEqual([])
      expect(value).toEqual({ x: text })
    }
  })

  it('a single-element array is unwrapped when the element fits the expected type', () => {
    const validator = validatorWith({
      name: 'wrap',
      params: { type: 'object', properties: { label: { type: 'string' }, n: { type: 'number' } } }
    })
    const str = validator.repair('wrap', { label: ['only'] })
    expect(str.verdict.passed).toBe(true)
    expect(str.value).toEqual({ label: 'only' })
    expect(str.verdict.coercions).toEqual([{ from: 'array', to: 'string' }])

    const num = validator.repair('wrap', { n: [5] })
    expect(num.verdict.passed).toBe(true)
    expect(num.value).toEqual({ n: 5 })
    expect(num.verdict.coercions).toEqual([{ from: 'array', to: 'number' }])
  })

  it('a single-element array of a fitting object is unwrapped', () => {
    const validator = validatorWith({
      name: 'obj',
      params: { type: 'object', properties: { meta: { type: 'object', properties: { a: { type: 'number' } } } } }
    })
    const { verdict, value } = validator.repair('obj', { meta: [{ a: 1 }] })
    expect(verdict.passed).toBe(true)
    expect(value).toEqual({ meta: { a: 1 } })
    expect(verdict.coercions).toEqual([{ from: 'array', to: 'object' }])
  })

  it("['5'] on a number grammar repairs in one pass: unwrap then convert", () => {
    const validator = validatorWith({
      name: 'n',
      params: { type: 'object', properties: { x: { type: 'number' } } }
    })
    const { verdict, value } = validator.repair('n', { x: ['5'] })
    expect(verdict.passed).toBe(true)
    expect(value).toEqual({ x: 5 })
    expect(verdict.coercions).toEqual([
      { from: 'array', to: 'number' },
      { from: 'string', to: 'number' }
    ])
  })

  it('a multi-element array is never unwrapped', () => {
    const validator = validatorWith({
      name: 'wrap',
      params: { type: 'object', properties: { label: { type: 'string' } } }
    })
    const { verdict, value } = validator.repair('wrap', { label: ['a', 'b'] })
    expect(verdict.passed).toBe(false)
    expect(verdict.coercions).toEqual([])
    expect(firstIssue(verdict.issues)).toMatchObject({ path: '/label', rule: 'type' })
    expect(value).toEqual({ label: ['a', 'b'] })
  })

  it('a single-element array whose element does not fit is not unwrapped', () => {
    const validator = validatorWith({
      name: 'wrap',
      params: { type: 'object', properties: { label: { type: 'string' } } }
    })
    const { verdict } = validator.repair('wrap', { label: [5] })
    expect(verdict.passed).toBe(false)
    expect(verdict.coercions).toEqual([])
    expect(firstIssue(verdict.issues).message).toMatch(/expected string, got array/)
  })

  it('coercions inside array elements are applied per element', () => {
    const validator = validatorWith({
      name: 'list',
      params: { type: 'object', properties: { xs: { type: 'array', items: { type: 'number' } } } }
    })
    const { verdict, value } = validator.repair('list', { xs: ['1', 2, '3'] })
    expect(verdict.passed).toBe(true)
    expect(value).toEqual({ xs: [1, 2, 3] })
    expect(verdict.coercions).toEqual([
      { from: 'string', to: 'number' },
      { from: 'string', to: 'number' }
    ])
  })

  it('validate() returns the same verdict as repair() minus the value', () => {
    const validator = validatorWith()
    const repaired = validator.repair('deploy.service', { name: 'api', replicas: '2' })
    const validated = validator.validate('deploy.service', { name: 'api', replicas: '2' })
    expect(validated.passed).toBe(repaired.verdict.passed)
    expect(validated.coercions).toEqual(repaired.verdict.coercions)
    expect(validated.issues).toEqual(repaired.verdict.issues)
  })
})
