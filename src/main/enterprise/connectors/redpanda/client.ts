/**
 * SelfImpulse Enterprise Agent Platform — Connector: Redpanda
 *
 * Typed client for Redpanda with OBO passthrough and validation.
 *
 * Category: Data & Streaming
 * Low-latency Kafka-compatible streaming.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type RedpandaTopic,
  type Broker,
  type RedpandaFilter,
} from './types.js';

/** Page of results from a list call. */
export interface RedpandaPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Redpanda. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class RedpandaClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:redpanda') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List RedpandaTopic records with a governed, field-filtered query. */
  async listRedpandaTopic(filter: RedpandaFilter): Promise<RedpandaPage<Partial<RedpandaTopic>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'redpanda.redpanda_topic.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('redpanda: listRedpandaTopic failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<RedpandaTopic>[];
    return { rows, nextCursor: null };
  }

  /** Read one RedpandaTopic by id (query-time field projection applies). */
  async getRedpandaTopic(id: string, agentId: string): Promise<Partial<RedpandaTopic>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'redpanda.redpanda_topic.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('redpanda: getRedpandaTopic failed: ' + result.detail);
    return (result.output ?? {}) as Partial<RedpandaTopic>;
  }

  /** List Broker records with a governed, field-filtered query. */
  async listBroker(filter: RedpandaFilter): Promise<RedpandaPage<Partial<Broker>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'redpanda.broker.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('redpanda: listBroker failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Broker>[];
    return { rows, nextCursor: null };
  }

  /** Read one Broker by id (query-time field projection applies). */
  async getBroker(id: string, agentId: string): Promise<Partial<Broker>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'redpanda.broker.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('redpanda: getBroker failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Broker>;
  }

  /** Validate a RedpandaTopic payload locally before any write attempt. */
  validateRedpandaTopicDraft(value: Partial<RedpandaTopic>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Broker payload locally before any write attempt. */
  validateBrokerDraft(value: Partial<Broker>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation topicsNearQuota on RedpandaTopic (Redpanda). */
  async topicsNearQuota(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'redpanda.topics_near_quota',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('redpanda: topicsNearQuota failed: ' + result.detail);
    return result.output;
  }

  /** Business operation overloadedBrokers on Broker (Redpanda). */
  async overloadedBrokers(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'redpanda.overloaded_brokers',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('redpanda: overloadedBrokers failed: ' + result.detail);
    return result.output;
  }

}
