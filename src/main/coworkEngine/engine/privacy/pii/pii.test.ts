// ============================================================================
// PII detector and redactor tests
// ----------------------------------------------------------------------------
//
// Every fixture below is synthetic. No value in this file is, or has ever been,
// a real credential or a real person's identifier: the PAN is an industry test
// number, the AWS-shaped token and all other secrets are invented strings, and
// the JWT is assembled in-test from literal synthetic parts.
// ============================================================================

import { describe, expect, it } from 'vitest'

import {
  DETECTORS,
  DETECTOR_META,
  abaChecksumValid,
  detectAll,
  detectCreditCard,
  detectEmail,
  detectIpAddress,
  detectJwt,
  detectPrivateKey,
  ibanMod97Valid,
  luhnValid,
  piiDetectors,
} from './detectors'
import { maskValue, redactRecord, redactText, redactor, riskTierForFindings } from './redactor'
import type { PiiEntityKind } from '../../shared/domainConstants'

const SYNTHETIC_EMAIL = 'alice.mailer@synthetic-domain.dev'
const SYNTHETIC_PAN = '4111111111111111'
const SYNTHETIC_AWS_KEY = 'AKIA3F7GQ2WX9PLM4KDR'
const SYNTHETIC_PRIVATE_KEY_HEADER = '-----BEGIN RSA PRIVATE KEY-----'
const SYNTHETIC_PRIVATE_KEY_BLOCK = [
  '-----BEGIN PRIVATE KEY-----',
  'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCsyntheticmaterialonly',
  '-----END PRIVATE KEY-----',
].join('\n')

describe('detector registry', () => {
  it('exposes every PII entity kind with a detector and masking metadata', () => {
    expect(Object.keys(DETECTORS)).toHaveLength(20)
    for (const kind of Object.keys(DETECTOR_META) as PiiEntityKind[]) {
      expect(typeof DETECTORS[kind]).toBe('function')
      expect(DETECTOR_META[kind].label.length).toBeGreaterThan(0)
    }
    expect(piiDetectors.detectAll).toBe(detectAll)
  })
})

describe('representative detection of synthetic secrets and PII', () => {
  it('detects a synthetic email as an email finding with high confidence', () => {
    const findings = detectEmail(`Reach ${SYNTHETIC_EMAIL} for details`)
    expect(findings).toHaveLength(1)
    expect(findings[0]?.kind).toBe('email')
    expect(findings[0]?.value).toBe(SYNTHETIC_EMAIL)
    expect(findings[0]?.confidence).toBe('high')
  })

  it('detects a Luhn-valid card-shaped number as a credit card', () => {
    expect(luhnValid(SYNTHETIC_PAN)).toBe(true)
    expect(luhnValid('4111111111111112')).toBe(false)

    const findings = detectCreditCard(`card ${SYNTHETIC_PAN} ok`)
    expect(findings).toHaveLength(1)
    expect(findings[0]?.kind).toBe('credit_card')
    expect(findings[0]?.value).toBe(SYNTHETIC_PAN)
    expect(findings[0]?.confidence).toBe('high')
  })

  it('detects an AWS-shaped access key id as the aws_key kind', () => {
    const findings = detectAll(`key=${SYNTHETIC_AWS_KEY} unsafe`)
    expect(findings.map((f) => f.kind)).toEqual(['aws_key'])
    expect(findings[0]?.value).toBe(SYNTHETIC_AWS_KEY)
  })

  it('detects both a dangling private-key header and a complete PEM block', () => {
    const headerFindings = detectPrivateKey(SYNTHETIC_PRIVATE_KEY_HEADER)
    expect(headerFindings).toHaveLength(1)
    expect(headerFindings[0]?.kind).toBe('private_key')
    expect(headerFindings[0]?.confidence).toBe('medium')

    const blockFindings = detectPrivateKey(`notes:\n${SYNTHETIC_PRIVATE_KEY_BLOCK}\nend`)
    expect(blockFindings).toHaveLength(1)
    expect(blockFindings[0]?.kind).toBe('private_key')
    expect(blockFindings[0]?.confidence).toBe('high')
    expect(blockFindings[0]?.value).toContain('-----END PRIVATE KEY-----')
  })

  it('validates structured checksums instead of trusting shape alone', () => {
    // Canonical public IBAN example — a published format specimen, not an account.
    expect(ibanMod97Valid('GB82WEST12345698765432')).toBe(true)
    expect(ibanMod97Valid('GB83WEST12345698765432')).toBe(false)

    // ABA routing checksum (weights 3-7-1); first value is a published example.
    expect(abaChecksumValid('021000021')).toBe(true)
    expect(abaChecksumValid('021000022')).toBe(false)
  })

  it('resolves a JWT-shaped bearer value to the jwt kind, not bearer_token', () => {
    const b64url = (s: string): string => Buffer.from(s, 'utf8').toString('base64url')
    const jwt = [
      b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
      b64url('synthetic-payload'),
      b64url('synthetic-signature'),
    ].join('.')

    expect(detectJwt(jwt)).toHaveLength(1)
    const kinds = detectAll(`Authorization: Bearer ${jwt}`).map((f) => f.kind)
    expect(kinds).toContain('jwt')
    expect(kinds).not.toContain('bearer_token')
  })

  it('does not flag benign prose', () => {
    const benign = 'A quiet afternoon; the report is pending and the sky is blue.'
    expect(detectAll(benign)).toEqual([])
  })
})

