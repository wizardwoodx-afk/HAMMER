/**
 * Secured Memory contract: password policy, scrypt+AES-256-GCM roundtrip,
 * secret-free views, lock/unlock semantics, corrupt-file refusal (never a
 * silent overwrite), and credential routing from user text — including
 * that a locked vault stores nothing yet still reports the pattern so the
 * caller strips it from plain memory. Tmp-dir backed; no profile touched.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  SecureMemoryCorruptError,
  SecureMemoryLockedError,
  SecureMemoryService
} from './secureMemory'
import { extractCandidates, stripCredentialSpans } from './memoryEngine/extractor'

/* One gate for one vault write: while it is set, the next atomic write stays in
   flight until the test releases it, which is the window lock() must win. */
const atomicGate = vi.hoisted(() => ({ current: null as Promise<void> | null }))

vi.mock('../atomic', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../atomic')>()
  return {
    ...actual,
    atomicWriteFile: async (file: string, value: string | Uint8Array, options?: { mode?: number }) => {
      const gate = atomicGate.current
      if (gate) {
        atomicGate.current = null
        await gate
      }
      return actual.atomicWriteFile(file, value, options)
    }
  }
})

const GOOD_PASSWORD = 'vault1234'

function makeService(): { service: SecureMemoryService; dir: string; vaultFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'si-secure-memory-'))
  return {
    service: new SecureMemoryService(dir),
    dir,
    vaultFile: join(dir, 'secure-memory', 'vault.enc.json')
  }
}

describe('password policy', () => {
  it('rejects short, letters-only, and digits-only passwords with actionable errors', async () => {
    const { service } = makeService()
    await expect(service.init('abc123')).rejects.toThrow(/at least 8 characters/)
    await expect(service.init('abcdefgh')).rejects.toThrow(/at least one digit/)
    await expect(service.init('12345678')).rejects.toThrow(/at least one letter/)
    expect(service.status()).toEqual({ initialized: false, locked: true })
  })

  it('accepts a password with a letter and a digit at 8+ characters', async () => {
    const { service } = makeService()
    await expect(service.init(GOOD_PASSWORD)).resolves.toEqual({ initialized: true, locked: false })
  })
})

describe('vault roundtrip', () => {
  it('adds and lists entries without ever exposing the secret', async () => {
    const { service, vaultFile } = makeService()
    await service.init(GOOD_PASSWORD)

    const view = await service.add({
      label: 'Gmail',
      username: 'teammate@example.com',
      secret: 'Secret123',
      notes: 'main inbox'
    })
    expect(view).toMatchObject({
      label: 'Gmail',
      username: 'teammate@example.com',
      notes: 'main inbox',
      hasSecret: true
    })
    expect(view).not.toHaveProperty('secret')

    const listed = await service.list()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: view.id, label: 'Gmail', hasSecret: true })
    expect(listed[0]).not.toHaveProperty('secret')

    // On disk there is only ciphertext: neither secret nor username in clear.
    const raw = readFileSync(vaultFile, 'utf8')
    expect(raw).not.toContain('Secret123')
    expect(raw).not.toContain('teammate@example.com')
    const parsed = JSON.parse(raw) as { version: number; kdf: { N: number; r: number; p: number } }
    expect(parsed.version).toBe(1)
    expect(parsed.kdf).toMatchObject({ N: 32768, r: 8, p: 1 })
  })

  it('persists across instances: a fresh service is locked until unlocked', async () => {
    const { service, dir } = makeService()
    await service.init(GOOD_PASSWORD)
    await service.add({ label: 'GitHub', secret: 'GhSecret9' })

    const reopened = new SecureMemoryService(dir)
    expect(reopened.status()).toEqual({ initialized: true, locked: true })
    await expect(reopened.list()).rejects.toBeInstanceOf(SecureMemoryLockedError)

    await reopened.unlock(GOOD_PASSWORD)
    const listed = await reopened.list()
    expect(listed).toHaveLength(1)
    expect(listed[0]!.label).toBe('GitHub')
  })
})

