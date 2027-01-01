/**
 * Secret envelope encryption.
 *
 * Secrets are sealed with AES-256-GCM under a 32-byte master key derived from
 * a boot secret with scrypt. Each seal uses a fresh 12-byte IV and stores a
 * 16-byte authentication tag plus a SHA-256 fingerprint of the plaintext.
 * The stored envelope never contains plaintext; a tampered ciphertext or tag
 * fails decryption and surfaces as a wire error rather than leaking bytes.
 *
 * The boot secret and the master key live only in the constructed instance,
 * so nothing is persisted or shared through process globals.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { z } from 'zod';
import { VAULT_KINDS, type VaultKind } from '../shared/domainConstants';
import { domainError } from '../shared/wireErrors';
import { attemptSync, err, ok, type Result } from './types';

const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const MASTER_KEY_BYTES = 32;
const KEY_PATH_RE = /^[A-Za-z0-9._-]{3,120}$/;
const MAX_SECRET_CHARS = 8192;

/** Derive the master key from a boot secret. */
export function deriveMasterKey(bootSecret: Uint8Array): Buffer {
  return scryptSync(Buffer.from(bootSecret), 'security-envelope-v1', MASTER_KEY_BYTES);
}

/** Ciphertext plus the authentication material needed to recover plaintext. */
export interface SealedSecret {
  readonly ciphertext: Uint8Array;
  readonly iv: Uint8Array;
  readonly authTag: Uint8Array;
  readonly fingerprint: string;
}

