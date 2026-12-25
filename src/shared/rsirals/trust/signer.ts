/**
 * trust/signer.ts — The Trust Plane release signer (spec §3, §4, §11; I2, I5).
 *
 * The signing key is readable ONLY by the signer (spec §3: "The signing key
 * is readable only by the signer"). Concretely:
 *
 *   - The secret lives in a true ECMAScript private field (`#secret`). It is
 *     invisible to property enumeration, `JSON.stringify`, `Object.keys`,
 *     structured clone and every other reflection path — a dumped signer
 *     serializes to `{}`.
 *   - No method returns, logs or embeds the secret. The only value derived
 *     from it is the signature itself: `contentHash(secret + payload)`.
 *   - The gate, releases and passports verify through this class; nothing
 *     else in the process can produce a valid signature (I2: only the Trust
 *     Plane signs).
 *
 * Signature construction (exact, per the build contract):
 *
 *     signature = contentHash(secret + stableStringify(manifest))
 *
 * `stableStringify` is key-sorted, so signatures are deterministic and
 * independent of property order. Verification recomputes the signature over
 * the presented manifest and compares in constant time, so a mismatch is a
 * hard invalid (I5: nothing without a valid passport and signature loads).
 *
 * Hash caveat, recorded honestly: `contentHash` is the platform's FNV-1a
 * based 64-bit-ish content hash (shared/core/ids.ts) — deterministic and
 * collision-resistant enough for the simulation, but NOT a cryptographic
 * primitive. Production deployment swaps `contentHash` for HMAC-SHA256
 * inside this file only; every caller goes through `ReleaseSigner`, so the
 * construction (secret-prefix + stable stringify + constant-time compare)
 * and all tests survive that swap unchanged.
 */

import type { ReleaseRecord } from '../types';
import { contentHash, stableStringify } from '../core';

// ---------------------------------------------------------------------------
// Constant-time comparison
// ---------------------------------------------------------------------------

/**
 * Constant-time string equality.
 *
 * Signature comparison must not leak how many leading characters matched
 * (an early-exit `===` on a short digest is a classic verification oracle).
 * The loop always walks the full combined length and folds every byte
 * difference into one accumulator, so timing is independent of the common
 * prefix length. Length mismatch folds a constant 1 into the accumulator
 * rather than returning early.
 *
 * @param a First string (e.g. the recomputed signature).
 * @param b Second string (e.g. the presented signature).
 * @returns true iff both strings have equal length and equal characters.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length === b.length ? 0 : 1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

// ---------------------------------------------------------------------------
// The signer
// ---------------------------------------------------------------------------

/**
 * The Trust Plane's release signer (I2, I5).
 *
 * Owns the secret token; signs release manifests and arbitrary trust-plane
 * payloads (passport identity records); verifies presented signatures.
 * Only the Trust Plane instantiates this class (plane isolation is enforced
 * by the container wiring — spec §3).
 */
export class ReleaseSigner {
  /** The signing key. True private field: never enumerable, never serialized. */
  #secret: string;

  /**
   * @param secret The signing token. Must be a non-empty string. The caller
   *   (the container, from operator-supplied configuration) is responsible
   *   for provisioning; the signer never persists or echoes it.
   * @throws Error if the secret is empty — a signer without a key must fail
   *   closed, not silently sign with `""`.
   */
  constructor(secret: string) {
    if (typeof secret !== 'string' || secret.length === 0) {
      throw new Error('ReleaseSigner: secret token must be a non-empty string');
    }
    this.#secret = secret;
  }

  // --- release manifests ---------------------------------------------------

