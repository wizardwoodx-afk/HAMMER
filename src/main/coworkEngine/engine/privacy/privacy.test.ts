// Behavioral tests for the privacy subsystem. All identifiers and secrets are
// synthetic fixtures created for these tests.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  bindInMemoryPrivacy,
  unbindPrivacy,
  type Clock,
  type InMemoryPrivacyRepositories,
} from './types'
import { consent } from './consent'
import { retention } from './retention'
import {
  decryptField,
  decryptRecord,
  encryptField,
  encryptRecord,
  fieldCrypto,
  fieldMasterKeyFingerprint,
  rotateContext,
} from './field-crypto'
import {
  currentKeyId,
  rotateEnvelopesInRecord,
  rotateFieldEnvelopes,
  rotateVaultEnvelopes,
} from './key-rotation'
import { ensurePoliciesSeeded, matchGlob, policyEngine } from './policy-engine'
import {
  scanComposioResult,
  scanEgress,
  scanMemoryWrite,
  scanToolOutput,
} from './privacy-guard'
import { ensurePrivacySeeded } from './seed'
import { controlById, threatById, threatSurface } from './threat-model'

const DAY = 86_400_000

function makeClock(start = 1_700_000_000_000): { clock: Clock; advance: (ms: number) => void; nowMs: () => number } {
  let t = start
  return {
    clock: { now: () => t },
    advance: (ms: number) => {
      t += ms
    },
    nowMs: () => t,
  }
}

let repos: InMemoryPrivacyRepositories
let advance: (ms: number) => void
let nowMs: () => number

beforeEach(() => {
  const c = makeClock()
  advance = c.advance
  nowMs = c.nowMs
  repos = bindInMemoryPrivacy({ clock: c.clock })
})

afterEach(() => {
  unbindPrivacy()
})

describe('consent registry', () => {
  it('grants a purpose-scoped permission and reports it as allowed', async () => {
    const granted = await consent.grant({ principal: 'ops', purpose: 'workflow', grantedKinds: ['email'] })
    expect(granted.ok).toBe(true)
    if (granted.ok) {
      expect(granted.value.status).toBe('granted')
      expect(granted.value.grantedKinds).toEqual(['email'])
      expect(granted.value.scope).toBe('*')
    }
    const check = await consent.check('ops', 'workflow', ['email'])
    expect(check.ok && check.value).toMatchObject({ allowed: true, missingKinds: [] })
  })

  it('treats revocation as the latest decision and lets a newer grant re-allow', async () => {
    const first = await consent.grant({ principal: 'ops', purpose: 'workflow', grantedKinds: ['email'] })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const revoked = await consent.revoke(first.value.id, 'no longer needed')
    expect(revoked.ok && revoked.value.status).toBe('revoked')

    let check = await consent.check('ops', 'workflow', ['email'])
    expect(check.ok && check.value.allowed).toBe(false)
    if (check.ok) expect(check.value.missingKinds).toEqual(['email'])

    advance(1)
    const second = await consent.grant({ principal: 'ops', purpose: 'workflow', grantedKinds: ['email'] })
    expect(second.ok).toBe(true)
    check = await consent.check('ops', 'workflow', ['email'])
    expect(check.ok && check.value.allowed).toBe(true)
  })

  it('rejects revoking an already-revoked grant with CONFLICT', async () => {
    const granted = await consent.grant({ principal: 'ops', purpose: 'workflow', grantedKinds: ['email'] })
    if (!granted.ok) return
    await consent.revoke(granted.value.id)
    const again = await consent.revoke(granted.value.id)
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.error.code).toBe('CONFLICT')
  })

  it('treats an expired grant as missing and purges it to expired status', async () => {
    const granted = await consent.grant({
      principal: 'ops',
      purpose: 'egress',
      grantedKinds: ['phone'],
      expiresAt: new Date(nowMs() - 1000),
    })
    expect(granted.ok).toBe(true)
    const check = await consent.check('ops', 'egress', ['phone'])
    expect(check.ok && check.value.allowed).toBe(false)

    const purged = await consent.purgeExpired()
    expect(purged.ok && purged.value.expired).toBe(1)
    const listed = await consent.list('ops')
    expect(listed.ok && listed.value[0]?.status).toBe('expired')
  })

  it('keeps purpose-scoped grants from covering a different purpose', async () => {
    await consent.grant({ principal: 'ops', purpose: 'workflow', grantedKinds: ['email'] })
    const other = await consent.check('ops', 'egress', ['email'])
    expect(other.ok && other.value.allowed).toBe(false)

    await consent.grant({ principal: 'svc', purpose: '*', grantedKinds: ['email'] })
    const wildcard = await consent.check('svc', 'any-purpose', ['email'])
    expect(wildcard.ok && wildcard.value.allowed).toBe(true)
  })

  it('rejects invalid grants and checks', async () => {
    const empty = await consent.grant({ principal: 'ops', purpose: 'workflow', grantedKinds: [] })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error.code).toBe('INVALID_INPUT')

    const noPrincipal = await consent.check('', 'workflow', ['email'])
    expect(noPrincipal.ok).toBe(false)
    if (!noPrincipal.ok) expect(noPrincipal.error.code).toBe('INVALID_INPUT')
  })
})

