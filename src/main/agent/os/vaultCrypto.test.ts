/**
 * Vault key resilience: an unreadable sealed key (torn write, or the OS
 * safeStorage key rotated/lost after a hard kill) must quarantine +
 * regenerate instead of bricking startup.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VaultKeyManager } from './vaultCrypto'

describe('VaultKeyManager sealed-key recovery', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'si-vaultkey-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('round-trips a freshly minted key across manager instances', () => {
    const first = new VaultKeyManager().getOrCreateVaultKey(dir, 'personal')
    expect(first).toHaveLength(32)
    const second = new VaultKeyManager().getOrCreateVaultKey(dir, 'personal')
    expect(second.equals(first)).toBe(true)
  })

  it('quarantines a corrupt sealed file and mints a replacement instead of throwing', () => {
    const keyFile = join(dir, '.vault.key.sealed')
    writeFileSync(keyFile, 'this is not a sealed key at all', 'utf8')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const key = new VaultKeyManager().getOrCreateVaultKey(dir, 'personal')
    expect(key).toHaveLength(32)

    const siblings = readdirSync(dir)
    expect(siblings.some((n) => n.startsWith('.vault.key.sealed.broken-'))).toBe(true)
    expect(existsSync(keyFile)).toBe(true)
    // The replacement is stable on the next read.
    const again = new VaultKeyManager().getOrCreateVaultKey(dir, 'personal')
    expect(again.equals(key)).toBe(true)
  })

  it('recovers when safeStorage cannot decrypt the sealed blob', () => {
    const keyFile = join(dir, '.vault.key.sealed')
    // A blob sealed under a *different* safeStorage key: decryption either
    // throws (no Electron here) or yields garbage of the wrong length.
    writeFileSync(
      keyFile,
      JSON.stringify({
        mode: 'safeStorage',
        data: Buffer.from('v10-not-really-a-dpapi-blob').toString('base64')
      }),
      'utf8'
    )
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const key = new VaultKeyManager().getOrCreateVaultKey(dir, 'work')
    expect(key).toHaveLength(32)
    expect(readFileSync(keyFile, 'utf8')).not.toContain('not-really-a-dpapi-blob')
  })
})
