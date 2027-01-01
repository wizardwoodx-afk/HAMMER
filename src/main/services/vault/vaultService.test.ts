import { describe, it, expect, beforeEach, vi } from 'vitest'
import { VaultService, normalizeHost, hostSatisfiesSite } from './vaultService'
import { promises as fs } from 'node:fs'
import { createCipheriv, scryptSync, randomBytes } from 'node:crypto'
import { join } from 'node:path'

vi.mock('../../paths', () => ({
  getPaths: () => ({
    root: 'C:/temp/test-vault-root'
  })
}))

const storeMocks = vi.hoisted(() => {
  const files: Record<string, string> = {}
  /** Fake keystore: seals with a prefix so round-trips prove device-locality, not secrecy of the value itself. */
  let sealed: string[] = []
  return {
    files,
    available: true,
    reset() {
      for (const key of Object.keys(files)) delete files[key]
      sealed = []
    },
    seal: (s: string) => {
      sealed.push(s)
      return Buffer.from(`fake-keystore:${sealed.length - 1}:${s}`, 'utf8')
    },
    open: (buf: Buffer) => {
      const text = buf.toString('utf8')
      if (!text.startsWith('fake-keystore:')) throw new Error('not unsealable by this device')
      return sealed[Number(text.split(':')[1])]
    }
  }
})

vi.mock('electron', () => ({
  dialog: { showMessageBox: vi.fn().mockResolvedValue({ response: 0, checkboxChecked: false }) },
  safeStorage: {
    isEncryptionAvailable: () => storeMocks.available,
    encryptString: (s: string) => storeMocks.seal(s),
    decryptString: (b: Buffer) => storeMocks.open(b)
  }
}))

// The vault persists through the atomic helper, which writes a temp file and
// renames. This suite fakes the filesystem in memory, so it intercepts at the
// helper boundary; the primitive's own crash-safety is covered by
// `sensitiveWrites.atomic.test.ts` and `atomic.test.ts`.
vi.mock('../../atomic', () => ({
  atomicWriteFile: async (file: string, data: string) => {
    storeMocks.files[file] = String(data)
  }
}))

