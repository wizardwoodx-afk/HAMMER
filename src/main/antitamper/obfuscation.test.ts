import { describe, expect, it } from 'vitest'
import { SelfImpulseError } from '@shared/contracts'
import {
  CFG_MAX_STATEMENTS,
  CFG_MIN_STATEMENTS,
  checkCfgEligibility,
  decryptStringLiteral,
  deriveFileKey,
  describeSkippedTransforms,
  encryptStringLiteral,
  generateDecoderSource,
  isTransformablePath,
  structuralFingerprint,
  structuralFingerprintMatches,
  syntaxGate
} from './obfuscation'

const masterKey = new Uint8Array(32).fill(7)

describe('file eligibility', () => {
  it('transforms only first-party main/preload sources', () => {
    expect(isTransformablePath('src/main/agent/runtime.ts')).toBe(true)
    expect(isTransformablePath('src/preload/index.ts')).toBe(true)
    expect(isTransformablePath('src/main\\agent\\runtime.ts')).toBe(true)
    expect(isTransformablePath('src/renderer/src/app.tsx')).toBe(false)
    expect(isTransformablePath('src/shared/contracts/json.ts')).toBe(false)
    expect(isTransformablePath('src/main/antitamper/manifest.ts')).toBe(false)
    expect(isTransformablePath('src/main/agent/runtime.test.ts')).toBe(false)
    expect(isTransformablePath('src/main/agent/runtime.d.ts')).toBe(false)
    expect(isTransformablePath('node_modules/x/y.ts')).toBe(false)
  })
})

describe('string sealing', () => {
  it('derives a per-file key deterministically', () => {
    const a = deriveFileKey(masterKey, 'src/main/a.ts')
    const b = deriveFileKey(masterKey, 'src/main/a.ts')
    const c = deriveFileKey(masterKey, 'src/main/b.ts')
    expect(a).toEqual(b)
    expect(Buffer.from(a).toString('hex')).not.toBe(Buffer.from(c).toString('hex'))
    expect(a).toHaveLength(32)
    expect(() => deriveFileKey(new Uint8Array(4), 'src/main/a.ts')).toThrow(SelfImpulseError)
  })

  it('seals and opens a literal', () => {
    const key = deriveFileKey(masterKey, 'src/main/agent/runtime.ts')
    const sealed = encryptStringLiteral('https://api.example.com/v1', key)
    expect(sealed.startsWith('enc1:')).toBe(true)
    expect(sealed).not.toContain('api.example.com')
    expect(decryptStringLiteral(sealed, key)).toBe('https://api.example.com/v1')
  })

  it('uses a fresh IV per sealing', () => {
    const key = deriveFileKey(masterKey, 'src/main/a.ts')
    expect(encryptStringLiteral('same value', key)).not.toBe(encryptStringLiteral('same value', key))
  })

  it('fails closed on a wrong key or a tampered payload', () => {
    const key = deriveFileKey(masterKey, 'src/main/a.ts')
    const otherKey = deriveFileKey(masterKey, 'src/main/b.ts')
    const sealed = encryptStringLiteral('secret-ish value', key)
    expect(() => decryptStringLiteral(sealed, otherKey)).toThrow(SelfImpulseError)
    const payload = Buffer.from(sealed.slice('enc1:'.length), 'base64')
    payload[payload.length - 1]! ^= 0xff
    expect(() => decryptStringLiteral('enc1:' + payload.toString('base64'), key)).toThrow(SelfImpulseError)
  })

  it('generates a decoder whose name matches the request', () => {
    const source = generateDecoderSource({ functionName: 'openSealed' })
    expect(source).toContain('export function openSealed')
    expect(source).toContain("from 'node:crypto'")
    expect(source).toContain('enc1:')
  })
})

describe('structural fingerprint', () => {
  it('ignores comments and whitespace but not tokens', () => {
    const a = structuralFingerprint('const value = 1 // note\n')
    const b = structuralFingerprint('const value = 1')
    expect(a).toBe(b)
    expect(structuralFingerprintMatches('const value = 1', a)).toBe(true)
    expect(structuralFingerprint('const value = 2')).not.toBe(a)
  })

  it('keeps string contents significant', () => {
    expect(structuralFingerprint('const a = "x // not a comment"')).not.toBe(
      structuralFingerprint('const a = "x "')
    )
  })
})

describe('syntax gate', () => {
  it('accepts balanced source', () => {
    expect(syntaxGate('function f(a: number) { return [a, { b: 1 }] }').ok).toBe(true)
  })

  it('rejects imbalance and unterminated literals', () => {
    expect(syntaxGate('function f() { return (1 }').ok).toBe(false)
    expect(syntaxGate('const a = "unterminated').ok).toBe(false)
    expect(syntaxGate('const a = 1 /* open').ok).toBe(false)
  })

  it('ignores brackets inside strings and comments', () => {
    expect(syntaxGate('const a = "(((" // )))').ok).toBe(true)
    expect(syntaxGate('const a = 1 /* {[ */').ok).toBe(true)
  })
})

describe('control-flow flattening', () => {
  it('accepts only the middle statement band', () => {
    expect(checkCfgEligibility(CFG_MIN_STATEMENTS - 1).eligible).toBe(false)
    expect(checkCfgEligibility(CFG_MIN_STATEMENTS).eligible).toBe(true)
    expect(checkCfgEligibility(CFG_MAX_STATEMENTS).eligible).toBe(true)
    expect(checkCfgEligibility(CFG_MAX_STATEMENTS + 1).eligible).toBe(false)
    expect(() => checkCfgEligibility(-1)).toThrow(SelfImpulseError)
  })

  it('documents what was skipped and how it would be built', () => {
    const skipped = describeSkippedTransforms()
    const flattening = skipped.find((entry) => entry.transform.includes('flattening'))
    expect(flattening).toBeDefined()
    expect(flattening?.approach).toContain('TypeScript compiler API')
  })
})
