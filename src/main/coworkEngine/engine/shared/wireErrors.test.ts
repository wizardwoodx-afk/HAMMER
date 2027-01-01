import { describe, expect, it } from 'vitest'
import { EngineError, ValidationError } from './errors'
import { allOk, err, mapErr, ok } from './result'
import { ERROR_CODES, Errors, domainError, isDomainError, toDomainError } from './wireErrors'

describe('wireErrors', () => {
  describe('domainError', () => {
    it('applies safe defaults', () => {
      expect(domainError('INTERNAL', 'boom')).toEqual({
        code: 'INTERNAL',
        message: 'boom',
        details: undefined,
        retryable: false,
      })
    })

    it('preserves explicit details and retryability', () => {
      const error = domainError('RATE_LIMITED', 'slow down', {
        details: { retryAfterMs: 250, blocked: true, host: null },
        retryable: true,
      })
      expect(error.details).toEqual({ retryAfterMs: 250, blocked: true, host: null })
      expect(error.retryable).toBe(true)
    })
  })

  describe('Errors constructors', () => {
    it('builds the common shapes with wire-stable codes', () => {
      expect(Errors.notFound('Run', 'run-1')).toMatchObject({
        code: 'NOT_FOUND',
        message: "Run 'run-1' was not found.",
        details: { id: 'run-1' },
      })
      expect(Errors.notFound('Run')).toMatchObject({ code: 'NOT_FOUND', details: undefined })
      expect(Errors.invalidInput('bad field', 'goal')).toMatchObject({
        code: 'INVALID_INPUT',
        details: { field: 'goal' },
      })
      expect(Errors.internal('unexpected')).toMatchObject({ code: 'INTERNAL', retryable: true })
      expect(Errors.egressBlocked('evil.example', 'default-deny')).toMatchObject({
        code: 'EGRESS_BLOCKED',
        details: { host: 'evil.example', rule: 'default-deny' },
      })
      expect(Errors.budgetExceeded(100, 90)).toMatchObject({
        code: 'BUDGET_EXCEEDED',
        details: { spentMicros: 100, capMicros: 90 },
      })
      expect(Errors.commandNotFound('nope')).toMatchObject({
        code: 'COMMAND_NOT_FOUND',
        details: { name: 'nope' },
      })
    })
  })

  describe('isDomainError', () => {
    it('accepts a domainError and a plain wire-shaped object', () => {
      expect(isDomainError(domainError('CONFLICT', 'already there'))).toBe(true)
      expect(isDomainError({ code: 'NOT_FOUND', message: 'missing', retryable: false })).toBe(true)
    })

    it('rejects null, non-objects, unknown codes, and malformed shapes', () => {
      expect(isDomainError(null)).toBe(false)
      expect(isDomainError('INTERNAL')).toBe(false)
      expect(isDomainError({ code: 'MADE_UP_CODE', message: 'x', retryable: false })).toBe(false)
      expect(isDomainError({ code: 42, message: 'x', retryable: false })).toBe(false)
      expect(isDomainError({ code: 'INTERNAL', retryable: false })).toBe(false)
    })
  })

  describe('toDomainError', () => {
    it('maps a representative dotted code and mirrors operational into retryable', () => {
      const runtime = new ValidationError('context.invalid_input', 'ContextInput must be an object')
      expect(toDomainError(runtime)).toEqual({
        code: 'INVALID_INPUT',
        message: 'ContextInput must be an object',
        details: { sourceCode: 'context.invalid_input' },
        retryable: false,
      })
    })

    it('uses the reviewed exact mapping for setup/deps codes', () => {
      const wire = toDomainError(new EngineError('economics.deps', 'economics deps are required'))
      expect(wire.code).toBe('INTERNAL')
      expect(wire.details).toEqual({ sourceCode: 'economics.deps' })
    })

    it('maps a matching trailing segment to the wire code', () => {
      expect(toDomainError(new EngineError('gateway.budget_exceeded', 'cap reached')).code).toBe('BUDGET_EXCEEDED')
    })

    it('falls back to UNKNOWN for a code with no wire equivalent', () => {
      const wire = toDomainError(new EngineError('ectoplasm.unmapped_failure', 'strange failure'))
      expect(wire.code).toBe('UNKNOWN')
      expect(wire.retryable).toBe(true)
      expect(wire.details).toEqual({ sourceCode: 'ectoplasm.unmapped_failure' })
      // The fallback stays inside the wire vocabulary, so it is recognizable.
      expect(ERROR_CODES).toContain('UNKNOWN')
      expect(isDomainError(wire)).toBe(true)
    })

    it('preserves safe scalar details and keeps the original dotted code', () => {
      const runtime = new EngineError('runtime.run_not_found', 'No such run', {
        runId: 'run-7',
        attempts: 2,
        finished: false,
        nested: { a: 1 },
      })
      expect(toDomainError(runtime)).toEqual({
        code: 'INTERNAL',
        message: 'No such run',
        details: { runId: 'run-7', attempts: 2, finished: false, nested: '{"a":1}', sourceCode: 'runtime.run_not_found' },
        retryable: true,
      })
    })
  })

  describe('mapErr', () => {
    it('passes Ok through unchanged', () => {
      const source = ok(42)
      expect(mapErr(source, () => 'mapped')).toBe(source)
    })

    it('maps the Err channel', () => {
      expect(mapErr(err('original'), (value) => value.toUpperCase())).toEqual(err('ORIGINAL'))
    })
  })

  describe('allOk', () => {
    it('collects values in order when every Result is Ok', () => {
      expect(allOk([ok(1), ok(2), ok(3)])).toEqual(ok([1, 2, 3]))
    })

    it('returns the first failure and short-circuits', () => {
      const firstFailure = err('first')
      const results = [ok(1), firstFailure, err('second')]
      // Identity proves the loop returned on the first Err and never inspected
      // the second one (a fresh err('first') would only prove value equality).
      expect(allOk(results)).toBe(firstFailure)
    })

    it('returns an empty Ok for an empty input', () => {
      expect(allOk([])).toEqual(ok([]))
    })
  })
})