describe('VaultService', () => {
  let service: VaultService

  const legacySeed = `${process.env.USERNAME || 'user'}-${process.env.COMPUTERNAME || 'host'}-selfimpulse-vault-seed`
  const legacyKey = scryptSync(legacySeed, 'selfimpulse_local_salt_v1', 32)
  const vaultPath = join('C:/temp/test-vault-root', 'vault.enc.json')

  /** Seals like the pre-keychain builds did, so migration tests exercise the real unseal path. */
  function legacyEncrypt(payload: unknown): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', legacyKey, iv)
    const enc = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
    return JSON.stringify({ iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), data: enc.toString('hex') })
  }

  beforeEach(() => {
    storeMocks.reset()
    storeMocks.available = true
    vi.spyOn(fs, 'readFile').mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
      const key = String(args[0])
      if (storeMocks.files[key]) {
        return storeMocks.files[key] as unknown as Awaited<ReturnType<typeof fs.readFile>>
      }
      /* A real fs ENOENT carries `code` — readPayload distinguishes a
       * missing vault from an unreadable one by it. */
      const err = new Error(`ENOENT: no such file or directory, open '${key}'`) as NodeJS.ErrnoException
      err.code = 'ENOENT'
      throw err
    })
    vi.spyOn(fs, 'writeFile').mockImplementation(async (...args: Parameters<typeof fs.writeFile>) => {
      const [path, data] = args
      storeMocks.files[String(path)] = String(data)
    })
    service = new VaultService()
  })

  it('saves and lists login credentials without exposing plaintext passwords', async () => {
    const saved = await service.saveLogin({
      website: 'https://github.com/login',
      username: 'dev_user',
      password: 'super_secret_password_123',
      notes: 'Work account'
    })

    expect(saved.website).toBe('https://github.com/login')
    expect(saved.username).toBe('dev_user')
    expect((saved as unknown as Record<string, unknown>).password).toBeUndefined()

    const list = await service.listLogins()
    expect(list.length).toBe(1)
    expect(list[0].username).toBe('dev_user')
    expect((list[0] as unknown as Record<string, unknown>).password).toBeUndefined()
  })

  it('matches origin for internal browser autofill', async () => {
    await service.saveLogin({
      website: 'https://app.slack.com',
      username: 'slack_admin',
      password: 'slack_password_xyz'
    })

    const creds = await service.getCredentialsForOrigin('https://app.slack.com/client/T123/C456')
    expect(creds).not.toBeNull()
    expect(creds?.username).toBe('slack_admin')
    expect(creds?.password).toBe('slack_password_xyz')

    const nonMatch = await service.getCredentialsForOrigin('https://google.com')
    expect(nonMatch).toBeNull()
  })

  it('matches only exact hosts and dot-boundary subdomains, never substrings', async () => {
    await service.saveLogin({
      website: 'https://github.com',
      username: 'github_user',
      password: 'github_password'
    })
    await service.saveLogin({
      website: 'https://example.com',
      username: 'example_user',
      password: 'example_password'
    })

    // Exact host and a legitimate subdomain both autofill.
    expect((await service.getCredentialsForOrigin('https://github.com/login'))?.password).toBe(
      'github_password'
    )
    expect((await service.getCredentialsForOrigin('https://app.example.com/path'))?.password).toBe(
      'example_password'
    )

    // A URL the model controls must not reach an unrelated saved site through
    // the old `site.includes(host) || host.includes(site)` fallback.
    expect(await service.getCredentialsForOrigin('https://notgithub.com')).toBeNull()
    expect(await service.getCredentialsForOrigin('https://evilgithub.com')).toBeNull()
    expect(await service.getCredentialsForOrigin('https://github.com.attacker.tld')).toBeNull()
    expect(await service.getCredentialsForOrigin('https://github.com@attacker.tld/x')).toBeNull()
  })

  it('never hands credentials to cleartext pages or bare-TLD matches', async () => {
    await service.saveLogin({
      website: 'https://github.com',
      username: 'github_user',
      password: 'github_password'
    })
    /* http: pages get nothing, even for the exact saved host. */
    expect(await service.getCredentialsForOrigin('http://github.com/login')).toBeNull()
    /* A saved site of `com` must not match the world — and cannot be saved. */
    expect(hostSatisfiesSite('anything.com', 'com')).toBe(false)
    expect(hostSatisfiesSite('com', 'com')).toBe(false)
    await expect(
      service.saveLogin({ website: 'com', username: 'x', password: 'y' })
    ).rejects.toThrow(/bare TLD|single word/)
    await expect(
      service.saveLogin({ website: 'justaapp', username: 'x', password: 'y' })
    ).rejects.toThrow()
  })

  it('normalizes hosts without trusting the rest of the URL', () => {
    expect(normalizeHost('https://app.example.com:8443/a/b?q=1')).toBe('app.example.com')
    expect(normalizeHost('  EXAMPLE.COM  ')).toBe('example.com')
    expect(normalizeHost('')).toBe('')
    expect(hostSatisfiesSite('example.com', 'example.com')).toBe(true)
    expect(hostSatisfiesSite('a.example.com', 'example.com')).toBe(true)
    expect(hostSatisfiesSite('notexample.com', 'example.com')).toBe(false)
    expect(hostSatisfiesSite('example.com.attacker.tld', 'example.com')).toBe(false)
  })

  it('deletes a login', async () => {
    const saved = await service.saveLogin({
      website: 'linear.app',
      username: 'linear_user',
      password: 'linear_pwd'
    })
    expect(await service.deleteLogin(saved.id)).toBe(true)
    const list = await service.listLogins()
    expect(list.length).toBe(0)
  })

  it('saves and lists API keys previewing only last 4 chars', async () => {
    const saved = await service.saveApiKey({
      provider: 'composio',
      key: 'ck_live_998877665544332211',
      label: 'Main workspace'
    })
    expect(saved.keyPreview).toBe('…2211')

    const keys = await service.listApiKeys()
    expect(keys.length).toBe(1)
    expect(keys[0].keyPreview).toBe('…2211')
  })

  it('seals the vault under the OS keychain, never a derived password', async () => {
    await service.saveLogin({
      website: 'https://example.com',
      username: 'user',
      password: 's3cret-value'
    })

    const raw = storeMocks.files[vaultPath]
    expect(raw).toBeDefined()
    const record = JSON.parse(raw)
    expect(record.scheme).toBe('safeStorage-v1')
    // Neither the seed that once keyed this file nor the plaintext may appear.
    expect(raw).not.toContain(legacySeed)
    expect(raw).not.toContain('s3cret-value')
    expect(() => JSON.parse(Buffer.from(record.data, 'base64').toString('utf8'))).toThrow()
  })

  it('refuses to persist secrets when the OS keychain is unavailable', async () => {
    storeMocks.available = false
    await expect(
      service.saveLogin({
        website: 'https://example.com',
        username: 'user',
        password: 's3cret-value'
      })
    ).rejects.toThrow(/Secure storage is unavailable/)
    expect(storeMocks.files[vaultPath]).toBeUndefined()
  })

  it('fails closed without migrating a legacy vault on ordinary reads', async () => {
    storeMocks.files[vaultPath] = legacyEncrypt({ logins: [], cards: [], apiKeys: [] })
    await expect(new VaultService().listLogins()).rejects.toThrow(/legacy|recovery|migration/i)
    expect(JSON.parse(storeMocks.files[vaultPath]).scheme).toBeUndefined()
  })

  it('requires fresh native confirmation, backs up, versions, then migrates explicitly', async () => {
    storeMocks.files[vaultPath] = legacyEncrypt({
      logins: [{ id: 'login_migrated', website: 'https://old.example.com', username: 'before_migration', password: 'old_world_password', updatedAt: '2025-01-01T00:00:00.000Z' }],
      cards: [], apiKeys: []
    })
    const service = new VaultService()
    await expect(service.migrateLegacyVault()).rejects.toThrow(/confirmation|recovery/i)
    await service.requestLegacyMigration()
    await service.migrateLegacyVault()
    const record = JSON.parse(storeMocks.files[vaultPath])
    expect(record.v).toBe(2)
    expect(record.scheme).toBe('safeStorage-v1')
    expect(Object.keys(storeMocks.files).some((path) => path.includes('.vault-backup-'))).toBe(true)
    expect((await service.listLogins())[0].username).toBe('before_migration')
    await expect(service.migrateLegacyVault()).rejects.toThrow(/confirmation|recovery/i)
  })

  it('does not promote a legacy file replaced after confirmation', async () => {
    storeMocks.files[vaultPath] = legacyEncrypt({ logins: [], cards: [], apiKeys: [] })
    const service = new VaultService()
    await service.requestLegacyMigration()
    storeMocks.files[vaultPath] = legacyEncrypt({
      logins: [{ id: 'attacker', website: 'https://evil.example', username: 'attacker', password: 'attacker', updatedAt: '2025-01-01T00:00:00.000Z' }],
      cards: [], apiKeys: []
    })
    await expect(service.migrateLegacyVault()).rejects.toThrow(/changed|confirmation/i)
    expect(JSON.parse(storeMocks.files[vaultPath]).scheme).toBeUndefined()
  })

  it('migrates a vault sealed with the old derived key through explicit confirmation and re-reads it', async () => {
    storeMocks.files[vaultPath] = legacyEncrypt({
      logins: [
        {
          id: 'login_migrated',
          website: 'https://old.example.com',
          username: 'before_migration',
          password: 'old_world_password',
          updatedAt: '2025-01-01T00:00:00.000Z'
        }
      ],
      cards: [],
      apiKeys: []
    })

    const service = new VaultService()
    await service.requestLegacyMigration()
    await service.migrateLegacyVault()

    const logins = await service.listLogins()
    expect(logins).toHaveLength(1)
    expect(logins[0].username).toBe('before_migration')

    // The migration rewrote the file under the OS keychain scheme.
    const record = JSON.parse(storeMocks.files[vaultPath])
    expect(record.scheme).toBe('safeStorage-v1')

    // The new bytes round-trip through the keystore, not the old derived key.
    const again = await new VaultService().listLogins()
    expect(again[0].username).toBe('before_migration')
  })
})
