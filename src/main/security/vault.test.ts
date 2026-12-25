/**
 * SelfImpulse — vault tests.
 *
 * The credential vault under its AES-256-GCM file backend and the injected
 * safeStorage seam: set/get/delete/has/list round-trips, persistence across
 * Vault instances on the same directory, key-name and secret validation,
 * binding of every entry blob to its key name, tamper and wrong-device-key
 * responses (STORAGE_CORRUPT, never silent null), index corruption, and the
 * `status()` surface for both backends.
 *
 * The one rule that overrides everything: plaintext secrets must never be
 * observable outside `get` — not in `list()`, not in any file under the
 * vault directory.
 */

import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { Vault } from './vault'
import type { DeviceKeyStore, SafeStorageAdapter } from './vault'
import { SelfImpulseError } from '@shared/contracts'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'si-vault-'))
})

afterEach(async () => {
  // Windows can refuse the remove while a just-closed handle is still being
  // released; retry briefly instead of failing an unrelated test.
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

async function expectErrorCode(fn: () => unknown, code: string): Promise<void> {
  let thrown: unknown
  try {
    await fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown).toBeInstanceOf(SelfImpulseError)
  expect((thrown as SelfImpulseError).code).toBe(code)
}

async function makeVault(): Promise<Vault> {
  const vault = new Vault({ dir })
  await vault.init()
  return vault
}

/** Every file's bytes under the vault dir (recursively), for leak scans. */
async function allFilesUnder(root: string): Promise<Array<{ file: string; text: string }>> {
  const out: Array<{ file: string; text: string }> = []
  const walk = async (d: string): Promise<void> => {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) await walk(full)
      else out.push({ file: full, text: (await readFile(full)).toString('latin1') })
    }
  }
  await walk(root)
  return out
}

/**
 * A real (if toy) safeStorage double: an XOR stream cipher. It round-trips
 * bytes — which is all the vault contract asks of the adapter — without
 * being AES. Test doubles live only under tests/.
 */
function xorAdapter(): SafeStorageAdapter {
  return {
    encrypt(plain: Uint8Array): Uint8Array {
      return new Uint8Array(plain.map((b) => b ^ 0x5a))
    },
    decrypt(data: Uint8Array): Uint8Array {
      return new Uint8Array(data.map((b) => b ^ 0x5a))
    }
  }
}

// ---------------------------------------------------------------------------
// Locked-by-default lifecycle
// ---------------------------------------------------------------------------

describe('Vault lifecycle', () => {
  it('rejects every operation before init() with VAULT_LOCKED', async () => {
    const vault = new Vault({ dir })
    expect(vault.status()).toEqual({ unlocked: false, entries: 0, backend: 'aes-gcm-file' })
    await expectErrorCode(() => vault.set('key', 'secret'), 'VAULT_LOCKED')
    await expectErrorCode(() => vault.get('key'), 'VAULT_LOCKED')
    await expectErrorCode(() => vault.delete('key'), 'VAULT_LOCKED')
    await expectErrorCode(() => vault.has('key'), 'VAULT_LOCKED')
    await expectErrorCode(() => vault.list(), 'VAULT_LOCKED')
  })

  it('validates constructor options', async () => {
    await expectErrorCode(() => new Vault({ dir: '' }), 'INVALID_INPUT')
    await expectErrorCode(() => new Vault(null as never), 'INVALID_INPUT')
    await expectErrorCode(
      () => new Vault({ dir, safeStorage: { encrypt: 1 } as unknown as SafeStorageAdapter }),
      'INVALID_INPUT'
    )
    await expectErrorCode(
      () => new Vault({ dir, deviceKeyStore: { read: 1 } as unknown as DeviceKeyStore }),
      'INVALID_INPUT'
    )
  })

  it('init is idempotent and re-derives from disk', async () => {
    const vault = await makeVault()
    await vault.set('provider.anthropic', 'sk-ant-first-value')
    await vault.init() // second call re-loads the same material
    expect(await vault.get('provider.anthropic')).toBe('sk-ant-first-value')
    expect(vault.status().unlocked).toBe(true)
  })

  it('status reports the fallback backend and entry count', async () => {
    const vault = await makeVault()
    expect(vault.status()).toEqual({ unlocked: true, entries: 0, backend: 'aes-gcm-file' })
    await vault.set('alpha', 'a-secret')
    await vault.set('beta', 'b-secret')
    const status = vault.status()
    expect(status.entries).toBe(2)
    expect(status.unlocked).toBe(true)
    await vault.delete('alpha')
    expect(vault.status().entries).toBe(1)
  })

  it('status reports the safeStorage backend when an adapter is injected', async () => {
    const vault = new Vault({ dir, safeStorage: xorAdapter() })
    expect(vault.status()).toEqual({ unlocked: false, entries: 0, backend: 'safeStorage' })
    await vault.init()
    expect(vault.status()).toEqual({ unlocked: true, entries: 0, backend: 'safeStorage' })
  })
})

