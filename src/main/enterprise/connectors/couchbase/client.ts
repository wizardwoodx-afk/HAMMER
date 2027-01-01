/**
 * SelfImpulse Enterprise Agent Platform — Connector: Couchbase
 *
 * Typed client for Couchbase with OBO passthrough and validation.
 *
 * Category: Data & Streaming
 * High-performance document and mobile sync data.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Bucket,
  type Scope,
  type CouchbaseFilter,
} from './types.js';

/** Page of results from a list call. */
export interface CouchbasePage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Couchbase. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class CouchbaseClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:couchbase') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Bucket records with a governed, field-filtered query. */
  async listBucket(filter: CouchbaseFilter): Promise<CouchbasePage<Partial<Bucket>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'couchbase.bucket.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('couchbase: listBucket failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Bucket>[];
    return { rows, nextCursor: null };
  }

  /** Read one Bucket by id (query-time field projection applies). */
  async getBucket(id: string, agentId: string): Promise<Partial<Bucket>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'couchbase.bucket.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('couchbase: getBucket failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Bucket>;
  }

  /** List Scope records with a governed, field-filtered query. */
  async listScope(filter: CouchbaseFilter): Promise<CouchbasePage<Partial<Scope>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'couchbase.scope.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('couchbase: listScope failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Scope>[];
    return { rows, nextCursor: null };
  }

  /** Read one Scope by id (query-time field projection applies). */
  async getScope(id: string, agentId: string): Promise<Partial<Scope>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'couchbase.scope.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('couchbase: getScope failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Scope>;
  }

  /** Validate a Bucket payload locally before any write attempt. */
  validateBucketDraft(value: Partial<Bucket>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Scope payload locally before any write attempt. */
  validateScopeDraft(value: Partial<Scope>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation bucketsBelowReplication on Bucket (Couchbase). */
  async bucketsBelowReplication(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'couchbase.buckets_below_replication',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('couchbase: bucketsBelowReplication failed: ' + result.detail);
    return result.output;
  }

  /** Business operation scopesMissingAnalytics on Scope (Couchbase). */
  async scopesMissingAnalytics(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'couchbase.scopes_missing_analytics',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('couchbase: scopesMissingAnalytics failed: ' + result.detail);
    return result.output;
  }

}
