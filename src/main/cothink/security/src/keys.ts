/**
 * API-key lifecycle (blueprint §6.1): rotation with overlap windows,
 * validation without logging, and revocation checks. Keys live only in
 * the vault; this module manages their lifecycle metadata.
 */

import { nowIso, type SecretsVault } from "@co-think/contracts";

export interface KeyRotationRecord {
  readonly ref: string;
  readonly rotatedAt: string;
  readonly previousKeyFingerprint: string | null;
  readonly overlapEndsAt: string;
}

export interface KeyStatus {
  readonly ref: string;
  readonly present: boolean;
  readonly fingerprint: string | null;
  readonly lastRotatedAt: string | null;
}

/** Non-reversible fingerprint for detecting WHICH key is in use without exposing it. */
export function fingerprintKey(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < value.length; i += 1) {
    h1 = Math.imul(h1 ^ value.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + value.charCodeAt(i) * (i + 1), 0x85ebca6b) >>> 0;
  }
  return `kfp:${h1.toString(16)}${h2.toString(16)}`;
}

export class KeyRotationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyRotationError";
  }
}

export class ApiKeyManager {
  private readonly vault: SecretsVault;
  private readonly rotations = new Map<string, KeyRotationRecord>();

  constructor(vault: SecretsVault) {
    this.vault = vault;
  }

  /**
   * Rotate a key: store the new value, keep the old fingerprint (not the
   * old key) for audit, and record a short overlap window during which
   * either key may be in flight upstream.
   */
  async rotate(ref: string, newKey: string, overlapSeconds = 120): Promise<KeyRotationRecord> {
    if (newKey.trim().length === 0) {
      throw new KeyRotationError("new key is empty");
    }
    if (newKey.includes("\n") || newKey.includes("\r")) {
      throw new KeyRotationError("new key contains line breaks");
    }
    const previous = await this.vault.get(ref);
    const previousFingerprint = previous !== null ? fingerprintKey(previous) : null;
    await this.vault.set(ref, newKey);
    const record: KeyRotationRecord = {
      ref,
      rotatedAt: nowIso(),
      previousKeyFingerprint: previousFingerprint,
      overlapEndsAt: new Date(Date.now() + overlapSeconds * 1000).toISOString(),
    };
    this.rotations.set(ref, record);
    return record;
  }

  /** Fetch the active key. Never log the returned value. */
  async activeKey(ref: string): Promise<string | null> {
    return this.vault.get(ref);
  }

  async status(ref: string): Promise<KeyStatus> {
    const value = await this.vault.get(ref);
    return {
      ref,
      present: value !== null,
      fingerprint: value !== null ? fingerprintKey(value) : null,
      lastRotatedAt: this.rotations.get(ref)?.rotatedAt ?? null,
    };
  }

  /** In the overlap window after rotation? (Both keys may still work upstream.) */
  inOverlap(ref: string): boolean {
    const record = this.rotations.get(ref);
    if (record === undefined) {
      return false;
    }
    return Date.now() < Date.parse(record.overlapEndsAt);
  }

  async revoke(ref: string): Promise<void> {
    await this.vault.delete(ref);
    this.rotations.delete(ref);
  }

  rotationHistory(): readonly KeyRotationRecord[] {
    return [...this.rotations.values()].sort((a, b) => a.rotatedAt.localeCompare(b.rotatedAt));
  }

  /**
   * Structural validation of common provider key formats — WITHOUT any
   * network call and without ever logging the key itself.
   */
  static validateFormat(provider: string, key: string): { ok: boolean; problem: string | null } {
    const trimmed = key.trim();
    if (trimmed.length < 16) {
      return { ok: false, problem: "key too short" };
    }
    if (trimmed.length > 500) {
      return { ok: false, problem: "key too long" };
    }
    if (/\s/u.test(trimmed)) {
      return { ok: false, problem: "key contains whitespace" };
    }
    switch (provider) {
      case "anthropic":
        return /^sk-ant-[A-Za-z0-9_-]{20,}$/u.test(trimmed)
          ? { ok: true, problem: null }
          : { ok: false, problem: "expected anthropic key format (sk-ant-…)" };
      case "openai":
      case "openai-compatible":
        return /^sk-[A-Za-z0-9_-]{20,}$/u.test(trimmed)
          ? { ok: true, problem: null }
          : { ok: false, problem: "expected openai key format (sk-…)" };
      default:
        return { ok: true, problem: null };
    }
  }
}
