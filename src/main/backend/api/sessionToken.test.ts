import { describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { bearerFrom, SessionToken } from './sessionToken'

describe('SessionToken', () => {
  it('mints a fresh high-entropy value per instance', () => {
    const a = new SessionToken()
    const b = new SessionToken()
    expect(a.value).not.toBe(b.value)
    expect(a.value.length).toBeGreaterThanOrEqual(43)
  })

  it('accepts only the exact token', () => {
    const token = new SessionToken()
    expect(token.matches(token.value)).toBe(true)
    expect(token.matches('')).toBe(false)
    expect(token.matches(`${token.value}x`)).toBe(false)
    expect(token.matches(token.value.slice(0, -1))).toBe(false)
    expect(token.matches(randomBytes(32).toString('base64url'))).toBe(false)
  })

  it('answers with false, never throws, on absurd input', () => {
    const token = new SessionToken()
    expect(token.matches('a'.repeat(10_000))).toBe(false)
  })
})

describe('bearerFrom', () => {
  it('reads a bearer value whatever the scheme casing', () => {
    expect(bearerFrom('Bearer abc')).toBe('abc')
    expect(bearerFrom('bearer abc')).toBe('abc')
  })

  it('refuses anything that is not a bearer header', () => {
    expect(bearerFrom(undefined)).toBe('')
    expect(bearerFrom('')).toBe('')
    expect(bearerFrom('Basic abc')).toBe('')
    expect(bearerFrom('abc')).toBe('')
  })
})
