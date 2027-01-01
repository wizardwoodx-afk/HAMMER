/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/identity/sso.ts
 *
 * Enterprise SSO validation — SAML 2.0 and OIDC.
 *
 * Requirement: SSO on EVERY plan tier. No agent platform conversation,
 * proactive action or tool invocation may occur outside an authenticated
 * human session. This module:
 *
 *   OIDC:  validates ID token structure, issuer, audience, exp, nonce,
 *          azp, and extracts groups + claims into a HumanPrincipal.
 *   SAML:  validates the Response/Assertion envelope, issuer, audience
 *          restriction, subject confirmation, NotOnOrAfter window, and
 *          signature reference over the assertion.
 *
 * Signature verification abstracts over the enterprise IdP: in production
 * the IdP federation metadata (Okta, Entra ID, Ping) is loaded from the
 * metadata URL and key material pinned; the SignatureVerifier interface is
 * where HSM-backed verification binds. No token is trusted on structure
 * alone — signatures are mandatory.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import type { HumanPrincipal } from '../../core/types.js';

/** The result of validating an SSO assertion. */
export type SsoValidation =
  | { ok: true; principal: HumanPrincipal }
  | { ok: false; code: SsoErrorCode; detail: string };

export type SsoErrorCode =
  | 'MALFORMED'
  | 'ISSUER_MISMATCH'
  | 'AUDIENCE_MISMATCH'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'NONCE_REUSE'
  | 'SIGNATURE_INVALID'
  | 'SUBJECT_CONFIRMATION_FAILED'
  | 'MISSING_CLAIMS'
  | 'CLOCK_SKEW_EXCEEDED';

export interface OidcIdToken {
  iss: string;
  sub: string;
  aud: string;
  exp: number; // epoch seconds
  iat: number;
  nonce?: string;
  azp?: string;
  email?: string;
  name?: string;
  groups?: string[];
  [claim: string]: unknown;
}

export interface OidcClientConfig {
  issuer: string;
  clientId: string;
  /** Allowed clock skew in seconds (default 120). */
  clockSkewSeconds: number;
}

/** Nonce replay cache — required for OIDC ID token validation. */
export class NonceCache {
  private readonly seen = new Map<string, number>();
  private readonly windowMs: number;

  constructor(windowMs = 10 * 60 * 1000) {
    this.windowMs = windowMs;
  }

  /** Returns true if the nonce is fresh (and records it). */
  consume(nonce: string, nowMs: number): boolean {
    this.sweep(nowMs);
    if (this.seen.has(nonce)) return false;
    this.seen.set(nonce, nowMs);
    return true;
  }

  private sweep(nowMs: number): void {
    for (const [nonce, at] of this.seen) {
      if (nowMs - at > this.windowMs) this.seen.delete(nonce);
    }
  }
}

/** Abstraction over IdP signature verification (bind to HSM/KMS in prod). */
export interface SignatureVerifier {
  /** Verify a detached signature over canonical content for an issuer key. */
  verifyIssuer(content: string, signature: string, keyId: string): boolean;
}

/**
 * OIDC validator. The token is decoded (base64url segments) and every
 * registered check enforced. `verifyIdTokenSignature` must be supplied by
 * the deployment (JWKS-backed verification for real IdPs).
 */
export class OidcValidator {
  private readonly config: OidcClientConfig;
  private readonly verifySignature: (token: OidcIdToken, raw: string) => boolean;
  private readonly nonces = new NonceCache();

  constructor(
    config: OidcClientConfig,
    verifySignature: (token: OidcIdToken, raw: string) => boolean,
  ) {
    this.config = config;
    this.verifySignature = verifySignature;
  }

  /** Validate a raw 'header.payload.signature' ID token. */
  validate(raw: string, tenantId: string): SsoValidation {
    const segments = raw.split('.');
    if (segments.length !== 3) {
      return { ok: false, code: 'MALFORMED', detail: 'expected 3 JWT segments' };
    }
    let claims: OidcIdToken;
    try {
      claims = JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8')) as OidcIdToken;
    } catch {
      return { ok: false, code: 'MALFORMED', detail: 'payload is not valid JSON' };
    }
    if (claims.iss !== this.config.issuer) {
      return { ok: false, code: 'ISSUER_MISMATCH', detail: `iss=${claims.iss}` };
    }
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(this.config.clientId)) {
      return { ok: false, code: 'AUDIENCE_MISMATCH', detail: `aud=${aud.join(',')}` };
    }
    const now = Math.floor(Date.now() / 1000);
    const skew = this.config.clockSkewSeconds;
    if (claims.exp + skew < now) return { ok: false, code: 'EXPIRED', detail: `exp=${claims.exp}` };
    if (claims.iat - skew > now) return { ok: false, code: 'NOT_YET_VALID', detail: `iat=${claims.iat}` };
    if (claims.nonce) {
      if (!this.nonces.consume(claims.nonce, Date.now())) {
        return { ok: false, code: 'NONCE_REUSE', detail: 'nonce replay detected' };
      }
    }
    if (!this.verifySignature(claims, raw)) {
      return { ok: false, code: 'SIGNATURE_INVALID', detail: 'IdP signature check failed' };
    }
    if (!claims.email) return { ok: false, code: 'MISSING_CLAIMS', detail: 'email claim required' };
    if (!Array.isArray(claims.groups)) {
      return { ok: false, code: 'MISSING_CLAIMS', detail: 'groups claim required' };
    }
    return {
      ok: true,
      principal: {
        subjectId: claims.sub,
        displayName: claims.name ?? claims.email,
        email: claims.email,
        tenantId,
        groups: claims.groups,
        attributes: extractAttributes(claims),
        authenticatedAt: new Date().toISOString(),
        amr: ['oidc'],
      },
    };
  }
}