// ---------------------------------------------------------------------------
// set / get / has / delete / list
// ---------------------------------------------------------------------------

describe('Vault entry round-trips (aes-gcm-file backend)', () => {
  it('returns exactly what was stored', async () => {
    const vault = await makeVault()
    await vault.set('provider.openai', 'sk-proj-abcdef0123456789')
    expect(await vault.get('provider.openai')).toBe('sk-proj-abcdef0123456789')
  })

  it('stores unicode, whitespace and empty secrets faithfully', async () => {
    const vault = await makeVault()
    const values = ['', '  padded  ', 'naïve café — 日本語 🦀', 'a'.repeat(64)]
    for (let i = 0; i < values.length; i++) {
      const key = `case.${i}`
      await vault.set(key, values[i])
      expect(await vault.get(key)).toBe(values[i])
    }
  })

  it('overwrites an existing key with the new value', async () => {
    const vault = await makeVault()
    await vault.set('rotation', 'first-secret')
    await vault.set('rotation', 'second-secret')
    expect(await vault.get('rotation')).toBe('second-secret')
    expect((await vault.list()).filter((e) => e.key === 'rotation')).toHaveLength(1)
  })

  it('get returns null for a key that was never set', async () => {
    const vault = await makeVault()
    await vault.set('known', 'value')
    expect(await vault.get('unknown')).toBeNull()
  })

  it('get tolerates a missing blob behind an index entry (null, not corrupt)', async () => {
    const vault = await makeVault()
    await vault.set('orphaned', 'value')
    const entryFile = path.join(dir, 'entries')
    const files = await readdir(entryFile)
    await rm(path.join(entryFile, files[0]))
    expect(await vault.get('orphaned')).toBeNull()
  })

  it('has() consults the index without touching the blob', async () => {
    const vault = await makeVault()
    await vault.set('present', 'value')
    expect(await vault.has('present')).toBe(true)
    expect(await vault.has('absent')).toBe(false)
    await vault.delete('present')
    expect(await vault.has('present')).toBe(false)
  })

  it('delete returns true only when the key existed', async () => {
    const vault = await makeVault()
    await vault.set('doomed', 'value')
    expect(await vault.delete('doomed')).toBe(true)
    expect(await vault.delete('doomed')).toBe(false)
    expect(await vault.delete('never-existed')).toBe(false)
    expect(await vault.get('doomed')).toBeNull()
    expect(await vault.has('doomed')).toBe(false)
  })

  it('list() returns metadata only, sorted by key, never plaintext', async () => {
    const vault = await makeVault()
    const secrets: Record<string, string> = {
      'zeta.key': 'zeta-secret-value-0123456789',
      'alpha.key': 'alpha-secret-value-0123456789',
      'middle.key': 'middle-secret-value-0123456789'
    }
    for (const [key, secret] of Object.entries(secrets)) {
      await vault.set(key, secret)
    }
    const entries = await vault.list()
    expect(entries.map((e) => e.key)).toEqual(['alpha.key', 'middle.key', 'zeta.key'])
    for (const entry of entries) {
      expect(Object.keys(entry).sort()).toEqual(['key', 'updatedAt'])
      expect(Number.isNaN(Date.parse(entry.updatedAt))).toBe(false)
    }
    // The listing, serialized whole, must not contain any secret material.
    const serialized = JSON.stringify(entries)
    for (const secret of Object.values(secrets)) {
      expect(serialized.includes(secret)).toBe(false)
    }
  })

  it('no plaintext secret appears in any file under the vault directory', async () => {
    const vault = await makeVault()
    const secrets = ['sk-ant-api03-PlaintextCanaryOne', 'PlaintextCanaryTwo-0123456789abcdef']
    await vault.set('canary.one', secrets[0])
    await vault.set('canary.two', secrets[1])
    const files = await allFilesUnder(dir)
    expect(files.length).toBeGreaterThan(0)
    for (const { text } of files) {
      for (const secret of secrets) {
        expect(text.includes(secret)).toBe(false)
      }
    }
  })

  it('updates the updatedAt timestamp on overwrite', async () => {
    const vault = await makeVault()
    await vault.set('ts', 'first')
    const before = (await vault.list()).find((e) => e.key === 'ts')?.updatedAt
    await new Promise((resolve) => setTimeout(resolve, 15))
    await vault.set('ts', 'second')
    const after = (await vault.list()).find((e) => e.key === 'ts')?.updatedAt
    if (after === undefined) throw new Error('entry missing after update')
    expect(after >= (before ?? '')).toBe(true)
    expect(after).not.toBe(before)
  })
})

