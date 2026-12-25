/**
 * JSON path contract: the grammar, strict lookup misses, JSON equality and
 * the fenced-output recovery.
 */
import { describe, expect, it } from 'vitest'
import {
  jsonValueEquals,
  lookupJsonPath,
  parseJsonOutput,
  parseJsonPath,
  requireJsonPath
} from './jsonPath'

describe('parseJsonPath', () => {
  it('parses dotted keys, indexes and quoted keys', () => {
    expect(parseJsonPath('a.b[0].c')).toMatchObject({
      ok: true,
      path: {
        segments: [
          { type: 'key', key: 'a' },
          { type: 'key', key: 'b' },
          { type: 'index', index: 0 },
          { type: 'key', key: 'c' }
        ]
      }
    })
    expect(parseJsonPath('rows[-1].content-type')).toMatchObject({
      ok: true,
      path: {
        segments: [
          { type: 'key', key: 'rows' },
          { type: 'index', index: -1 },
          { type: 'key', key: 'content-type' }
        ]
      }
    })
    expect(parseJsonPath('config["a.key"]')).toMatchObject({
      ok: true,
      path: { segments: [{ type: 'key', key: 'config' }, { type: 'key', key: 'a.key' }] }
    })
    expect(parseJsonPath("[0].name")).toMatchObject({ ok: true })
  })

  it('reports syntax errors as reasons instead of throwing', () => {
    for (const bad of ['', '.a', 'a.', 'a..b', 'a[', 'a[]', 'a[b]', 'a["x]', 'a b']) {
      const parsed = parseJsonPath(bad)
      expect(parsed.ok, bad).toBe(false)
    }
    expect(parseJsonPath('a'.repeat(513))).toMatchObject({ ok: false, reason: /512/ })
  })

  it('requireJsonPath throws INVALID_INPUT for a broken path', () => {
    expect(() => requireJsonPath('a..b')).toThrow(/invalid JSON path/)
    expect(requireJsonPath('a.b').segments).toHaveLength(2)
  })
})

describe('lookupJsonPath', () => {
  const value = {
    summary: { method: 'rag', rows: [{ status: 'ok' }, { status: 'fail' }] },
    'content-type': 'text/markdown'
  }

  it('resolves nested keys, indexes and negative indexes', () => {
    expect(lookupJsonPath(value, 'summary.method')).toEqual({ ok: true, value: 'rag' })
    expect(lookupJsonPath(value, 'summary.rows[1].status')).toEqual({ ok: true, value: 'fail' })
    expect(lookupJsonPath(value, 'summary.rows[-1].status')).toEqual({ ok: true, value: 'fail' })
    expect(lookupJsonPath(value, '["content-type"]')).toEqual({
      ok: true,
      value: 'text/markdown'
    })
  })

  it('misses with a precise reason at the segment where the walk stopped', () => {
    expect(lookupJsonPath(value, 'summary.missing')).toMatchObject({
      ok: false,
      reason: /key 'missing' is missing at 'summary'/
    })
    expect(lookupJsonPath(value, 'summary.rows[5]')).toMatchObject({
      ok: false,
      reason: /out of bounds for a length-2 array/
    })
    expect(lookupJsonPath(value, 'summary.method[0]')).toMatchObject({
      ok: false,
      reason: /is not an array/
    })
    expect(lookupJsonPath(value, 'summary.rows.name')).toMatchObject({
      ok: false,
      reason: /is not an object/
    })
    expect(lookupJsonPath(value, 'a..b')).toMatchObject({ ok: false })
  })
})

describe('jsonValueEquals', () => {
  it('compares with JSON semantics', () => {
    expect(jsonValueEquals({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true)
    expect(jsonValueEquals([1, 2], [2, 1])).toBe(false)
    expect(jsonValueEquals({ a: undefined }, { a: undefined })).toBe(true)
    expect(jsonValueEquals({ a: undefined }, {})).toBe(false)
    expect(jsonValueEquals(null, {})).toBe(false)
    expect(jsonValueEquals('1', 1)).toBe(false)
  })
})

describe('parseJsonOutput', () => {
  it('accepts strict JSON first', () => {
    expect(parseJsonOutput('{"a":1}')).toEqual({ ok: true, value: { a: 1 } })
    expect(parseJsonOutput('  [1,2]  ')).toEqual({ ok: true, value: [1, 2] })
  })

  it('recovers one fenced JSON block', () => {
    expect(parseJsonOutput('here you go\n```json\n{"a":1}\n```\n')).toEqual({
      ok: true,
      value: { a: 1 }
    })
    expect(parseJsonOutput('```\n[true]\n```')).toEqual({ ok: true, value: [true] })
  })

  it('explains the miss when nothing parses', () => {
    expect(parseJsonOutput('')).toMatchObject({ ok: false, reason: /empty/ })
    expect(parseJsonOutput('not json')).toMatchObject({ ok: false, reason: /not valid JSON/ })
    expect(parseJsonOutput('```json\n{oops}\n```')).toMatchObject({
      ok: false,
      reason: /fenced JSON block does not parse/
    })
  })
})
