/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/identity/obo.ts
 *
 * OAuth 2.0 On-Behalf-Of (OBO) + Just-in-Time (JIT) credentials.
 *
 * The anti-pattern this module eliminates: agents holding long-lived
 * service-account keys with god scope. Instead:
 *
 *   1. A human authenticates via SSO (SAML/OIDC) — see sso.ts.
 *   2. When an agent must call an enterprise system, the gateway mints a
 *      short-lived OBO token whose SUBJECT IS THE HUMAN and whose ACTOR is
 *      the agent NHI. The downstream system logs the human's identity.
 *   3. Token TTL is minutes, scopes are per-tool and per-record-class.
 *   4. The delegation chain (who authorized whom) travels with every
 *      invocation, making "which human initiated this action" provable.
 *
 * Token material is held in an encrypted vault (never logged); logs and
 * invocations reference tokens by vault handle only.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DelegationChain, OboToken } from '../../core/types.js';
import { encryptString, decryptString, type EncryptedEnvelope } from '../crypto/aes256gcm.js';

/** Vault key id — the KMS alias used to protect token material. */
const VAULT_KEK_ALIAS = 'token-vault';

export interface OboMintRequest {
  /** Human whose authority is delegated. */
  subjectId: string;
  /** Agent presenting the token. */
  agentId: string;
  /** Downstream audience, e.g. 'salesforce'. */
  audience: string;
  /** Scopes — must be a subset of what the delegation chain grants. */
  scopes: readonly string[];
  /** TTL in ms. Hard-capped to 15 minutes. */
  ttlMs: number;
  /** Tenant. */
  tenantId: string;
}

export const OBO_TTL_CAP_MS = 15 * 60 * 1000;

/** Internal vault entry. */
interface VaultEntry {
  tokenRef: string;
  token: OboToken;
  envelope: EncryptedEnvelope;
  mintedAtMs: number;
}

export interface OboValidation {
  valid: boolean;
  reason?: 'expired' | 'unknown-ref' | 'scope-missing' | 'audience-mismatch' | 'agent-dead';
  token?: OboToken;
}

/**
 * The OBO authority: mints, stores (encrypted), validates and expires
 * on-behalf-of tokens. One instance per platform process.
 */
export class OboAuthority {
  private readonly vault = new Map<string, VaultEntry>();
  private readonly kek: Buffer;
  private readonly kekId: string;
  private readonly signingSecret: Buffer;
  private seq = 0;

  constructor(kek: Buffer, kekId: string, signingSecret?: Buffer) {
    if (kek.length !== 32) throw new Error('OBO vault KEK must be 32 bytes');
    this.kek = kek;
    this.kekId = kekId;
    this.signingSecret = signingSecret ?? randomBytes(32);
  }

  /** Mint a JIT OBO token. TTL is clamped to the platform cap. */
  mint(req: OboMintRequest): OboToken {
    const ttl = Math.min(req.ttlMs, OBO_TTL_CAP_MS);
    const now = Date.now();
    const tokenRef = 'obo_' + randomBytes(12).toString('hex');
    const token: OboToken = {
      audience: req.audience,
      scopes: [...req.scopes],
      accessTokenRef: tokenRef,
      expiresAtMs: now + ttl,
      onBehalfOfSubjectId: req.subjectId,
      presentedByAgentId: req.agentId,
    };
    const envelope = encryptString(
      this.serialize(token),
      this.kek,
      this.kekId,
      `obo|${req.tenantId}|${tokenRef}`,
    );
    this.vault.set(tokenRef, { tokenRef, token, envelope, mintedAtMs: now });
    this.seq += 1;
    // Opportunistic GC — keeps the vault from growing unbounded.
    this.sweepExpired(now);
    return { ...token };
  }

  /**
   * Validate a token reference for a specific audience+scope requirement.
   * This is the gate the MCP gateway calls before EVERY tool invocation.
   */
  validate(tokenRef: string, audience: string, requiredScopes: readonly string[], agentAlive: boolean): OboValidation {
    const entry = this.vault.get(tokenRef);
    if (!entry) return { valid: false, reason: 'unknown-ref' };
    const token = entry.token;
    if (Date.now() >= token.expiresAtMs) {
      this.vault.delete(tokenRef);
      return { valid: false, reason: 'expired' };
    }
    if (!agentAlive) return { valid: false, reason: 'agent-dead' };
    if (token.audience !== audience) return { valid: false, reason: 'audience-mismatch' };
    const granted = new Set(token.scopes);
    for (const scope of requiredScopes) {
      if (!granted.has(scope) && !granted.has('*')) {
        return { valid: false, reason: 'scope-missing' };
      }
    }
    return { valid: true, token: { ...token } };
  }

