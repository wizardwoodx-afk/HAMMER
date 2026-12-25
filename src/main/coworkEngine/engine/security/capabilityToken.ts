/**
 * Capability token minting and verification.
 *
 * A capability is a compact, self-describing token whose payload is bound to
 * the exact approval that produced it. The token carries version, subject,
 * audience, action, resource, scope id, expiry and an approval reference. The
 * HMAC-SHA256 signature covers every field, so any edit invalidates it.
 * Verification is constant-time and checks the token version, shape, expiry,
 * audience and signature before the claims are returned.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { domainError } from '../shared/wireErrors';
import { attemptSync, err, ok, type Result } from './types';

/** Token format marker. */
export const CAPABILITY_TOKEN_FORMAT = 'ct1';

const claimSchema = z.object({
  v: z.literal(CAPABILITY_TOKEN_FORMAT),
  subject: z.string().min(1).max(200),
  audience: z.string().min(1).max(200),
  action: z.string().min(1).max(200),
  resource: z.string().min(1).max(500),
  scopeId: z.string().max(200).nullable(),
  approvalId: z.string().min(1).max(200),
  issuedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
});

export type CapabilityClaims = z.infer<typeof claimSchema>

export interface MintCapabilityInput {
  subject: string;
  audience: string;
  action: string;
  resource: string;
  approvalId: string;
  scopeId?: string | null;
  /** Lifetime in milliseconds. Defaults to ten minutes. */
  ttlMs?: number;
}

/** Canonical signing payload for an approval Triple. */
export function approvalSignaturePayload(
  canonicalHash: string,
  action: string,
  approverIdentity: string,
): string {
  return `${canonicalHash}|${action}|${approverIdentity}`;
}

/** HMAC-SHA256(payload) as lowercase hex. */
export function hmacSign(payload: string, secret: Uint8Array): string {
  return createHmac('sha256', Buffer.from(secret)).update(payload, 'utf8').digest('hex');
}

/** Constant-time verification of a hex signature, with a length guard. */
export function hmacVerify(payload: string, signature: string, secret: Uint8Array): boolean {
  if (!/^[0-9a-fA-F]+$/.test(signature)) return false;
  const expected = Buffer.from(hmacSign(payload, secret), 'utf8');
  const provided = Buffer.from(signature, 'utf8');
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

function encodeClaims(claims: CapabilityClaims): string {
  return Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
}

function decodeClaims(encoded: string): CapabilityClaims | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    const checked = claimSchema.safeParse(parsed);
    return checked.success ? checked.data : null;
  } catch {
    return null;
  }
}

/**
 * Issues capabilities with a per-instance signing secret. The secret is held
 * in memory only; a verifier instantiated with a different secret refuses
 * every token minted by this one.
 */
export class CapabilityTokenIssuer {
  private readonly secret: Uint8Array;

  constructor(secret?: Uint8Array) {
    this.secret = secret !== undefined ? new Uint8Array(secret) : new Uint8Array(randomBytes(32));
  }

  /** Mint a signed, time-limited capability for one action on one resource. */
  mint(input: MintCapabilityInput): Result<string> {
    return attemptSync(() => {
      const ttl = input.ttlMs ?? 10 * 60_000;
      if (!Number.isFinite(ttl) || ttl <= 0) {
        throw new Error(`capability ttl must be positive, got ${input.ttlMs}`);
      }
      const issuedAt = Date.now();
      const claims: CapabilityClaims = claimSchema.parse({
        v: CAPABILITY_TOKEN_FORMAT,
        subject: input.subject,
        audience: input.audience,
        action: input.action,
        resource: input.resource,
        scopeId: input.scopeId ?? null,
        approvalId: input.approvalId,
        issuedAt,
        expiresAt: issuedAt + Math.floor(ttl),
      });
      const payload = encodeClaims(claims);
      const signature = hmacSign(payload, this.secret);
      return `${CAPABILITY_TOKEN_FORMAT}.${payload}.${signature}`;
    });
  }

  /** Verify a token for an audience and return its authenticated claims. */
  verify(token: string, audience: string): Result<CapabilityClaims> {
    if (typeof token !== 'string') {
      return err(domainError('UNAUTHORIZED', 'Capability token is missing.'));
    }
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== CAPABILITY_TOKEN_FORMAT) {
      return err(domainError('UNAUTHORIZED', 'Capability token has an invalid structure.'));
    }
    const payload = parts[1]!;
    const signature = parts[2]!;
    if (!hmacVerify(payload, signature, this.secret)) {
      return err(domainError('UNAUTHORIZED', 'Capability token signature did not verify.'));
    }
    const claims = decodeClaims(payload);
    if (claims === null) {
      return err(domainError('INVALID_INPUT', 'Capability token payload failed validation.'));
    }
    if (claims.expiresAt <= Date.now()) {
      return err(domainError('APPROVAL_EXPIRED', 'Capability token has expired.'));
    }
    if (claims.audience !== audience) {
      return err(
        domainError('UNAUTHORIZED', `Capability token was minted for '${claims.audience}', not '${audience}'.`, {
          details: { expected: claims.audience, presented: audience },
        }),
      );
    }
    return ok(claims);
  }
}