// ---------------------------------------------------------------------------
// Key and secret validation
// ---------------------------------------------------------------------------

describe('Vault input validation', () => {
  it('accepts filesystem-safe key names from the documented grammar', async () => {
    const vault = await makeVault()
    const keys = ['a', 'A9._-x', 'provider.anthropic.key', 'channel-1.token', 'k'.repeat(128)]
    for (const key of keys) {
      await vault.set(key, 'secret-value')
      expect(await vault.get(key)).toBe('secret-value')
    }
  })

  it('rejects key names outside the grammar (no slashes, no leading dot/symbol)', async () => {
    const vault = await makeVault()
    const badKeys = [
      '',
      '.hidden',
      '-leading-dash',
      '_underscore',
      '../escape',
      'slash/inside',
      'back\\slash',
      'sp ace',
      'k'.repeat(129)
    ]
    for (const key of badKeys) {
      await expectErrorCode(() => vault.set(key, 'secret-value'), 'INVALID_INPUT')
      await expectErrorCode(() => vault.get(key), 'INVALID_INPUT')
      await expectErrorCode(() => vault.delete(key), 'INVALID_INPUT')
      await expectErrorCode(() => vault.has(key), 'INVALID_INPUT')
    }
    expect(await vault.list()).toEqual([])
  })

  it('rejects non-string secrets', async () => {
    const vault = await makeVault()
    await expectErrorCode(() => vault.set('key', 42 as unknown as string), 'INVALID_INPUT')
    await expectErrorCode(() => vault.set('key', null as unknown as string), 'INVALID_INPUT')
    await expectErrorCode(() => vault.set('key', { nested: true } as unknown as string), 'INVALID_INPUT')
  })

  it('rejects secrets above the 1,000,000 character ceiling', async () => {
    const vault = await makeVault()
    await expectErrorCode(() => vault.set('key', 'x'.repeat(1_000_001)), 'INVALID_INPUT')
    // The boundary itself is allowed.
    await vault.set('key', 'x'.repeat(1_000_000))
    expect((await vault.get('key'))?.length).toBe(1_000_000)
  })
})

