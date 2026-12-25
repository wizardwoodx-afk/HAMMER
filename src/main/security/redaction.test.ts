/**
 * Redaction regressions.
 *
 * The redactor walks attacker-shaped values before they are logged or handed
 * onward. Its copy must keep every own key as data: a JSON-borne
 * `__proto__` member used to be assigned (setting the copy's prototype and
 * disappearing from it) instead of being copied. The copy now carries it as
 * an ordinary own property, redacted like any other value.
 */
import { describe, expect, it } from 'vitest'
import { redact, redactText, isLikelySecret } from './redaction'

describe('redact', () => {
  it('keeps an own __proto__ key as data instead of mutating the copy', () => {
    const hostile = JSON.parse('{"__proto__":{"polluted":"yes"},"plain":"kept"}') as Record<string, unknown>
    const out = redact(hostile) as Record<string, unknown>
    // The key survives as an own property...
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(true)
    // ...and the copy's prototype is untouched.
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect((out as { polluted?: string }).polluted).toBeUndefined()
    expect(out.plain).toBe('kept')
  })

  it('masks secret-shaped values and credential-named keys', () => {
    const out = redact({
      note: 'token sk-ant-abcdefghijklmnopqrstuvwxyz012345',
      password: 'hunter2',
      publicKey: 'sk-ant-abcdefghijklmnopqrstuvwxyz012345'
    }) as Record<string, unknown>
    expect(out.password).toBe('[REDACTED:key]')
    expect(out.note).toContain('[REDACTED:')
    // Safe keys keep their value verbatim by design.
    expect(out.publicKey).toBe('sk-ant-abcdefghijklmnopqrstuvwxyz012345')
  })

  it('cuts cycles and bounded depth instead of recursing forever', () => {
    const cyclic: Record<string, unknown> = { name: 'x' }
    cyclic.self = cyclic
    const out = redact(cyclic) as Record<string, unknown>
    expect(out.self).toBe('[REDACTED:circular]')
  })
})

describe('redactText / isLikelySecret', () => {
  it('masks a vendor key shape but leaves prose alone', () => {
    expect(redactText('key sk-ant-abcdefghijklmnopqrstuvwxyz012345 here')).toContain('[REDACTED:')
    expect(redactText('a calm sentence')).toBe('a calm sentence')
    expect(isLikelySecret('ghp_abcdefghijklmnopqrstuvwxyz0123456789')).toBe(true)
    expect(isLikelySecret('nothing to see')).toBe(false)
  })
})
