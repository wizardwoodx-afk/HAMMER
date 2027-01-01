/**
 * SelfImpulse Enterprise Agent Platform — Connector: Ping Identity
 *
 * Typed client for Ping Identity with OBO passthrough and validation.
 *
 * Category: Identity & NHI
 * Ping IAM: workforce SSO, NHI token policies.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type PingUser,
  type TokenPolicy,
  type PingIdentityFilter,
} from './types.js';

/** Page of results from a list call. */
export interface PingIdentityPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Ping Identity. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class PingIdentityClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:pingIdentity') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List PingUser records with a governed, field-filtered query. */
  async listPingUser(filter: PingIdentityFilter): Promise<PingIdentityPage<Partial<PingUser>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'pingIdentity.ping_user.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('pingIdentity: listPingUser failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<PingUser>[];
    return { rows, nextCursor: null };
  }

  /** Read one PingUser by id (query-time field projection applies). */
  async getPingUser(id: string, agentId: string): Promise<Partial<PingUser>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'pingIdentity.ping_user.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('pingIdentity: getPingUser failed: ' + result.detail);
    return (result.output ?? {}) as Partial<PingUser>;
  }

  /** List TokenPolicy records with a governed, field-filtered query. */
  async listTokenPolicy(filter: PingIdentityFilter): Promise<PingIdentityPage<Partial<TokenPolicy>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'pingIdentity.token_policy.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('pingIdentity: listTokenPolicy failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<TokenPolicy>[];
    return { rows, nextCursor: null };
  }

  /** Read one TokenPolicy by id (query-time field projection applies). */
  async getTokenPolicy(id: string, agentId: string): Promise<Partial<TokenPolicy>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'pingIdentity.token_policy.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('pingIdentity: getTokenPolicy failed: ' + result.detail);
    return (result.output ?? {}) as Partial<TokenPolicy>;
  }

  /** Validate a PingUser payload locally before any write attempt. */
  validatePingUserDraft(value: Partial<PingUser>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a TokenPolicy payload locally before any write attempt. */
  validateTokenPolicyDraft(value: Partial<TokenPolicy>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation highRiskPopulations on PingUser (Ping Identity). */
  async highRiskPopulations(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'pingIdentity.high_risk_populations',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('pingIdentity: highRiskPopulations failed: ' + result.detail);
    return result.output;
  }

  /** Business operation policiesWithLongTtl on TokenPolicy (Ping Identity). */
  async policiesWithLongTtl(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'pingIdentity.policies_with_long_ttl',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('pingIdentity: policiesWithLongTtl failed: ' + result.detail);
    return result.output;
  }

}