// ---------------------------------------------------------------------------
// Persistence across Vault instances on the same directory
// ---------------------------------------------------------------------------

describe('Vault persistence', () => {
  it('a fresh Vault over the same dir reads what the first one wrote', async () => {
    const first = await makeVault()
    await first.set('provider.anthropic', 'sk-ant-persisted-secret')
    await first.set('channel.slack', 'xoxb-persisted-secret-01')

    const second = new Vault({ dir })
    await second.init()
    expect(await second.get('provider.anthropic')).toBe('sk-ant-persisted-secret')
    expect(await second.get('channel.slack')).toBe('xoxb-persisted-secret-01')
    expect((await second.list()).map((e) => e.key).sort()).toEqual(['channel.slack', 'provider.anthropic'])
    expect(second.status().entries).toBe(2)
  })

  it('writes from a second instance are visible to a third', async () => {
    const first = await makeVault()
    await first.set('stable', 'kept')

    const second = new Vault({ dir })
    await second.init()
    await second.set('added', 'also-kept')
    await second.delete('stable')

    const third = new Vault({ dir })
    await third.init()
    expect(await third.get('stable')).toBeNull()
    expect(await third.get('added')).toBe('also-kept')
    expect((await third.list()).map((e) => e.key)).toEqual(['added'])
  })

  it('creates the documented on-disk layout', async () => {
    const vault = await makeVault()
    await vault.set('layout', 'value')
    const top = (await readdir(dir)).sort()
    expect(top).toContain('index.json')
    expect(top).toContain('entries')
    expect(top).toContain('device.key')
    expect(top).toContain('device.salt')
    const entries = await readdir(path.join(dir, 'entries'))
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatch(/^[0-9a-f]{64}\.bin$/)
    const index = JSON.parse(await readFile(path.join(dir, 'index.json'), 'utf8')) as {
      version: number
      entries: Record<string, { file: string; createdAt: string; updatedAt: string }>
    }
    expect(index.version).toBe(1)
    expect(index.entries.layout.file).toBe(entries[0])
  })

  it('rejects a device key file with the wrong length', async () => {
    const vault = await makeVault()
    await vault.set('k', 'v')
    await writeFile(path.join(dir, 'device.key'), randomBytes(31))
    const broken = new Vault({ dir })
    await expectErrorCode(() => broken.init(), 'STORAGE_CORRUPT')
  })

  it('keeps device key material out of the vault directory when a protection store is injected', async () => {
    const material = new Map<string, Uint8Array>()
    const deviceKeyStore: DeviceKeyStore = {
      read: async (name) => material.get(name) ?? null,
      write: async (name, value) => {
        material.set(name, new Uint8Array(value))
      }
    }
    const vault = new Vault({ dir, deviceKeyStore })
    await vault.init()
    await vault.set('k', 'v')
    const top = await readdir(dir)
    expect(top).not.toContain('device.key')
    expect(top).not.toContain('device.salt')
    expect([...material.keys()].sort()).toEqual(['device.key', 'device.salt'])
    // A second instance backed by the same store reads what the first wrote.
    const again = new Vault({ dir, deviceKeyStore })
    await again.init()
    expect(await again.get('k')).toBe('v')
  })
})

// ---------------------------------------------------------------------------
// Cryptographic failure modes: wrong key material, tampered blobs, swaps
// ---------------------------------------------------------------------------