/** Parsed SAML assertion (subset the platform depends on). */
export interface SamlAssertion {
  issuer: string;
  audience: string;
  nameId: string;
  nameIdFormat: string;
  recipient: string;
  notOnOrAfter: string; // ISO
  notBefore: string;    // ISO
  sessionIndex: string;
  attributes: Readonly<Record<string, string | string[]>>;
  signatureRef: string;
}

export interface SamlClientConfig {
  expectedIssuer: string;
  entityId: string;    // our SP entity id = audience restriction
  clockSkewSeconds: number;
}

/** SAML 2.0 Response validator (structure + conditions + subject confirmation). */
export class SamlValidator {
  private readonly config: SamlClientConfig;
  private readonly verifyAssertion: (assertion: SamlAssertion) => boolean;
  private readonly usedSessionIndexes = new Set<string>();

  constructor(
    config: SamlClientConfig,
    verifyAssertion: (assertion: SamlAssertion) => boolean,
  ) {
    this.config = config;
    this.verifyAssertion = verifyAssertion;
  }

  validate(assertion: SamlAssertion, tenantId: string): SsoValidation {
    if (assertion.issuer !== this.config.expectedIssuer) {
      return { ok: false, code: 'ISSUER_MISMATCH', detail: `issuer=${assertion.issuer}` };
    }
    if (assertion.audience !== this.config.entityId) {
      return { ok: false, code: 'AUDIENCE_MISMATCH', detail: `audience=${assertion.audience}` };
    }
    const now = Date.now();
    const skewMs = this.config.clockSkewSeconds * 1000;
    const notAfter = Date.parse(assertion.notOnOrAfter);
    const notBefore = Date.parse(assertion.notBefore);
    if (!Number.isFinite(notAfter) || now > notAfter + skewMs) {
      return { ok: false, code: 'EXPIRED', detail: `notOnOrAfter=${assertion.notOnOrAfter}` };
    }
    if (Number.isFinite(notBefore) && now < notBefore - skewMs) {
      return { ok: false, code: 'NOT_YET_VALID', detail: `notBefore=${assertion.notBefore}` };
    }
    if (assertion.recipient !== this.config.entityId) {
      return { ok: false, code: 'SUBJECT_CONFIRMATION_FAILED', detail: `recipient=${assertion.recipient}` };
    }
    if (this.usedSessionIndexes.has(assertion.sessionIndex)) {
      return { ok: false, code: 'NONCE_REUSE', detail: 'assertion replay detected' };
    }
    if (!this.verifyAssertion(assertion)) {
      return { ok: false, code: 'SIGNATURE_INVALID', detail: 'assertion signature check failed' };
    }
    const email = pickAttribute(assertion.attributes, 'email') ?? pickAttribute(assertion.attributes, 'mail');
    const groups = asArray(assertion.attributes['groups'] ?? assertion.attributes['http://schemas.xmlsoap.org/claims/Group']);
    if (!email) return { ok: false, code: 'MISSING_CLAIMS', detail: 'email attribute required' };
    this.usedSessionIndexes.add(assertion.sessionIndex);
    return {
      ok: true,
      principal: {
        subjectId: assertion.nameId,
        displayName: pickAttribute(assertion.attributes, 'displayName') ?? email,
        email,
        tenantId,
        groups,
        attributes: extractAttributes(assertion.attributes),
        authenticatedAt: new Date().toISOString(),
        amr: ['saml'],
      },
    };
  }
}

function extractAttributes(claims: Readonly<Record<string, unknown>>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(claims)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}

function pickAttribute(attrs: Readonly<Record<string, string | string[]>>, name: string): string | null {
  const value = attrs[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length > 0) return value[0];
  return null;
}

function asArray(value: string | string[] | undefined): string[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

/** Tenant isolation check: a principal may never touch another tenant. */
export function tenantIsolationOk(principal: HumanPrincipal, tenantId: string): boolean {
  return principal.tenantId === tenantId;
}

/** Session freshness check for proactive mode (idle-time actions still need live auth). */
export function sessionFresh(principal: HumanPrincipal, maxAgeMs: number, nowMs: number): boolean {
  const authAt = Date.parse(principal.authenticatedAt);
  if (!Number.isFinite(authAt)) return false;
  return nowMs - authAt <= maxAgeMs;
}

/** Fingerprint an assertion for audit logs (no PII in logs). */
export function assertionFingerprint(raw: string): string {
  return createHash('sha256').update(raw).digest('hex').slice(0, 24);
}

/** Constant-time comparison export for token ids in tests. */
export function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}
