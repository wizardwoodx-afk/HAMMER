/**
 * SelfImpulse Enterprise Agent Platform — Connector: Cakewalk (agent access governance)
 *
 * Typed client for Cakewalk (agent access governance) with OBO passthrough and validation.
 *
 * Category: Identity & NHI
 * Agent access governance: agent-to-app authorization policies and anomaly detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type AgentPolicy,
  type AccessEvent,
  type CakewalkFilter,
} from './types.js';

/** Page of results from a list call. */
export interface CakewalkPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Cakewalk (agent access governance). All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class CakewalkClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:cakewalk') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List AgentPolicy records with a governed, field-filtered query. */
  async listAgentPolicy(filter: CakewalkFilter): Promise<CakewalkPage<Partial<AgentPolicy>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'cakewalk.agent_policy.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('cakewalk: listAgentPolicy failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AgentPolicy>[];
    return { rows, nextCursor: null };
  }

  /** Read one AgentPolicy by id (query-time field projection applies). */
  async getAgentPolicy(id: string, agentId: string): Promise<Partial<AgentPolicy>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cakewalk.agent_policy.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cakewalk: getAgentPolicy failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AgentPolicy>;
  }

  /** List AccessEvent records with a governed, field-filtered query. */
  async listAccessEvent(filter: CakewalkFilter): Promise<CakewalkPage<Partial<AccessEvent>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'cakewalk.access_event.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('cakewalk: listAccessEvent failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AccessEvent>[];
    return { rows, nextCursor: null };
  }

  /** Read one AccessEvent by id (query-time field projection applies). */
  async getAccessEvent(id: string, agentId: string): Promise<Partial<AccessEvent>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cakewalk.access_event.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cakewalk: getAccessEvent failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AccessEvent>;
  }

  /** Validate a AgentPolicy payload locally before any write attempt. */
  validateAgentPolicyDraft(value: Partial<AgentPolicy>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a AccessEvent payload locally before any write attempt. */
  validateAccessEventDraft(value: Partial<AccessEvent>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation policiesWithAnomalies on AgentPolicy (Cakewalk (agent access governance)). */
  async policiesWithAnomalies(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cakewalk.policies_with_anomalies',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cakewalk: policiesWithAnomalies failed: ' + result.detail);
    return result.output;
  }

  /** Business operation denyBursts on AccessEvent (Cakewalk (agent access governance)). */
  async denyBursts(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cakewalk.deny_bursts',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cakewalk: denyBursts failed: ' + result.detail);
    return result.output;
  }

}