  /**
   * Refresh (rotate) an expiring token into a new one with identical
   * subject/scopes — used for long-running sub-agents near TTL boundary.
   */
  refresh(tokenRef: string, ttlMs: number): OboToken | null {
    const entry = this.vault.get(tokenRef);
    if (!entry) return null;
    const refreshed = this.mint({
      subjectId: entry.token.onBehalfOfSubjectId,
      agentId: entry.token.presentedByAgentId,
      audience: entry.token.audience,
      scopes: entry.token.scopes,
      ttlMs,
      tenantId: entry.token.audience,
    });
    this.vault.delete(tokenRef);
    return refreshed;
  }

  /** Revoke by subject — kills all tokens a human delegated (offboarding). */
  revokeForSubject(subjectId: string): number {
    let n = 0;
    for (const [ref, entry] of this.vault) {
      if (entry.token.onBehalfOfSubjectId === subjectId) {
        this.vault.delete(ref);
        n += 1;
      }
    }
    return n;
  }

  /** Revoke by agent — subtree revocation calls this for each NHI. */
  revokeForAgent(agentId: string): number {
    let n = 0;
    for (const [ref, entry] of this.vault) {
      if (entry.token.presentedByAgentId === agentId) {
        this.vault.delete(ref);
        n += 1;
      }
    }
    return n;
  }

  /** Active token count (monitoring). */
  activeCount(): number {
    return this.vault.size;
  }

  /** HMAC proof-of-possession binding token -> agent, for header signing. */
  signInvocation(tokenRef: string, invocationId: string): string {
    return createHmac('sha256', this.signingSecret)
      .update(`${tokenRef}:${invocationId}`)
      .digest('base64url');
  }

  /** Verify the PoP signature produced by signInvocation. */
  verifyInvocation(tokenRef: string, invocationId: string, signature: string): boolean {
    const expected = this.signInvocation(tokenRef, invocationId);
    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private serialize(token: OboToken): string {
    return JSON.stringify({
      a: token.audience,
      s: token.scopes,
      e: token.expiresAtMs,
      u: token.onBehalfOfSubjectId,
      g: token.presentedByAgentId,
    });
  }

  private sweepExpired(nowMs: number): void {
    for (const [ref, entry] of this.vault) {
      if (entry.token.expiresAtMs < nowMs) this.vault.delete(ref);
    }
  }
}

/**
 * Delegation chain service — builds and validates the human -> main ->
 * ... -> leaf chain attached to every invocation and audit record.
 */
export class DelegationService {
  private readonly chains = new Map<string, DelegationChain>();

  /**
   * Record a delegation: parent agent delegates to child, under a policy
   * decision. Extends the parent's chain with one link.
   */
  delegate(
    parentChainId: string | null,
    subjectId: string,
    parentAgentId: string | null,
    childAgentId: string,
    policyDecisionId: string,
    scopes: readonly string[],
    ttlMs: number,
  ): { chainId: string; chain: DelegationChain } {
    const now = Date.now();
    const parent = parentChainId ? this.chains.get(parentChainId) : undefined;
    const link = {
      subjectId,
      agentId: childAgentId,
      parentAgentId,
      policyDecisionId,
      validFromMs: now,
      validUntilMs: now + ttlMs,
      scopes,
    };
    const chain: DelegationChain = parent ? [...parent, link] : [link];
    const chainId = 'chain_' + randomBytes(10).toString('hex');
    this.chains.set(chainId, chain);
    return { chainId, chain };
  }

  /** Validate the full chain: every link alive, ordered, unexpired. */
  validate(chain: DelegationChain, nowMs = Date.now()): { valid: boolean; reason?: string } {
    if (chain.length === 0) return { valid: false, reason: 'empty chain' };
    const subject = chain[0].subjectId;
    let previousAgentId: string | null = null;
    for (let i = 0; i < chain.length; i++) {
      const link = chain[i];
      if (link.subjectId !== subject) return { valid: false, reason: `subject change at link ${i}` };
      if (link.parentAgentId !== previousAgentId && i > 0) {
        return { valid: false, reason: `lineage break at link ${i}` };
      }
      if (link.validUntilMs < nowMs) return { valid: false, reason: `link ${i} expired` };
      if (link.validFromMs > nowMs) return { valid: false, reason: `link ${i} not yet valid` };
      previousAgentId = link.agentId;
    }
    return { valid: true };
  }

  /** Resolve the initiating human for audit from a chain. */
  initiatingSubject(chain: DelegationChain): string | null {
    return chain.length > 0 ? chain[0].subjectId : null;
  }

  /** Whether the chain grants a scope at the leaf. */
  chainGrantsScope(chain: DelegationChain, scope: string): boolean {
    const leaf = chain[chain.length - 1];
    if (!leaf) return false;
    return leaf.scopes.includes(scope) || leaf.scopes.includes('*');
  }
}