describe('retention and erasure', () => {
  it('seeds eight baseline policies idempotently', async () => {
    const first = await retention.ensureSeeded()
    expect(first.ok && first.value.seeded).toBe(8)
    const second = await retention.ensureSeeded()
    expect(second.ok && second.value.seeded).toBe(0)
    const listed = await retention.list()
    expect(listed.ok && listed.value).toHaveLength(8)
  })

  it('dry-run counts without deleting, then sweeps with subject guards', async () => {
    await retention.ensureSeeded()
    const old = new Date(nowMs() - 400 * DAY)
    const recent = new Date(nowMs())
    repos.seed.putData('telemetry', { id: 't1', createdAt: old })
    repos.seed.putData('telemetry', { id: 't2', createdAt: old })
    repos.seed.putData('telemetry', { id: 't3', createdAt: recent })
    repos.seed.putData('archival_memory', { id: 'm1', createdAt: old, retentionClass: 'permanent' })
    repos.seed.putData('archival_memory', { id: 'm2', createdAt: old, retentionClass: 'standard' })
    repos.seed.putData('dead_letter', { id: 'd1', createdAt: old, status: 'resolved' })
    repos.seed.putData('dead_letter', { id: 'd2', createdAt: old, status: 'pending' })
    repos.seed.putData('audit', { id: 'a1', createdAt: old })

    const dry = await retention.sweep(true)
    expect(dry.ok).toBe(true)
    if (dry.ok) {
      const telemetry = dry.value.find((row) => row.subject === 'telemetry')
      expect(telemetry?.deleted).toBe(2)
      const audit = dry.value.find((row) => row.subject === 'audit')
      expect(audit?.deleted).toBe(0)
      expect(audit?.dryRun).toBe(true)
    }

    const real = await retention.sweep(false)
    expect(real.ok).toBe(true)
    if (real.ok) {
      expect(real.value.find((row) => row.subject === 'telemetry')?.deleted).toBe(2)
      expect(real.value.find((row) => row.subject === 'archival_memory')?.deleted).toBe(1)
      expect(real.value.find((row) => row.subject === 'dead_letter')?.deleted).toBe(1)
      const audit = real.value.find((row) => row.subject === 'audit')
      expect(audit?.deleted).toBe(0)
      expect(audit?.note).toContain('hash-chained')
    }
    await expect(repos.retentionData.countBefore('telemetry', recent)).resolves.toBe(0)
  })

  it('erases a principal across scan rows, consents and memories', async () => {
    await consent.grant({ principal: 'alice@example.com', purpose: 'workflow', grantedKinds: ['email'] })
    repos.seed.putData('pii_scan', { id: 's1', createdAt: new Date(nowMs()), subjectRef: 'alice@example.com' })
    repos.seed.putData('pii_scan', { id: 's2', createdAt: new Date(nowMs()), subjectRef: 'someone-else' })
    repos.seed.putData('archival_memory', {
      id: 'm1',
      createdAt: new Date(nowMs()),
      content: 'profile for alice@example.com',
    })

    const erased = await retention.eraseAll('alice@example.com')
    expect(erased.ok && erased.value).toMatchObject({
      scanRecordsDeleted: 1,
      consentsRevoked: 1,
      memoriesDeleted: 1,
      erased: 3,
    })
    const check = await consent.check('alice@example.com', 'workflow', ['email'])
    expect(check.ok && check.value.allowed).toBe(false)
  })

  it('rejects an empty erasure principal', async () => {
    const erased = await retention.eraseAll('   ')
    expect(erased.ok).toBe(false)
    if (!erased.ok) expect(erased.error.code).toBe('INVALID_INPUT')
  })
})