  /**
   * Sign a release manifest (spec §4: Release = manifest + signature).
   *
   * The signature covers the manifest exactly:
   *
   *     contentHash(secret + stableStringify(manifest))
   *
   * `manifest` maps artifact ids to `{version, hash}` entries; because
   * `stableStringify` sorts keys, two manifests that differ only in property
   * order produce the SAME signature, and any change to any artifact's
   * version or hash produces a different one.
   *
   * @param manifest The release manifest to sign (artifact → version+hash).
   * @returns The signature string.
   */
  sign(manifest: ReleaseRecord['manifest']): string {
    return contentHash(this.#secret + stableStringify(manifest));
  }

  /**
   * Verify a release's signature (I5: a mismatch is a hard invalid).
   *
   * Recomputes `contentHash(secret + stableStringify(manifest))` over the
   * RELEASE AS PRESENTED and compares against `release.signature` in
   * constant time. Any post-signing edit to any manifest entry — a bumped
   * version, a swapped content hash, a removed artifact — changes the
   * recomputed signature and fails verification.
   *
   * @param release A record carrying at least `manifest` and `signature`
   *   (a full `ReleaseRecord` satisfies this).
   * @returns true iff the signature matches the manifest.
   */
  verify(release: Pick<ReleaseRecord, 'manifest' | 'signature'>): boolean {
    // Fail closed on a malformed record from outside the type system (a
    // deserialized release may lack its signature field): same posture as
    // verifyPayload — a missing signature is never a match (I5).
    if (typeof release.signature !== 'string' || release.signature.length === 0) {
      return false;
    }
    const expected = contentHash(this.#secret + stableStringify(release.manifest));
    return constantTimeEqual(expected, release.signature);
  }

  /**
   * Verify with a reason, for refusal messages and ledger entries.
   *
   * The same check as {@link verify}, but returns a machine-readable reason
   * so the release controller can write *why* an activation was refused
   * into the audit ledger instead of a bare false.
   *
   * @param release The release to verify.
   * @returns `{valid, reason}` — `valid:true, reason:null` on success.
   */
  verifyWithReason(release: Pick<ReleaseRecord, 'manifest' | 'signature'>): {
    readonly valid: boolean;
    readonly reason: string | null;
  } {
    if (typeof release.signature !== 'string' || release.signature.length === 0) {
      return { valid: false, reason: 'release has no signature (I5: unsigned artifacts never load)' };
    }
    if (!this.verify(release)) {
      return { valid: false, reason: 'signature mismatch: manifest does not match the presented signature (I5)' };
    }
    return { valid: true, reason: null };
  }

  // --- generic trust-plane payloads ----------------------------------------

  /**
   * Sign an arbitrary trust-plane payload (used for passport records).
   *
   * Same construction as manifest signing — `contentHash(secret +
   * stableStringify(payload))` — applied to the passport's full stored
   * record. Because the payload is the record AS STORED, verification
   * detects post-issue tampering of ANY field: content hashes, permissions,
   * risk tiers, expiry timestamps.
   *
   * @param payload The value to sign (any JSON-shaped data).
   * @returns The signature string.
   */
  signPayload(payload: unknown): string {
    return contentHash(this.#secret + stableStringify(payload));
  }

  /**
   * Verify a payload signature.
   *
   * @param payload The payload exactly as it is currently stored/presented.
   * @param signature The signature claimed for it.
   * @returns true iff `signPayload(payload) === signature` (constant time).
   */
  verifyPayload(payload: unknown, signature: string): boolean {
    if (typeof signature !== 'string' || signature.length === 0) return false;
    const expected = contentHash(this.#secret + stableStringify(payload));
    return constantTimeEqual(expected, signature);
  }

  // --- key rotation ---------------------------------------------------------

  /**
   * Rotate the signing key (operator action, spec §15 `export_audit`
   * adjacent; §17: reviewed change).
   *
   * After rotation, signatures produced under the previous secret FAIL
   * verification — every live release and passport must be re-signed before
   * it will load again (I5 fails closed during the window; the operator
   * re-signs from the trust plane's own stores). This is the intended
   * semantics of key rotation: an old key must not keep verifying.
   *
   * @param nextSecret The new secret token (non-empty).
   * @throws Error if the new secret is empty.
   */
  rotateSecret(nextSecret: string): void {
    if (typeof nextSecret !== 'string' || nextSecret.length === 0) {
      throw new Error('ReleaseSigner.rotateSecret: next secret must be a non-empty string');
    }
    this.#secret = nextSecret;
  }
}

/**
 * The narrow structural slice of {@link ReleaseSigner} that dependents
 * (release controller, passport service) accept. Exported so the container
 * can wire the signer without granting wider access to the class.
 */
export interface SignerPort {
  /** Sign a release manifest. */
  readonly sign: (manifest: ReleaseRecord['manifest']) => string;
  /** Verify a presented release record's signature. */
  readonly verify: (release: Pick<ReleaseRecord, 'manifest' | 'signature'>) => boolean;
  /** Sign a generic trust-plane payload. */
  readonly signPayload: (payload: unknown) => string;
  /** Verify a generic trust-plane payload signature. */
  readonly verifyPayload: (payload: unknown, signature: string) => boolean;
}
