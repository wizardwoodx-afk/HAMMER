import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isSelfImpulseError } from '@shared/sovereign'
import { utf8 } from './bytes'
import { deriveDomainKek, DOMAINS, KeyManager, parseKid } from './hierarchy'
import { parseShare } from './ssss'

const dirs: string[] = []
function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-cipher-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const keychain = {
  encrypt: (plain: Uint8Array) => new Uint8Array(plain.map((b) => b ^ 0x5a)),
  decrypt: (data: Uint8Array) => new Uint8Array(data.map((b) => b ^ 0x5a))
}

const AAD = utf8('test-aad')

async function catches(promise: Promise<unknown>, code: string): Promise<boolean> {
  try {
    await promise
    return false
  } catch (err) {
    return isSelfImpulseError(err) && err.code === code
  }
}

describe('deriveDomainKek', () => {
  it('is deterministic and domain-separated', () => {
    const master = new Uint8Array(32).fill(7)
    const a = deriveDomainKek(master, 'workspace')
    const b = deriveDomainKek(master, 'workspace')
    const c = deriveDomainKek(master, 'vault')
    expect(Buffer.from(a).toString('hex')).toBe(Buffer.from(b).toString('hex'))
    expect(Buffer.from(a).toString('hex')).not.toBe(Buffer.from(c).toString('hex'))
    for (const domain of DOMAINS) expect(deriveDomainKek(master, domain).length).toBe(32)
  })
})

describe('parseKid', () => {
  it('parses domain/scope/version', () => {
    expect(parseKid('workspace/transcripts-v3/2')).toEqual({ domain: 'workspace', scope: 'transcripts-v3', version: 2 })
  })

  it('rejects malformed or unknown kids', () => {
    expect(() => parseKid('workspace/x')).toThrow()
    expect(() => parseKid('nope/x/1')).toThrow()
    expect(() => parseKid('workspace/x/0')).toThrow()
  })
})

