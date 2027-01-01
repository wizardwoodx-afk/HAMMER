/**
 * SelfImpulse OS — wall/tokens
 *
 * Session tokens carry ONE space. A token minted for Home is structurally
 * rejected by every Desk entry point (and vice versa): the token embeds the
 * space in both the plaintext payload AND the HMAC-covered envelope, so a
 * Desk verifier can check `payload.space === 'desk'` before ever touching
 * the signature — and the check happens in code, not in the model.
 *
 * Format: base64url(JSON payload) + "." + base64url(HMAC-SHA256)
 * The signing key is derived per-space from the root secret (wall/keys), so
 * a home token cannot even be VALIDATED by desk-side verifiers.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { OsError } from "../kernel/errors";
import type { Space } from "../kernel/space";
import { keyringFor } from "./keys";

export interface SpaceTokenPayload {
  readonly space: Space;
  readonly userId: string;
  readonly sessionId: string;
  /** Expiry, epoch ms. Short-lived. */
  readonly exp: number;
  /** Random nonce to make tokens unique even with identical claims. */
  readonly jti: string;
}

const TOKEN_TTL_MS = 12 * 3_600_000; // 12h

function b64u(buf: Buffer): string {
  return buf.toString("base64url");
}

export function mintSpaceToken(opts: {
  space: Space;
  userId: string;
  sessionId: string;
  rootSecret: string;
  ttlMs?: number;
}): string {
  const payload: SpaceTokenPayload = {
    space: opts.space,
    userId: opts.userId,
    sessionId: opts.sessionId,
    exp: Date.now() + (opts.ttlMs ?? TOKEN_TTL_MS),
    jti: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
  };
  const body = b64u(Buffer.from(JSON.stringify(payload), "utf8"));
  const ring = keyringFor(opts.space, opts.rootSecret);
  const sig = createHmac("sha256", ring.indexKey).update(body).digest();
  return `${body}.${b64u(sig)}`;
}

/**
 * Verify a token for a SPECIFIC space. Returns the payload or throws
 * unauthorized / wall_violation. The order of checks matters: the space claim
 * is examined BEFORE the signature so even a forged token can never be used
 * to probe the other side (fail-closed on the wall first).
 */
export function verifySpaceToken(token: string, forSpace: Space, rootSecret: string): SpaceTokenPayload {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) throw new OsError("unauthorized", "malformed token");
  const bodyB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);

  let payload: SpaceTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(bodyB64, "base64url").toString("utf8")) as SpaceTokenPayload;
  } catch {
    throw new OsError("unauthorized", "unparseable token body");
  }

  // WALL FIRST — space claim precedes signature validation, fail-closed.
  if (payload.space !== forSpace) {
    throw new OsError(
      "wall_violation",
      `token is bound to ${payload.space}; the ${forSpace} engine rejects it structurally`,
      { detail: { tokenSpace: payload.space, verifierSpace: forSpace } }
    );
  }

  const ring = keyringFor(forSpace, rootSecret);
  const expected = createHmac("sha256", ring.indexKey).update(bodyB64).digest();
  const given = Buffer.from(sigB64, "base64url");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    throw new OsError("unauthorized", "token signature mismatch");
  }
  if (payload.exp < Date.now()) {
    throw new OsError("unauthorized", "token expired");
  }
  return payload;
}

/** Payload-only parse (no verification) for routing/display purposes. */
export function peekSpaceToken(token: string): Partial<SpaceTokenPayload> {
  try {
    const bodyB64 = token.slice(0, token.lastIndexOf("."));
    return JSON.parse(Buffer.from(bodyB64, "base64url").toString("utf8")) as Partial<SpaceTokenPayload>;
  } catch {
    return {};
  }
}