describe('redaction masking preserves shape while removing the secret', () => {
  it('masks an email down to initial + domain', () => {
    expect(maskValue('email', SYNTHETIC_EMAIL)).toBe('a***@synthetic-domain.dev')
    const result = redactText(`Reach ${SYNTHETIC_EMAIL} today`)
    expect(result.redacted).toBe('Reach a***@synthetic-domain.dev today')
    expect(result.redacted).not.toContain(SYNTHETIC_EMAIL)
    expect(result.countByKind['email']).toBe(1)
  })

  it('masks a card to its last four digits', () => {
    expect(maskValue('credit_card', SYNTHETIC_PAN)).toBe('**** **** **** 1111')
    const result = redactText(`card ${SYNTHETIC_PAN} ok`)
    expect(result.redacted).toBe('card **** **** **** 1111 ok')
    expect(result.redacted).not.toContain(SYNTHETIC_PAN)
  })

  it('masks an AWS-shaped key to a non-replayable head/tail fragment', () => {
    expect(maskValue('aws_key', SYNTHETIC_AWS_KEY)).toBe('AKIA…DR')
    const result = redactText(`key=${SYNTHETIC_AWS_KEY} unsafe`)
    expect(result.redacted).toBe('key=AKIA…DR unsafe')
    expect(result.redacted).not.toContain(SYNTHETIC_AWS_KEY)
  })

  it('collapses a private key block to a fixed placeholder', () => {
    const result = redactText(SYNTHETIC_PRIVATE_KEY_BLOCK)
    expect(result.redacted).toBe('[private-key redacted]')
    expect(result.redacted).not.toContain('PRIVATE KEY')
  })

  it('honors kinds/preserve filters', () => {
    const text = `${SYNTHETIC_EMAIL} ${SYNTHETIC_PAN}`
    const preserved = redactText(text, { preserve: ['email'] })
    expect(preserved.redacted).toContain(SYNTHETIC_EMAIL)
    expect(preserved.redacted).not.toContain(SYNTHETIC_PAN)

    const onlyCards = redactText(text, { kinds: ['credit_card'] })
    expect(onlyCards.redacted).toContain(SYNTHETIC_EMAIL)
    expect(onlyCards.redacted).not.toContain(SYNTHETIC_PAN)
  })

  it('redacts sensitive key names in a structured record without mutating the input', () => {
    const input = {
      user: SYNTHETIC_EMAIL,
      password: 'synthetic-not-a-real-password',
      nested: { token: 'synthetic-not-a-real-token', count: 5 },
      items: [SYNTHETIC_PAN],
    }
    const { redacted, findings } = redactRecord(input)

    expect(redacted.user).toBe('a***@synthetic-domain.dev')
    expect(redacted.password).toBe('[redacted:password]')
    expect((redacted.nested as Record<string, unknown>).token).toBe('[redacted:token]')
    expect((redacted.nested as Record<string, unknown>).count).toBe(5)
    expect(redacted.items).toEqual(['**** **** **** 1111'])
    expect(findings.map((f) => f.kind)).toContain('email')
    expect(findings.map((f) => f.kind)).toContain('credit_card')

    // The caller's object is untouched.
    expect(input.password).toBe('synthetic-not-a-real-password')
    expect(input.items).toEqual([SYNTHETIC_PAN])
  })
})

describe('risk tiering from findings', () => {
  it('maps finding severity onto the shared 0-3 ladder', () => {
    expect(riskTierForFindings([])).toBe(0)
    expect(riskTierForFindings(detectIpAddress('8.8.8.8'))).toBe(1)
    expect(riskTierForFindings(detectEmail(SYNTHETIC_EMAIL))).toBe(2)
    expect(riskTierForFindings(detectPrivateKey(SYNTHETIC_PRIVATE_KEY_HEADER))).toBe(3)
    expect(redactor.riskTierForFindings).toBe(riskTierForFindings)
  })
})
