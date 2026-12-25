import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ConnectorTokenVault,
  createOsKeychainSealer,
  createPassphraseSealer,
  tokenKindForAuthScheme,
  type ConnectorRefreshFn,
  type ConnectorTokenInput,
  type ConnectorVaultSealer
} from './connectorVault'
import {
  ConnectorAuthError,
  ConnectorTokenMissingError,
  ConnectorVaultCorruptError,
  ConnectorVaultLockedError
} from './connectorCatalog/errors'
import { CredentialProxy } from './credentialProxy'

const PASSPHRASE = 'vault-pass-2026'

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'si-connector-vault-'))
}

function vaultFile(root: string): string {
  return join(root, 'connector-vault', 'tokens.enc.json')
}

function record(overrides: Partial<ConnectorTokenInput> = {}): ConnectorTokenInput {
  return {
    connectorId: 'slack',
    accountId: 'default',
    kind: 'oauth-access',
    accessToken: 'xoxb-super-secret-token',
    expiresAt: 0,
    scopes: ['chat:write'],
    ...overrides
  }
}

async function openVault(root: string, sealer: ConnectorVaultSealer = createPassphraseSealer(PASSPHRASE, { scrypt: { N: 1024 } })): Promise<ConnectorTokenVault> {
  const vault = new ConnectorTokenVault({ sealer, rootDir: root })
  await vault.unlock()
  return vault
}

