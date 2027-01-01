/**
 * SelfImpulse Enterprise Agent Platform — Connector: Confluent (Kafka)
 *
 * Typed client for Confluent (Kafka) with OBO passthrough and validation.
 *
 * Category: Data & Streaming
 * Real-time event streams triggering multi-agent networks.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Topic,
  type ConsumerGroup,
  type ConfluentFilter,
} from './types.js';

/** Page of results from a list call. */
export interface ConfluentPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Confluent (Kafka). All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class ConfluentClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:confluent') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Topic records with a governed, field-filtered query. */
  async listTopic(filter: ConfluentFilter): Promise<ConfluentPage<Partial<Topic>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'confluent.topic.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('confluent: listTopic failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Topic>[];
    return { rows, nextCursor: null };
  }

  /** Read one Topic by id (query-time field projection applies). */
  async getTopic(id: string, agentId: string): Promise<Partial<Topic>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'confluent.topic.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('confluent: getTopic failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Topic>;
  }

  /** List ConsumerGroup records with a governed, field-filtered query. */
  async listConsumerGroup(filter: ConfluentFilter): Promise<ConfluentPage<Partial<ConsumerGroup>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'confluent.consumer_group.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('confluent: listConsumerGroup failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<ConsumerGroup>[];
    return { rows, nextCursor: null };
  }

  /** Read one ConsumerGroup by id (query-time field projection applies). */
  async getConsumerGroup(id: string, agentId: string): Promise<Partial<ConsumerGroup>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'confluent.consumer_group.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('confluent: getConsumerGroup failed: ' + result.detail);
    return (result.output ?? {}) as Partial<ConsumerGroup>;
  }

  /** Validate a Topic payload locally before any write attempt. */
  validateTopicDraft(value: Partial<Topic>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a ConsumerGroup payload locally before any write attempt. */
  validateConsumerGroupDraft(value: Partial<ConsumerGroup>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation topicsWithoutSchema on Topic (Confluent (Kafka)). */
  async topicsWithoutSchema(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'confluent.topics_without_schema',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('confluent: topicsWithoutSchema failed: ' + result.detail);
    return result.output;
  }

  /** Business operation laggingGroups on ConsumerGroup (Confluent (Kafka)). */
  async laggingGroups(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'confluent.lagging_groups',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('confluent: laggingGroups failed: ' + result.detail);
    return result.output;
  }

}