describe('lock and unlock', () => {
  it('lock clears the key and entry cache', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    await service.add({ label: 'Gmail', secret: 'Secret123' })

    expect(service.lock()).toEqual({ initialized: true, locked: true })
    await expect(service.list()).rejects.toThrow(/locked/)
    await expect(service.add({ label: 'X', secret: 'Y1234567' })).rejects.toBeInstanceOf(
      SecureMemoryLockedError
    )
  })

  it('rejects a wrong password at unlock and accepts the right one after', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    service.lock()

    await expect(service.unlock('wrong1234')).rejects.toThrow(/Incorrect password/)
    expect(service.status().locked).toBe(true)

    await expect(service.unlock(GOOD_PASSWORD)).resolves.toEqual({ initialized: true, locked: false })
  })

  it('refuses to re-init over an existing vault instead of overwriting it', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    await service.add({ label: 'Gmail', secret: 'Secret123' })
    service.lock()
    await expect(service.init('another123')).rejects.toThrow(/already initialized/)
    // The original vault still opens with the original password.
    await service.unlock(GOOD_PASSWORD)
    expect(await service.list()).toHaveLength(1)
  })
})

describe('update and remove', () => {
  it('updates fields including the secret, and clears cleared fields', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    const view = await service.add({ label: 'Gmail', username: 'old@example.com', secret: 'OldSecret1' })

    const updated = await service.update({ id: view.id, label: 'Google', secret: 'NewSecret2', username: '' })
    expect(updated.label).toBe('Google')
    expect(updated.username).toBeUndefined()
    expect(updated).not.toHaveProperty('secret')
    expect(updated.updatedAt >= view.createdAt).toBe(true)

    await expect(service.update({ id: 'sec_missing', label: 'Nope' })).rejects.toThrow(/No Secured Memory entry/)
  })

  it('removes an entry once and reports missing ids afterwards', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    const view = await service.add({ label: 'Gmail', secret: 'Secret123' })

    await expect(service.remove(view.id)).resolves.toEqual({ deleted: true })
    expect(await service.list()).toHaveLength(0)
    await expect(service.remove(view.id)).resolves.toEqual({ deleted: false })
  })
})

describe('concurrent mutations', () => {
  /* REGRESSION: add/update/remove were read-modify-write with no queue, so two
     saves from two windows (or a double-clicked save) both read the same list
     and the later write silently dropped the earlier entry. */
  it('keeps both entries when two saves overlap', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    await Promise.all([
      service.add({ label: 'Gmail', secret: 'Secret123' }),
      service.add({ label: 'GitHub', secret: 'GhSecret9' })
    ])
    const listed = await service.list()
    expect(listed.map((entry) => entry.label).sort()).toEqual(['GitHub', 'Gmail'])
  })

  /* REGRESSION: lock() cleared the key and cache, but an in-flight mutation
     could finish afterwards and set the entry cache again, leaving secrets in
     memory inside a vault that reports itself locked. */
  it('a lock during an in-flight save is not undone by it', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    let release!: () => void
    atomicGate.current = new Promise<void>((resolve) => {
      release = resolve
    })

    const pending = service.add({ label: 'Gmail', secret: 'Secret123' })
    /* Let the mutation reach the gated write, then lock while it is in flight. */
    await new Promise((resolve) => setTimeout(resolve, 0))

    service.lock()
    release()

    await expect(pending).rejects.toBeInstanceOf(SecureMemoryLockedError)
    expect(service.status()).toMatchObject({ locked: true })
    // The entry cache stayed empty: nothing repopulated the locked vault.
    expect((service as unknown as { entries: unknown[] }).entries).toHaveLength(0)
  })
})

describe('corrupt vault file', () => {
  it('unlock refuses with a cannot-be-opened error and leaves the file untouched', async () => {
    const { service, vaultFile } = makeService()
    await service.init(GOOD_PASSWORD)
    service.lock()

    writeFileSync(vaultFile, 'this is not a vault at all', 'utf8')
    const before = readFileSync(vaultFile, 'utf8')

    await expect(service.unlock(GOOD_PASSWORD)).rejects.toBeInstanceOf(SecureMemoryCorruptError)
    await expect(service.unlock(GOOD_PASSWORD)).rejects.toThrow(/cannot be opened/)
    // init must not silently overwrite it either.
    await expect(service.init('fresh1234')).rejects.toBeInstanceOf(SecureMemoryCorruptError)
    expect(readFileSync(vaultFile, 'utf8')).toBe(before)
  })
})