describe('connector token vault', () => {
  it('roundtrips a record and exposes only secret-free views', async () => {
    const root = tempRoot()
    const vault = await openVault(root)
    const view = await vault.put(record())

    expect(view).toMatchObject({ connectorId: 'slack', accountId: 'default', kind: 'oauth-access', hasAccessToken: true, hasRefreshToken: false })
    expect(view).not.toHaveProperty('accessToken')
    expect(view).not.toHaveProperty('refreshToken')
    expect(vault.get('slack', 'default').accessToken).toBe('xoxb-super-secret-token')
    expect(vault.has('slack')).toBe(true)
    expect(vault.listViews('slack')).toEqual([view])
    expect(vault.listViews('github')).toEqual([])
  })

  it('never writes token material or metadata in clear to disk', async () => {
    const root = tempRoot()
    const vault = await openVault(root)
    await vault.put(record({ refreshToken: 'refresh-super-secret', scopes: ['chat:write', 'users:read'] }))
    const raw = readFileSync(vaultFile(root), 'utf8')
    expect(raw).not.toContain('xoxb-super-secret-token')
    expect(raw).not.toContain('refresh-super-secret')
    expect(raw).not.toContain('chat:write')
    expect(raw).not.toContain('slack::default')
    const parsed = JSON.parse(raw) as { version: number; sealer: string; records: Record<string, string> }
    expect(parsed.version).toBe(1)
    expect(parsed.sealer).toBe('passphrase-scrypt-aes256gcm-v1')
    expect(Object.keys(parsed.records)).toHaveLength(1)
  })

  it('persists across instances: a fresh vault is locked until unlocked', async () => {
    const root = tempRoot()
    const first = await openVault(root)
    await first.put(record())
    first.lock()

    const second = new ConnectorTokenVault({ sealer: createPassphraseSealer(PASSPHRASE, { scrypt: { N: 1024 } }), rootDir: root })
    expect(second.isUnlocked).toBe(false)
    expect(second.status()).toMatchObject({ initialized: true, unlocked: false, records: 0 })
    expect(() => second.get('slack', 'default')).toThrow(ConnectorVaultLockedError)
    await second.unlock()
    expect(second.get('slack', 'default').accessToken).toBe('xoxb-super-secret-token')
  })

  it('refuses to open with the wrong passphrase', async () => {
    const root = tempRoot()
    const first = await openVault(root)
    await first.put(record())
    first.lock()

    const wrong = new ConnectorTokenVault({ sealer: createPassphraseSealer('not-the-passphrase', { scrypt: { N: 1024 } }), rootDir: root })
    await expect(wrong.unlock()).rejects.toBeInstanceOf(ConnectorVaultCorruptError)
    expect(wrong.isUnlocked).toBe(false)
  })

  it('refuses a vault sealed by a different sealer', async () => {
    const root = tempRoot()
    const first = await openVault(root)
    await first.put(record())
    first.lock()

    const other = new ConnectorTokenVault({ sealer: createOsKeychainSealer(), rootDir: root })
    await expect(other.unlock()).rejects.toThrow(/sealed with/)
  })

  it('seals and reopens through the OS keychain sealer', async () => {
    const root = tempRoot()
    const first = await openVault(root, createOsKeychainSealer())
    await first.put(record({ connectorId: 'discord', accessToken: 'bot-super-secret' }))
    first.lock()

    const raw = readFileSync(vaultFile(root), 'utf8')
    expect(raw).not.toContain('bot-super-secret')
    expect(raw).not.toContain('discord::default')

    const second = new ConnectorTokenVault({ sealer: createOsKeychainSealer(), rootDir: root })
    await second.unlock()
    expect(second.get('discord').accessToken).toBe('bot-super-secret')
  })

  it('binds keychain-sealed records to their slot too', async () => {
    const root = tempRoot()
    const first = await openVault(root, createOsKeychainSealer())
    await first.put(record({ connectorId: 'slack' }))
    await first.put(record({ connectorId: 'github', accessToken: 'gh-secret' }))
    first.lock()

    const file = JSON.parse(readFileSync(vaultFile(root), 'utf8')) as { records: Record<string, string> }
    const entries = Object.entries(file.records)
    file.records[entries[0]![0]] = entries[1]![1]
    file.records[entries[1]![0]] = entries[0]![1]
    writeFileSync(vaultFile(root), JSON.stringify(file), 'utf8')

    const second = new ConnectorTokenVault({ sealer: createOsKeychainSealer(), rootDir: root })
    await expect(second.unlock()).rejects.toBeInstanceOf(ConnectorVaultCorruptError)
  })

  it('binds a sealed record to its slot: moving it to another connector fails', async () => {
    const root = tempRoot()
    const vault = await openVault(root)
    await vault.put(record({ connectorId: 'slack' }))
    await vault.put(record({ connectorId: 'github', accessToken: 'gh-secret' }))
    vault.lock()

    const file = JSON.parse(readFileSync(vaultFile(root), 'utf8')) as { records: Record<string, string> }
    const entries = Object.entries(file.records)
    expect(entries).toHaveLength(2)
    file.records[entries[0]![0]] = entries[1]![1]
    file.records[entries[1]![0]] = entries[0]![1]
    writeFileSync(vaultFile(root), JSON.stringify(file), 'utf8')

    const reopened = new ConnectorTokenVault({ sealer: createPassphraseSealer(PASSPHRASE, { scrypt: { N: 1024 } }), rootDir: root })
    await expect(reopened.unlock()).rejects.toBeInstanceOf(ConnectorVaultCorruptError)
  })

  it('leaves a corrupt vault file untouched and reports a typed error', async () => {
    const root = tempRoot()
    const first = await openVault(root)
    await first.put(record())
    first.lock()
    writeFileSync(vaultFile(root), 'not-json', 'utf8')

    const reopened = new ConnectorTokenVault({ sealer: createPassphraseSealer(PASSPHRASE, { scrypt: { N: 1024 } }), rootDir: root })
    await expect(reopened.unlock()).rejects.toBeInstanceOf(ConnectorVaultCorruptError)
    expect(readFileSync(vaultFile(root), 'utf8')).toBe('not-json')
  })

  it('deletes a record and reports whether anything was removed', async () => {
    const root = tempRoot()
    const vault = await openVault(root)
    await vault.put(record())
    await expect(vault.delete('slack')).resolves.toBe(true)
    await expect(vault.delete('slack')).resolves.toBe(false)
    expect(() => vault.get('slack')).toThrow(ConnectorTokenMissingError)
    expect(vault.listViews()).toEqual([])
    await expect(vault.delete('slack', 'bad::account')).rejects.toThrow(/without/)
  })

  it('serializes concurrent mutations so neither write is lost', async () => {
    const root = tempRoot()
    const vault = await openVault(root)
    await Promise.all([
      vault.put(record({ connectorId: 'slack', accessToken: 'slack-token' })),
      vault.put(record({ connectorId: 'github', accessToken: 'github-token' })),
      vault.put(record({ connectorId: 'zoom', accessToken: 'zoom-token' }))
    ])
    vault.lock()
    const reopened = await openVault(root)
    expect(reopened.listViews().map((view) => view.connectorId).sort()).toEqual(['github', 'slack', 'zoom'])
  })

  it('keeps memory truthful when a persist fails (no half-applied put)', async () => {
    const root = tempRoot()
    const base = createPassphraseSealer(PASSPHRASE, { scrypt: { N: 1024 } })
    let failNext = false
    const flaky: ConnectorVaultSealer = {
      id: base.id,
      seal: async (plaintext, aad) => {
        if (failNext) {
          failNext = false
          throw new Error('disk full')
        }
        return base.seal(plaintext, aad)
      },
      unseal: base.unseal
    }
    const vault = await openVault(root, flaky)
    await vault.put(record({ connectorId: 'slack' }))
    failNext = true
    await expect(vault.put(record({ connectorId: 'github', accessToken: 'gh' }))).rejects.toThrow('disk full')
    expect(vault.listViews().map((view) => view.connectorId)).toEqual(['slack'])
  })
})

