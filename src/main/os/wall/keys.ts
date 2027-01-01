/**
 * SelfImpulse OS — wall/keys
 *
 * Per-space encryption keys. Two spaces, two keys, derived from one root
 * secret via HKDF with space-constant info strings — so no accidental key
 * reuse is even possible, and a leaked home key decrypts nothing on the desk
 * side. All at-rest content (message bodies, memory content, file bytes,
 * embeddings) is sealed with AES-256-GCM through these keys.
 */

import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { OsError } from "../kernel/errors";
import type { Space } from "../kernel/space";

const HKDF_INFO = Buffer.from("selfimpulse-os/space/v1", "utf8");
const KEY_LEN = 32; // AES-256
const IV_LEN = 12;

export class SpaceKeyring {
  private constructor(
    readonly space: Space,
    readonly contentKey: Buffer,
    readonly indexKey: Buffer
  ) {}

  /** The real constructor — derive from the root secret for one space. */
  static forSpace(space: Space, rootSecret: string): SpaceKeyring {
    const info = Buffer.concat([HKDF_INFO, Buffer.from(`/${space}`, "utf8")]);
    // hkdfSync returns an ArrayBuffer (Node/Bun both); wrap in Uint8Array so
    // .subarray exists. Integration fix — derivation and key split unchanged.
    const okm = new Uint8Array(
      hkdfSync("sha512", Buffer.from(rootSecret, "utf8"), Buffer.alloc(0), info, KEY_LEN * 2)
    );
    return new SpaceKeyring(
      space,
      Buffer.from(okm.subarray(0, KEY_LEN)),
      Buffer.from(okm.subarray(KEY_LEN, KEY_LEN * 2))
    );
  }

  /** Seal plaintext -> `<iv>.<tag>.<ciphertext>` base64 envelope. */
  seal(plaintext: string): string {
    const iv = randomBytes(IV_LEN);
    const cipher = createCipheriv("aes-256-gcm", this.contentKey, iv);
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [iv.toString("base64"), tag.toString("base64"), ct.toString("base64")].join(".");
  }

  /** Open a sealed envelope; throws crypto_failure on tamper or mismatch. */
  open(envelope: string): string {
    const parts = envelope.split(".");
    if (parts.length !== 3) {
      throw new OsError("crypto_failure", "malformed envelope");
    }
    const [ivB, tagB, ctB] = parts;
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.contentKey, Buffer.from(ivB, "base64"));
      decipher.setAuthTag(Buffer.from(tagB, "base64"));
      const pt = Buffer.concat([decipher.update(Buffer.from(ctB, "base64")), decipher.final()]);
      return pt.toString("utf8");
    } catch {
      throw new OsError("crypto_failure", `envelope failed to open (space=${this.space})`);
    }
  }

  /** Content-blind keyed hash for indexes (leaks nothing reversible). */
  blindHash(value: string): string {
    return createHmac("sha256", this.indexKey).update(value).digest("hex");
  }

  /** Constant-time equality on blind hashes (used by lookup indexes). */
  sameBlind(a: string, b: string): boolean {
    const ha = this.blindHash(a);
    const hb = this.blindHash(b);
    return ha.length === hb.length && timingSafeEqual(Buffer.from(ha), Buffer.from(hb));
  }

  /** Fingerprints for the memory screen — never reversible to content. */
  fingerprint(envelope: string): string {
    return createHmac("sha256", this.indexKey).update(envelope).digest("hex").slice(0, 16);
  }
}

/** Cached rings per space + root secret prefix (recreated if secret changes). */
const rings = new Map<string, SpaceKeyring>();

export function keyringFor(space: Space, rootSecret: string): SpaceKeyring {
  const cacheKey = `${space}:${rootSecret.length}:${rootSecret.slice(0, 4)}`;
  let ring = rings.get(cacheKey);
  if (!ring) {
    ring = SpaceKeyring.forSpace(space, rootSecret);
    rings.set(cacheKey, ring);
  }
  return ring;
}