describe('credential routing from user text', () => {
  const STATEMENT =
    'My Gmail password is Hunter2pass and my email is teammate@example.com, please remember it'

  it('stores the credential when the vault is unlocked, labelled and with its username', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)

    await expect(service.maybeStoreCredentialsFromUserText(STATEMENT)).resolves.toBe(true)
    const listed = await service.list()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ label: 'Gmail', username: 'teammate@example.com', hasSecret: true })
    expect(listed[0]).not.toHaveProperty('secret')
  })

  it('stores nothing when locked but still reports the pattern for stripping', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    service.lock()

    await expect(service.maybeStoreCredentialsFromUserText(STATEMENT)).resolves.toBe(true)

    await service.unlock(GOOD_PASSWORD)
    expect(await service.list()).toHaveLength(0)
  })

  it('reports found (for stripping) but stores nothing before initialization', async () => {
    const { service } = makeService()
    await expect(service.maybeStoreCredentialsFromUserText(STATEMENT)).resolves.toBe(true)
    expect(service.status().initialized).toBe(false)
  })

  it('does not store a bare password assignment with no identifier nearby', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    await expect(service.maybeStoreCredentialsFromUserText('password is abc12345')).resolves.toBe(true)
    expect(await service.list()).toHaveLength(0)
  })

  it('reports false when no credential pattern is present', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    await expect(service.maybeStoreCredentialsFromUserText('I prefer dark themes')).resolves.toBe(false)
    expect(await service.list()).toHaveLength(0)
  })

  it('does not duplicate the same credential stated twice', async () => {
    const { service } = makeService()
    await service.init(GOOD_PASSWORD)
    await service.maybeStoreCredentialsFromUserText(STATEMENT)
    await service.maybeStoreCredentialsFromUserText(STATEMENT)
    expect(await service.list()).toHaveLength(1)
  })
})

describe('stripCredentialSpans', () => {
  it('removes password assignments', () => {
    const stripped = stripCredentialSpans('My Gmail password is Hunter2pass')
    expect(stripped).not.toContain('Hunter2pass')
    expect(stripped).toContain('[credential redacted]')
    expect(stripCredentialSpans('pwd: abc12345 please')).not.toContain('abc12345')
  })

  it('removes email/password pairs', () => {
    const stripped = stripCredentialSpans('login teammate@example.com:Hunter2pass today')
    expect(stripped).not.toContain('Hunter2pass')
    expect(stripped).toContain('[credential redacted]')
  })

  it('keeps plain facts credential-free at the extraction entry point', () => {
    const candidates = extractCandidates(
      'Remember that my Gmail password is Hunter2pass and I prefer concise answers',
      { sourceKind: 'user-message' }
    )
    expect(candidates.length).toBeGreaterThan(0)
    for (const candidate of candidates) {
      expect(candidate.text).not.toContain('Hunter2pass')
      expect(candidate.quote).not.toContain('Hunter2pass')
    }
    // The rendered fact and its provenance quote both carry only the redaction.
    expect(JSON.stringify(candidates)).toContain('[credential redacted]')
  })
})

describe('recentlyUnlocked (kill-release proof freshness)', () => {
  it('is false when locked, true right after unlock/init, false again after lock', async () => {
    const { service } = makeService()
    expect(service.recentlyUnlocked()).toBe(false)
    await service.init(GOOD_PASSWORD)
    expect(service.recentlyUnlocked()).toBe(true)
    expect(service.recentlyUnlocked(0)).toBe(false)
    service.lock()
    expect(service.recentlyUnlocked()).toBe(false)
    await service.unlock(GOOD_PASSWORD)
    expect(service.recentlyUnlocked()).toBe(true)
  })
})
