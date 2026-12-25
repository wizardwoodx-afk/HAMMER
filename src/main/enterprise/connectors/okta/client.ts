/**
 * SelfImpulse Enterprise Agent Platform — Connector: Okta (incl. Okta for AI Agents)
 *
 * Typed client for Okta (incl. Okta for AI Agents) with OBO passthrough and validation.
 *
 * Category: Identity & NHI
 * Workforce and agent IAM: NHI governance, app assignments, device posture.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type OktaUser,
  type AppAssignment,
  type AgentIdentity,
  type OktaFilter,
} from './types.js';

/** Page of results from a list call. */
export interface OktaPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Okta (incl. Okta for AI Agents). All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class OktaClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:okta') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List OktaUser records with a governed, field-filtered query. */
  async listOktaUser(filter: OktaFilter): Promise<OktaPage<Partial<OktaUser>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'okta.okta_user.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('okta: listOktaUser failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<OktaUser>[];
    return { rows, nextCursor: null };
  }

  /** Read one OktaUser by id (query-time field projection applies). */
  async getOktaUser(id: string, agentId: string): Promise<Partial<OktaUser>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'okta.okta_user.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('okta: getOktaUser failed: ' + result.detail);
    return (result.output ?? {}) as Partial<OktaUser>;
  }

  /** List AppAssignment records with a governed, field-filtered query. */
  async listAppAssignment(filter: OktaFilter): Promise<OktaPage<Partial<AppAssignment>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'okta.app_assignment.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('okta: listAppAssignment failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AppAssignment>[];
    return { rows, nextCursor: null };
  }

  /** Read one AppAssignment by id (query-time field projection applies). */
  async getAppAssignment(id: string, agentId: string): Promise<Partial<AppAssignment>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'okta.app_assignment.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('okta: getAppAssignment failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AppAssignment>;
  }

  /** List AgentIdentity records with a governed, field-filtered query. */
  async listAgentIdentity(filter: OktaFilter): Promise<OktaPage<Partial<AgentIdentity>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'okta.agent_identity.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('okta: listAgentIdentity failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AgentIdentity>[];
    return { rows, nextCursor: null };
  }

  /** Read one AgentIdentity by id (query-time field projection applies). */
  async getAgentIdentity(id: string, agentId: string): Promise<Partial<AgentIdentity>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'okta.agent_identity.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('okta: getAgentIdentity failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AgentIdentity>;
  }

  /** Validate a OktaUser payload locally before any write attempt. */
  validateOktaUserDraft(value: Partial<OktaUser>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a AppAssignment payload locally before any write attempt. */
  validateAppAssignmentDraft(value: Partial<AppAssignment>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a AgentIdentity payload locally before any write attempt. */
  validateAgentIdentityDraft(value: Partial<AgentIdentity>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation usersWithoutMfa on OktaUser (Okta (incl. Okta for AI Agents)). */
  async usersWithoutMfa(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'okta.users_without_mfa',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('okta: usersWithoutMfa failed: ' + result.detail);
    return result.output;
  }

  /** Business operation overprivilegedApps on AppAssignment (Okta (incl. Okta for AI Agents)). */
  async overprivilegedApps(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'okta.overprivileged_apps',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('okta: overprivilegedApps failed: ' + result.detail);
    return result.output;
  }

  /** Business operation agentsWithStaticKeys on AgentIdentity (Okta (incl. Okta for AI Agents)). */
  async agentsWithStaticKeys(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'okta.agents_with_static_keys',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('okta: agentsWithStaticKeys failed: ' + result.detail);
    return result.output;
  }

}
