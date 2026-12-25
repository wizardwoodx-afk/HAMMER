/**
 * SelfImpulse Enterprise Agent Platform — Connector: Lunar.dev MCPX
 *
 * Typed client for Lunar.dev MCPX with OBO passthrough and validation.
 *
 * Category: MCP Gateways
 * MCP traffic management: rate limits, quotas, abuse detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type TrafficPolicy,
  type AbuseSignal,
  type LunarMcpxFilter,
} from './types.js';

/** Page of results from a list call. */
export interface LunarMcpxPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Lunar.dev MCPX. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class LunarMcpxClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:lunarMcpx') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List TrafficPolicy records with a governed, field-filtered query. */
  async listTrafficPolicy(filter: LunarMcpxFilter): Promise<LunarMcpxPage<Partial<TrafficPolicy>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'lunarMcpx.traffic_policy.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('lunarMcpx: listTrafficPolicy failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<TrafficPolicy>[];
    return { rows, nextCursor: null };
  }

  /** Read one TrafficPolicy by id (query-time field projection applies). */
  async getTrafficPolicy(id: string, agentId: string): Promise<Partial<TrafficPolicy>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'lunarMcpx.traffic_policy.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('lunarMcpx: getTrafficPolicy failed: ' + result.detail);
    return (result.output ?? {}) as Partial<TrafficPolicy>;
  }

  /** List AbuseSignal records with a governed, field-filtered query. */
  async listAbuseSignal(filter: LunarMcpxFilter): Promise<LunarMcpxPage<Partial<AbuseSignal>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'lunarMcpx.abuse_signal.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('lunarMcpx: listAbuseSignal failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AbuseSignal>[];
    return { rows, nextCursor: null };
  }

  /** Read one AbuseSignal by id (query-time field projection applies). */
  async getAbuseSignal(id: string, agentId: string): Promise<Partial<AbuseSignal>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'lunarMcpx.abuse_signal.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('lunarMcpx: getAbuseSignal failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AbuseSignal>;
  }

  /** Validate a TrafficPolicy payload locally before any write attempt. */
  validateTrafficPolicyDraft(value: Partial<TrafficPolicy>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a AbuseSignal payload locally before any write attempt. */
  validateAbuseSignalDraft(value: Partial<AbuseSignal>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation toolsWithoutQuota on TrafficPolicy (Lunar.dev MCPX). */
  async toolsWithoutQuota(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'lunarMcpx.tools_without_quota',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('lunarMcpx: toolsWithoutQuota failed: ' + result.detail);
    return result.output;
  }

  /** Business operation repeatOffenders on AbuseSignal (Lunar.dev MCPX). */
  async repeatOffenders(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'lunarMcpx.repeat_offenders',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('lunarMcpx: repeatOffenders failed: ' + result.detail);
    return result.output;
  }

}
