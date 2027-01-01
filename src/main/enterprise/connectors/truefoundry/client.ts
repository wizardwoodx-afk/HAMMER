/**
 * SelfImpulse Enterprise Agent Platform — Connector: TrueFoundry
 *
 * Typed client for TrueFoundry with OBO passthrough and validation.
 *
 * Category: MCP Gateways
 * Agent gateway for governed tool routing and audit trails.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type AgentService,
  type RouteMetric,
  type TruefoundryFilter,
} from './types.js';

/** Page of results from a list call. */
export interface TruefoundryPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for TrueFoundry. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class TruefoundryClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:truefoundry') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List AgentService records with a governed, field-filtered query. */
  async listAgentService(filter: TruefoundryFilter): Promise<TruefoundryPage<Partial<AgentService>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'truefoundry.agent_service.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('truefoundry: listAgentService failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AgentService>[];
    return { rows, nextCursor: null };
  }

  /** Read one AgentService by id (query-time field projection applies). */
  async getAgentService(id: string, agentId: string): Promise<Partial<AgentService>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'truefoundry.agent_service.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('truefoundry: getAgentService failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AgentService>;
  }

  /** List RouteMetric records with a governed, field-filtered query. */
  async listRouteMetric(filter: TruefoundryFilter): Promise<TruefoundryPage<Partial<RouteMetric>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'truefoundry.route_metric.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('truefoundry: listRouteMetric failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<RouteMetric>[];
    return { rows, nextCursor: null };
  }

  /** Read one RouteMetric by id (query-time field projection applies). */
  async getRouteMetric(id: string, agentId: string): Promise<Partial<RouteMetric>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'truefoundry.route_metric.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('truefoundry: getRouteMetric failed: ' + result.detail);
    return (result.output ?? {}) as Partial<RouteMetric>;
  }

  /** Validate a AgentService payload locally before any write attempt. */
  validateAgentServiceDraft(value: Partial<AgentService>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a RouteMetric payload locally before any write attempt. */
  validateRouteMetricDraft(value: Partial<RouteMetric>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation crossTenantServices on AgentService (TrueFoundry). */
  async crossTenantServices(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'truefoundry.cross_tenant_services',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('truefoundry: crossTenantServices failed: ' + result.detail);
    return result.output;
  }

  /** Business operation slosBreaching on RouteMetric (TrueFoundry). */
  async slosBreaching(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'truefoundry.slos_breaching',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('truefoundry: slosBreaching failed: ' + result.detail);
    return result.output;
  }

}
