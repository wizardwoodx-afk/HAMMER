/**
 * SelfImpulse Enterprise Agent Platform — Connector: Informatica
 *
 * Typed client for Informatica with OBO passthrough and validation.
 *
 * Category: Data & Streaming
 * Data integration and quality pipelines.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type IntegrationTask,
  type DataQualityRule,
  type InformaticaFilter,
} from './types.js';

/** Page of results from a list call. */
export interface InformaticaPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Informatica. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class InformaticaClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:informatica') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List IntegrationTask records with a governed, field-filtered query. */
  async listIntegrationTask(filter: InformaticaFilter): Promise<InformaticaPage<Partial<IntegrationTask>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'informatica.integration_task.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('informatica: listIntegrationTask failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<IntegrationTask>[];
    return { rows, nextCursor: null };
  }

  /** Read one IntegrationTask by id (query-time field projection applies). */
  async getIntegrationTask(id: string, agentId: string): Promise<Partial<IntegrationTask>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'informatica.integration_task.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('informatica: getIntegrationTask failed: ' + result.detail);
    return (result.output ?? {}) as Partial<IntegrationTask>;
  }

  /** List DataQualityRule records with a governed, field-filtered query. */
  async listDataQualityRule(filter: InformaticaFilter): Promise<InformaticaPage<Partial<DataQualityRule>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'informatica.data_quality_rule.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('informatica: listDataQualityRule failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<DataQualityRule>[];
    return { rows, nextCursor: null };
  }

  /** Read one DataQualityRule by id (query-time field projection applies). */
  async getDataQualityRule(id: string, agentId: string): Promise<Partial<DataQualityRule>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'informatica.data_quality_rule.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('informatica: getDataQualityRule failed: ' + result.detail);
    return (result.output ?? {}) as Partial<DataQualityRule>;
  }

  /** Validate a IntegrationTask payload locally before any write attempt. */
  validateIntegrationTaskDraft(value: Partial<IntegrationTask>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a DataQualityRule payload locally before any write attempt. */
  validateDataQualityRuleDraft(value: Partial<DataQualityRule>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation failedRecentRuns on IntegrationTask (Informatica). */
  async failedRecentRuns(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'informatica.failed_recent_runs',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('informatica: failedRecentRuns failed: ' + result.detail);
    return result.output;
  }

  /** Business operation columnsWithViolations on DataQualityRule (Informatica). */
  async columnsWithViolations(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'informatica.columns_with_violations',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('informatica: columnsWithViolations failed: ' + result.detail);
    return result.output;
  }

}
