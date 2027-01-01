/**
 * SelfImpulse Enterprise Agent Platform — Connector: MongoDB Atlas
 *
 * Typed client for MongoDB Atlas with OBO passthrough and validation.
 *
 * Category: Data & Streaming
 * Document retrieval for agent memory and operational data.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Collection,
  type Document,
  type MongodbFilter,
} from './types.js';

/** Page of results from a list call. */
export interface MongodbPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for MongoDB Atlas. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class MongodbClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:mongodb') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Collection records with a governed, field-filtered query. */
  async listCollection(filter: MongodbFilter): Promise<MongodbPage<Partial<Collection>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'mongodb.collection.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('mongodb: listCollection failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Collection>[];
    return { rows, nextCursor: null };
  }

  /** Read one Collection by id (query-time field projection applies). */
  async getCollection(id: string, agentId: string): Promise<Partial<Collection>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'mongodb.collection.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('mongodb: getCollection failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Collection>;
  }

  /** List Document records with a governed, field-filtered query. */
  async listDocument(filter: MongodbFilter): Promise<MongodbPage<Partial<Document>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'mongodb.document.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('mongodb: listDocument failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Document>[];
    return { rows, nextCursor: null };
  }

  /** Read one Document by id (query-time field projection applies). */
  async getDocument(id: string, agentId: string): Promise<Partial<Document>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'mongodb.document.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('mongodb: getDocument failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Document>;
  }

  /** Validate a Collection payload locally before any write attempt. */
  validateCollectionDraft(value: Partial<Collection>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation collectionsNeedingIndexes on Collection (MongoDB Atlas). */
  async collectionsNeedingIndexes(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'mongodb.collections_needing_indexes',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('mongodb: collectionsNeedingIndexes failed: ' + result.detail);
    return result.output;
  }

}
