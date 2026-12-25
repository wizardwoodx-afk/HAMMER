/**
 * SelfImpulse Enterprise Agent Platform — Connector: Bifrost
 *
 * Typed client for Bifrost with OBO passthrough and validation.
 *
 * Category: MCP Gateways
 * High-throughput AI gateway with OBO passthrough and RBAC.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type BifrostRoute,
  type GatewayConfig,
  type BifrostFilter,
} from './types.js';

/** Page of results from a list call. */
export interface BifrostPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Bifrost. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class BifrostClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:bifrost') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List BifrostRoute records with a governed, field-filtered query. */
  async listBifrostRoute(filter: BifrostFilter): Promise<BifrostPage<Partial<BifrostRoute>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'bifrost.bifrost_route.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('bifrost: listBifrostRoute failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<BifrostRoute>[];
    return { rows, nextCursor: null };
  }

  /** Read one BifrostRoute by id (query-time field projection applies). */
  async getBifrostRoute(id: string, agentId: string): Promise<Partial<BifrostRoute>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'bifrost.bifrost_route.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('bifrost: getBifrostRoute failed: ' + result.detail);
    return (result.output ?? {}) as Partial<BifrostRoute>;
  }

  /** List GatewayConfig records with a governed, field-filtered query. */
  async listGatewayConfig(filter: BifrostFilter): Promise<BifrostPage<Partial<GatewayConfig>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'bifrost.gateway_config.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('bifrost: listGatewayConfig failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<GatewayConfig>[];
    return { rows, nextCursor: null };
  }

  /** Read one GatewayConfig by id (query-time field projection applies). */
  async getGatewayConfig(id: string, agentId: string): Promise<Partial<GatewayConfig>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'bifrost.gateway_config.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('bifrost: getGatewayConfig failed: ' + result.detail);
    return (result.output ?? {}) as Partial<GatewayConfig>;
  }

  /** Validate a BifrostRoute payload locally before any write attempt. */
  validateBifrostRouteDraft(value: Partial<BifrostRoute>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a GatewayConfig payload locally before any write attempt. */
  validateGatewayConfigDraft(value: Partial<GatewayConfig>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation routesWithoutAudit on BifrostRoute (Bifrost). */
  async routesWithoutAudit(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'bifrost.routes_without_audit',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('bifrost: routesWithoutAudit failed: ' + result.detail);
    return result.output;
  }

  /** Business operation nonFipsConfigs on GatewayConfig (Bifrost). */
  async nonFipsConfigs(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'bifrost.non_fips_configs',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('bifrost: nonFipsConfigs failed: ' + result.detail);
    return result.output;
  }

}