describe('KeyManager', () => {
  it('refuses to operate before init', async () => {
    const km = new KeyManager({ dir: freshDir() })
    expect(await catches(km.init(false), 'CIPHERCORE_STATE')).toBe(true)
  })

  it('creates a master, seals and opens an envelope', async () => {
    const km = new KeyManager({ dir: freshDir(), keychain })
    const result = await km.init(true)
    expect(result.source).toBe('fresh')
    expect(km.status().unlocked).toBe(true)

    const sealed = await km.seal('workspace', 'transcripts', utf8('hello sovereign'), AAD)
    expect(sealed.kid).toBe('workspace/transcripts/1')
    const opened = await km.open(sealed, AAD)
    expect(new TextDecoder().decode(opened)).toBe('hello sovereign')
  })

  it('refuses to open with the wrong AAD', async () => {
    const km = new KeyManager({ dir: freshDir(), keychain })
    await km.init(true)
    const sealed = await km.seal('workspace', 'transcripts', utf8('secret'), AAD)
    expect(await catches(km.open(sealed, utf8('other-aad')), 'CIPHERCORE_AUTH')).toBe(true)
  })

  it('locks (zeroing keys) and unlocks again via the keychain factor', async () => {
    const dir = freshDir()
    const km = new KeyManager({ dir, keychain })
    await km.init(true)
    const sealed = await km.seal('vault', 'secrets', utf8('v'), AAD)
    km.lock()
    expect(km.status().unlocked).toBe(false)
    expect(await catches(km.open(sealed, AAD), 'CIPHERCORE_LOCKED')).toBe(true)

    const reopened = new KeyManager({ dir, keychain })
    const result = await reopened.init(false)
    expect(result.source).toBe('keychain')
    expect(new TextDecoder().decode(await reopened.open(sealed, AAD))).toBe('v')
  })

  it('rotates a DEK while keeping the old version readable', async () => {
    const km = new KeyManager({ dir: freshDir(), keychain })
    await km.init(true)
    const oldEnvelope = await km.seal('workspace', 'artifacts', utf8('old'), AAD)
    const newKid = await km.rotateDek('workspace', 'artifacts')
    expect(newKid).toBe('workspace/artifacts/2')
    const newEnvelope = await km.seal('workspace', 'artifacts', utf8('new'), AAD)
    expect(newEnvelope.kid).toBe(newKid)
    expect(new TextDecoder().decode(await km.open(oldEnvelope, AAD))).toBe('old')
    expect(new TextDecoder().decode(await km.open(newEnvelope, AAD))).toBe('new')
    expect(km.status().keyRing.workspace).toBe(2)
  })

  it('bumps the AAD version to invalidate previously sealed envelopes', async () => {
    const km = new KeyManager({ dir: freshDir(), keychain })
    await km.init(true)
    const sealed = await km.seal('workspace', 'perm', utf8('before'), AAD)
    expect(new TextDecoder().decode(await km.open(sealed, AAD))).toBe('before')
    const next = await km.bumpAadVersion('workspace', 'perm')
    expect(next).toBe(2)
    expect(await catches(km.open(sealed, AAD), 'CIPHERCORE_AUTH')).toBe(true)
    const fresh = await km.seal('workspace', 'perm', utf8('after'), AAD)
    expect(fresh.aadVersion).toBe(2)
    expect(new TextDecoder().decode(await km.open(fresh, AAD))).toBe('after')
  })

  it('crypto-shreds a scope: destroyed keys make envelopes unreadable', async () => {
    const km = new KeyManager({ dir: freshDir(), keychain })
    await km.init(true)
    const sealed = await km.seal('vault', 'erasure', utf8('gdpr'), AAD)
    const destroyed = await km.destroyScope('vault', 'erasure')
    expect(destroyed).toBe(1)
    expect(km.hasScope('vault', 'erasure')).toBe(false)
    expect(await catches(km.open(sealed, AAD), 'CIPHERCORE_AUTH')).toBe(true)
  })

  it('unlocks with a passphrase factor and rejects a wrong one', async () => {
    const dir = freshDir()
    const passphrase = 'quartz juror fosters auburn beacon quietly'
    const km = new KeyManager({ dir })
    await km.init(true, passphrase)
    const sealed = await km.seal('workspace', 'pw', utf8('guarded'), AAD)
    km.lock()

    const wrong = new KeyManager({ dir })
    await wrong.init(false).catch(() => undefined)
    expect(await catches(wrong.unlockWithPassphrase('not the passphrase'), 'CIPHERCORE_AUTH')).toBe(true)

    const right = new KeyManager({ dir })
    await right.init(false).catch(() => undefined)
    const result = await right.unlockWithPassphrase(passphrase)
    expect(result.source).toBe('passphrase')
    expect(new TextDecoder().decode(await right.open(sealed, AAD))).toBe('guarded')
  })

  it('unlocks with any two of the three recovery shares', async () => {
    const dir = freshDir()
    const km = new KeyManager({ dir, keychain })
    await km.init(true)
    const sealed = await km.seal('workspace', 'recovery', utf8('find me'), AAD)
    const kit = await km.mintRecoveryKit()
    expect(kit.shares).toHaveLength(3)

    const km2 = new KeyManager({ dir, policy: { strict: false } })
    await km2.init(false)
    const shares = [kit.shares[0]!, kit.shares[2]!].map(parseShare)
    const result = await km2.unlockWithShares(shares)
    expect(result.source).toBe('recovery-shares')
    expect(new TextDecoder().decode(await km2.open(sealed, AAD))).toBe('find me')
  })

  it('refuses a passphrase below the strength floor at creation', async () => {
    const km = new KeyManager({ dir: freshDir() })
    expect(await catches(km.init(true, 'short'), 'INVALID_INPUT')).toBe(true)
  })
})