describe('Vault decrypt failures', () => {
  it('throws STORAGE_CORRUPT when the device key no longer matches the entries', async () => {
    const vault = await makeVault()
    await vault.set('secret.key', 'the-real-value')

    // "Wrong key": a different 32-byte device key derives a different master.
    await writeFile(path.join(dir, 'device.key'), randomBytes(32))
    const stranger = new Vault({ dir })
    await stranger.init()

    await expectErrorCode(() => stranger.get('secret.key'), 'STORAGE_CORRUPT')
    // The stranger can still read the (empty) listing — corruption is per entry.
    expect(await stranger.list()).toHaveLength(1)
  })

  it('throws STORAGE_CORRUPT when an entry blob is tampered with', async () => {
    const vault = await makeVault()
    await vault.set('tampered', 'plaintext-value')
    const entriesDir = path.join(dir, 'entries')
    const file = path.join(entriesDir, (await readdir(entriesDir))[0])
    const blob = await readFile(file)
    // Flip one byte deep inside the ciphertext region (past the 37-byte header).
    blob[blob.length - 1] ^= 0xff
    await writeFile(file, blob)

    await expectErrorCode(() => vault.get('tampered'), 'STORAGE_CORRUPT')
  })

  it('rejects blobs shorter than their header or with a bad magic/version', async () => {
    const vault = await makeVault()
    await vault.set('short', 'value')
    const entriesDir = path.join(dir, 'entries')
    const name = (await readdir(entriesDir))[0]
    const file = path.join(entriesDir, name)

    await writeFile(file, new Uint8Array(10)) // shorter than the 37-byte header
    await expectErrorCode(() => vault.get('short'), 'STORAGE_CORRUPT')

    // Truncated but header-sized, with a broken magic.
    await writeFile(file, new Uint8Array(40))
    await expectErrorCode(() => vault.get('short'), 'STORAGE_CORRUPT')
  })

  it('binds every entry to its key name: swapped blobs fail to decrypt', async () => {
    const vault = await makeVault()
    await vault.set('key.one', 'value-one')
    await vault.set('key.two', 'value-two')
    const entriesDir = path.join(dir, 'entries')
    const files = (await readdir(entriesDir)).sort()
    const first = path.join(entriesDir, files[0])
    const second = path.join(entriesDir, files[1])
    const a = await readFile(first)
    const b = await readFile(second)
    await writeFile(first, b) // swap the two blobs
    await writeFile(second, a)

    const results = await Promise.allSettled([vault.get('key.one'), vault.get('key.two')])
    expect(results.every((r) => r.status === 'rejected')).toBe(true)
    for (const r of results) {
      if (r.status === 'rejected') {
        expect(r.reason).toBeInstanceOf(SelfImpulseError)
        expect(r.reason.code).toBe('STORAGE_CORRUPT')
        expect(r.reason.message).toContain('bound to a different key')
      }
    }
  })
})

// ---------------------------------------------------------------------------
// Index corruption
// ---------------------------------------------------------------------------

describe('Vault index corruption', () => {
  it('rejects an unparseable index.json at init', async () => {
    const vault = await makeVault()
    await vault.set('k', 'v')
    await writeFile(path.join(dir, 'index.json'), '{ not json', 'utf8')
    const broken = new Vault({ dir })
    await expectErrorCode(() => broken.init(), 'STORAGE_CORRUPT')
  })

  it('rejects an index with an unknown version', async () => {
    const vault = await makeVault()
    await vault.set('k', 'v')
    const index = JSON.parse(await readFile(path.join(dir, 'index.json'), 'utf8')) as object
    await writeFile(path.join(dir, 'index.json'), JSON.stringify({ ...index, version: 99 }), 'utf8')
    const broken = new Vault({ dir })
    await expectErrorCode(() => broken.init(), 'STORAGE_CORRUPT')
  })

  it('rejects an index entry with malformed timestamps', async () => {
    const vault = await makeVault()
    await vault.set('k', 'v')
    const index = JSON.parse(await readFile(path.join(dir, 'index.json'), 'utf8')) as {
      entries: Record<string, unknown>
    }
    index.entries['k'] = { file: 'x.bin', createdAt: 'not-a-date', updatedAt: 'nope' }
    await writeFile(path.join(dir, 'index.json'), JSON.stringify(index), 'utf8')
    const broken = new Vault({ dir })
    await expectErrorCode(() => broken.init(), 'STORAGE_CORRUPT')
  })
})