/** Constant-time equality of two hex digests, with a length guard. */
export function digestsEqual(hexA: string, hexB: string): boolean {
  const a = Buffer.from(hexA, 'utf8');
  const b = Buffer.from(hexB, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** SHA-256 fingerprint of a plaintext string. */
export function fingerprintOf(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

/** Encrypt and decrypt envelopes under one master key. */
export class SecretEnvelope {
  private readonly masterKey: Buffer;

  constructor(masterKey: Buffer) {
    if (masterKey.length !== MASTER_KEY_BYTES) {
      throw new Error(`master key must be ${MASTER_KEY_BYTES} bytes`);
    }
    this.masterKey = Buffer.from(masterKey);
  }

  /** Build an envelope from a boot secret. */
  static fromBootSecret(bootSecret: Uint8Array): SecretEnvelope {
    return new SecretEnvelope(deriveMasterKey(bootSecret));
  }

  /** Seal a plaintext string into an authenticated envelope. */
  seal(plaintext: string): SealedSecret {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    if (authTag.length !== AUTH_TAG_BYTES) {
      throw new Error(`GCM auth tag length ${authTag.length} != ${AUTH_TAG_BYTES}`);
    }
    return {
      ciphertext: new Uint8Array(ciphertext),
      iv: new Uint8Array(iv),
      authTag: new Uint8Array(authTag),
      fingerprint: fingerprintOf(plaintext),
    };
  }

  /** Recover plaintext, throwing when authentication fails. */
  unseal(sealed: {
    readonly ciphertext: Uint8Array;
    readonly iv: Uint8Array;
    readonly authTag: Uint8Array;
  }): string {
    const decipher = createDecipheriv('aes-256-gcm', this.masterKey, Buffer.from(sealed.iv));
    decipher.setAuthTag(Buffer.from(sealed.authTag));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(sealed.ciphertext)),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  }
}

export interface VaultEntryView {
  readonly keyPath: string;
  readonly kind: VaultKind;
  readonly displayName: string;
  readonly fingerprint: string;
  readonly hint: string;
  readonly hasValue: true;
  readonly updatedAt: string;
}

interface StoredEntry {
  readonly view: VaultEntryView;
  readonly sealed: SealedSecret;
}

export const vaultStoreInputSchema = z.object({
  keyPath: z.string().regex(KEY_PATH_RE),
  kind: z.enum(VAULT_KINDS),
  displayName: z.string().min(1).max(120),
  secret: z.string().min(1).max(MAX_SECRET_CHARS),
  hint: z.string().max(120).default(''),
});

export type VaultStoreInput = z.input<typeof vaultStoreInputSchema>;

function validateKeyPath(keyPath: string): Result<string> {
  if (!KEY_PATH_RE.test(keyPath)) {
    return err(
      domainError('INVALID_INPUT', 'Vault keyPath must be 3-120 chars of letters, digits, dots, underscores or dashes.', {
        details: { field: 'keyPath' },
      }),
    );
  }
  return ok(keyPath);
}

/**
 * In-memory vault with upsert semantics. Storing again re-encrypts with a
 * fresh IV. Listing never returns plaintext; retrieval verifies both the GCM
 * tag and the plaintext fingerprint.
 */
export class EnvelopeVault {
  private readonly envelope: SecretEnvelope;
  private readonly entries = new Map<string, StoredEntry>();

  constructor(envelope: SecretEnvelope) {
    this.envelope = envelope;
  }

  /** Store or replace a secret under a unique keyPath. */
  store(input: VaultStoreInput): Result<VaultEntryView> {
    const parsed = vaultStoreInputSchema.safeParse(input);
    if (!parsed.success) {
      return err(
        domainError('INVALID_INPUT', `Vault input failed validation: ${parsed.error.issues[0]?.message ?? 'invalid shape'}`),
      );
    }
    const value = parsed.data;
    const sealed = this.envelope.seal(value.secret);
    const view: VaultEntryView = {
      keyPath: value.keyPath,
      kind: value.kind,
      displayName: value.displayName.trim().slice(0, 120),
      fingerprint: sealed.fingerprint,
      hint: value.hint.slice(0, 120),
      hasValue: true,
      updatedAt: new Date().toISOString(),
    };
    this.entries.set(value.keyPath, { view, sealed });
    return ok(view);
  }

  /** Decrypt a secret. Plaintext is returned only to the caller. */
  retrieve(keyPath: string): Result<string> {
    const checked = validateKeyPath(keyPath);
    if (!checked.ok) return checked;
    const entry = this.entries.get(keyPath);
    if (entry === undefined) {
      return err(domainError('VAULT_KEY_MISSING', `No vault entry exists at keyPath '${keyPath}'.`, { details: { keyPath } }));
    }
    let plaintext: string;
    try {
      plaintext = this.envelope.unseal(entry.sealed);
    } catch {
      return err(
        domainError('VAULT_DECRYPT_FAILED', `Vault entry '${keyPath}' failed AES-256-GCM authentication.`, {
          details: { keyPath },
        }),
      );
    }
    if (!digestsEqual(fingerprintOf(plaintext), entry.sealed.fingerprint)) {
      return err(
        domainError('VAULT_DECRYPT_FAILED', `Vault entry '${keyPath}' failed its plaintext fingerprint check.`, {
          details: { keyPath },
        }),
      );
    }
    return ok(plaintext);
  }

  /** List metadata only — ciphertext, IV, tag and plaintext stay private. */
  list(): Result<VaultEntryView[]> {
    return attemptSync(() =>
      [...this.entries.values()]
        .map((entry) => entry.view)
        .sort((a, b) => (a.keyPath < b.keyPath ? -1 : a.keyPath > b.keyPath ? 1 : 0)),
    );
  }

  /** Remove an entry by keyPath. */
  remove(keyPath: string): Result<{ removed: true }> {
    const checked = validateKeyPath(keyPath);
    if (!checked.ok) return checked;
    if (!this.entries.has(keyPath)) {
      return err(domainError('NOT_FOUND', `Vault entry '${keyPath}' was not found.`, { details: { keyPath } }));
    }
    this.entries.delete(keyPath);
    return ok({ removed: true as const });
  }

  /** Rotate a secret in place with a fresh IV. */
  rotate(keyPath: string, newSecret: string): Result<VaultEntryView> {
    const checked = validateKeyPath(keyPath);
    if (!checked.ok) return checked;
    if (typeof newSecret !== 'string' || newSecret.length === 0 || newSecret.length > MAX_SECRET_CHARS) {
      return err(domainError('INVALID_INPUT', 'Rotate requires a non-empty secret within the size limit.'));
    }
    if (!this.entries.has(keyPath)) {
      return err(domainError('VAULT_KEY_MISSING', `No vault entry exists at '${keyPath}' to rotate.`, { details: { keyPath } }));
    }
    const existing = this.entries.get(keyPath)!;
    const sealed = this.envelope.seal(newSecret);
    const view: VaultEntryView = {
      ...existing.view,
      fingerprint: sealed.fingerprint,
      updatedAt: new Date().toISOString(),
    };
    this.entries.set(keyPath, { view, sealed });
    return ok(view);
  }
}