describe('token lifecycle', () => {
  it('knows when a token needs a refresh (grace window, never-expiring)', () => {
    let now = 1_000_000
    const vault = new ConnectorTokenVault({ sealer: createPassphraseSealer(PASSPHRASE, { scrypt: { N: 1024 } }), rootDir: tempRoot(), now: () => now })
    const never = { expiresAt: 0 }
    const soon = { expiresAt: now + 30_000 }
    const later = { expiresAt: now + 10 * 60_000 }
    expect(vault.needsRefresh(never)).toBe(false)
    expect(vault.needsRefresh(soon)).toBe(true)
    expect(vault.needsRefresh(later)).toBe(false)
    now += 10 * 60_000
    expect(vault.needsRefresh(later)).toBe(true)
  })

  it('single-flights concurrent refreshes for one slot and persists the result', async () => {
    const root = tempRoot()
    const vault = await openVault(root)
    await vault.put(record({ accessToken: 'stale', expiresAt: 1 }))

    let refreshCalls = 0
    let release!: (value: ConnectorTokenInput) => void
    const gate = new Promise<ConnectorTokenInput>((resolve) => {
      release = resolve
    })
    const refreshFn: ConnectorRefreshFn = async () => {
      refreshCalls += 1
      return gate
    }

    const one = vault.validAccessToken('slack', 'default', refreshFn)
    const two = vault.validAccessToken('slack', 'default', refreshFn)
    expect(refreshCalls).toBe(1)
    release({ ...record(), accessToken: 'fresh', expiresAt: Date.now() + 3600_000 })
    await expect(one).resolves.toBe('fresh')
    await expect(two).resolves.toBe('fresh')
    expect(refreshCalls).toBe(1)
    expect(vault.get('slack').accessToken).toBe('fresh')

    vault.lock()
    const reopened = await openVault(root)
    expect(reopened.get('slack').accessToken).toBe('fresh')
  })

  it('refuses an expired token when no refresh hook is available', async () => {
    const vault = await openVault(tempRoot())
    await vault.put(record({ expiresAt: 1 }))
    await expect(vault.validAccessToken('slack')).rejects.toBeInstanceOf(ConnectorAuthError)
  })

  it('returns a live token without invoking the refresh hook', async () => {
    const vault = await openVault(tempRoot())
    await vault.put(record({ expiresAt: Date.now() + 3600_000 }))
    let called = false
    const token = await vault.validAccessToken('slack', 'default', async () => {
      called = true
      return record()
    })
    expect(token).toBe('xoxb-super-secret-token')
    expect(called).toBe(false)
  })
})

