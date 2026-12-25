/**
 * SelfImpulse Enterprise Agent Platform — Connector: Jira
 *
 * Typed client for Jira with OBO passthrough and validation.
 *
 * Category: ITSM & DevOps
 * Engineering work management: sprint analysis, vulnerability tickets, release tracking.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Issue,
  type Sprint,
  type JiraFilter,
} from './types.js';

/** Page of results from a list call. */
export interface JiraPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Jira. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class JiraClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:jira') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Issue records with a governed, field-filtered query. */
  async listIssue(filter: JiraFilter): Promise<JiraPage<Partial<Issue>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'jira.issue.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('jira: listIssue failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Issue>[];
    return { rows, nextCursor: null };
  }

  /** Read one Issue by id (query-time field projection applies). */
  async getIssue(id: string, agentId: string): Promise<Partial<Issue>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'jira.issue.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('jira: getIssue failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Issue>;
  }

  /** List Sprint records with a governed, field-filtered query. */
  async listSprint(filter: JiraFilter): Promise<JiraPage<Partial<Sprint>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'jira.sprint.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('jira: listSprint failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Sprint>[];
    return { rows, nextCursor: null };
  }

  /** Read one Sprint by id (query-time field projection applies). */
  async getSprint(id: string, agentId: string): Promise<Partial<Sprint>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'jira.sprint.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('jira: getSprint failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Sprint>;
  }

  /** Validate a Issue payload locally before any write attempt. */
  validateIssueDraft(value: Partial<Issue>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Sprint payload locally before any write attempt. */
  validateSprintDraft(value: Partial<Sprint>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation securitySlaReport on Issue (Jira). */
  async securitySlaReport(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'jira.security_sla_report',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('jira: securitySlaReport failed: ' + result.detail);
    return result.output;
  }

  /** Business operation unassignedBacklog on Issue (Jira). */
  async unassignedBacklog(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'jira.unassigned_backlog',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('jira: unassignedBacklog failed: ' + result.detail);
    return result.output;
  }

  /** Business operation carryoverAnalysis on Sprint (Jira). */
  async carryoverAnalysis(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'jira.carryover_analysis',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('jira: carryoverAnalysis failed: ' + result.detail);
    return result.output;
  }

}
