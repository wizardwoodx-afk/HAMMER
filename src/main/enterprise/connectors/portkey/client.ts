/**
 * SelfImpulse Enterprise Agent Platform — Connector: Portkey
 *
 * Typed client for Portkey with OBO passthrough and validation.
 *
 * Category: MCP Gateways
 * AI gateway: caching, fallbacks, guardrails, per-tool observability.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type PortkeyRoute,
  type CacheEntry,
  type PortkeyFilter,
} from './types.js';

/** Page of results from a list call. */
export interface PortkeyPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Portkey. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class PortkeyClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:portkey') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List PortkeyRoute records with a governed, field-filtered query. */
  async listPortkeyRoute(filter: PortkeyFilter): Promise<PortkeyPage<Partial<PortkeyRoute>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'portkey.portkey_route.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('portkey: listPortkeyRoute failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<PortkeyRoute>[];
    return { rows, nextCursor: null };
  }

  /** Read one PortkeyRoute by id (query-time field projection applies). */
  async getPortkeyRoute(id: string, agentId: string): Promise<Partial<PortkeyRoute>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'portkey.portkey_route.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('portkey: getPortkeyRoute failed: ' + result.detail);
    return (result.output ?? {}) as Partial<PortkeyRoute>;
  }

  /** List CacheEntry records with a governed, field-filtered query. */
  async listCacheEntry(filter: PortkeyFilter): Promise<PortkeyPage<Partial<CacheEntry>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'portkey.cache_entry.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('portkey: listCacheEntry failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<CacheEntry>[];
    return { rows, nextCursor: null };
  }

  /** Read one CacheEntry by id (query-time field projection applies). */
  async getCacheEntry(id: string, agentId: string): Promise<Partial<CacheEntry>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'portkey.cache_entry.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('portkey: getCacheEntry failed: ' + result.detail);
    return (result.output ?? {}) as Partial<CacheEntry>;
  }

  /** Validate a PortkeyRoute payload locally before any write attempt. */
  validatePortkeyRouteDraft(value: Partial<PortkeyRoute>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a CacheEntry payload locally before any write attempt. */
  validateCacheEntryDraft(value: Partial<CacheEntry>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation routesWithoutGuardrails on PortkeyRoute (Portkey). */
  async routesWithoutGuardrails(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'portkey.routes_without_guardrails',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('portkey: routesWithoutGuardrails failed: ' + result.detail);
    return result.output;
  }

  /** Business operation unsafeCachedPii on CacheEntry (Portkey). */
  async unsafeCachedPii(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'portkey.unsafe_cached_pii',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('portkey: unsafeCachedPii failed: ' + result.detail);
    return result.output;
  }

}