describe('field crypto', () => {
  it('round-trips a field and fails on a wrong context or tampering', () => {
    const envelope = encryptField('top secret', 'field:a')
    expect(envelope.startsWith('fc1.')).toBe(true)
    const good = decryptField(envelope, 'field:a')
    expect(good.ok && good.value).toBe('top secret')

    const wrong = decryptField(envelope, 'field:b')
    expect(wrong.ok).toBe(false)
    if (!wrong.ok) expect(wrong.error.code).toBe('ENVELOPE_DECRYPT_FAILED')

    const parts = envelope.slice(4).split('.')
    const original = parts[1] ?? ''
    parts[1] = `${original.startsWith('A') ? 'B' : 'A'}${original.slice(1)}`
    const tampered = decryptField(`fc1.${parts.join('.')}`, 'field:a')
    expect(tampered.ok).toBe(false)
  })

  it('re-binds an envelope to a new AAD context', () => {
    const envelope = encryptField('value', 'store:old')
    const rotated = rotateContext(envelope, 'store:old', 'store:new')
    expect(rotated.ok).toBe(true)
    if (rotated.ok) {
      expect(decryptField(rotated.value, 'store:new').ok).toBe(true)
      expect(decryptField(rotated.value, 'store:old').ok).toBe(false)
    }
  })

  it('round-trips a record and refuses swapped per-field envelopes', () => {
    const encrypted = encryptRecord({ a: 'one', b: 'two' }, 'record')
    expect(encrypted.a).not.toBe('one')
    const decrypted = decryptRecord(encrypted, 'record')
    expect(decrypted.ok && decrypted.value).toEqual({ a: 'one', b: 'two' })

    const swapped = decryptRecord({ a: encrypted.b ?? '', b: encrypted.a ?? '' }, 'record')
    expect(swapped.ok).toBe(false)
    if (!swapped.ok) expect(swapped.error.code).toBe('ENVELOPE_DECRYPT_FAILED')
  })

  it('passes its self-test and exposes a key fingerprint', async () => {
    const result = await fieldCrypto.selfTest()
    expect(result.ok).toBe(true)
    expect(result.ok && result.value.keyFingerprint).toMatch(/^[0-9a-f]{16}$/)
    expect(fieldMasterKeyFingerprint()).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('policy engine', () => {
  it('matches globs with a single wildcard character', () => {
    expect(matchGlob('pii.*', 'pii.email')).toBe(true)
    expect(matchGlob('*@evil.test', 'a@evil.test')).toBe(true)
    expect(matchGlob('tool:http.*', 'tool:http.fetch')).toBe(true)
    expect(matchGlob('tool:http.*', 'tool:exec.run')).toBe(false)
    expect(matchGlob('exact', 'exact')).toBe(true)
    expect(matchGlob('exact', 'other')).toBe(false)
  })

  it('applies first-match-wins, entity-kind conditions and context conditions', async () => {
    await ensurePoliciesSeeded()
    const ssn = await policyEngine.evaluate({
      principal: 'agent', resource: 'pii.*', action: 'egress', entityKinds: ['ssn'],
    })
    expect(ssn.ok && ssn.value.effect).toBe('block')

    const email = await policyEngine.evaluate({
      principal: 'agent', resource: 'pii.*', action: 'egress', entityKinds: ['email'],
    })
    expect(email.ok && email.value.effect).toBe('redact')

    const allowed = await policyEngine.evaluate({
      principal: 'human', resource: 'vault:free', action: 'read',
    })
    expect(allowed.ok && allowed.value.effect).toBe('allow')

    await policyEngine.upsert({
      name: 'tenant gate', effect: 'block', principal: 'human',
      resourcePattern: '*', actionPattern: 'read', conditions: { workspaceId: 'w1' }, priority: 2,
    })
    const wrongTenant = await policyEngine.evaluate({
      principal: 'human', resource: 'any', action: 'read', context: { workspaceId: 'w2' },
    })
    expect(wrongTenant.ok && wrongTenant.value.effect).toBe('allow')
    const rightTenant = await policyEngine.evaluate({
      principal: 'human', resource: 'any', action: 'read', context: { workspaceId: 'w1' },
    })
    expect(rightTenant.ok && rightTenant.value.effect).toBe('block')
  })

  it('fails closed on a policy row with an invalid effect', async () => {
    await repos.privacyPolicies.create({
      name: 'corrupt', description: '', effect: 'nonsense', principal: 'broken',
      resourcePattern: 'x', actionPattern: 'y', entityKindsJson: '[]', conditionsJson: '{}', priority: 1,
    })
    const decision = await policyEngine.evaluate({ principal: 'broken', resource: 'x', action: 'y' })
    expect(decision.ok && decision.value.effect).toBe('block')
    expect(decision.ok && decision.value.reason).toContain('failing closed')
  })
})

describe('privacy guard', () => {
  it('withholds detected spans on a blocked tool output', async () => {
    await ensurePoliciesSeeded()
    await policyEngine.upsert({
      name: 'block ssn read', effect: 'block', principal: 'agent',
      resourcePattern: 'pii.*', actionPattern: 'read', entityKinds: ['ssn'], priority: 1,
    })
    const result = await scanToolOutput('some-tool', 'SSN: 123-45-6789')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.safeOutput).toContain('[withheld by privacy policy]')
      expect(result.value.safeOutput).not.toContain('123-45-6789')
      expect(result.value.tier).toBe(3)
    }
  })

  it('fails closed with PRIVACY_POLICY_BLOCKED on sensitive egress', async () => {
    await ensurePoliciesSeeded()
    const result = await scanEgress('dest', 'record SSN 123-45-6789')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('PRIVACY_POLICY_BLOCKED')
  })

  it('gates high-severity egress on live consent and passes after a grant', async () => {
    await ensurePoliciesSeeded()
    await policyEngine.upsert({
      name: 'ask api key egress', effect: 'ask', principal: 'agent',
      resourcePattern: 'pii.*', actionPattern: 'egress', entityKinds: ['api_key'], priority: 5,
    })
    const payload = 'key=sk-abcdefghijklmnopqrstuvwx'
    let result = await scanEgress('dest', payload)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('CONSENT_REQUIRED')

    await consent.grant({ principal: 'agent', purpose: 'egress', grantedKinds: ['api_key'] })
    result = await scanEgress('dest', payload)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.sanitized).not.toContain('sk-abcdefghijklmnopqrstuvwx')
  })

  it('always masks high-severity kinds on memory writes', async () => {
    await ensurePoliciesSeeded()
    const result = await scanMemoryWrite('w1', 'SSN: 123-45-6789 and mail alice@example.com')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.safeContent).not.toContain('123-45-6789')
      expect(result.value.safeContent).not.toContain('alice@example.com')
    }
  })

  it('redacts sensitive key names and detected values in structured results', async () => {
    await ensurePoliciesSeeded()
    const result = await scanComposioResult('action', {
      password: 'hunter2',
      note: 'reach alice@example.com for details',
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.redacted.password).toBe('[redacted:password]')
      expect(String(result.value.redacted.note)).not.toContain('alice@example.com')
    }
  })

  it('records a scan for each funnel call without raw finding values', async () => {
    await ensurePoliciesSeeded()
    await scanToolOutput('tool', 'contact alice@example.com')
    const rows = await repos.scanLedger.list()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.subject).toBe('tool_output')
    expect(rows[0]?.findingsJson).not.toContain('alice@example.com')
    expect(rows[0]?.findingsJson).toContain('"masked"')
  })

  it('never persists PII that appears in the context around a finding', async () => {
    await ensurePoliciesSeeded()
    await scanToolOutput('tool', 'contact alice@example.com regarding SSN 123-45-6789')
    const rows = await repos.scanLedger.list()
    const findingsJson = rows[0]?.findingsJson ?? ''
    expect(findingsJson).not.toContain('alice@example.com')
    expect(findingsJson).not.toContain('123-45-6789')
  })
})

