import {
  createCipheriv,
  createDecipheriv,
  createHash,
  generateKeyPairSync,
  randomBytes,
  scryptSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hostname, userInfo } from 'node:os'
import { dirname, join } from 'node:path'

export interface EncryptedBlob {
  v: 1
  iv: string
  tag: string
  ct: string
}

export function encryptAesGcm(key: Buffer, plaintext: string | Buffer): EncryptedBlob {
  if (key.length !== 32) throw new Error('AES-256-GCM requires a 32-byte key')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const buf = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext
  const ct = Buffer.concat([cipher.update(buf), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64'),
  }
}

export function decryptAesGcm(key: Buffer, blob: EncryptedBlob): Buffer {
  if (key.length !== 32) throw new Error('AES-256-GCM requires a 32-byte key')
  if (blob.v !== 1) throw new Error(`Unsupported encrypted blob version: ${String((blob as { v?: unknown }).v)}`)
  const iv = Buffer.from(blob.iv, 'base64')
  const tag = Buffer.from(blob.tag, 'base64')
  const ct = Buffer.from(blob.ct, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ct), decipher.final()])
}

function tryGetElectronSafeStorage(): {
  isEncryptionAvailable: () => boolean
  encryptString: (plainText: string) => Buffer
  decryptString: (encrypted: Buffer) => string
} | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { safeStorage?: ReturnType<typeof tryGetElectronSafeStorage> }
    if (electron?.safeStorage && typeof electron.safeStorage.isEncryptionAvailable === 'function') {
      return electron.safeStorage
    }
  } catch {
    // Non-Electron runtime (e.g. Vitest / CLI)
  }
  return null
}

function deriveLocalFallbackWrapKey(saltSeed: string): Buffer {
  let user: string
  try {
    user = userInfo().username
  } catch {
    user = process.env.USERNAME || process.env.USER || 'local'
  }
  const salt = createHash('sha256').update(`selfimpulse:fallback-seal:${hostname()}:${user}:${saltSeed}`).digest()
  return scryptSync(`selfimpulse-local-enclave:${saltSeed}`, salt, 32)
}

function sealSecretString(plainHex: string, saltSeed: string): string {
  const ss = tryGetElectronSafeStorage()
  if (ss && ss.isEncryptionAvailable()) {
    try {
      const sealed = ss.encryptString(plainHex)
      return JSON.stringify({ mode: 'safeStorage', data: sealed.toString('base64') })
    } catch {
      // Fall through if Electron app is not ready yet
    }
  }
  const wrapKey = deriveLocalFallbackWrapKey(saltSeed)
  return JSON.stringify({ mode: 'scrypt-aes256gcm', blob: encryptAesGcm(wrapKey, plainHex) })
}

function unsealSecretString(rawJson: string, saltSeed: string): string {
  const parsed = JSON.parse(rawJson) as { mode: string; data?: string; blob?: EncryptedBlob }
  if (parsed.mode === 'safeStorage' && parsed.data) {
    const ss = tryGetElectronSafeStorage()
    if (!ss || !ss.isEncryptionAvailable()) {
      throw new Error('Electron safeStorage unavailable to decrypt sealed vault key')
    }
    return ss.decryptString(Buffer.from(parsed.data, 'base64'))
  }
  if (parsed.mode === 'scrypt-aes256gcm' && parsed.blob) {
    const wrapKey = deriveLocalFallbackWrapKey(saltSeed)
    return decryptAesGcm(wrapKey, parsed.blob).toString('utf8')
  }
  throw new Error('Unrecognized sealed key format')
}

export class VaultKeyManager {
  private readonly keyCache = new Map<string, Buffer>()

  getOrCreateVaultKey(vaultRootDir: string, vaultLabel: string): Buffer {
    const cached = this.keyCache.get(vaultRootDir)
    if (cached) return cached

    mkdirSync(vaultRootDir, { recursive: true })
    const keyFile = join(vaultRootDir, '.vault.key.sealed')
    const saltSeed = `${vaultLabel}:${vaultRootDir}`

    if (existsSync(keyFile)) {
      try {
        const raw = readFileSync(keyFile, 'utf8')
        const hex = unsealSecretString(raw, saltSeed)
        const key = Buffer.from(hex, 'hex')
        if (key.length !== 32) throw new Error('Corrupted vault master key length')
        this.keyCache.set(vaultRootDir, key)
        return key
      } catch (error) {
        /* The sealed key became undecryptable — most often because the
         * OS-level safeStorage key rotated or was lost (e.g. the process
         * died before Chromium flushed its Local State key, so the next
         * launch generated a fresh one), or the sealed file was torn.
         * Boot must not brick on this: quarantine the unreadable seal
         * (bytes preserved for forensics/recovery) and mint a new key.
         * Vault CONTENTS sealed under the old key will not decrypt —
         * that loss is already total once the seal is undecryptable;
         * failing startup instead would make it worse, not better. */
        const quarantine = `${keyFile}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`
        console.error(
          `[vault] sealed vault key for "${vaultLabel}" is unreadable (${error instanceof Error ? error.message : String(error)}); ` +
            `quarantined to ${quarantine} and minting a replacement key. Vault contents under the old key cannot be recovered.`
        )
        try {
          renameSync(keyFile, quarantine)
        } catch {
          console.error('[vault] could not quarantine the unreadable sealed key file.')
        }
      }
    }

    const key = randomBytes(32)
    const sealed = sealSecretString(key.toString('hex'), saltSeed)
    /* Atomic publish (tmp + rename): a crash mid-write must never leave a
     * torn seal behind — torn seals are exactly what the recovery path
     * above exists for, and this keeps recovery the rare path. */
    const tmpFile = `${keyFile}.tmp-${process.pid}`
    writeFileSync(tmpFile, sealed, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmpFile, keyFile)
    this.keyCache.set(vaultRootDir, key)
    return key
  }

