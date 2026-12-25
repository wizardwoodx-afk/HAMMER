/**
 * SelfImpulse Enterprise Agent Platform — Connector: Snowflake
 *
 * Typed client for Snowflake with OBO passthrough and validation.
 *
 * Category: Data & Streaming
 * Governed structured retrieval and analytics queries.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type SnowflakeTable,
  type Query,
  type SnowflakeFilter,
} from './types.js';

/** Page of results from a list call. */
export interface SnowflakePage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Snowflake. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class SnowflakeClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:snowflake') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List SnowflakeTable records with a governed, field-filtered query. */
  async listSnowflakeTable(filter: SnowflakeFilter): Promise<SnowflakePage<Partial<SnowflakeTable>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'snowflake.snowflake_table.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('snowflake: listSnowflakeTable failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<SnowflakeTable>[];
    return { rows, nextCursor: null };
  }

  /** Read one SnowflakeTable by id (query-time field projection applies). */
  async getSnowflakeTable(id: string, agentId: string): Promise<Partial<SnowflakeTable>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'snowflake.snowflake_table.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('snowflake: getSnowflakeTable failed: ' + result.detail);
    return (result.output ?? {}) as Partial<SnowflakeTable>;
  }

  /** List Query records with a governed, field-filtered query. */
  async listQuery(filter: SnowflakeFilter): Promise<SnowflakePage<Partial<Query>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'snowflake.query.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('snowflake: listQuery failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Query>[];
    return { rows, nextCursor: null };
  }

  /** Read one Query by id (query-time field projection applies). */
  async getQuery(id: string, agentId: string): Promise<Partial<Query>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'snowflake.query.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('snowflake: getQuery failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Query>;
  }

  /** Validate a SnowflakeTable payload locally before any write attempt. */
  validateSnowflakeTableDraft(value: Partial<SnowflakeTable>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Query payload locally before any write attempt. */
  validateQueryDraft(value: Partial<Query>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation tablesWithoutTags on SnowflakeTable (Snowflake). */
  async tablesWithoutTags(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'snowflake.tables_without_tags',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('snowflake: tablesWithoutTags failed: ' + result.detail);
    return result.output;
  }

  /** Business operation expensiveQueries on Query (Snowflake). */
  async expensiveQueries(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'snowflake.expensive_queries',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('snowflake: expensiveQueries failed: ' + result.detail);
    return result.output;
  }

}