// ---------------------------------------------------------------------------
// safeStorage backend
// ---------------------------------------------------------------------------

describe('Vault safeStorage backend', () => {
  it('round-trips secrets through the injected adapter', async () => {
    const vault = new Vault({ dir, safeStorage: xorAdapter() })
    await vault.init()
    await vault.set('adapter.key', 'adapter-secret-value')
    expect(await vault.get('adapter.key')).toBe('adapter-secret-value')
    expect(vault.status().backend).toBe('safeStorage')
  })

  it('fails init when the adapter cannot round-trip the canary', async () => {
    const broken: SafeStorageAdapter = {
      encrypt: () => new Uint8Array([1, 2, 3]),
      decrypt: () => new Uint8Array([9, 9]) // canary mismatch
    }
    const vault = new Vault({ dir, safeStorage: broken })
    await expectErrorCode(() => vault.init(), 'INTERNAL')
  })

  it('fails init when the adapter throws on decrypt', async () => {
    const broken: SafeStorageAdapter = {
      encrypt: (p) => p,
      decrypt: () => {
        throw new Error('keychain unavailable')
      }
    }
    const vault = new Vault({ dir, safeStorage: broken })
    await expectErrorCode(() => vault.init(), 'INTERNAL')
  })

  it('fails init when the adapter returns empty ciphertext', async () => {
    const broken: SafeStorageAdapter = {
      encrypt: () => new Uint8Array(0),
      decrypt: () => new Uint8Array(0)
    }
    const vault = new Vault({ dir, safeStorage: broken })
    await expectErrorCode(() => vault.init(), 'INTERNAL')
  })

  it('falls back to STORAGE_CORRUPT when the adapter later fails to decrypt', async () => {
    let mode: 'ok' | 'broken' = 'ok'
    const flaky: SafeStorageAdapter = {
      encrypt: (p) => new Uint8Array(p.map((b) => b ^ 0x33)),
      decrypt: (d) => {
        if (mode === 'broken') throw new Error('keychain locked')
        return new Uint8Array(d.map((b) => b ^ 0x33))
      }
    }
    const vault = new Vault({ dir, safeStorage: flaky })
    await vault.init()
    await vault.set('flaky', 'value')
    mode = 'broken'
    await expectErrorCode(() => vault.get('flaky'), 'STORAGE_CORRUPT')
  })

  it('a safeStorage entry cannot be read by the fallback backend', async () => {
    const adapterVault = new Vault({ dir, safeStorage: xorAdapter() })
    await adapterVault.init()
    await adapterVault.set('cross.backend', 'value')

    const fallbackVault = new Vault({ dir })
    await fallbackVault.init()
    await expectErrorCode(() => fallbackVault.get('cross.backend'), 'STORAGE_CORRUPT')
  })

  it('a fallback entry cannot be read through a safeStorage adapter', async () => {
    const fallbackVault = await makeVault()
    await fallbackVault.set('cross.other', 'value')

    const adapterVault = new Vault({ dir, safeStorage: xorAdapter() })
    await adapterVault.init()
    await expectErrorCode(() => adapterVault.get('cross.other'), 'STORAGE_CORRUPT')
  })
})

// ---------------------------------------------------------------------------
// Concurrency of independent operations
// ---------------------------------------------------------------------------

describe('Vault concurrent writes', () => {
  it('serializes many sets under the advisory lock without losing entries', async () => {
    const vault = await makeVault()
    const keys = Array.from({ length: 12 }, (_, i) => `parallel.${i}`)
    await Promise.all(keys.map((key, i) => vault.set(key, `value-${i}`)))

    const listed = (await vault.list()).map((e) => e.key).sort()
    expect(listed).toEqual([...keys].sort())
    for (let i = 0; i < keys.length; i++) {
      expect(await vault.get(keys[i])).toBe(`value-${i}`)
    }
  })
})