describe('lock semantics', () => {
  it('drops records and stays usable after unlock again', async () => {
    const root = tempRoot()
    const sealer = createPassphraseSealer(PASSPHRASE, { scrypt: { N: 1024 } })
    const vault = await openVault(root, sealer)
    await vault.put(record())
    expect(vault.lock()).toMatchObject({ unlocked: false, records: 0 })
    expect(() => vault.listViews()).toThrow(ConnectorVaultLockedError)
    await vault.unlock()
    expect(vault.get('slack').accessToken).toBe('xoxb-super-secret-token')
  })

  it('a lock during unlock wins over the load', async () => {
    const root = tempRoot()
    const first = await openVault(root)
    await first.put(record())
    first.lock()

    const base = createPassphraseSealer(PASSPHRASE, { scrypt: { N: 1024 } })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const slow: ConnectorVaultSealer = {
      id: base.id,
      seal: base.seal,
      unseal: async (sealed, aad) => {
        await gate
        return base.unseal(sealed, aad)
      }
    }
    const vault = new ConnectorTokenVault({ sealer: slow, rootDir: root })
    const opening = vault.unlock()
    vault.lock()
    release()
    await expect(opening).rejects.toBeInstanceOf(ConnectorVaultLockedError)
    expect(vault.isUnlocked).toBe(false)
  })
})

describe('credential proxy bridge', () => {
  it('registers the vault token under a ref and hands out only the placeholder', async () => {
    const vault = await openVault(tempRoot())
    await vault.put(record())
    const proxy = new CredentialProxy()
    const view = vault.registerWithCredentialProxy(
      proxy,
      { connectorId: 'slack' },
      { ref: 'slack-main', principalId: 'agent-1', allowedHosts: ['slack.com'] }
    )
    expect(view.ref).toBe('slack-main')
    expect(JSON.stringify(view)).not.toContain('xoxb-super-secret-token')
    expect(proxy.placeholder('slack-main')).toBe('cred://slack-main')
    const headers = proxy.inject('agent-1', 'slack-main', {})
    expect(headers.authorization).toBe('Bearer xoxb-super-secret-token')
    await expect(proxy.assertFetchAllowed('agent-1', 'slack-main', 'https://slack.com/api/chat.postMessage')).resolves.toBeInstanceOf(URL)
  })

  it('refuses to register a credential for a slot that does not exist', async () => {
    const vault = await openVault(tempRoot())
    expect(() =>
      vault.registerWithCredentialProxy(new CredentialProxy(), { connectorId: 'nope' }, { ref: 'r', principalId: 'p' })
    ).toThrow(ConnectorTokenMissingError)
  })
})

describe('marketplace scheme bridge', () => {
  it('classifies marketplace auth schemes into storable token kinds', () => {
    expect(tokenKindForAuthScheme('OAUTH2')).toBe('oauth-access')
    expect(tokenKindForAuthScheme('oauth1')).toBe('oauth-access')
    expect(tokenKindForAuthScheme('API_KEY')).toBe('api-key')
    expect(tokenKindForAuthScheme('BOT_TOKEN')).toBe('bot-token')
    expect(tokenKindForAuthScheme('BASIC_AUTH')).toBe('basic')
    expect(tokenKindForAuthScheme('ACCESS_TOKEN')).toBe('personal-access-token')
    expect(tokenKindForAuthScheme('BEARER_TOKEN')).toBe('personal-access-token')
    expect(tokenKindForAuthScheme('AWS_IAM')).toBeNull()
    expect(tokenKindForAuthScheme('NONE')).toBeNull()
    expect(tokenKindForAuthScheme('')).toBeNull()
  })
})