describe('key rotation', () => {
  it('exposes a stable key id and re-binds envelopes in a flat record', () => {
    expect(currentKeyId()).toMatch(/^kr_[0-9a-f]{8}$/)
    const envelope = encryptField('value', 'ctx:old')
    const result = rotateEnvelopesInRecord(
      { secret: envelope, plain: 'keep' },
      'ctx:old',
      'ctx:new',
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.plain).toBe('keep')
      expect(decryptField(result.value.secret ?? '', 'ctx:new').ok).toBe(true)
      expect(decryptField(result.value.secret ?? '', 'ctx:old').ok).toBe(false)
    }
  })

  it('rotates connection metadata envelopes and re-seals vault entries', async () => {
    const envelope = encryptField('meta-value', 'store:old')
    repos.seed.putConnection('c1', JSON.stringify({ nested: { secret: envelope } }))
    repos.seed.putVaultEntry('k1', 'secret-one')
    repos.seed.putVaultEntry('k2', 'secret-two')

    const fields = await rotateFieldEnvelopes('store:old', 'store:new')
    expect(fields.ok && fields.value.rotated).toBe(1)

    const vault = await rotateVaultEnvelopes()
    expect(vault.ok && vault.value.rotated).toBe(2)
    expect(vault.ok && vault.value.failed).toHaveLength(0)
  })
})

describe('threat model', () => {
  it('computes coverage and exposes catalog lookups', () => {
    const surface = threatSurface()
    expect(surface.totalThreats).toBe(21)
    expect(surface.coverageRatio).toBeGreaterThan(0)
    expect(surface.byCategory.data_exfiltration).toBeGreaterThan(0)
    expect(Array.isArray(surface.residualRisks)).toBe(true)
    expect(controlById('CTRL-CNS-14')?.name).toBe('Consent registry')
    expect(threatById('THREAT-PINJ-01')?.category).toBe('prompt_injection')
    expect(controlById('missing')).toBeNull()
  })
})

describe('bootstrap', () => {
  it('seeds the whole subsystem once and is idempotent', async () => {
    const first = await ensurePrivacySeeded()
    expect(first.ok && first.value.seeded).toBe(true)
    const second = await ensurePrivacySeeded()
    expect(second.ok && second.value.seeded).toBe(false)
    const grants = await consent.list('ops')
    expect(grants.ok && grants.value).toHaveLength(2)
  })
})