  /**
   * Escrow-wrap a Work Vault key under an Enterprise escrow secret
   * (AES-256-GCM wrapped with random-salt scrypt key derivation) for CISO recovery.
   */
  exportEscrowWrap(vaultKey: Buffer, escrowSecret: string): EncryptedBlob & { salt: string } {
    const salt = randomBytes(16)
    const kek = scryptSync(escrowSecret, salt, 32)
    return { ...encryptAesGcm(kek, vaultKey), salt: salt.toString('base64') }
  }

  dropCachedKey(vaultRootDir: string): void {
    const cached = this.keyCache.get(vaultRootDir)
    if (cached) cached.fill(0)
    this.keyCache.delete(vaultRootDir)
  }
}

export interface Ed25519Keypair {
  keyId: string
  publicKeyPem: string
  privateKeyPem: string
}

export class Ed25519Keyring {
  private cached: Ed25519Keypair | null = null

  constructor(private readonly enclaveDir: string, private readonly label = 'host') {}

  getOrCreateKeypair(): Ed25519Keypair {
    if (this.cached) return this.cached
    mkdirSync(this.enclaveDir, { recursive: true })
    const privFile = join(this.enclaveDir, `${this.label}-ed25519.key.sealed`)
    const pubFile = join(this.enclaveDir, `${this.label}-ed25519.pub.pem`)
    const saltSeed = `ed25519:${this.label}:${this.enclaveDir}`

    if (existsSync(privFile) && existsSync(pubFile)) {
      const publicKeyPem = readFileSync(pubFile, 'utf8')
      const privateKeyPem = unsealSecretString(readFileSync(privFile, 'utf8'), saltSeed)
      const keyId = createHash('sha256').update(publicKeyPem).digest('hex').slice(0, 16)
      this.cached = { keyId, publicKeyPem, privateKeyPem }
      return this.cached
    }

    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    writeFileSync(pubFile, publicKey, { encoding: 'utf8', mode: 0o644 })
    writeFileSync(privFile, sealSecretString(privateKey, saltSeed), { encoding: 'utf8', mode: 0o600 })
    const keyId = createHash('sha256').update(publicKey).digest('hex').slice(0, 16)
    this.cached = { keyId, publicKeyPem: publicKey, privateKeyPem: privateKey }
    return this.cached
  }

  sign(payload: string | Buffer): string {
    const kp = this.getOrCreateKeypair()
    const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload
    return cryptoSign(null, buf, kp.privateKeyPem).toString('base64')
  }

  verify(payload: string | Buffer, signatureB64: string, publicKeyPem = this.getOrCreateKeypair().publicKeyPem): boolean {
    try {
      const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload
      const sig = Buffer.from(signatureB64, 'base64')
      if (sig.length !== 64) return false
      return cryptoVerify(null, buf, publicKeyPem, sig)
    } catch {
      return false
    }
  }
}

export function generateStandaloneEd25519Keypair(): Ed25519Keypair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const keyId = createHash('sha256').update(publicKey).digest('hex').slice(0, 16)
  return { keyId, publicKeyPem: publicKey, privateKeyPem: privateKey }
}

export function signWithEd25519(payload: string | Buffer, privateKeyPem: string): string {
  const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload
  return cryptoSign(null, buf, privateKeyPem).toString('base64')
}

export function verifyWithEd25519(payload: string | Buffer, signatureB64: string, publicKeyPem: string): boolean {
  try {
    const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload
    const sig = Buffer.from(signatureB64, 'base64')
    if (sig.length !== 64) return false
    return cryptoVerify(null, buf, publicKeyPem, sig)
  } catch {
    return false
  }
}

export function secureZeroOverwriteFile(filePath: string): void {
  if (!existsSync(filePath)) return
  try {
    const len = readFileSync(filePath).length
    if (len > 0) {
      writeFileSync(filePath, randomBytes(len))
    }
  } catch {
    // Best-effort overwrite before unlink
  }
}

export function ensureParentDir(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
}
