/**
 * Keychain loader migration: a legacy seal record ({secret} only) gains a
 * sealed ML-DSA-65 sibling on load, the Ed25519 secret field is rewritten
 * verbatim, and the migrated identity dual-signs. safeStorage is mocked
 * with a reversible fake — the point under test is the record migration
 * and identity wiring, not DPAPI.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`mock-sealed:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^mock-sealed:/, '')
  },
  app: { getPath: () => tmpdir() }
}))

import { loadAuditSigningKeyFrom } from './keychain'
import { AUDIT_PQ_SIGNATURE } from './identity'
import { pqStatus } from '../security/postQuantum'

const describePq = pqStatus().enabled ? describe : describe.skip

describePq('audit keychain post-quantum migration', () => {
  it('seals an ML-DSA-65 sibling into a legacy record and dual-signs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'si-keychain-pq-'))
    const file = join(root, 'audit-seal-key.json')
    const legacySecretField = `enc:${Buffer.from('mock-sealed:0123456789abcdef0123456789abcdef', 'utf8').toString('base64')}`
    writeFileSync(file, JSON.stringify({ secret: legacySecretField }), 'utf8')

    const identity = await loadAuditSigningKeyFrom(root)
    expect(identity.pqPublicKey).toBeTruthy()
    expect(AUDIT_PQ_SIGNATURE.test(identity.sign('evidence'))).toBe(true)

    const migrated = JSON.parse(readFileSync(file, 'utf8')) as { secret: string; pqPrivateKey?: string }
    expect(migrated.secret).toBe(legacySecretField)
    expect(migrated.pqPrivateKey).toMatch(/^enc:/)

    /* Second load reuses the migrated PQ key — no silent rotation. */
    const again = await loadAuditSigningKeyFrom(root)
    expect(again.pqPublicKey).toBe(identity.pqPublicKey)
    expect(again.publicKey).toBe(identity.publicKey)
  })
})
