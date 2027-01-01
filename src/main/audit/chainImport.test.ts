import { describe, expect, it } from 'vitest'
import {
  AUDIT_ZERO_HASH,
  buildAuditChain,
  importAuditChain,
  verifyAuditChain
} from './chain'
import {
  auditVerifierFromPublicKey,
  testAuditIdentityFromPassphrase
} from './identity'
import type { AuditEntry } from '@shared/audit'

const IDENTITY = testAuditIdentityFromPassphrase('chain-import-fixture')
const OTHER_IDENTITY = testAuditIdentityFromPassphrase('a different machine')

function fixtureEntries(): AuditEntry[] {
  return [
    { kind: 'approval', ts: '2026-02-01T09:00:00.000Z', data: { id: 'a1', settledBy: 'human' } },
    { kind: 'trace', ts: '2026-02-01T09:00:01.000Z', data: { step: { kind: 'tool' } } },
    { kind: 'runtime', ts: '2026-02-01T09:00:02.000Z', data: { action: 'kill.engaged' } }
  ]
}

describe('importAuditChain', () => {
  it('round-trips a signed export back into its entries', () => {
    const entries = fixtureEntries()
    const lines = buildAuditChain(entries, IDENTITY)
    const imported = importAuditChain(lines, IDENTITY)
    expect(imported.report).toEqual({ ok: true, entries: 3 })
    expect(imported.entries).toEqual(entries)
  })

  it('accepts the trailing newline and blank lines a file reader hands over', () => {
    const lines = buildAuditChain(fixtureEntries(), IDENTITY)
    const withBlanks = ['', ...lines, '']
    expect(importAuditChain(withBlanks, IDENTITY).entries).toHaveLength(3)
  })

  it('imports an empty record as zero entries', () => {
    const imported = importAuditChain(buildAuditChain([], IDENTITY), IDENTITY)
    expect(imported.report).toEqual({ ok: true, entries: 0 })
    expect(imported.entries).toEqual([])
  })

  it('pinpoints a modified line and returns no entries at all', () => {
    const lines = buildAuditChain(fixtureEntries(), IDENTITY)
    const tampered = JSON.parse(lines[1]) as Record<string, unknown>
    ;(tampered.entry as Record<string, unknown>).ts = '1999-01-01T00:00:00.000Z'
    lines[1] = JSON.stringify(tampered)

    const imported = importAuditChain(lines, IDENTITY)
    expect(imported.report.ok).toBe(false)
    expect(imported.report.line).toBe(2)
    expect(imported.report.brokenAtIndex).toBe(1)
    expect(imported.entries).toEqual([])
  })

  it('pinpoints a deleted line with the expected and found previous hash', () => {
    const lines = buildAuditChain(fixtureEntries(), IDENTITY)
    lines.splice(1, 1)

    const imported = importAuditChain(lines, IDENTITY)
    expect(imported.report.ok).toBe(false)
    expect(imported.report.line).toBe(2)
    expect(imported.report.brokenAtIndex).toBe(1)
    expect(imported.report.expectedPrev).toMatch(/^[0-9a-f]{64}$/)
    expect(imported.report.foundPrev).toMatch(/^[0-9a-f]{64}$/)
    expect(imported.report.expectedPrev).not.toBe(imported.report.foundPrev)
    expect(imported.entries).toEqual([])
  })

  it('rejects an export signed by another key', () => {
    const lines = buildAuditChain(fixtureEntries(), OTHER_IDENTITY)
    const imported = importAuditChain(lines, IDENTITY)
    expect(imported.report.ok).toBe(false)
    expect(imported.report.line).toBeNull()
    expect(imported.report.reason).toContain('signature')
    expect(imported.entries).toEqual([])
  })

  it('verifies with the public key alone', () => {
    const lines = buildAuditChain(fixtureEntries(), IDENTITY)
    const verifier = auditVerifierFromPublicKey(IDENTITY.publicKey)
    expect(importAuditChain(lines, verifier).entries).toEqual(fixtureEntries())
  })

  it('refuses an entry line whose payload is not a well-formed audit entry', () => {
    /* A structurally valid, correctly signed chain around a bogus entry: the
     * chain check passes, the entry contract is what fails. */
    const bogus = { kind: 'not-a-kind', ts: 'x', data: {} } as unknown as AuditEntry
    const lines = buildAuditChain([bogus], IDENTITY)
    expect(verifyAuditChain(lines, IDENTITY).ok).toBe(true)
    const imported = importAuditChain(lines, IDENTITY)
    expect(imported.report.ok).toBe(false)
    expect(imported.report.line).toBe(1)
    expect(imported.report.reason).toContain('well-formed audit entry')
    expect(imported.entries).toEqual([])
  })
})

describe('the export chain root', () => {
  it('starts from the zero hash', () => {
    const lines = buildAuditChain(fixtureEntries(), IDENTITY)
    expect(JSON.parse(lines[0]).prev).toBe(AUDIT_ZERO_HASH)
  })
})
