import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const mocks = vi.hoisted(() => {
  const paths = { root: '' }
  const safeStorage = {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((value: string) => Buffer.from(`sealed:${value}`, 'utf8')),
    decryptString: vi.fn((buffer: Buffer) => buffer.toString('utf8').replace(/^sealed:/, ''))
  }
  return { paths, safeStorage }
})

vi.mock('electron', () => ({
  safeStorage: mocks.safeStorage,
  shell: { openExternal: vi.fn(() => Promise.resolve()) }
}))
vi.mock('../paths', () => ({
  getPaths: () => ({ root: mocks.paths.root })
}))

import { ImpulseSecureAuthManager } from './betterAuth'

function resetSafeStorage(): void {
  mocks.safeStorage.isEncryptionAvailable.mockReset().mockReturnValue(true)
  mocks.safeStorage.encryptString
    .mockReset()
    .mockImplementation((value: string) => Buffer.from(`sealed:${value}`, 'utf8'))
  mocks.safeStorage.decryptString
    .mockReset()
    .mockImplementation((buffer: Buffer) => buffer.toString('utf8').replace(/^sealed:/, ''))
}

async function writeConfig(config: unknown): Promise<void> {
  await fs.mkdir(mocks.paths.root, { recursive: true })
  await fs.writeFile(join(mocks.paths.root, 'auth_config.json'), JSON.stringify(config), 'utf8')
}

async function readRawConfig(): Promise<string> {
  return fs.readFile(join(mocks.paths.root, 'auth_config.json'), 'utf8').catch(() => '')
}

async function readRawSessions(): Promise<string> {
  return fs.readFile(join(mocks.paths.root, 'auth_sessions.json'), 'utf8').catch(() => '')
}

beforeEach(async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'selfimpulse-better-auth-'))
  mocks.paths.root = root
  resetSafeStorage()
})

afterEach(async () => {
  await fs.rm(mocks.paths.root, { recursive: true, force: true })
})

describe('betterAuth secret storage (fail-closed)', () => {
  it('round-trips through safeStorage', async () => {
    const manager = new ImpulseSecureAuthManager()
    const sealed = manager._testEncrypt('oauth-secret')
    expect(Buffer.from(sealed, 'base64').toString('utf8')).toContain('sealed:oauth-secret')
    expect(manager._testDecrypt(sealed)).toBe('oauth-secret')
    expect(mocks.safeStorage.encryptString).toHaveBeenCalledWith('oauth-secret')
    expect(mocks.safeStorage.decryptString).toHaveBeenCalled()
  })

  it('refuses to encrypt when the keychain is unavailable', async () => {
    mocks.safeStorage.isEncryptionAvailable.mockReturnValue(false)
    const manager = new ImpulseSecureAuthManager()
    expect(() => manager._testEncrypt('oauth-secret')).toThrow(/secure storage is unavailable/i)
  })

  it('refuses to decrypt when the keychain is unavailable', async () => {
    mocks.safeStorage.isEncryptionAvailable.mockReturnValue(false)
    const manager = new ImpulseSecureAuthManager()
    expect(() => manager._testDecrypt(Buffer.from('legacy').toString('base64'))).toThrow(
      /secure storage is unavailable/i
    )
  })

  it('surfaces an error when encryption fails, without persisting plaintext', async () => {
    mocks.safeStorage.encryptString.mockImplementation(() => {
      throw new Error('keychain denied')
    })
    const manager = new ImpulseSecureAuthManager()
    expect(() => manager._testEncrypt('oauth-secret')).toThrow(/secure storage failed to encrypt/i)

    // persist() must fail closed as well: no plaintext/base64 fallback on disk.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ login: 'octocat', email: 'o@example.com', avatar_url: '' }), {
        status: 200
      })
    )
    try {
      await expect(
        manager.connect({ providerId: 'github', manualToken: 'ghp_secret_token' })
      ).rejects.toThrow(/secure storage failed to encrypt/i)
      expect(await readRawSessions()).not.toContain('ghp_secret_token')
      expect(await readRawSessions()).not.toContain(Buffer.from('ghp_secret_token').toString('base64'))
      expect(await readRawConfig()).not.toContain('ghp_secret_token')
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('surfaces an error when decryption fails, without falling back to base64 plaintext', async () => {
    mocks.safeStorage.decryptString.mockImplementation(() => {
      throw new Error('invalid sealed value')
    })
    const manager = new ImpulseSecureAuthManager()
    expect(() => manager._testDecrypt(Buffer.from('not-sealed').toString('base64'))).toThrow(
      /secure storage failed to decrypt/i
    )
  })

  it('drops undecryptable stored secrets on load and never re-persists them as plaintext', async () => {
    // A pre-fix legacy plaintext entry: base64 of the raw secret, no safeStorage envelope.
    const legacy = Buffer.from('legacy-client-secret', 'utf8').toString('base64')
    await writeConfig({
      clientIds: { github: 'cid-123' },
      encryptedSecrets: { github: legacy }
    })
    mocks.safeStorage.decryptString.mockImplementation(() => {
      throw new Error('invalid sealed value')
    })

    const manager = new ImpulseSecureAuthManager()
    await manager.getStatus()

    expect(manager._testClientSecret('github')).toBeUndefined()
    // persist() path: disconnect triggers a rewrite; the dropped secret must not reappear.
    await manager.disconnect('github')
    const raw = await readRawConfig()
    expect(raw).not.toContain('legacy-client-secret')
    expect(raw).not.toContain(legacy)
  })

  it('drops undecryptable session tokens so getDecryptedToken returns null, not plaintext', async () => {
    const legacy = Buffer.from('legacy-session-token', 'utf8').toString('base64')
    await fs.mkdir(mocks.paths.root, { recursive: true })
    await fs.writeFile(
      join(mocks.paths.root, 'auth_sessions.json'),
      JSON.stringify([
        {
          providerId: 'github',
          username: 'octocat',
          email: 'o@example.com',
          encryptedToken: legacy,
          lastAuthenticated: new Date().toISOString()
        }
      ]),
      'utf8'
    )
    mocks.safeStorage.decryptString.mockImplementation(() => {
      throw new Error('invalid sealed value')
    })

    const manager = new ImpulseSecureAuthManager()
    await expect(manager.getDecryptedToken('github')).resolves.toBeNull()
  })
})
